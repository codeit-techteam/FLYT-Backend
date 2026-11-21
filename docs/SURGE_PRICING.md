# FLYT Surge Pricing Engine

Backend-authoritative, demand-based fare adjustment integrated with the existing Rate Engine and H3 HeatMap **metrics** (not HeatMap colour).

**Status legend**
- ✅ Implemented and tested (unit)
- ⏳ Implemented but awaiting business approval / credentials
- 🔧 Development-only defaults
- 📋 Pending business / legal / finance approval

---

## 1. Gap analysis (Phase 1)

| Area | Before | After |
|------|--------|-------|
| Fare formula | `PricingService.calculate` with optional multiplier | Unchanged order: charges → surge → Silver → min fare. Added `normalFare`. ✅ |
| Surge source | Manual `SurgeConfiguration` zone calendar only | Demand pressure from HeatMap Redis + `SurgePricingPolicy` thresholds; manual override retained ✅ |
| HeatMap | H3 demand/supply aggregation | **Still not surge** — pricing reads cell metrics only ✅ |
| Quote lock | `FareQuote` 10‑min TTL, consumed on `createRide` | Status lifecycle + policy provenance + configurable TTL (default 5 min) ✅ |
| Admin | Demo pricing page only | `/api/v1/admin/pricing/surge*` CRUD, preview, emergency disable, analytics ✅ |
| Customer | Surge line in breakdown | API returns surge metadata; app transparency extended ✅ |
| Pilot | HeatMap intensity | Demand info only — no promised earnings from surge ✅ |
| Workers | HeatMap queue only | `surge-pricing-jobs` recalculate / snapshot / expire quotes ✅ |

**Integration points**
1. `PricingService.quote` / `quoteRateCard` → `surgePricingService.resolve`
2. `BookingsService.createRide` → atomic `FareQuote.status = ACCEPTED`
3. HeatMap aggregation → marks surge dirty cells (no fare write)
4. Admin + customer routes under `/pricing` and `/admin/pricing`

---

## 2. Algorithm

```
DemandPressure = ActiveEligibleDemand / max(1, AvailableEligiblePilots)
```

Then: EMA smoothing → threshold band map → hysteresis (entry/exit) → max cap.

Zero supply + demand → `UNMET_DEMAND` with configured **capped** multiplier (never Infinity).  
Stale/missing data → `DEGRADED` → **1.0x fallback**.

Illustrative default bands are seeded in DB — **not hard-coded for production decisions**. 🔧 / 📋

---

## 3. Fare formula

```
normalFare = base + distance + time + waiting + extras
subtotal   = normalFare × appliedMultiplier   (if multiplier > 1)
total      = max(minimumFare, subtotal − silverDiscount)
```

Order (approved product default): **surge before Silver discount**. 📋 Confirm with finance before launch.  
She Mode forces multiplier `1.0` (zero-surge guarantee).

Accepted quotes are never re-priced when live demand changes. ✅

---

## 4. REST APIs

### Customer

| Method | Path |
|--------|------|
| GET | `/api/v1/pricing/estimate` |
| POST | `/api/v1/pricing/quotes` |
| GET | `/api/v1/pricing/quotes/:quoteId` |
| POST | `/api/v1/pricing/quotes/:quoteId/accept` |
| POST | `/api/v1/pricing/quotes/:quoteId/cancel` |
| GET | `/api/v1/pricing/surge/current` |

Existing: `POST /rides/rate-card`, `POST /rides/quote`, `POST /rides` (quoteId).

### Admin

| Method | Path |
|--------|------|
| GET/POST | `/api/v1/admin/pricing/surge` |
| PATCH | `/api/v1/admin/pricing/surge/:policyId` |
| POST | `.../enable` `.../disable` `.../publish` `.../preview` |
| POST | `/api/v1/admin/pricing/surge/emergency-disable` |
| GET | `/api/v1/admin/pricing/surge/history` |
| GET | `/api/v1/admin/pricing/surge/analytics` |

Requires `UserType.ADMIN` + role `admin`.

---

## 5. Socket.IO

| Event | Audience |
|-------|----------|
| `pricing:surge:updated` | City/category rooms |
| `pricing:surge:disabled` | Admin |
| `pricing:quote:expired` | Customer |
| `admin:pricing:surge:updated` | Admin room |
| `admin:pricing:surge:configuration:changed` | Admin room |

Subscribe: `admin:pricing:surge:subscribe`.  
Sockets are informational — **accepted quotes are never mutated** by events.

---

## 6. Redis / workers

Queue: `surge-pricing-jobs`

| Job | Purpose |
|-----|---------|
| `recalculate-dirty` | Recompute multipliers for dirty HeatMap cells |
| `persist-snapshots` | Write `surge_pricing_snapshots` |
| `expire-quotes` | Mark ACTIVE quotes past `expiresAt` as EXPIRED |
| `activate-policies` | Disable policies past `effectiveUntil` |

Cache keys: `pricing:surge:cell:*`, emergency flag, policy version.

---

## 7. Environment

```
SURGE_PRICING_ENABLED=true
FARE_QUOTE_TTL_SECONDS=300
SURGE_RECALC_INTERVAL_MS=30000
SURGE_SNAPSHOT_INTERVAL_SECONDS=60
SURGE_QUOTE_EXPIRY_INTERVAL_MS=60000
```

---

## 8. Business configuration still pending 📋

- Final threshold bands and maximum multiplier
- Surgeable vs non-surgeable components (tolls/taxes)
- Silver discount stacking order sign-off
- Pilot incentive policy (separate from customer surge)
- Indian consumer-protection / pricing disclosure review
- Publish draft Hyderabad policy from Admin

---

## 9. Production checklist

1. Run migration `20261105140000_surge_pricing`
2. Seed / review draft policy — keep **unpublished** until approved
3. Set env vars; restart API + workers
4. Admin: preview → publish → enable
5. Verify She Mode still forces 1.0x
6. Verify quote expiry + lock on booking
7. Confirm HeatMap red cells do **not** change fares without a published policy
8. Monitor `pricing_audit_logs` and emergency-disable path

---

## 10. Feature status matrix

| Feature | Status |
|---------|--------|
| Backend surge calculation | ✅ |
| Demand from booking activity (HeatMap sets) | ✅ |
| Supply from eligible pilots | ✅ |
| H3 zone integration | ✅ |
| Category-specific policies | ✅ |
| Configurable thresholds | ✅ |
| Max multiplier / smoothing / hysteresis | ✅ |
| Stale data fallback | ✅ |
| Quote lock / no retroactive reprice | ✅ |
| Admin CRUD + audit + emergency disable | ✅ |
| Customer transparent breakdown API | ✅ |
| Admin Next.js dashboard | ✅ (basic) |
| Customer surge explainer UI | ✅ (extended) |
| Pilot demand info (no earnings promise) | ✅ (existing HeatMap) |
| Currency Decimal math | ✅ |
| Automated unit tests A–G, J | ✅ |
| Integration / e2e booking tests | ⏳ |
| Live production policy | 📋 |
