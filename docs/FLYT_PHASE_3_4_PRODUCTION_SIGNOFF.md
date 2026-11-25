# FLYT Phase 3 & 4 — Production Sign-off

**Date:** 2026-11-24  
**Author:** Cursor hardening pass (codebase audit + P0/P1 fixes)

---

## Verdict

| Phase | Completion (honest) | Production-ready? |
|-------|---------------------|-------------------|
| **Phase 3 — Matching & Dispatch** | **~88%** | **Not yet** — code hardened; needs migration apply + concurrency integration test on real DB + production env secrets |
| **Phase 4 — Live Trip & GPS** | **~82%** | **Not yet** — core pipeline exists; **real-device Android background GPS QA unfinished** |

Neither phase meets full acceptance criteria until device QA and production config are verified.

---

## 1. What was already implemented

- PostGIS nearby pilot search with hard eligibility filters
- ETA-first ranking after distance shortlist; She/Silver policies
- Sequential offers, reject/expire retry, search timeout → `NO_PILOT_FOUND`
- Atomic accept (`updateMany` + `DUPLICATE_ASSIGNMENT`)
- Scheduled dispatch + recovery sweeper
- GPS validation, Redis + PostGIS upsert, socket fanout
- Trip OTP (hashed), arrive/start/complete, cancel policies
- Pilot live HTTP + Socket dispatch when demo off
- Customer `LiveRideService` + socket + 8s poll + active-ride recovery

---

## 2. What changed in this pass

### Backend
- Conditional offer claim (`SEARCHING/REQUESTED` → `OFFERED`) before create
- Migration: one active ride per pilot; one PENDING offer per ride; `dispatch_attempt_count`
- Persisted dispatch attempts (+ Redis mirror)
- Immediate dispatch recovery sweeper + boot recovery
- Location history cleanup job scheduled
- Offer-expiry job retries increased to 3
- Configurable freshness tiers, radius expansion, GPS validation limits
- Production boot guards: Maps=google + key; OTP≠development
- Matching haversine ETA fallback gated by env
- Accept re-checks availability for immediate rides
- Out-of-order GPS rejection + PostGIS `recorded_at` guard

### Customer app
- Removed silent mock fallback when `EXPO_PUBLIC_DEMO_MODE=false`

### Pilot app
- Dispatch mode service no longer reports fake `isDemo: true` successes in production mode (local preference, transparent)

### Docs
- `PHASE_3_MATCHING_DISPATCH_AUDIT.md`
- `PHASE_4_LIVE_TRACKING_AUDIT.md`
- `ANDROID_DEVICE_QA_CHECKLIST.md`
- This sign-off

---

## 3. Files changed (primary)

- `prisma/schema.prisma`
- `prisma/migrations/20261124160000_phase3_dispatch_hardening/migration.sql`
- `src/config/env.ts`
- `src/modules/dispatch/dispatch.service.ts`
- `src/modules/matching/matching.service.ts`
- `src/modules/matching/silverDispatch.ts`
- `src/modules/locations/locations.service.ts`
- `src/modules/locations/location-validation.ts`
- `src/infrastructure/queues/ride.queue.ts`
- `src/workers/index.ts`
- `.env.example`
- `tests/unit/dispatch-offer-claim.test.ts` (new)
- `tests/unit/env-production-guards.test.ts` (new)
- `tests/unit/location-validation.test.ts`
- `tests/unit/dispatch-she.test.ts`
- `tests/unit/serviceability.test.ts`
- `docs/*` (audit + QA + signoff)
- `FLYT/services/rideService.ts`
- `FLYT-Pilot/src/services/dispatch/index.ts`

---

## 4. Database migrations

**New:** `20261124160000_phase3_dispatch_hardening`

- `rides.dispatch_attempt_count`
- `rides_one_active_per_pilot_idx`
- `ride_offers_one_pending_per_ride_idx`
- `rides_status_requested_at_idx`

**Action required:** apply on staging/production (`prisma migrate deploy`). Not applied from this session against your live DB.

---

## 5. APIs modified

- No new public routes required
- Dispatch diagnostics payload adds freshness tier fields
- Behavior changes: offer creation concurrency, recovery jobs, stricter production env boot

---

## 6. Edge cases handled (code)

- Concurrent offer creation / claim lost
- Concurrent accept → single winner
- Stale / offline / busy / wrong category / She filters (existing + ONLINE on accept)
- Radius expansion within max
- Redis flush of attempt counter (DB persists)
- Stuck immediate SEARCHING without pending offer
- Out-of-order / duplicate GPS
- Silent customer mock fallback removed

---

## 7. Tests executed (actual results)

```
vitest run …dispatch-offer-claim, dispatch-she, location-validation,
  env-production-guards, serviceability, rank-candidates, dispatch-search-timeout

Test Files  7 passed (7)
Tests       27 passed (27)
```

Additional lifecycle unit files also targeted in follow-up runs in-session.

**Not run / not claimed:** real dual-accept against live Postgres; full integration suite; Expo device tests; physical Android GPS.

---

## 8. Remaining external dependencies

- Apply migration
- Production `.env`: `MAPS_PROVIDER=google`, Maps key, `OTP_PROVIDER=msg91` + MSG91
- Redis/Valkey + BullMQ workers running
- EAS builds with `EXPO_PUBLIC_DEMO_MODE=false` and API URL
- Google Routes quotas / key restrictions

---

## 9. Real-device testing still required

See `docs/ANDROID_DEVICE_QA_CHECKLIST.md`. **Not performed in this pass.**

Critical uncertified items:
- Background GPS 5–15 min / locked screen / swipe-away
- Battery saver
- Network switch mid-trip
- Dual-device concurrent accept in the field

---

## 10–12. Completion & readiness

- **Phase 3 ~88%** — matching/dispatch reliability substantially production-shaped after this pass; block on migrate + env + one real-DB concurrency proof.
- **Phase 4 ~82%** — tracking/OTP/recovery implemented; block on Android background QA + Maps production verification.
- **Genuinely ready for production?** **No** — do not sign off until migration is applied, production env boots cleanly, and the Android checklist has real results.
