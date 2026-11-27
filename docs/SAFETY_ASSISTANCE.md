# She Mode — Live Safety Assistance

HELP connects an eligible female She Mode customer to a FLYT safety operator during an active ride. SOS remains a separate emergency escalation path. Operators can escalate an assistance session into SOS when the situation becomes an emergency.

## Status

| Layer | Status |
|-------|--------|
| Prisma models + migration | Implemented |
| Customer / admin APIs | Implemented |
| Operator assignment + queue | Implemented |
| Priority + SLA monitoring | Implemented |
| Session timeline API | Implemented |
| Assignment timeout sweep | Implemented |
| Socket rooms / events | Implemented |
| Admin realtime subscription | Implemented (FLYT-ADMIN) |
| Ride-end / cancel auto-close | Implemented |
| SOS escalation from assistance | Implemented |
| Voice provider interface | Implemented |
| Production voice bridge | **Pending client credentials** (`VOICE_PROVIDER=development` mock) |
| Customer HELP UI + sockets | Implemented (FLYT app) |
| Admin Safety Operations | Implemented (FLYT-ADMIN) |

## Environment

```bash
VOICE_PROVIDER=development   # or exotel
VOICE_DEV_AUTO_CONNECT=false # true only for local CONNECTED UI testing with mock
EXOTEL_SID=
EXOTEL_API_KEY=
EXOTEL_API_TOKEN=
EXOTEL_SUBDOMAIN=api.exotel.com
EXOTEL_CALLER_ID=
EXOTEL_WEBHOOK_SECRET=
SAFETY_OPERATOR_ASSIGNMENT_TIMEOUT_SECONDS=60
SAFETY_ASSISTANCE_QUEUE_WHEN_BUSY=true
SAFETY_ASSISTANCE_SLA_WARN_SECONDS=30
SAFETY_ASSISTANCE_SLA_ALERT_SECONDS=60
SAFETY_ASSISTANCE_SLA_SUPERVISOR_SECONDS=120
```

## Priority policy

| Source | Default priority |
|--------|------------------|
| She Mode HELP request | `HIGH` |
| Escalation to SOS | `CRITICAL` |
| Operator priority change | Allowed; CRITICAL downgrade is audit-logged |

Priority is assigned and enforced by the backend — never exclusively by the frontend.

## APIs

Customer (JWT customer):

- `POST /api/v1/safety-assistance/request` `{ rideId }`
- `GET /api/v1/safety-assistance/active`
- `GET /api/v1/safety-assistance/:sessionId`
- `POST /api/v1/safety-assistance/:sessionId/cancel|end|retry-call`
- `POST /api/v1/safety-assistance/call/webhook` (provider)

Admin:

- `GET /api/v1/admin/safety-assistance/stats` — live queue KPIs
- `GET /api/v1/admin/safety-assistance/provider-health`
- `GET /api/v1/admin/safety-assistance?activeOnly|historyOnly|status|priority|q|operatorId|limit|offset`
- `GET /api/v1/admin/safety-assistance/history` — paginated closed/escalated history (`status`, `priority`, `operatorId`, `customerId`, `rideId`, `city`, `closedReason`, `escalated`, `reassigned`, `includeEscalated`, `q`, `dateField=requested|closed`, `from`, `to`, `limit`, `offset`, `sortBy`, `sortDir`)
- `GET /api/v1/admin/safety-assistance/history/stats` — history KPIs with prior-period comparison (IST day bounds)
- `GET /api/v1/admin/safety-assistance/history/export` — CSV export (max 5000 rows, audit-logged)
- `GET /api/v1/admin/safety-assistance/:sessionId`
- `GET /api/v1/admin/safety-assistance/:sessionId/timeline`
- `GET /api/v1/admin/safety-assistance/:sessionId/investigation` — timeline, notes, assignment history, calls, linked SOS
- `GET /api/v1/admin/safety-assistance/:sessionId/map-context`
- `GET /api/v1/admin/safety-assistance/:sessionId/pilot-location`
- `POST .../assign|reassign|escalate|notes|end|retry-call|priority` (`notes` accepts optional `noteType`: INVESTIGATION|FOLLOW_UP|OPERATIONAL|RESOLUTION|GENERAL; notes are append-only events)
- `GET|POST /api/v1/admin/safety-operators` (list supports filters: `status`, `isAvailable`, `city`, `shift`, `department`, `hasActiveSession`, `q`, `limit`, `offset`, `paged`)
- `GET /api/v1/admin/safety-operators/stats` — workforce KPI dashboard
- `GET /api/v1/admin/safety-operators/:operatorId` — profile + performance + audit
- `GET /api/v1/admin/safety-operators/:operatorId/performance?range=today|7d|30d|custom`
- `GET /api/v1/admin/safety-operators/:operatorId/audit`
- `PATCH /api/v1/admin/safety-operators/:operatorId` — profile / availability / status
- `POST /api/v1/admin/safety-operators/:operatorId/status` — enforced status lifecycle
- `POST /api/v1/admin/safety-operators/:operatorId/suspend|reactivate`
- `POST /api/v1/admin/safety-operators/:operatorId/shift`

`POST .../end` requires `resolutionNotes`.

Operator assignment eligibility requires: `AVAILABLE`, `isAvailable`, `canHandleAssistance`, within shift window, under `maxConcurrentSessions`, not suspended. Queue drain is priority-aware.

## Socket events

Customer: `safety:session`, `safety:call`, `safety:operator`, `safety:request`  
Admin: `admin:safety:request`, `admin:safety:session`, `admin:safety:call`, `admin:safety:pilot`, `admin:safety:ride`, `admin:safety:operator`  
Rooms: `customer:{id}`, `safety-session:{id}`, `safety-operator:{id}`, `admin`, `admin:safety-operations`

Join: `join:safety-session` `{ sessionId }`

Admin Live Assistance UI subscribes to `admin:safety:*` and falls back to polling when the socket is down.

## Production blockers (client)

1. Approve Exotel (or equivalent India voice) account + virtual number  
2. Provide Exotel credentials and webhook secret  
3. Staff safety operators and set availability hours  
4. Privacy / call disclosure policy for customers  
5. Google Maps key on Admin for richer map tiles (coordinates work without it)  
6. Run migration: `npx prisma migrate deploy`  
7. Optional: customer live GPS stream on assistance sessions (currently ride pickup is shown as the known customer point)
