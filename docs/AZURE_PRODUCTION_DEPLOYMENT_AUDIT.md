# FLYT Backend — Azure Production Deployment Audit

**Date:** 2026-12-01  
**Repository:** FLYT-Backend  
**Target:** Azure App Service (`flyt-api`, `flyt-worker`) in `rg-flyt-production`  
**Verdict:** **READY FOR STAGING TESTS** (repository + CI configuration). Not production-ready until credential rotation, App Settings, networking checks, migrate, and manual deploys succeed.

---

## Current architecture

| Layer | Implementation |
|---|---|
| Runtime | Node.js (engines `>=20`; production target **Node 22 LTS**) |
| Package manager | npm (`package-lock.json`) |
| Language | TypeScript → CommonJS via `tsc -p tsconfig.build.json` → `dist/` |
| API entry | `src/server.ts` → `dist/server.js` (`npm start` / `npm run start:api`) |
| Express app | `src/app.ts` (`createApp`) |
| Socket.IO | `src/config/socket.ts` with **Redis adapter** (`@socket.io/redis-adapter`) |
| Worker entry | `src/workers/index.ts` → `dist/workers/index.js` (`npm run start:worker`) |
| Worker health | `src/workers/health-server.ts` — HTTP only, no Express/Socket.IO |
| Queues | BullMQ over Redis: `ride-jobs`, `payment-jobs`, `notification-jobs`, `sos-jobs`, `heatmap-jobs`, `surge-pricing-jobs` |
| ORM | Prisma 6 + PostgreSQL extensions (PostGIS, uuid-ossp, pgcrypto) |
| Logging | Pino (JSON in production; pretty in development) |
| Validation | Zod (`src/config/env.ts`) with production guards |

### Verified npm scripts

| Purpose | Command |
|---|---|
| Dev API | `npm run dev` / `npm run dev:api` |
| Dev worker | `npm run dev:worker` |
| Build | `npm run build` |
| Prod API | `npm run start` / `npm run start:api` → `node dist/server.js` |
| Prod worker | `npm run start:worker` → `node dist/workers/index.js` |
| Typecheck | `npm run typecheck` |
| Tests | `npm test` / `npm run test:ci` |
| Prisma generate | `npm run prisma:generate` |
| Prisma migrate (prod) | `npm run prisma:migrate:deploy` |
| Prisma migrate status | `npm run prisma:migrate:status` |
| API smoke | `npm run smoke:api` |
| Worker smoke | `npm run smoke:worker` |

---

## Existing Azure resources (intended use)

| Resource | Type | Role |
|---|---|---|
| `flyt-api` | App Service | REST API + Socket.IO |
| `flyt-worker` | App Service | BullMQ workers + health HTTP |
| `flyt-prod-plan` | App Service Plan | Hosts both web apps |
| `flyt-prod-postgres` | PostgreSQL Flexible Server | Primary DB (+ PostGIS) |
| Private DNS `*.postgres.database.azure.com` | Private DNS | Private DB hostname resolution |
| `flyt-prod-redis` | Azure Managed Redis | BullMQ + Socket.IO adapter/emitter + cache |
| `flyt-redis-private-endpoint` (+ NIC) | Private Endpoint | Private Redis access |
| `privatelink.redis.azure.net` | Private DNS | Redis private link |
| `flytproductionacr` | Container Registry | Optional container deploys |
| `flytproductionstorage` | Storage Account | Blobs / diagnostics |
| `oidc-msi-*` | Managed Identity | GitHub Actions OIDC federation |
| Application Insights (`flyt-worker`) | Monitoring | Worker telemetry (wire connection string) |

---

## Root cause of the GitHub Actions failure (2026-12-01)

Azure Portal workflows `main_flyt-api.yml` and `main_flyt-worker.yml` failed in the **build** job because they ran:

```bash
npm install
npm run build --if-present
npm run test --if-present
```

`npm test` runs the full Vitest suite. Integration/API imports call `loadEnv()`, which requires `DATABASE_URL`, `REDIS_URL`, `JWT_ACCESS_SECRET`, and `JWT_REFRESH_SECRET`. Those workflows set none of them, so validation threw:

```
Invalid environment configuration:
DATABASE_URL: Required
REDIS_URL: Required
JWT_ACCESS_SECRET: Required
JWT_REFRESH_SECRET: Required
```

Runs: `46608230489`, `46608230342`. Deploy never started.

Additional defects in those portal files:

- Node `26.x` (API) instead of Node 22
- `npm install` instead of `npm ci`
- No Prisma generate
- Artifact path `.` (whole tree)
- Wrong OIDC secret naming / missing `environment: production`
- No startup command (worker would have inherited API `npm start`)

Those portal workflows are **retired** (manual dispatch only, exit 1). Use `ci.yml`, `deploy-api.yml`, `deploy-worker.yml`, and `database-migrate.yml`.

---

## Implementation completed in repository

- CI-safe env placeholders at job level in `ci.yml` (no Azure production secrets)
- Unit-test-only CI path (`tests/unit`); integration/PostGIS stay out of CI
- Production env guards: OTP/Maps providers, CORS, HTTPS public URLs, Redis TLS + port + password, Postgres TLS
- API binds `0.0.0.0`, respects `PORT`, graceful SIGTERM/SIGINT shutdown
- Health aliases: `/health`, `/live`, `/ready`, `/health/live`, `/health/ready`
- Worker health HTTP server without Express/Socket.IO
- Redis/BullMQ TLS + `REDIS_PASSWORD` support for ioredis and BullMQ
- Cross-process realtime emits for worker-critical paths
- Docker entrypoint no longer migrates by default
- Manual-only deploy workflows + protected migrate workflow
- Smoke scripts, artifact packaging, migration safety + extension checks
- Docs: deploy, env vars, migrations, backup/recovery, this audit

---

## Critical production risks (still manual)

1. **Credential rotation** — previously pasted Postgres, Redis, and JWT values must be rotated before production use.
2. **Private networking** — App Services must reach Postgres/Redis via VNet / private DNS. Connectivity was **not** verified from this environment.
3. **OIDC / GitHub Environment** — secrets and required reviewers must be configured in GitHub UI.
4. **App Settings** — both apps need full production settings (see `AZURE_ENVIRONMENT_VARIABLES.md`).
5. **PostGIS allow-list** — enable extensions before first migrate.
6. **First migrate** — manual workflow only, after backup/PITR marker.
7. **Always On + WebSockets** — portal settings; worker stalls without Always On.

---

## Deployment order (do not skip)

1. Rotate Postgres password, Redis key, JWT secrets  
2. Push repository changes; confirm **CI** green  
3. Configure GitHub `production` environment + OIDC secrets  
4. Configure App Settings on `flyt-api` and `flyt-worker`  
5. Confirm VNet / private DNS connectivity  
6. Enable PostGIS (+ uuid-ossp, pgcrypto)  
7. Confirm backup / PITR  
8. **Production Database Migrate** (manual)  
9. **Deploy API** (manual) → smoke `/health/ready`  
10. **Deploy Worker** (manual) → smoke `/health` from VNet if private  
11. Manual device validation  

---

## Verification (local, 2026-12-01)

| Command | Result |
|---|---|
| `npm run prisma:generate` | Pass |
| `npm run typecheck` | Pass |
| `npm run test:ci -- tests/unit` | **45 files / 262 tests passed** |
| Azure production connectivity | Not tested from this agent |
| Production migrate / deploy | **Not executed** (by design) |

---

## Production deployment completed (2026-12-02)

Deployed commit: `996f75e` (`main`). CI, Deploy API, and Deploy Worker all green.

What had to change beyond the original plan, in the order it blocked us:

1. **OIDC** — GitHub `production` environment secrets `AZURE_CLIENT_ID` /
   `AZURE_TENANT_ID` / `AZURE_SUBSCRIPTION_ID` were missing, and the
   `oidc-msi-8d40` federated credential used a stale subject. GitHub presents
   `repo:codeit-techteam@255826548/FLYT-Backend@1444250105:environment:production`;
   the credential now matches it. The identity has Contributor on
   `rg-flyt-production` plus Website Contributor on both apps.
2. **Postgres extensions** — `azure.extensions` only allowed `POSTGIS`;
   init migration failed on `pgcrypto`. Now `POSTGIS,UUID-OSSP,PGCRYPTO`,
   and all 22 migrations are applied (`Database schema is up to date!`).
   PostGIS 3.6 verified via `PostGIS_Version()`.
3. **Networking (Postgres)** — removing Postgres VNet integration left it
   public while both apps are VNet-integrated. A NAT Gateway
   (`flyt-appservice-nat`, `20.192.11.126`) on `flyt-appservice-integration`
   plus `WEBSITE_VNET_ROUTE_ALL=1` gives both apps one firewall-allowed
   egress IP. The broad `allowazureservices` rule was removed again;
   remaining rules are the NAT IP, App Service outbound IPs, and the admin
   laptop IP. `flyt-prod-postgres` stays public-endpoint + firewall, not
   private — revisit if private access is ever re-created.
4. **Redis auth (code bug)** — Node's WHATWG `URL` percent-encodes a
   trailing `=` in `REDIS_URL` passwords (`%3D`), so ioredis/BullMQ sent the
   encoded key and Azure replied `WRONGPASS`. Fixed in `165a217`:
   `decodeUrlCredential` for URL credentials, `REDIS_PASSWORD` verbatim,
   and ioredis AUTH errors are no longer logged (they leaked the key).
   Production now uses host-only `REDIS_URL` + separate `REDIS_PASSWORD`.
   The old clustered database's key appeared in pre-fix logs; that database
   no longer exists, so the key is dead.
5. **Redis cluster mode (infra)** — the Managed Redis database was
   `OSSCluster`; BullMQ got `MOVED`/`CROSSSLOT` (multi-key Lua). The
   `default` database was recreated as **`NoCluster`**, port 10000,
   `NoEviction`, with fresh keys. Queue/cache contents were disposable
   pre-launch data. Do not switch it back to a clustered policy without
   migrating BullMQ/cache/pub-sub to cluster clients first.
6. **Worker reachability** — `flyt-worker` had no VNet integration and
   `publicNetworkAccess=Disabled` blocked OneDeploy (403). It now shares
   the API's VNet integration; `deploy-worker.yml` temporarily enables
   public access for SCM deploy and restores `Disabled` in an `always()`
   step. `deploy-api.yml` polls `/live` before smoke (cold-start
   node_modules extraction otherwise flakes it).
7. **Queue health flag** — `scheduledDispatchRecovery` read a repeatable
   job by custom `jobId` and always reported false; now checks the
   repeatable registry (`996f75e`).

Live checks at completion:

| Check | Result |
|---|---|
| `GET /live`, `/health/live`, `/ready`, `/health/ready` | 200 |
| `GET /health` | `ok`, database ✓, Redis ✓, ride/notification queues ✓, `scheduledDispatchRecovery: true` |
| `scripts/smoke-api.mjs` against production | All 6 checks pass |
| Worker log | `FLYT background workers started`, 6 queues, version `996f75e` |
| API / Worker `DEPLOYMENT_VERSION` | `996f75e14305894d5e8bccf71532f6129e6888f7` |

Remaining manual items: device validation, credential rotation for
anything pasted outside Azure during setup, removing the laptop firewall
rule when local migrate access is no longer needed, and the GitHub
`production` environment protection rules (required reviewers).
