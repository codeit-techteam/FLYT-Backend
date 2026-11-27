# FLYT SOS Emergency Response System

Centralized emergency response shared by Customer app, Pilot app, and Admin console.

**Help / Safety Assistance (She Mode operator voice) remains a separate product path.** SOS is for emergencies.

## Architecture

```
Customer/Pilot SOS trigger
        │
        ▼
┌───────────────────┐
│  SosService       │  transactional incident + audit event
│  (POST /sos/trigger)
└─────────┬─────────┘
          │ parallel (BullMQ, non-blocking)
          ├──────────► notify-contacts (MSG91 SMS)
          ├──────────► notify-admin (socket + FCM)
          └──────────► search-responders (PostGIS + ranking)
                              │
                              ▼
                     opted-in nearby Pilots
                     accept / reject / timeout
                              │
                    first valid accept wins (atomic)
                              │
                              ▼
                     Admin verifies → compensation → cooldown
```

## API surface

| Area | Prefix |
|------|--------|
| User SOS | `/api/v1/sos` |
| Safety incident reports | `/api/v1/sos/reports` |
| Legacy customer SOS | `/api/v1/safety/sos` → delegates |
| Pilot responder | `/api/v1/pilot/sos-responder` |
| Admin | `/api/v1/admin/sos` |
| Admin report intake | `/api/v1/admin/sos/reports` |

## Socket rooms

- `sos:incident:{incidentId}` — authorized subject, assigned responder, admin
- `sos:customer:{userId}` / `sos:pilot:{pilotId}` / `sos:responder:{pilotId}`
- `sos:admin` (+ existing `admin` / `admin:safety-operations`)

## Matching

Hard eligibility first (active, opted-in, fresh GPS, not on conflicting ride/SOS, not in paid cooldown), then score:

`0.45·ETA + 0.25·Distance + 0.15·Availability + 0.15·Quality`

Radii stages (configurable): 2 km → 5 km → 10 km. Offer batch size default 3; timeout ~18s.

## Compensation

Never paid on Accept. Requires verified arrival + assistance completion + Admin approval. Cooldown (default 60 min) starts after approval of compensated response.

## Admin responder ops

| Endpoint | Purpose |
|----------|---------|
| `GET /admin/sos/responders` | Roster (legacy flat array, or `?paged=true` with filters) |
| `GET /admin/sos/responders/metrics` | Opted-in / available / responding / busy / offline / stale / ineligible |
| `GET /admin/sos/responders/:pilotId` | Detail + participation history |
| `GET /admin/sos/responders/:pilotId/history` | Offer/assignment reliability metrics |
| `PATCH /admin/sos/responders/:pilotId/participation` | Admin enable/disable (reason + audit) |
| `GET /admin/sos/incidents/:id/eligible-responders` | Nearby assignable responders |
| `POST /admin/sos/incidents/:id/assign-responder` | Atomic assign with eligibility guards |
| `POST /admin/sos/incidents/:id/reassign-responder` | Reassign with concurrency guard |
| `POST /admin/sos/incidents/:id/cancel-responder` | Cancel active assignment |

Ops status is backend-authoritative: `AVAILABLE | RESPONDING | BUSY | OFFLINE | LOCATION_STALE | INELIGIBLE | OPTED_OUT | PAUSED`.

## Classification

| Capability | Status |
|------------|--------|
| Incident create + audit timeline | Implemented |
| Customer + Pilot independent SOS | Implemented |
| Emergency contact CRUD + OTP verify | Implemented |
| Contact SMS on SOS | Implemented (MSG91 when configured; otherwise development provider) |
| Immediate Admin socket alert | Implemented |
| Responder matching / dispatch | Implemented |
| Admin responder roster + eligibility | Implemented |
| Admin disable/enable with audit | Implemented |
| Compensation + cooldown | Implemented |
| Live location + Socket rooms | Implemented |
| Background GPS on devices | Pending physical device verification |
| Automatic police/ambulance dispatch | Not claimed — Admin escalation + 112 only |
