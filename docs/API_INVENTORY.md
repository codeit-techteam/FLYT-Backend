# FLYT Backend — API Inventory

Authoritative inventory of registered Express routes under `/api/v1` (plus health).  
Status is based on route → controller/service → Prisma/Redis execution paths, **not** Swagger alone.

Legend: **IMPLEMENTED** · **PARTIAL** · **STUB** · **UNDOCUMENTED** (live but missing from `openapi.yaml`)

Generated: 2026-11-05

---

## Health (no `/api/v1` prefix)

| Method | Path | Auth | Status |
|--------|------|------|--------|
| GET | `/health` | none | IMPLEMENTED |
| GET | `/ready` | none | IMPLEMENTED |
| GET | `/live` | none | IMPLEMENTED |
| GET | `/docs` | none | IMPLEMENTED (Swagger UI) |
| GET | `/openapi.yaml` | none | IMPLEMENTED |

---

## Auth — `/auth`

| Method | Path | Auth / Role | Status | Notes |
|--------|------|-------------|--------|-------|
| POST | `/auth/send-otp` | public | IMPLEMENTED | Dev OTP returned when `OTP_PROVIDER=development` |
| POST | `/auth/verify-otp` | public | IMPLEMENTED | JWT access + refresh |
| POST | `/auth/refresh` | public | IMPLEMENTED | Refresh rotation |
| POST | `/auth/logout` | public | IMPLEMENTED | Revokes refresh |
| POST | `/auth/admin/login` | public | IMPLEMENTED | Email/password |

## Customers — `/customers`

| Method | Path | Auth / Role | Status |
|--------|------|-------------|--------|
| GET | `/customers/me` | CUSTOMER | IMPLEMENTED |
| PATCH | `/customers/me` | CUSTOMER | IMPLEMENTED |
| GET | `/customers/me/emergency-contacts` | CUSTOMER | IMPLEMENTED |
| POST | `/customers/me/emergency-contacts` | CUSTOMER | IMPLEMENTED |

## Pilots — `/pilots` + `/pilot`

| Method | Path | Auth / Role | Status | Notes |
|--------|------|-------------|--------|-------|
| GET/PATCH | `/pilots/me` | PILOT | IMPLEMENTED | |
| POST | `/pilots/availability/online` | PILOT | IMPLEMENTED | Feeds supply |
| POST | `/pilots/availability/offline` | PILOT | IMPLEMENTED | |
| POST | `/pilots/location` | PILOT | IMPLEMENTED | PostGIS + heatmap supply |
| GET | `/pilot/offers` | PILOT | IMPLEMENTED | |
| POST | `/pilot/offers/{id}/accept` | PILOT | IMPLEMENTED | Atomic accept |
| POST | `/pilot/offers/{id}/reject` | PILOT | IMPLEMENTED | |

### Pilot compat (`pilot-compat.routes.ts`) — UNDOCUMENTED in OpenAPI

| Method | Path | Status |
|--------|------|--------|
| POST | `/pilot/dispatch/online` | IMPLEMENTED |
| POST | `/pilot/dispatch/offline` | IMPLEMENTED |
| GET | `/pilot/dispatch/availability` | IMPLEMENTED |
| POST | `/pilot/dispatch/location` | IMPLEMENTED |
| GET | `/pilot/dispatch/offers/pending` | IMPLEMENTED |
| GET | `/pilot/dispatch/current-ride` | IMPLEMENTED |
| POST | `/pilot/dispatch/offers/{id}/accept` | IMPLEMENTED |
| POST | `/pilot/dispatch/offers/{id}/reject` | IMPLEMENTED |
| POST | `/pilot/trips/{rideId}/arrive` | IMPLEMENTED |
| POST | `/pilot/trips/{rideId}/verify-otp` | IMPLEMENTED |
| POST | `/pilot/trips/{rideId}/complete` | IMPLEMENTED |
| POST | `/pilot/trips/{rideId}/cancel` | IMPLEMENTED |
| GET | `/pilot/trips` | IMPLEMENTED |
| GET | `/pilot/earnings` | IMPLEMENTED |
| GET | `/pilot/payouts` | IMPLEMENTED |
| POST | `/pilot/dispatch/demand-heatmap` | IMPLEMENTED (also in OpenAPI) |
| POST | `/pilot/dispatch/service-area` | IMPLEMENTED |

## Pricing — `/pricing` + `/admin/pricing` — mostly UNDOCUMENTED

| Method | Path | Auth | Status |
|--------|------|------|--------|
| GET | `/pricing/estimate` | CUSTOMER | IMPLEMENTED |
| POST | `/pricing/quotes` | CUSTOMER | IMPLEMENTED |
| GET | `/pricing/quotes/{quoteId}` | CUSTOMER | IMPLEMENTED |
| POST | `/pricing/rate-card` | CUSTOMER | IMPLEMENTED (via bookings also) |
| GET | `/admin/pricing/surge` | ADMIN | IMPLEMENTED |
| POST | `/admin/pricing/surge` | ADMIN | IMPLEMENTED |
| PATCH | `/admin/pricing/surge/{id}` | ADMIN | IMPLEMENTED |
| POST | `/admin/pricing/surge/{id}/enable\|disable\|publish\|preview` | ADMIN | IMPLEMENTED |
| POST | `/admin/pricing/surge/emergency-disable` | ADMIN | IMPLEMENTED |
| GET | `/admin/pricing/surge/history` | ADMIN | IMPLEMENTED |
| GET | `/admin/pricing/surge/analytics` | ADMIN | IMPLEMENTED |

## Rides / Bookings / Trips — `/rides`

| Method | Path | Auth | Status |
|--------|------|------|--------|
| POST | `/rides/quote` | CUSTOMER | IMPLEMENTED |
| POST | `/rides/rate-card` | CUSTOMER | IMPLEMENTED |
| POST | `/rides` | CUSTOMER | IMPLEMENTED (quoteId → booking) |
| GET | `/rides/{rideId}` | auth | IMPLEMENTED |
| POST | `/rides/{rideId}/cancel` | auth | IMPLEMENTED |
| POST | `/rides/{rideId}/arrived` | PILOT | IMPLEMENTED |
| POST | `/rides/{rideId}/verify-otp` | PILOT | IMPLEMENTED |
| POST | `/rides/{rideId}/start` | PILOT | IMPLEMENTED |
| POST | `/rides/{rideId}/complete` | PILOT | IMPLEMENTED |

## Payments — `/payments`

| Method | Path | Auth | Status |
|--------|------|------|--------|
| POST | `/payments/create-order` | CUSTOMER | IMPLEMENTED |
| POST | `/payments/verify` | CUSTOMER | IMPLEMENTED |
| POST | `/payments/webhooks/razorpay` | webhook | IMPLEMENTED |
| GET | `/payments/{paymentId}` | auth | IMPLEMENTED |

## Admin ops — `/admin`

| Method | Path | Auth | Status | Notes |
|--------|------|------|--------|-------|
| GET | `/admin/dashboard` | ADMIN | IMPLEMENTED | KPI subset |
| GET | `/admin/rides` | ADMIN | IMPLEMENTED | List |
| GET | `/admin/rides/{rideId}` | ADMIN | IMPLEMENTED | |
| GET | `/admin/pilots` | ADMIN | IMPLEMENTED | |
| GET | `/admin/customers` | ADMIN | IMPLEMENTED | |
| GET | `/admin/payments` | ADMIN | IMPLEMENTED | |

## Heatmap — `/heatmap` + `/admin/heatmap`

| Method | Path | Auth | Status |
|--------|------|------|--------|
| GET | `/heatmap/initial` | PILOT/ADMIN | IMPLEMENTED |
| GET | `/admin/heatmap/configuration` | ADMIN | IMPLEMENTED |
| POST/PATCH | `/admin/heatmap/configuration` | ADMIN | IMPLEMENTED |
| GET | `/admin/heatmap/health` | ADMIN | IMPLEMENTED |
| GET | `/admin/heatmap/analytics` | ADMIN | IMPLEMENTED |
| GET | `/admin/heatmap/zones` | ADMIN | IMPLEMENTED |

## Safety (legacy) — `/safety`

| Method | Path | Auth | Status |
|--------|------|------|--------|
| POST | `/safety/sos` | CUSTOMER | IMPLEMENTED (delegates to SOS) |
| POST | `/safety/trip-share` | CUSTOMER | IMPLEMENTED |

## SOS — `/sos`, `/pilot/sos-responder`, `/admin/sos`, `/public/sos`

Full surface in `sos.routes.ts` / `sos-public.routes.ts`.  
Status: **IMPLEMENTED** (incident, contacts, location, responder lifecycle, admin ops, compensation).  
OpenAPI coverage: **added 2026-11-05** (verify against code on each change).

## Safety Assistance — `/safety-assistance`, `/admin/safety-assistance`, `/admin/safety-operators`

Status: **IMPLEMENTED** (customer HELP + admin operators + call webhook).  
OpenAPI coverage: **added 2026-11-05**.

## Service categories

| Method | Path | Auth | Status |
|--------|------|------|--------|
| GET | `/service-categories` | auth | IMPLEMENTED · UNDOCUMENTED |

---

## Socket.IO (server)

Rooms (on connect / subscribe): `user:*`, `customer:*`, `pilot:*`, `admin`, `admin:safety-operations`, `sos:admin`, `sos:customer:*`, `sos:pilot:*`, `sos:responder:*`, `sos:incident:*`, `ride:*`, `safety-session:*`, `heatmap:city:*`, `admin:heatmap`, `pricing:surge:city:*`, `admin:pricing:surge`.

Client events: `customer:connect`, `pilot:online`, `pilot:offline`, `ride:subscribe`, `safety-session:subscribe`, `sos:subscribe`, `heatmap:subscribe`, `heatmap:unsubscribe`, `admin:heatmap:subscribe`, `admin:pricing:surge:subscribe`.

## BullMQ workers

- SOS notify / search responders  
- Heatmap aggregation / broadcast  

## External providers (env-gated)

| Concern | Dev | Prod |
|---------|-----|------|
| OTP | `development` fixed/random + `devOtp` | MSG91 |
| Maps | `development` | Google |
| Voice (safety assist) | `development.voice` | Exotel |
| Payments | stub/dev | Razorpay keys |

## Prisma domains present

Auth, Customer/Pilot/KYC docs/bank, Rides/Offers/Events, FareQuote/Breakdown, Surge policies + snapshots, Payments/Refunds/Commission/Payouts, Notifications/DeviceToken, SOS + Responder + Compensation, Safety Assistance, Heatmap config, AuditLog.
