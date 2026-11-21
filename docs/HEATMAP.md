# FLYT Live Demand Heatmap

Production live demand heatmap for the Pilot app using **H3 hexagonal indexing**, real booking demand, eligible Pilot supply, Redis aggregation, PostgreSQL snapshots, and Socket.IO broadcasts.

Heatmap intensity is **not** surge pricing. Customer fares never change because a cell is red.

## Architecture

```
Customer ride events          Pilot GPS + availability
        │                              │
        ▼                              ▼
 heatmap-demand.service      heatmap-supply.service
        │                              │
        └──────────┬───────────────────┘
                   ▼
         Redis cell sets + EMA state
                   │
                   ▼
      heatmap-aggregation.service
                   │
         ┌─────────┴─────────┐
         ▼                   ▼
   PostgreSQL snapshots   Socket.IO (changed cells)
         │                   │
         ▼                   ▼
   Admin analytics      Pilot map polygons
```

## H3

- Library: `h3-js` v4
- Default production resolution: **8** (~0.74 km²)
- Supported: 8 and 9 (configurable via `heatmap_configurations` / env)
- H3 for hexagonal aggregation; PostGIS for Pilot nearby / zone geography

## Redis keys

| Key | Purpose |
|-----|---------|
| `heatmap:demand:{res}:{categoryId}:{h3}` | SET of active ride IDs |
| `heatmap:supply:{res}:{categoryId}:{h3}` | SET of eligible Pilot IDs |
| `heatmap:cell:{res}:{categoryId}:{h3}` | Cached metrics JSON |
| `heatmap:smoothed:{res}:{categoryId}:{h3}` | EMA pressure + intensity |
| `heatmap:pilot:{pilotId}:cell` | Current Pilot cell pointer |
| `heatmap:ride:{rideId}:cell` | Current ride demand cell pointer |
| `heatmap:city:{cityId}:dirty` | Dirty cells awaiting recalc |
| `heatmap:city:{cityId}:updated_at` | Last update ISO timestamp |
| `heatmap:metrics` | Counters (gps_events, demand_events, …) |

## Demand rules

Active unfulfilled demand statuses: `REQUESTED`, `SEARCHING`, `OFFERED`.

Removed from active demand: `ACCEPTED`, `CANCELLED`, `EXPIRED`, `NO_PILOT_FOUND`, `COMPLETED`.

Idempotent via unique `(ride_id, event_type)` on `heatmap_demand_events`.

Window default: **5 minutes** (`HEATMAP_DEMAND_WINDOW_SECONDS`).

## Supply rules

Eligible when Pilot is `ACTIVE`, availability `ONLINE`, GPS fresher than threshold (default 60s), has primary active vehicle category, and no conflicting ride (`ACCEPTED`/`ARRIVED`/`IN_PROGRESS`).

## Formula

```
DemandPressure = ActiveDemand / max(1, AvailablePilots)
```

Zero supply + demand > 0 → unmet demand, capped pressure, configurable intensity (default RED).  
Both zero → GREY (insufficient data).  
EMA + hysteresis prevent flicker.

## REST

### Pilot

| Method | Path |
|--------|------|
| GET | `/api/v1/heatmap/initial?categoryId=&neLat=&…` |
| GET | `/api/v1/heatmap/cells` |
| GET | `/api/v1/heatmap/cells/:h3CellId` |
| GET | `/api/v1/heatmap/zones` |
| GET | `/api/v1/heatmap/configuration` |
| POST | `/api/v1/pilot/dispatch/demand-heatmap` (compat) |
| POST | `/api/v1/pilot/dispatch/service-area` (compat) |

### Admin

| Method | Path |
|--------|------|
| GET/POST | `/api/v1/admin/heatmap/configuration` |
| PATCH | `/api/v1/admin/heatmap/configuration/:id` |
| GET | `/api/v1/admin/heatmap/analytics` |
| GET | `/api/v1/admin/heatmap/zones` |
| GET | `/api/v1/admin/heatmap/health` |
| POST | `/api/v1/admin/heatmap/recover` |

## Socket.IO

Pilot: `heatmap:subscribe` / `heatmap:unsubscribe` → rooms `heatmap:city:{cityId}` or `…:category:{categoryId}`  
Events: `heatmap:initial` (via REST), `heatmap:update`, `heatmap:stale`, `heatmap:zone:update`  

Admin: `admin:heatmap:subscribe` → `admin:heatmap:update`, `admin:heatmap:configuration:update`

Update payloads send **changed cell metrics only** (no full geometry every tick).

## Workers (BullMQ `heatmap-jobs`)

- `aggregate-dirty` every 15s
- `persist-snapshots` every 60s
- `flush-broadcast` every 5s

## Classification

| Capability | Status |
|------------|--------|
| H3 indexing + unit tests | Implemented and tested |
| Demand/supply aggregation | Implemented and tested (unit) |
| Redis live cache | Implemented |
| PostgreSQL snapshots + config | Implemented (migrate + seed) |
| REST + Socket rooms | Implemented |
| Pilot map overlay (existing + live API) | Implemented |
| Admin Live HeatMap pages | Implemented |
| Surge auto-link | **Intentionally separate** — surge reads demand/supply metrics via `surgePricingService`; HeatMap colour never sets fares (see `docs/SURGE_PRICING.md`) |
| Multi-city (Hyderabad + Kolkata) | Implemented — GPS/bounds resolve `cityId`; workers snapshot every enabled city |

## Deploy

1. `npx prisma migrate deploy`
2. Seed or create `heatmap_configurations` for each city (`hyderabad`, `kolkata`). Worker boot also ensures these rows.
3. Ensure Redis + workers running (`npm run start:worker`)
4. Set `HEATMAP_*` env vars
5. Pilot app uses `/pilot/dispatch/demand-heatmap` when API configured
