# FLYT Google Maps Platform configuration

## Required Google Cloud APIs

Enable in project **Flyt**:

| API | Used by |
|-----|---------|
| Maps SDK for Android | FLYT + FLYT-Pilot native maps |
| Maps SDK for iOS | FLYT + FLYT-Pilot native maps |
| Maps JavaScript API | FLYT-ADMIN live ops / heatmap / SOS |
| Places API (New) | Backend autocomplete + place details |
| Geocoding API | Backend reverse/forward geocode |
| Routes API | Backend route, ETA, matching |
| Route Matrix (Routes API) | Pilot matching / ETA matrix |

Do **not** rely on the legacy Directions API (shown as private). FLYT uses Routes API `computeRoutes` / `computeRouteMatrix`.

## Separate API keys (required for production)

Never use one unrestricted key for all surfaces.

| Env var | App | Restriction |
|---------|-----|-------------|
| `FLYT_ANDROID_MAPS_API_KEY` | Customer + Pilot Android SDK | Android apps (package + SHA-1) → Maps SDK for Android |
| `FLYT_IOS_MAPS_API_KEY` | Customer + Pilot iOS SDK | iOS apps (bundle ID) → Maps SDK for iOS |
| `FLYT_ADMIN_MAPS_API_KEY` / `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | Admin browser | HTTP referrers → Maps JavaScript API |
| `GOOGLE_MAPS_SERVER_API_KEY` / `GOOGLE_MAPS_API_KEY` | FLYT-Backend | IP (prod) → Routes, Places (New), Geocoding |

Mobile SDK keys are extractable from installed apps — always apply app + API restrictions.

**Never** put the server key in:

- React Native / Expo public env (`EXPO_PUBLIC_*`)
- Next.js `NEXT_PUBLIC_*`
- Git, Swagger responses, or application logs

## Local development files

| Project | Local file (gitignored) |
|---------|-------------------------|
| FLYT | `.env.local` |
| FLYT-Pilot | `.env` |
| FLYT-ADMIN | `.env.local` |
| FLYT-Backend | `.env` |

Set `MAPS_PROVIDER=google` on the backend once a server key is present.

## Backend REST (authenticated)

All under `/api/v1/maps`:

- `POST /maps/routes/compute`
- `POST /maps/routes/matrix`
- `GET /maps/places/autocomplete?q=`
- `GET /maps/places/:placeId`
- `GET /maps/geocode?address=`
- `GET /maps/reverse-geocode?lat=&lng=`
- `GET /maps/ride/:rideId/route`
- `POST /maps/eta/estimate`

Rate-limited. Server key never leaves the backend.

## Caching policy

- Route results: ~120s Redis cache (rounded coordinates)
- Geocode / reverse geocode / place details: ~24h
- Autocomplete: not cached (session tokens + debounce on clients)
- Do not cache Google content beyond Maps Platform terms

## Navigation SDK (Pilot)

Native Navigation SDK is **not** wired into Expo Go. Current production path:

1. In-app Google Maps polyline + traffic-aware ETA via backend Routes API
2. Turn-by-turn via `openExternalNavigation` (Apple Maps / Google Maps URL)

A dedicated Navigation SDK integration requires a custom Dev Client / EAS build, native modules, and Navigation SDK licensing — tracked as a follow-up.

## Quotas & billing

1. Enable billing on the Flyt GCP project
2. Set budget alerts (recommended: 50% / 90% / 100%)
3. Cap daily quotas for Routes + Places during early rollout
4. Monitor Cloud Console → Google Maps Platform → Metrics

## Package / bundle IDs

Confirm against `app.json` / EAS before restricting keys:

- Customer Android / iOS: see `FLYT/app.json`
- Pilot Android: `com.flyt.pilot` (see Pilot `app.config.ts`)
- Admin referrers: `http://localhost:3000/*`, staging/production admin hostnames
