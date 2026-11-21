# FLYT Combined API Catalog

Single reference for **Customer (FLYT)**, **Pilot (FLYT-Pilot)**, and **Admin (FLYT-ADMIN)** against `FLYT-Backend`.

- **Base URL:** `{API_ORIGIN}/api/v1` (local: `http://localhost:5050/api/v1`)
- **Swagger UI:** http://localhost:5050/docs
- **OpenAPI:** http://localhost:5050/openapi.yaml
- **Auth:** `Authorization: Bearer <accessToken>` unless noted
- **Envelope:** `{ success: true, data }` / `{ success: false, error: { code, message } }`
- **Total registered operations:** 146

Generated from Express route files on 2026-11-05.

---

## App × domain matrix

| Domain | Customer | Pilot | Admin |
|--------|:--------:|:-----:|:-----:|
| Auth OTP / refresh | ✅ | ✅ | ✅ (password login) |
| Profile `/me` | ✅ | ✅ | — |
| Fare / surge quote | ✅ | surge current | ✅ surge admin |
| Book ride | ✅ | — | list/detail |
| Dispatch / offers | — | ✅ | — |
| Trip lifecycle | cancel | arrive/OTP/complete | — |
| Payments | ✅ | earnings/payouts | list |
| Heatmap | — | ✅ | ✅ |
| SOS | ✅ | ✅ + responder | ✅ |
| Safety assistance (HELP) | ✅ | — | ✅ |

---

## 1. Platform (no /api/v1 prefix)

| Method | Full path | Apps |
|--------|-----------|------|
| `GET` | `/health` | Platform |
| `GET` | `/live` | Platform |
| `GET` | `/ready` | Platform |

_3 endpoints_

---

## 2. Shared auth

| Method | Full path | Apps |
|--------|-----------|------|
| `POST` | `/api/v1/auth/admin/login` | Admin |
| `POST` | `/api/v1/auth/logout` | Customer, Pilot, Admin |
| `POST` | `/api/v1/auth/refresh` | Customer, Pilot, Admin |
| `POST` | `/api/v1/auth/send-otp` | Customer, Pilot |
| `POST` | `/api/v1/auth/verify-otp` | Customer, Pilot |

_5 endpoints_

---

## 3. Customer app

| Method | Full path | Apps |
|--------|-----------|------|
| `GET` | `/api/v1/customers/me` | Customer |
| `PATCH` | `/api/v1/customers/me` | Customer |
| `GET` | `/api/v1/customers/me/emergency-contacts` | Customer |
| `POST` | `/api/v1/customers/me/emergency-contacts` | Customer |
| `GET` | `/api/v1/payments/:paymentId` | Customer |
| `POST` | `/api/v1/payments/create-order` | Customer |
| `POST` | `/api/v1/payments/verify` | Customer |
| `POST` | `/api/v1/payments/webhooks/razorpay` | Customer |
| `GET` | `/api/v1/pricing/estimate` | Customer |
| `POST` | `/api/v1/pricing/quotes` | Customer |
| `GET` | `/api/v1/pricing/quotes/:quoteId` | Customer |
| `POST` | `/api/v1/pricing/quotes/:quoteId/accept` | Customer |
| `POST` | `/api/v1/pricing/quotes/:quoteId/cancel` | Customer |
| `GET` | `/api/v1/pricing/surge/current` | Customer, Pilot, Admin |
| `POST` | `/api/v1/rides` | Customer |
| `GET` | `/api/v1/rides/:rideId` | Customer, Pilot, Admin |
| `POST` | `/api/v1/rides/:rideId/cancel` | Customer |
| `POST` | `/api/v1/rides/quote` | Customer |
| `POST` | `/api/v1/rides/rate-card` | Customer |
| `GET` | `/api/v1/safety-assistance/:sessionId` | Customer |
| `POST` | `/api/v1/safety-assistance/:sessionId/cancel` | Customer |
| `POST` | `/api/v1/safety-assistance/:sessionId/end` | Customer |
| `POST` | `/api/v1/safety-assistance/:sessionId/retry-call` | Customer |
| `GET` | `/api/v1/safety-assistance/active` | Customer |
| `POST` | `/api/v1/safety-assistance/call/webhook` | Customer |
| `POST` | `/api/v1/safety-assistance/request` | Customer |
| `POST` | `/api/v1/safety/sos` | Customer |
| `POST` | `/api/v1/safety/trip-share` | Customer |
| `GET` | `/api/v1/service-categories` | Customer, Pilot, Admin |
| `GET` | `/api/v1/sos` | Customer, Pilot |
| `GET` | `/api/v1/sos/:incidentId` | Customer, Pilot |
| `POST` | `/api/v1/sos/:incidentId/cancel` | Customer, Pilot |
| `POST` | `/api/v1/sos/:incidentId/false-alarm` | Customer, Pilot |
| `GET` | `/api/v1/sos/:incidentId/location` | Customer, Pilot |
| `POST` | `/api/v1/sos/:incidentId/location` | Customer, Pilot |
| `GET` | `/api/v1/sos/active` | Customer, Pilot |
| `GET` | `/api/v1/sos/emergency-contacts` | Customer, Pilot |
| `POST` | `/api/v1/sos/emergency-contacts` | Customer, Pilot |
| `DELETE` | `/api/v1/sos/emergency-contacts/:contactId` | Customer, Pilot |
| `PATCH` | `/api/v1/sos/emergency-contacts/:contactId` | Customer, Pilot |
| `POST` | `/api/v1/sos/emergency-contacts/:contactId/verify` | Customer, Pilot |
| `POST` | `/api/v1/sos/trigger` | Customer, Pilot |

_42 endpoints_

---

## 4. Pilot app

| Method | Full path | Apps |
|--------|-----------|------|
| `GET` | `/api/v1/heatmap/cells` | Pilot, Admin |
| `GET` | `/api/v1/heatmap/cells/:h3CellId` | Pilot, Admin |
| `GET` | `/api/v1/heatmap/configuration` | Pilot, Admin |
| `GET` | `/api/v1/heatmap/initial` | Pilot, Admin |
| `GET` | `/api/v1/heatmap/zones` | Pilot, Admin |
| `GET` | `/api/v1/pilot/dispatch/availability` | Pilot |
| `GET` | `/api/v1/pilot/dispatch/current-ride` | Pilot |
| `POST` | `/api/v1/pilot/dispatch/demand-heatmap` | Pilot |
| `POST` | `/api/v1/pilot/dispatch/location` | Pilot |
| `POST` | `/api/v1/pilot/dispatch/offers/accept` | Pilot |
| `POST` | `/api/v1/pilot/dispatch/offers/decline` | Pilot |
| `GET` | `/api/v1/pilot/dispatch/offers/pending` | Pilot |
| `POST` | `/api/v1/pilot/dispatch/offline` | Pilot |
| `POST` | `/api/v1/pilot/dispatch/online` | Pilot |
| `POST` | `/api/v1/pilot/dispatch/service-area` | Pilot |
| `GET` | `/api/v1/pilot/earnings` | Pilot |
| `GET` | `/api/v1/pilot/offers` | Pilot |
| `POST` | `/api/v1/pilot/offers/:offerId/accept` | Pilot |
| `POST` | `/api/v1/pilot/offers/:offerId/reject` | Pilot |
| `GET` | `/api/v1/pilot/payouts` | Pilot |
| `POST` | `/api/v1/pilot/sos-responder/:incidentId/arrived` | Pilot |
| `POST` | `/api/v1/pilot/sos-responder/:incidentId/complete` | Pilot |
| `POST` | `/api/v1/pilot/sos-responder/:incidentId/en-route` | Pilot |
| `GET` | `/api/v1/pilot/sos-responder/offers` | Pilot |
| `POST` | `/api/v1/pilot/sos-responder/offers/:offerId/accept` | Pilot |
| `POST` | `/api/v1/pilot/sos-responder/offers/:offerId/reject` | Pilot |
| `POST` | `/api/v1/pilot/sos-responder/opt-in` | Pilot |
| `POST` | `/api/v1/pilot/sos-responder/opt-out` | Pilot |
| `GET` | `/api/v1/pilot/sos-responder/status` | Pilot |
| `GET` | `/api/v1/pilot/trips` | Pilot |
| `POST` | `/api/v1/pilot/trips/:rideId/arrive` | Pilot |
| `POST` | `/api/v1/pilot/trips/:rideId/cancel` | Pilot |
| `POST` | `/api/v1/pilot/trips/:rideId/complete` | Pilot |
| `POST` | `/api/v1/pilot/trips/:rideId/verify-otp` | Pilot |
| `POST` | `/api/v1/pilots/availability/offline` | Pilot |
| `POST` | `/api/v1/pilots/availability/online` | Pilot |
| `POST` | `/api/v1/pilots/location` | Pilot |
| `GET` | `/api/v1/pilots/me` | Pilot |
| `PATCH` | `/api/v1/pilots/me` | Pilot |
| `GET` | `/api/v1/pricing/surge/current` | Customer, Pilot, Admin |
| `GET` | `/api/v1/rides/:rideId` | Customer, Pilot, Admin |
| `POST` | `/api/v1/rides/:rideId/arrived` | Pilot |
| `POST` | `/api/v1/rides/:rideId/complete` | Pilot |
| `POST` | `/api/v1/rides/:rideId/start` | Pilot |
| `POST` | `/api/v1/rides/:rideId/verify-otp` | Pilot |
| `GET` | `/api/v1/service-categories` | Customer, Pilot, Admin |
| `GET` | `/api/v1/sos` | Customer, Pilot |
| `GET` | `/api/v1/sos/:incidentId` | Customer, Pilot |
| `POST` | `/api/v1/sos/:incidentId/cancel` | Customer, Pilot |
| `POST` | `/api/v1/sos/:incidentId/false-alarm` | Customer, Pilot |
| `GET` | `/api/v1/sos/:incidentId/location` | Customer, Pilot |
| `POST` | `/api/v1/sos/:incidentId/location` | Customer, Pilot |
| `GET` | `/api/v1/sos/active` | Customer, Pilot |
| `GET` | `/api/v1/sos/emergency-contacts` | Customer, Pilot |
| `POST` | `/api/v1/sos/emergency-contacts` | Customer, Pilot |
| `DELETE` | `/api/v1/sos/emergency-contacts/:contactId` | Customer, Pilot |
| `PATCH` | `/api/v1/sos/emergency-contacts/:contactId` | Customer, Pilot |
| `POST` | `/api/v1/sos/emergency-contacts/:contactId/verify` | Customer, Pilot |
| `POST` | `/api/v1/sos/trigger` | Customer, Pilot |

_59 endpoints_

---

## 5. Admin console

| Method | Full path | Apps |
|--------|-----------|------|
| `GET` | `/api/v1/admin/customers` | Admin |
| `GET` | `/api/v1/admin/dashboard` | Admin |
| `GET` | `/api/v1/admin/heatmap/analytics` | Admin |
| `GET` | `/api/v1/admin/heatmap/configuration` | Admin |
| `POST` | `/api/v1/admin/heatmap/configuration` | Admin |
| `PATCH` | `/api/v1/admin/heatmap/configuration/:id` | Admin |
| `GET` | `/api/v1/admin/heatmap/health` | Admin |
| `POST` | `/api/v1/admin/heatmap/recover` | Admin |
| `GET` | `/api/v1/admin/heatmap/zones` | Admin |
| `GET` | `/api/v1/admin/payments` | Admin |
| `GET` | `/api/v1/admin/pilots` | Admin |
| `GET` | `/api/v1/admin/pricing/surge` | Admin |
| `POST` | `/api/v1/admin/pricing/surge` | Admin |
| `PATCH` | `/api/v1/admin/pricing/surge/:policyId` | Admin |
| `POST` | `/api/v1/admin/pricing/surge/:policyId/disable` | Admin |
| `POST` | `/api/v1/admin/pricing/surge/:policyId/enable` | Admin |
| `POST` | `/api/v1/admin/pricing/surge/:policyId/preview` | Admin |
| `POST` | `/api/v1/admin/pricing/surge/:policyId/publish` | Admin |
| `GET` | `/api/v1/admin/pricing/surge/analytics` | Admin |
| `POST` | `/api/v1/admin/pricing/surge/emergency-disable` | Admin |
| `POST` | `/api/v1/admin/pricing/surge/emergency-enable` | Admin |
| `GET` | `/api/v1/admin/pricing/surge/history` | Admin |
| `GET` | `/api/v1/admin/rides` | Admin |
| `GET` | `/api/v1/admin/rides/:rideId` | Admin |
| `GET` | `/api/v1/admin/safety-assistance` | Admin |
| `GET` | `/api/v1/admin/safety-assistance/:sessionId` | Admin |
| `POST` | `/api/v1/admin/safety-assistance/:sessionId/assign` | Admin |
| `POST` | `/api/v1/admin/safety-assistance/:sessionId/end` | Admin |
| `POST` | `/api/v1/admin/safety-assistance/:sessionId/escalate` | Admin |
| `POST` | `/api/v1/admin/safety-assistance/:sessionId/notes` | Admin |
| `GET` | `/api/v1/admin/safety-assistance/:sessionId/pilot-location` | Admin |
| `POST` | `/api/v1/admin/safety-assistance/:sessionId/reassign` | Admin |
| `POST` | `/api/v1/admin/safety-assistance/:sessionId/retry-call` | Admin |
| `GET` | `/api/v1/admin/safety-assistance/stats` | Admin |
| `GET` | `/api/v1/admin/safety-operators` | Admin |
| `POST` | `/api/v1/admin/safety-operators` | Admin |
| `PATCH` | `/api/v1/admin/safety-operators/:operatorId` | Admin |
| `GET` | `/api/v1/admin/sos/compensation` | Admin |
| `POST` | `/api/v1/admin/sos/compensation/:compensationId/approve` | Admin |
| `POST` | `/api/v1/admin/sos/compensation/:compensationId/reject` | Admin |
| `GET` | `/api/v1/admin/sos/dashboard` | Admin |
| `GET` | `/api/v1/admin/sos/incidents` | Admin |
| `GET` | `/api/v1/admin/sos/incidents/:incidentId` | Admin |
| `POST` | `/api/v1/admin/sos/incidents/:incidentId/acknowledge` | Admin |
| `POST` | `/api/v1/admin/sos/incidents/:incidentId/assign-responder` | Admin |
| `POST` | `/api/v1/admin/sos/incidents/:incidentId/escalate` | Admin |
| `POST` | `/api/v1/admin/sos/incidents/:incidentId/expand-search` | Admin |
| `POST` | `/api/v1/admin/sos/incidents/:incidentId/notes` | Admin |
| `POST` | `/api/v1/admin/sos/incidents/:incidentId/reassign-responder` | Admin |
| `POST` | `/api/v1/admin/sos/incidents/:incidentId/resolve` | Admin |
| `POST` | `/api/v1/admin/sos/incidents/:incidentId/verify-assistance` | Admin |
| `GET` | `/api/v1/admin/sos/responders` | Admin |
| `POST` | `/api/v1/auth/admin/login` | Admin |

_53 endpoints_

---

## 6. Public / unauthenticated extras

| Method | Full path | Apps |
|--------|-----------|------|
| `GET` | `/api/v1/public/sos/:token` | Public |
| `POST` | `/api/v1/safety-assistance/call/webhook` | Customer |
| `GET` | `/api/v1/service-categories` | Customer, Pilot, Admin |

_3 endpoints_

---

## Canonical booking flow (cross-app)

```
Customer: POST /rides/rate-card  →  quoteIds
Customer: POST /rides  { quoteId, paymentMethod }
Backend dispatch → Pilot: GET /pilot/dispatch/offers/pending  (or socket)
Pilot: POST /pilot/dispatch/offers/accept  OR  /pilot/offers/{id}/accept
Customer: GET /rides/{id}  (+ socket ride:* )
Pilot: POST /pilot/trips/{id}/arrive → verify-otp → complete
Customer: POST /payments/create-order → verify
Admin: GET /admin/rides , /admin/payments
```

## Prefer these path families

| Concern | Prefer | Alias / legacy |
|---------|--------|----------------|
| Pilot online/GPS/offers | `/pilot/dispatch/*` (Pilot app) | `/pilots/availability/*`, `/pilot/offers/*` |
| Trip steps | `/pilot/trips/*` (Pilot app) | `/rides/{id}/arrived|verify-otp|start|complete` |
| SOS | `/sos/*` | `POST /safety/sos` (legacy customer) |
| Quotes | `POST /rides/rate-card` or `/pricing/quotes` | both valid |

## See also

- `docs/API_INVENTORY.md` — implementation status
- `docs/FRONTEND_API_MAPPING.md` — screen → endpoint
- `docs/SOCKET_EVENT_CONTRACT.md` — realtime
- Swagger: http://localhost:5050/docs
