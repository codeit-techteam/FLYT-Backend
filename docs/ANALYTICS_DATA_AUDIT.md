# FLYT Admin Analytics — Data Accuracy Audit

**Environment:** local PostgreSQL `flyt_db` (UTC storage, Asia/Kolkata business days)  
**Audit method:** independent SQL / Prisma ground truth vs `analyticsBundleService.getBundle`  
**Script:** `npx tsx scripts/audit-analytics-ground-truth.ts`  
**Date:** 2026-11-25

## Executive summary

After fixes, **120/129 audited metric comparisons PASS** against independent DB queries (0 FAIL). Remaining WARNING rows are definition notes (e.g. final-fare reference labels), not mismatches.

**Production readiness: READY WITH CONDITIONS**

Conditions:

1. All 36 rides currently have `zone_id = NULL` — zone report uses sole-zone city attribution fallback.
2. `payments` table is empty — GBV falls back to `SUM(COALESCE(final_fare, estimated_fare))` for completed-family rides.
3. Online pilots include stale GPS (Bengaluru + Kolkata last seen Nov 20–24); ONLINE ≠ dispatch-available.
4. UI values were not browser-scraped in this run; Admin live mode maps bundle fields 1:1 without client-side recomputation of KPIs.

---

## Metric → source map

| Metric | UI | API field | DB ground truth |
| --- | --- | --- | --- |
| Total rides | Ride KPIs | `rides.totalRides` | `COUNT(*)` rides with `created_at` in IST range (+ city pickup bounds) |
| Completed | Ride KPIs | `rides.completed` | Completed-family statuses with `completed_at` in range |
| Cancelled | Ride KPIs | `rides.cancelled` | `status=CANCELLED` with `cancelled_at` in range |
| Active | Ride KPIs | `rides.active` | Current statuses in REQUESTED…IN_PROGRESS |
| GBV | Ride KPIs | `rides.grossBookingValueInr` | Payments CAPTURED/AUTHORIZED if >0, else completed fare sum |
| Acceptance % | Performance | `rides.acceptanceRatePct` | Offer ACCEPTED / (ACCEPTED+REJECTED+EXPIRED+CANCELLED) |
| Completion % | Performance | `rides.completionRatePct` | completed / (completed + cancelled) |
| Cancellation % | Performance | `rides.cancellationRatePct` | cancelled / (completed + cancelled) |
| Online pilots | Pilot KPIs | `pilots.currentlyOnline` | ACTIVE pilots with availability ONLINE (+ city GPS) |
| On trip | Pilot KPIs | `pilots.onActiveTrip` | Rides ACCEPTED/ARRIVED/IN_PROGRESS with pilot |
| Customers registered | Customer KPIs | `customers.totalRegistered` | Non-DELETED customers (global) or distinct riders (city) |
| Onboarded in period | Customer KPIs | `customers.onboardedInPeriod` | Non-DELETED created in period (global) / distinct riders in period (city) |
| Pending customers | Customer KPIs | `customers.pending` | `UserStatus.SUSPENDED` only (not DELETED) |
| Zone rides / GBV / online | Zone report | `report[]` | Sole-zone attribution for null `zone_id` + city bounds |

---

## Reconciliation (all cities, 2026-11-01 → 2026-11-25 IST)

| Metric | DB | API | Status |
| --- | ---: | ---: | --- |
| Total rides | 36 | 36 | PASS |
| Completed | 10 | 10 | PASS |
| Cancelled | 14 | 14 | PASS |
| Active | 0 | 0 | PASS |
| GBV (₹) | 1208.3 | 1208.3 | PASS |
| Online pilots | 3 | 3 | PASS |
| On trip | 0 | 0 | PASS |
| Customers total | 36 | 36 | PASS |
| Customers onboarded | 36 | 36 | PASS |
| Customers pending | 0 | 0 | PASS |
| Pilots total | 8 | 8 | PASS |
| Pilots approved | 8 | 8 | PASS |
| Completion % | 41.7 | 41.7 | PASS |
| Cancellation % | 58.3 | 58.3 | PASS |
| Acceptance % | 100 | 100 | PASS |

### City separation

| City | Rides | Completed | GBV | Online | Zone report |
| --- | ---: | ---: | ---: | ---: | --- |
| Hyderabad | 19 | 2 | 240 | 0 | Hyderabad Central: 19 / 2 / ₹240 |
| Kolkata | 17 | 8 | 968.3 | 2 | Kolkata Metro: 17 / 8 / ₹968.3 |

Online pilot GPS: 2 in Kolkata bounds, 1 in Bengaluru (outside FLYT city config) → global online=3, Hyderabad online=0.

---

## Bugs found and fixed

### P0 — GBV always ₹0 with empty payments

- **Cause:** GBV used only `payments` CAPTURED/AUTHORIZED; table had 0 rows while 10 completed rides had `final_fare`.
- **Fix:** `resolveGrossBookingValue` — prefer payments, else completed fare sum.
- **Test:** `tests/unit/analytics-bundle-gbv.test.ts`

### P0 — Zone report all zeros

- **Cause:** All 36 rides had `zone_id IS NULL`; aggregates required `zone_id = ANY(...)`.
- **Fix:** Sole active zone per city receives null-zone rides inside city pickup bounds; GBV uses fare fallback.
- **Test:** zone attribution case in `analytics-bundle-gbv.test.ts`

### P1 — Pending customers counted DELETED users

- **Cause:** `user.status not ACTIVE` included DELETED (2 rows).
- **Fix:** Pending = `SUSPENDED` only; registered/onboarded exclude `DELETED`.

### P1 — Zone online always 0

- **Cause:** Online count required `rides.some({ zoneId })` while rides lacked zone_id.
- **Fix:** City GPS + ACTIVE + ONLINE for zone/city online metrics.

### P1 — Date “today” collapsed to UTC midnight instant

- **Cause (prior):** `new Date('YYYY-MM-DD')` as both from and to.
- **Fix (prior session):** IST day bounds via `resolveAnalyticsDateRange`.

---

## Data quality (DB)

| Issue | Severity | Count / note |
| --- | --- | --- |
| `rides.zone_id` NULL | Critical for zone analytics | 36/36 |
| `payments` empty | High for finance GBV | 0 rows |
| Online GPS stale | Medium | last recorded Nov 20–24 |
| Bengaluru zone outside FLYT_CITIES | Medium | zone exists; not in ops city filter |
| NO_PILOT_FOUND | Info | 12 rides (excluded from completion denominator) |
| Soft-deleted customers | Low | 2 DELETED users excluded from KPIs |

**Remediation (safe):** backfill `zone_id` on ride create; ensure payment rows on PAID; GPS freshness policy for ONLINE; do not mutate production in audit scripts.

---

## Tests / commands

```bash
# Backend
npx tsc --noEmit -p tsconfig.build.json
npx vitest run tests/unit/analytics-metrics.test.ts tests/unit/analytics-bundle-gbv.test.ts
npx tsx scripts/audit-analytics-ground-truth.ts   # read-only

# Admin (unchanged mapping)
npm run typecheck && npm run lint && npm run test
```

---

## Remaining / unverified

- Browser UI scrape vs API (FE maps bundle fields; no second computation for core KPIs).
- Dispatch “available” separate from ONLINE (BUSY / stale / docs) — not a separate Analytics KPI yet.
- Multi-zone cities: null `zone_id` rides will not auto-split; need polygons or mandatory zone_id.
- Trip quality averages require ≥3 valid timestamp samples (`MIN_TRIP_SAMPLE`).

## Production readiness

**READY WITH CONDITIONS** — core ride/pilot/customer/GBV/zone city filters reconcile to PostgreSQL after the fixes above; zone_id backfill and payment persistence remain operational dependencies for long-term accuracy.
