# Frontend → Backend API Mapping

## Customer — FLYT

| Screen / feature | Service export | Backend when live | Current |
|------------------|----------------|-------------------|---------|
| Phone OTP | `authService` → `httpAuthService` | `POST /auth/send-otp`, `/verify-otp` | Live if `DEMO_MODE=false` |
| Profile | `profileService` | Should use `GET/PATCH /customers/me` | Mostly mock |
| Emergency contacts | store + safety/http | `/customers/me/emergency-contacts`, `/sos/emergency-contacts` | Hybrid |
| Fare options | `pricingService` → `httpPricingService` | `/rides/rate-card` or `/pricing/*` | Live if !demo |
| Request ride | `rideService` | `POST /rides` with `quoteId` | **Always mock** |
| Tracking | `rideService.subscribe` | Socket `ride:*` + `GET /rides/{id}` | Mock simulator |
| Cancel | `rideService.cancelRide` | `POST /rides/{id}/cancel` | Mock |
| Pay | `paymentService` | `/payments/create-order`, `/verify` | **Always mock** |
| SOS | `safetyService` → http | `/sos/trigger`, location, cancel | Live if !demo |
| HELP | `safetyAssistService` → http | `/safety-assistance/*` | Live if !demo |
| Notifications | `notificationService` | DeviceToken (missing thin API use) | Local/mock |

Key files: `services/*`, `store/useRideStore.ts`, `config/api.ts`, `.env.development`

---

## Pilot — FLYT-Pilot

| Feature | Service | Backend | Current |
|---------|---------|---------|---------|
| OTP login | `authService` | `/auth/*` | Live if API + !demo |
| Go online/offline | `availabilityService` | `/pilot/dispatch/online\|offline` or `/pilots/availability/*` | Dual |
| GPS | availability/location | `/pilots/location` / dispatch location | Dual |
| Offers | availability + realtime | `/pilot/offers`, dispatch pending | Dual; simulator when demo |
| Accept/reject | rides/availability | `/pilot/offers/{id}/*` | Dual |
| Arrive / OTP / complete | `ridesService` | `/pilot/trips/*` or `/rides/*` | Dual |
| Heatmap | `demandService` | `POST /pilot/dispatch/demand-heatmap` | HTTP if API configured |
| SOS responder | `safetyService` | `/pilot/sos-responder/*` | Dual |
| Pilot SOS | `safetyService` | `/sos/trigger` | Dual |
| Earnings | `payment` service | `/pilot/earnings`, `/pilot/payouts` | **Mock** |
| Dispatch She/Standard | `dispatchService` | No dedicated API | **Always mock** |

Key files: `src/services/**`, `src/constants/config.ts`, `src/config/api.ts`

---

## Admin — FLYT-ADMIN

| Feature | Service | Backend | Current |
|---------|---------|---------|---------|
| Login | api-client + auth | `POST /auth/admin/login` | Live if !demo |
| Dashboard KPIs | `data.getDashboard` | `GET /admin/dashboard` | Live KPIs + demo filler |
| Customers list/detail | `data.listCustomers` | `GET /admin/customers` | **Always demo** |
| Pilots list/detail | `data.listPilots` | `GET /admin/pilots` | **Always demo** |
| Rides | `data` ride helpers | `GET /admin/rides` | **Mostly demo** |
| Payments | `data` | `GET /admin/payments` | **Demo** |
| Heatmap | `services/heatmap.ts` | `/admin/heatmap/*`, `/heatmap/initial` | Live if token |
| Surge | `services/surge-pricing.ts` | `/admin/pricing/surge*` | Live if token |
| SOS | `services/sos.ts` | `/admin/sos/*` | Live if token |
| Safety Assist | `services/safety-assistance.ts` | `/admin/safety-assistance/*` | Live if token |
| Operators | same | `/admin/safety-operators` | Live if token |
| Notifications composer | `data` outbound | — | In-memory demo |

Key files: `src/services/data.ts`, `src/lib/api-client.ts`, `src/config/env.ts`, `.env.local`

---

## Shared contracts

| Concern | Convention |
|---------|------------|
| Base URL | `…/api/v1` |
| Auth header | `Authorization: Bearer <access>` |
| Success | `{ success: true, data }` |
| Error | `{ success: false, error: { code, message } }` |
| Idempotency | `Idempotency-Key` on SOS / payments / booking where supported |
| Currency | INR minor/major — prefer numbers in INR as returned by backend |
| Time | ISO-8601 UTC |
