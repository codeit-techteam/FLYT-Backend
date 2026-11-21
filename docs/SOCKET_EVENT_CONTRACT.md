# Socket.IO Event Contract

Transport: same origin as API (default `http://localhost:5050`).  
Auth: JWT in handshake (`auth.token` / `Authorization`). Rooms assigned from token claims.

## Client → Server

| Event | Who | Payload | Effect |
|-------|-----|---------|--------|
| `customer:connect` | Customer | — | Join `customer:{id}` |
| `pilot:online` | Pilot | optional ack | Join pilot + SOS rooms |
| `pilot:offline` | Pilot | optional ack | Leave online signalling |
| `ride:subscribe` | Auth | `{ rideId }` | Join `ride:{rideId}` (authorized) |
| `safety-session:subscribe` | Auth | `{ sessionId }` | Join `safety-session:{id}` |
| `sos:subscribe` | Auth | `{ incidentId }` | Join `sos:incident:{id}` |
| `heatmap:subscribe` | Pilot/Admin | `{ cityId?, categoryId?, zoneId? }` | Join heatmap rooms |
| `heatmap:unsubscribe` | Pilot/Admin | same | Leave |
| `admin:heatmap:subscribe` | Admin | `{ cityId? }` | `admin:heatmap` + city |
| `admin:pricing:surge:subscribe` | Admin | `{ cityId?, categoryId? }` | Surge rooms |

## Server → Client (representative)

Emitted via gateway helpers to rooms: ride status, pilot location, SOS incident updates, safety assistance updates, heatmap cell batches, surge snapshots, admin alerts.

**Rule:** Socket delivers deltas; after reconnect clients must `GET` authoritative REST state (ride, SOS incident, heatmap `/initial`, etc.).

## Frontend status

| App | Socket client |
|-----|---------------|
| Customer | Live ride room + `customer:pilot:location` / `ride:pilot_location` |
| Pilot | Uploads GPS with `POST /pilot/dispatch/location`; sockets for offers |

### `ride:pilot_location` / `customer:pilot:location`

Emitted only to `customer:{customerId}` and `ride:{rideId}` after the assigned Pilot uploads a validated fix. Payload: `rideId`, `pilotId`, `latitude`, `longitude`, `heading`, `speedMps`, `accuracyM`, `timestamp`, `status` (`MOVING` | `STATIONARY` | `WEAK`).

REST recovery: `GET /rides/:rideId/pilot-location` (ride owner). Pre-booking supply markers: `GET /maps/nearby-pilots` (position, heading, vehicle category, gender only).
| Admin | Limited / none for most pages; SOS pages poll HTTP |

See `src/config/socket.ts` for authoritative join/emit logic.
