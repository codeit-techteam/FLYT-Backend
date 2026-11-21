# Rate Engine

Server-side fare calculation for Choose a ride (Uber/Rapido-style rate card).

## Endpoints

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/api/v1/rides/rate-card` | One route + mode → bookable quotes for every priced category |
| `POST` | `/api/v1/rides/quote` | Single-category quote (idempotent) |
| `POST` | `/api/v1/rides` | Create ride from a `quoteId` |

## Rate card behaviour

1. Resolve experience mode (SHE / SILVER / STANDARD). Browse path soft-falls back to STANDARD when the customer is ineligible so the sheet never blanks.
2. Compute route distance/duration once (maps provider).
3. Load active `PricingConfiguration` rows per service category.
4. Apply **demand-based surge** via `surgePricingService` (She Mode forces 1.0 — zero-surge guarantee), Silver discount when eligible, minimum fare. See `docs/SURGE_PRICING.md`. HeatMap colour never sets the multiplier.
5. Persist a `FareQuote` + `FareBreakdown` per option (configurable TTL, default 5 minutes). Clients book with that `quoteId`. Accepted quotes are never silently re-priced.

## Seeded service categories

| Code | App vehicle |
|------|-------------|
| `AUTO_STANDARD` | Auto |
| `BIKE_STANDARD` | Bike |
| `CAB_MINI` | Mini |
| `CAB_SEDAN` | Sedan |
| `CAB_SUV` | SUV |
| `CAB_STANDARD` | Mini (legacy alias) |

Tariffs live in `pricing_configurations` (seeded via `prisma/seed.ts`). Admin can change rates without an app release.
