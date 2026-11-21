# She Mode — Live Safety Assistance

HELP connects an eligible female She Mode customer to a FLYT safety operator during an active ride. SOS remains a separate emergency escalation path.

## Status

| Layer | Status |
|-------|--------|
| Prisma models + migration | Implemented |
| Customer / admin APIs | Implemented |
| Operator assignment + queue | Implemented |
| Socket rooms / events | Implemented |
| Ride-end / cancel auto-close | Implemented |
| SOS escalation from assistance | Implemented |
| Voice provider interface | Implemented |
| Production voice bridge | **Pending client credentials** (`VOICE_PROVIDER=development` mock) |
| Customer HELP UI | Implemented (FLYT app) |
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
```

## APIs

Customer (JWT customer):

- `POST /api/v1/safety-assistance/request` `{ rideId }`
- `GET /api/v1/safety-assistance/active`
- `GET /api/v1/safety-assistance/:sessionId`
- `POST /api/v1/safety-assistance/:sessionId/cancel|end|retry-call`
- `POST /api/v1/safety-assistance/call/webhook` (provider)

Admin:

- `GET /api/v1/admin/safety-assistance/stats`
- `GET /api/v1/admin/safety-assistance`
- `GET /api/v1/admin/safety-assistance/:sessionId`
- `POST .../assign|reassign|escalate|notes|end|retry-call`
- `GET .../:sessionId/pilot-location`
- `GET|POST /api/v1/admin/safety-operators`
- `PATCH /api/v1/admin/safety-operators/:operatorId`

## Socket events

Customer: `safety:session`, `safety:call`, `safety:operator`, `safety:request`  
Admin: `admin:safety:request`, `admin:safety:session`, `admin:safety:call`, `admin:safety:pilot`, `admin:safety:ride`  
Rooms: `customer:{id}`, `safety-session:{id}`, `safety-operator:{id}`, `admin:safety-operations`

## Production blockers (client)

1. Approve Exotel (or equivalent India voice) account + virtual number  
2. Provide Exotel credentials and webhook secret  
3. Staff safety operators and set availability hours  
4. Privacy / call disclosure policy for customers  
5. Google Maps key on Admin for richer map tiles (coordinates work without it)  
6. Run migration: `npx prisma migrate deploy`
