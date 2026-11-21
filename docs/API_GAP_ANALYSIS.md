# FLYT — API Gap Analysis

Date: 2026-11-05  
Scope: FLYT (Customer) · FLYT-Pilot · FLYT-ADMIN · FLYT-Backend

---

## Status matrix

| Module | Backend | Customer | Pilot | Admin |
|--------|---------|----------|-------|-------|
| Authentication | Implemented | Partial (live when `DEMO_MODE=false`) | Partial (live when API+!demo) | Implemented (login live) |
| Booking / fare | Implemented | **Disconnected** — pricing live, rides always mock | — | Partial (list still demo) |
| Ride lifecycle | Implemented | **Disconnected** (`rideService` = mock only) | Partial (HTTP when live) | Partial (demo lists) |
| GPS tracking | Implemented | Partial (client GPS; no socket tracking) | Partial (HTTP location; socket TBD) | Partial (live location panels) |
| HeatMap | Implemented | — (must not write) | Partial (`/pilot/dispatch/demand-heatmap`) | Partial (HTTP wired) |
| Surge pricing | Implemented | Partial (via live pricing quotes) | Info-only via heatmap | Partial (HTTP + demo fallback) |
| Payments | Implemented | **Disconnected** (mock payment service) | **Mock** trip payment | Partial (demo lists; dashboard KPIs live) |
| SOS | Implemented | Partial (HTTP when !demo) | Partial (HTTP when live) | Implemented (HTTP when live) |
| Safety Assistance | Implemented | Partial (HTTP when !demo) | — | Implemented (HTTP when live) |
| Notifications | Models + SOS paths | Mock / local FCM stub | Partial / mock | Demo outbound queue |
| Earnings / payouts | Compat routes exist | — | **Disconnected** (UI mock) | Demo payout KPI mix |
| Profile / KYC | Partial (me + docs models) | Mock profile | Mock/onboarding demo | Demo KYC tables |
| Dispatch mode (She) | Matching uses mode | Preference local | **Always mock** `dispatchService` | — |

Cell meanings: **Implemented** wired end-to-end · **Partial** backend or FE exists but incomplete · **Disconnected** FE still mock despite backend · **—** N/A

---

## A. ALREADY IMPLEMENTED — DO NOT REBUILD

1. Auth OTP + JWT refresh + admin password login  
2. Server-side fare quote + surge evaluation (`/pricing/*`, `/rides/quote`, rate-card)  
3. Ride create from quote, dispatch offers, accept/reject, trip OTP start/complete  
4. Pilot availability online/offline + GPS → PostGIS / heatmap supply  
5. Heatmap H3 aggregation, Redis cache, admin config/analytics/health  
6. Razorpay create-order / verify / webhook (needs real keys in prod)  
7. Full SOS + responder + admin compensation APIs  
8. Safety Assistance (HELP) customer + admin operator APIs  
9. Admin dashboard KPI endpoint  
10. Swagger UI at `/docs` (expanded OpenAPI for SOS / Safety Assistance)

---

## B. PARTIALLY IMPLEMENTED — COMPLETE EXISTING

### Backend
| Gap | Action |
|-----|--------|
| OpenAPI missing `/pricing/*`, `/admin/pricing/surge*`, pilot compat, service-categories | Document in `openapi.yaml` |
| Admin list payloads vs Admin UI types | Align DTO mappers (customers/pilots/rides/payments) |
| Dashboard KPI fields incomplete vs Admin `DashboardKpis` | Extend `/admin/dashboard` or map FE |
| Notifications / DeviceToken routes thin or unused | Expose register-device + list if FE needs |
| Socket clients incomplete | Keep REST authoritative; add FE subscriptions |

### Customer (FLYT)
| Gap | Action |
|-----|--------|
| `rideService` **always** `MockRideService` despite `httpRideService` | Adapter: quote → `POST /rides` → poll/socket |
| `paymentService` always mock | Wire Razorpay order/verify after ride |
| Profile / emergency contacts hybrid | Prefer `/customers/me*` when live |
| No Socket.IO for ride / SOS | Add client; REST poll fallback |
| Help/SOS already switch on `DEMO_MODE=false` | Keep; verify env on devices |

### Pilot (FLYT-Pilot)
| Gap | Action |
|-----|--------|
| Default `demoMode` true without `.env` | Ship `.env.development` like Customer |
| `dispatchService` always mock | Backend mode preference API or map to pilot profile |
| Earnings/payment services mock | Call `/pilot/earnings`, `/pilot/payouts` |
| Heatmap uses compat POST; also `GET /heatmap/initial` | Prefer initial + socket updates |
| Realtime often polling / simulator | Socket channel when live |

### Admin (FLYT-ADMIN)
| Gap | Action |
|-----|--------|
| `listCustomers` / `listPilots` / rides / payments **always demo** | Call `/admin/*` when `hasBackend && !demoMode` |
| Dashboard merges live KPIs into `demoKpis` | Replace demo fields; empty charts if no series API |
| Global search uses demo arrays | Live search or remove claim of live search |
| SOS / Safety / Heatmap / Surge already HTTP | Keep; harden errors |

---

## C. MISSING — IMPLEMENT NEW (only if no equivalent)

| Need | Recommendation |
|------|----------------|
| Customer ride Socket.IO tracking | Use existing `ride:*` rooms — no new REST |
| Pilot FCM device registration | Thin `POST /devices` if absent — check DeviceToken model |
| Admin KYC approve/reject | Extend `/admin/pilots` actions — models exist |
| Admin refund action | Only if product requires; Refund model exists |
| Chat / tips / schedule / promotions | Backend models partial — **defer** unless product-critical |
| Duplicate heatmap write from Customer | **Do not add** — demand from bookings only |

---

## Broken / risky workflows

| Workflow | Break point |
|----------|-------------|
| 1 Customer booking | Customer never hits `POST /rides` — simulated trip |
| 2 Pilot availability | Works when Pilot live; Customer demand never real → weak heatmap |
| 3 Heatmap | Backend OK; Customer mock rides starve demand |
| 4 Surge | Backend OK; Customer may show live quotes but booking ignores quoteId |
| 5–6 SOS | Works when apps `DEMO_MODE=false` |
| 7 Safety Assistance | Same; Admin live |

---

## Env / demo gates (critical)

| App | Live gate |
|-----|-----------|
| Customer | `EXPO_PUBLIC_DEMO_MODE=false` + API URL (`.env.development` already set) |
| Pilot | `apiBaseUrl` set **and** `EXPO_PUBLIC_DEMO_MODE=false` — often missing `.env` → **defaults demo** |
| Admin | `NEXT_PUBLIC_DEMO_MODE=false` + API URL (`.env.local` set) |

---

## Priority order for implementation

1. Authentication / clients / Pilot `.env.development`  
2. Customer booking: wire `rideService` → quote + `POST /rides`  
3. Pilot availability/GPS/lifecycle (verify live path) + earnings HTTP  
4. Admin customers/pilots/rides/payments lists → `/admin/*`  
5. Heatmap socket + demand from real bookings  
6. Surge OpenAPI + Admin already mostly OK  
7. SOS / Safety Assist regression pass  
8. Payments Razorpay UI on Customer  
9. Notifications / FCM  

---

## Deep-audit addenda (subagent passes)

Cross-checks from [Backend inventory](5a5d23bb-ffb6-44aa-8607-bc58224ebc40), [Customer audit](53c56204-c0a6-492f-a432-77a383d834c7), [Pilot audit](35c05380-acbb-4887-ac5a-9625b8f1468f), [Admin audit](e4aa0e73-c1e0-447c-b68f-58b13c2f4e7b):

| Finding | Action |
|---------|--------|
| ~150 backend routes; OpenAPI missed pricing/surge + pilot-compat | Pricing/surge paths added to OpenAPI; compat still largely undocumented |
| KYC / DeviceToken / notification inbox — schema only | Still **MISSING** REST |
| Customer `httpRideService` unused | **Fixed** via `LiveRideService` when `DEMO_MODE=false` |
| Admin CRM lists always demo | **Fixed** — live `/admin/customers|pilots|rides|payments` when gated |
| Pilot selfie URL doubled `/api/v1/v1/...` | **Fixed** → `/pilot/identity-selfie` |
| Admin surge preview double-`JSON.stringify` | **Fixed** |
| No Socket.IO client in any frontend | Still pending (polling only) |
| Customer/Pilot access-token refresh unused | Still pending |
| Admin `getDataMode()` vs `demoMode` disagree | Cosmetic; services use `!demoMode` gate |
| Live-ops / ride detail still legacy SOS demo | Still pending |
| Pilot profile / onboarding / trip payment always mock | Still pending |
| Modes service (`modes.service.ts`) has no routes | Still pending |

## Explicit non-goals (this pass)

- Rebuilding UI / redesign  
- Duplicate SOS or heatmap endpoints  
- Fake “success” APIs  
- Disabling auth  
- Destructive prod migrations  
