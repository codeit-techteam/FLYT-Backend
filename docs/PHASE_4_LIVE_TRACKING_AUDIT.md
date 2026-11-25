# Phase 4 — Live Trip & GPS Tracking Audit

**Date:** 2026-11-24  
**Scope:** FLYT-Backend, FLYT-Pilot, FLYT (customer)  
**Status:** Hardening in progress — not production-signed-off

---

## GPS architecture

| Layer | Path | Behavior |
|-------|------|----------|
| Pilot capture | Pilot `ExpoLocationService`, `location/session.ts`, `uploadPolicy.ts` | Idle ~12s / trip ~4s / stationary heartbeat 45s |
| Background | Pilot `location/background.ts` + `app.json` FGS permissions | TaskManager → `updatePilotLocation` when background permission granted |
| Validation | Backend `location-validation.ts` | Null-island, bounds, age, accuracy, teleport (~55 m/s), duplicates, out-of-order |
| Persist | `locations.service.ts` | Redis cache + PostGIS upsert + periodic history |
| Fanout | `pilots.service.updateLocation` | Socket to assigned customer + `ride:` room |
| Customer REST | `GET /rides/:id/pilot-location` | LIVE / STALE / GPS_UNAVAILABLE / NOT_ASSIGNED |
| Customer UI | `liveRideService` + `tracking.tsx` + marker smoothing | Socket + 8s poll; interpolate for display only |

---

## What exists

- Authenticated pilot-only location updates
- Ride-state gated tracking broadcast
- OTP: server hash, expiry, attempts, stripped from prod DTOs
- Trip transitions: arrive → verify OTP → start → complete with backend validation
- Cancel policies + offer cleanup + pilot ONLINE restore
- Socket JWT auth, room join authorization, Redis adapter
- Customer recovery: `GET /rides/active` on launch/foreground
- Pilot recovery: persisted active ride + `getCurrentRide` reconcile on reconnect
- Routes API via server `MAPS_PROVIDER=google` (ETA estimate + ride route)

---

## Gaps identified (pre-hardening)

1. Single stale threshold (`LOCATION_STALE_SECONDS`); no explicit fresh/degraded tiers in config
2. Location validation constants partly hardcoded (max age, jump speed) vs env
3. History cleanup job never scheduled
4. No continuous server-side ETA push during ACCEPTED/IN_PROGRESS (clients poll)
5. Route deviation detection not first-class (client/route refresh heuristics only)
6. Socket contract docs mention `ride:subscribe`; code uses `join:ride`
7. Customer recovery does not auto-navigate (banner only) — product choice
8. Chat / call / payment services remain mock on customer even when demo is off (out of Phase 4 core tracking)
9. Real-device background GPS / battery saver / swipe-away **not verified in this pass**

---

## Changes in this hardening pass

- Configurable `LOCATION_FRESH_SECONDS` / `LOCATION_DEGRADED_SECONDS` / matching stale policy
- Env-driven GPS validation limits where practical
- Schedule `cleanup-locations` repeatable job
- Production boot guard requiring Google Maps when `NODE_ENV=production`
- Document Android QA checklist (manual)
- Strengthen monitoring log fields on tracking gaps where touched

---

## Testing

- Unit: `location-validation.test.ts`, ride OTP, lifecycle
- Device QA: see `FLYT_PHASE_3_4_PRODUCTION_SIGNOFF.md` — **pending physical devices**

---

## Remaining blockers

- Physical Android 11/13/14+ background GPS certification
- Google Routes quotas / production key restrictions
- Optional route-deviation worker with debounce
- Align `docs/SOCKET_EVENT_CONTRACT.md` with `join:ride`
