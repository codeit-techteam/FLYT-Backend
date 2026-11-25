# Phase 3 — Matching & Dispatch Audit

**Date:** 2026-11-24  
**Scope:** FLYT-Backend, FLYT-Pilot, FLYT (customer)  
**Status:** Hardening in progress — not production-signed-off

---

## Existing functionality (keep)

| Area | Location | Notes |
|------|----------|-------|
| PostGIS nearby search | `src/modules/locations/locations.service.ts` `findNearbyPilots` | ACTIVE + ONLINE + fresh GPS + no active ride + no pending offer + She/vehicle filters |
| Ranking | `matching.service.ts` + `rankCandidates.ts` | Distance shortlist → traffic-aware ETA order |
| She / Silver rules | `sheEligibility.ts`, `silverDispatch.ts` | Hard filters; Silver radius/retry/timeout bonuses |
| Sequential offers + retry | `dispatch.service.ts`, BullMQ `ride-jobs` | Reject/expire → SEARCHING → retry; search wall-clock timeout |
| Atomic accept | `acceptOffer` `updateMany` where `pilotId: null` | `DUPLICATE_ASSIGNMENT` on lose; idempotent re-accept |
| Scheduled dispatch + recovery | `scheduled-dispatch.service.ts` | Boot + 30s recovery sweeper |
| Pilot live path | Pilot `HttpAvailabilityService` + `SocketDispatchChannel` | Used when `EXPO_PUBLIC_DEMO_MODE=false` + API URL |
| Customer live booking | `LiveRideService` | Create/cancel/subscribe + 8s poll |

---

## Gaps identified (pre-hardening)

### Critical (P0)

1. **Offer creation race** — `startDispatch` set `OFFERED` without conditional `status IN (SEARCHING,REQUESTED) AND pilotId IS NULL`, allowing concurrent workers to create multiple PENDING offers.
2. **No DB unique active-ride-per-pilot** — customer has partial unique index; pilot relied on app checks only.
3. **No unique PENDING offer per ride** — sequential-offer invariant not enforced in DB.
4. **Dispatch attempt counter only in Redis** — lost on Redis flush; retries could reset.
5. **No immediate-dispatch recovery** — scheduled rides recover; REQUESTED/SEARCHING without a pending offer could sit until search timeout.
6. **Production defaults** — `MAPS_PROVIDER` / `OTP_PROVIDER` default to `development`; no hard boot fail for Maps/SMS in production.
7. **Customer silent mock fallback** — if `LiveRideService` import throws, app falls back to `MockRideService` while appearing “live”.

### Important (P1)

8. Location history `cleanup-locations` handler existed but was never scheduled.
9. Offer-expiry BullMQ jobs used `attempts: 1`.
10. Accept path did not re-require `ONLINE` for non-She immediate rides (only ACTIVE + no active ride).
11. GPS freshness was a single `LOCATION_STALE_SECONDS` cutoff (no configurable fresh/degraded tiers).
12. Matching silently used haversine ETA when Routes API failed (logged, but not gated).

### Clarifications (not bugs)

- Pilot `MockDispatchService` is **mode eligibility UX** (She/Standard preference), **not** ride-offer dispatch. Offers use `HttpAvailabilityService`.
- Weighted scores are stored; **offer order is ETA-first** by design (`rankByPickupEta`).
- Backend matching uses ride `mode` + `she_eligible`; pilot local `dispatchMode` is preference/theme unless product adds preference filtering later.

---

## Changes made in this hardening pass

See git diff / `FLYT_PHASE_3_4_PRODUCTION_SIGNOFF.md` for file list. Intended fixes:

- Conditional offer claim + unique pending-offer index
- Partial unique active ride per pilot
- Persist `dispatch_attempt_count` on `rides`
- Immediate dispatch recovery sweeper + location cleanup job
- Production env guards for Maps + OTP providers
- Configurable location freshness tiers
- Accept re-checks ONLINE for immediate assignment
- Customer app: no silent mock fallback when demo is off
- Concurrency / offer-claim unit tests

---

## Edge cases covered by design / tests

| Case | Handling |
|------|----------|
| Two pilots accept same ride | Atomic `updateMany`; loser `DUPLICATE_ASSIGNMENT` |
| Duplicate accept same pilot | Idempotent success |
| Accept after expiry / cancel / assigned | Conflict / not found paths |
| No candidates / max retries / search timeout | `NO_PILOT_FOUND` |
| Stale / offline / busy pilots | Excluded in PostGIS query |
| Redis flush | Persisted attempt count + recovery sweeper |

---

## Tests

- Existing: `dispatch-she`, `dispatch-search-timeout`, `rank-candidates`, `she-eligibility`, `silver-dispatch`, `geospatial`, lifecycle
- Added/extended: offer claim race, concurrent accept, recovery helpers (see test run results in signoff)

---

## Remaining blockers

- Real-device Android GPS / background QA (cannot certify from CI alone)
- Production secrets: Google Maps, MSG91, Redis, DB
- Optional: HTTP adapter for Pilot dispatch-mode preference (still local mock for mode UX)
- Optional: server-pushed continuous in-trip ETA
- Integration test against real Postgres for dual-accept (preferred beyond mocked unit tests)
