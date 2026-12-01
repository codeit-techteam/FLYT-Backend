# FLYT Backend — Azure Production Deployment Guide

## 1. What failed

GitHub Actions runs `46608230489` (flyt-api) and `46608230342` (flyt-worker) on 2026-12-01 failed in the **build** job of the Azure Portal workflows:

- `.github/workflows/main_flyt-api.yml`
- `.github/workflows/main_flyt-worker.yml`

Both ran `npm install`, `npm run build`, then `npm test` (`vitest run`). Integration tests import the API, which calls `loadEnv()` and Prisma. The workflows set no `DATABASE_URL`, `REDIS_URL`, `JWT_ACCESS_SECRET`, or `JWT_REFRESH_SECRET`, so the build job exited 1. The deploy job, including Azure OIDC login, never started.

Those portal workflows are retired. They no longer run on push. Use the workflows in section 9.

Additional defects in the portal files, fixed before they could fail a later run:

- flyt-api used Node `26.x`. Production target is Node 22. npm 11 on Node 26 also warned that Prisma and argon2 install scripts were not approved.
- `npm install` instead of `npm ci`.
- No Prisma generate step.
- Artifact path `.` uploaded the working tree, including `node_modules` and anything named `.env`.
- OIDC used auto-generated secret names and did not select the GitHub `production` environment, so the federated subject would not have been `repo:codeit-techteam/FLYT-Backend:environment:production`.
- No startup command. `npm start` is `node dist/server.js`, which would boot the API on flyt-worker.
- flyt-api and flyt-worker were given different portal secret names. Deploy now uses one identity via `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, and `AZURE_SUBSCRIPTION_ID`.

## 2. Architecture

```
GitHub main
  ├─ database-migrate.yml  → prisma migrate deploy (manual)
  ├─ deploy-api.yml        → flyt-api
  └─ deploy-worker.yml     → flyt-worker

flyt-api     node dist/server.js          Express + Socket.IO
flyt-worker  node dist/workers/index.js   BullMQ + health HTTP
                 ├── PostgreSQL (PostGIS, uuid-ossp, pgcrypto)
                 └── Redis (BullMQ + Socket.IO)
```

The worker does not start Express or Socket.IO. The API zip does not contain `dist/workers`. The worker zip does not contain `dist/server.js`.

## 3. Node.js

- GitHub Actions: Node 22
- App Service stack: Node 22 LTS
- `package.json` engines: `>=20`

Build native modules on Linux. Do not upload a zip built on macOS.

## 4. App Service configuration

### Shared

- Linux App Service
- HTTPS Only: On
- Always On: On
- `SCM_DO_BUILD_DURING_DEPLOYMENT=false`
- `ENABLE_ORYX_BUILD=false`
- VNet integration when Postgres or Redis is private

### flyt-api

| Setting | Value |
|---|---|
| Startup | `node dist/server.js` |
| Health check path | `/health/ready` |
| Web sockets | On |
| `APP_ROLE` | `api` |
| Slot | Production (the default site, not a separate deployment slot) |

### flyt-worker

| Setting | Value |
|---|---|
| Startup | `node dist/workers/index.js` |
| Health check path | `/health` |
| Web sockets | Not required |
| `APP_ROLE` | `worker` |
| Instances | 1 until competing consumers are reviewed |

Keep the worker on a plan that supports Always On. A sleeping worker stalls delayed dispatch, offer expiry, SOS, heatmap, and surge jobs.

## 5. Health endpoints

Azure should probe:

- API: `GET /health/ready` (200 when Postgres and Redis respond; 503 otherwise)
- Worker: `GET /health` (200 only after workers initialized and Postgres and Redis respond)

Also implemented, and covered by the smoke scripts:

| App | Liveness | Readiness |
|---|---|---|
| API | `/live`, `/health/live` | `/ready`, `/health/ready`, `/health` |
| Worker | `/live`, `/health/live` | `/health`, `/ready`, `/health/ready` |

Responses do not include connection strings. The worker stays unhealthy when startup throws.

## 6. GitHub OIDC (manual)

Create or reuse the GitHub Environment named `production`. Put the existing identity values in these secrets. Do not generate a new client, tenant, or subscription id.

| Secret | Value |
|---|---|
| `AZURE_CLIENT_ID` | Application (client) ID already used for GitHub federation |
| `AZURE_TENANT_ID` | Tenant ID of that app registration |
| `AZURE_SUBSCRIPTION_ID` | Subscription ID |

On the app registration, the federated credential subject must be exactly:

`repo:codeit-techteam/FLYT-Backend:environment:production`

Issuer: `https://token.actions.githubusercontent.com`
Audience: `api://AzureADTokenExchange`

The credential matches only workflows that set `environment: production`. A workflow that omits the environment authenticates as `repo:codeit-techteam/FLYT-Backend:ref:refs/heads/main` and will be rejected.

Grant that identity, on both `flyt-api` and `flyt-worker`:

- Website Contributor, so it can deploy and set the startup command
- Read on `Microsoft.Web/sites`, so the workflow can resolve the resource group

One identity is enough. The portal previously created separate secret names per site. Copy the client, tenant, and subscription of the identity that already has the `environment:production` credential. Do not rotate those IDs as part of this change.

Optional environment protection: required reviewers on `production`.

## 7. Networking checklist (manual)

Do not change VNet, DNS, or firewall rules from the deployment workflow.

Postgres `flyt-prod-postgres`:

- Private access or an explicit firewall rule for the path that runs migrations
- `sslmode=require` in `DATABASE_URL`
- TLS 1.2 or newer
- Extensions allow-list includes `POSTGIS`, `UUID-OSSP`, and `PGCRYPTO` before migrate
- App Service VNet integration can resolve the private DNS zone for `*.postgres.database.azure.com`

Redis `flyt-prod-redis`:

- TLS (`rediss://` or `REDIS_TLS=true`)
- Private endpoint `flyt-redis-private-endpoint` resolved through `privatelink.redis.azure.net`
- Both apps integrated with the VNet that can resolve that zone
- Password in `REDIS_URL` or `REDIS_PASSWORD`

From each App Service (Kudu/SSH or a VNet jump host), confirm without printing secrets:

```bash
# Names only. Do not echo the password.
getent hosts <postgres-host>
getent hosts <redis-host>
node -e "fetch('https://<flyt-api-host>/health/ready').then(r=>console.log(r.status))"
```

GitHub-hosted runners are outside the VNet. If Postgres has no public endpoint, set the environment variable `MIGRATION_RUNNER` to a self-hosted runner label inside the VNet before running `database-migrate.yml`. Do not open Postgres to the internet to make the hosted runner succeed.

Worker smoke from GitHub is optional. Leave `WORKER_BASE_URL` unset when the worker is private, and probe `/health` from inside the VNet.

## 8. PostGIS

The schema and `prisma/migrations/20261103120000_init/migration.sql` require `postgis`, `uuid-ossp`, and `pgcrypto`. Geography columns and spatial SQL are in the init migration and `20261125160000_service_areas_ops`.

The migrate workflow runs a read-only check:

```sql
SELECT extname FROM pg_extension WHERE extname IN ('postgis', 'uuid-ossp', 'pgcrypto');
SELECT PostGIS_Version();
```

It does not run `CREATE EXTENSION`. Enable the extensions in the Portal or with an authorized session before the workflow. See `PRODUCTION_DATABASE_MIGRATION.md`.

## 9. Workflows

| Workflow | Trigger | Action |
|---|---|---|
| `ci.yml` | Pull request and push to `main` | `npm ci`, Prisma generate, typecheck, unit tests, build (CI-only env placeholders; no Azure secrets) |
| `database-migrate.yml` | Manual, input `migrate-production` | Extension check, then `prisma migrate deploy` |
| `deploy-api.yml` | **Manual only** (`workflow_dispatch`) | Build, zip, OIDC deploy to `flyt-api` production slot |
| `deploy-worker.yml` | **Manual only** (`workflow_dispatch`) | Build, zip, OIDC deploy to `flyt-worker` production slot |

`main_flyt-api.yml` and `main_flyt-worker.yml` are retired and do not deploy.

Order:

1. App Settings and networking
2. PostGIS and the other extensions
3. Backup / PITR confirmed
4. **Production Database Migrate**
5. **Deploy API (flyt-api)**
6. API smoke
7. **Deploy Worker (flyt-worker)**
8. Worker health from the VNet or from `WORKER_BASE_URL` when it is reachable

## 10. Verification

```bash
SMOKE_API_BASE_URL=https://<flyt-api-host> npm run smoke:api
SMOKE_WORKER_BASE_URL=https://<flyt-worker-host> npm run smoke:worker
```

Expected API results: `/live`, `/health/live`, `/ready`, and `/health/ready` return 200. `/health` reports database and Redis true. `POST /api/v1/auth/send-otp` with an empty body returns 400, 422, or 429 and does not send an OTP.

Expected worker results: `/live` 200 with `role=worker`. `/health` and `/ready` 200 with `initialized` and `workersStarted` true.

Log stream should show `FLYT API server started` or `FLYT background workers started`, and `Startup command` in the workflow log must be the entrypoint above.

Smoke tests do not create rides, send SMS, take payment, or open SOS incidents.

## 11. Rollback

Redeploy a previous GitHub run of the API or worker workflow. Leave the startup command unchanged. Schema rollback uses point-in-time restore, not `prisma migrate reset`. See `FLYT_PRODUCTION_BACKUP_AND_RECOVERY.md`.

## 12. Credential rotation (required before first production use)

Assume any Postgres password, Redis key, or JWT secret previously pasted into chat, screenshots, or tickets is compromised.

1. Reset the Azure PostgreSQL admin/app password in the Portal.
2. Regenerate the Azure Redis access key (or rotate the auth string).
3. Generate two new JWT secrets (each ≥ 32 random characters), distinct from each other.
4. Update Azure App Settings on **both** `flyt-api` and `flyt-worker`.
5. Update GitHub Environment `production` secret `DATABASE_URL` / `DIRECT_URL` for migrate.
6. Do **not** paste the new values into Cursor, Git, docs, or chat.

## 13. Pre-deployment checklist

### Azure
- [ ] Postgres available; auth confirmed with rotated password
- [ ] PostGIS, uuid-ossp, pgcrypto enabled
- [ ] Redis TLS validated with rotated key
- [ ] VNet / private DNS confirmed for API and worker
- [ ] flyt-api startup `node dist/server.js`; health `/health/ready`; WebSockets On; Always On
- [ ] flyt-worker startup `node dist/workers/index.js`; health `/health`; Always On
- [ ] App Settings populated per `AZURE_ENVIRONMENT_VARIABLES.md` (no secrets in Git)

### GitHub
- [ ] CI green on `main`
- [ ] Environment `production` exists with required reviewers
- [ ] OIDC secrets: `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`
- [ ] Migrate secrets: `DATABASE_URL` (+ optional `DIRECT_URL`)
- [ ] `API_BASE_URL` variable/secret for smoke
- [ ] Deploy workflows remain manual-only

### Security
- [ ] Exposed credentials rotated
- [ ] No credentials in Git, logs, or docs
- [ ] `.env*` gitignored (except `.env.example` placeholders)
