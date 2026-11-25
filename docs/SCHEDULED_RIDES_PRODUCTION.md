# Scheduled Rides — Production Deployment

## Architecture (summary)

```
Customer books SCHEDULED
  → fare quote (Google Routes + departureTime)
  → Ride status SCHEDULED
  → BullMQ delayed job: scheduled-dispatch:{rideId}
  → BullMQ delayed jobs: schedule-reminder:{rideId}:{offset}:{pickupIso}
  → push: scheduled_created (Expo/FCM)

At dispatchLeadMinutes before pickup
  → worker: startScheduledDispatch → SEARCHING → matching
  → pilot:ride:offer + push scheduled_offer
  → acceptOffer (conflict check + atomic assign; BUSY only near pickup)

Reminders / cancel / reschedule always revalidate DB status before acting.
```

## Prerequisites

1. PostgreSQL with applied Prisma migrations (`npx prisma migrate deploy`)
2. Redis / Valkey reachable by API **and** workers (persistence recommended)
3. Google Maps **server** API key with Routes API enabled
4. Push: `PUSH_PROVIDER=expo` (Expo tokens) and/or `firebase` (native FCM + Expo composite)
5. API process **and** worker process (`npm run start` + `npm run start:worker`)

## Environment

See `.env.example` for `SCHEDULE_*`, Maps, and push keys.

Admin can override operational knobs at runtime:

`GET/PATCH /api/v1/admin/schedule-settings`

Public (non-secret) booking window for apps:

`GET /api/v1/schedule-policy`

## Push token model

Mobile apps register **Expo push tokens** (`ExponentPushToken[...]`) via `POST /api/v1/devices`.

| Provider mode | Expo tokens | Native FCM tokens |
|---|---|---|
| `development` | logged | logged |
| `expo` | Expo Push API | logged/dev |
| `firebase` | Expo Push API | Firebase HTTP v1 |

Do not put Firebase private keys or Google **server** Maps keys in mobile apps.

## Startup sequence

```bash
npx prisma migrate deploy
npx prisma db seed   # optional — seeds scheduled_ride_settings
npm run start
npm run start:worker
```

Workers rehydrate missing delayed dispatch jobs on boot and every 30s.

## Health

- `GET /health` — database, Redis, queue connectivity + job counts (degraded if queues unreachable)
- `GET /ready` — fails if DB/Redis down; includes queue flags
- `GET /live` — process liveness

## FCM / Expo setup

1. Customer: grant notification permission → `registerDeviceToken` (onboarding).
2. Pilot: `registerForPush()` after session; install `npx expo install expo-notifications` in a **dev client / production** build.
3. Backend: set `PUSH_PROVIDER=expo` for Expo-only, or `firebase` when native tokens exist.
4. Android channels: `scheduled-rides`, `ride-updates`.

## Google Maps setup

1. Enable Routes API (+ Places New / Geocoding as already required).
2. Restrict key by server IP / VPC.
3. Billing must be enabled — failed Routes calls return `MAPS_UNAVAILABLE` (no fake ETA).

## Migrations

```bash
npx prisma migrate deploy
```

Never run `prisma migrate reset` in production.

## Rollback

1. Admin disable scheduled rides or set `SCHEDULE_ENABLED=false`.
2. Existing `SCHEDULED` rides may still dispatch via workers — cancel via Admin if needed.
3. Revert mobile releases independently; backend remains source of truth.

## Credentials still required for live E2E

- `GOOGLE_MAPS_SERVER_API_KEY` with Routes
- `PUSH_PROVIDER=expo` or Firebase service account
- Redis persistence
- EAS `projectId` for Expo push token generation on devices
