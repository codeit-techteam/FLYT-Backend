# Production Database Migration Procedure

## Rules

- The only apply command is `npx prisma migrate deploy` (`npm run prisma:migrate:deploy`).
- Never run `prisma migrate dev`, `prisma db push`, or `prisma migrate reset` against production.
- Never delete production data outside a reviewed migration that is already committed.
- Do not migrate from API or worker startup. `RUN_MIGRATIONS_ON_START` stays unset on Azure.
- Run `.github/workflows/database-migrate.yml` only, with the GitHub `production` environment.

## Workflow

Name: **Production Database Migrate**

File: `.github/workflows/database-migrate.yml`

1. Actions → Production Database Migrate → Run workflow.
2. Input `confirm`: `migrate-production`.
3. If the safety scan prints destructive SQL, read it, take a backup marker, and run again with `acknowledge_destructive` set to `acknowledge-destructive-sql`.
4. Approve the `production` environment if reviewers are required.
5. The job refuses a second overlapping run (`production-database-migrate`).

The job then:

- `npm ci` on Node 22
- scans `prisma/migrations` without connecting
- `npm run prisma:generate`
- checks `migration_lock.toml` (`provider = "postgresql"`)
- reads extension status and `PostGIS_Version()` (no `CREATE EXTENSION`)
- `npm run prisma:migrate:status` (pending migrations exit 1 here; that does not stop the job)
- `npm run prisma:migrate:deploy`
- `npm run prisma:migrate:status` must exit 0

Connection strings are GitHub environment secrets. The workflow does not write them to outputs or logs.

## Destructive SQL already in the repository

A fresh production database still has to apply these committed statements. They are data-changing and must be acknowledged:

| Migration | Statement | Effect on an empty database | Effect if rows already exist |
|---|---|---|---|
| `20261104140000_sos_emergency_response` | `DELETE FROM "emergency_contacts" WHERE "user_id" IS NULL` | No rows | Deletes unmapped contacts |
| `20261104140000_sos_emergency_response` | `DELETE FROM "sos_incidents" WHERE "triggered_by_user_id" IS NULL` | No rows | Deletes incidents that could not be backfilled |
| `20261125163000_heatmap_config_inheritance` | `DELETE FROM "heatmap_configurations" WHERE "id" IN (...)` | No rows | Deletes duplicate heatmap config rows, keeping the newest per `scope_key` |

No committed migration contains `DROP TABLE`, `DROP COLUMN`, or `TRUNCATE`.

`DROP INDEX`, `DROP TRIGGER`, and `DROP NOT NULL` are not treated as data deletion.

For the first migrate of an empty server, acknowledge after confirming the backup. Do not edit those migration files once any environment has applied them.

## PostGIS and other extensions

Required by `prisma/schema.prisma` and the init migration:

- `postgis`
- `uuid-ossp`
- `pgcrypto`

Init migration runs `CREATE EXTENSION IF NOT EXISTS` for each. On Azure Database for PostgreSQL Flexible Server that statement succeeds only after the extension is allow-listed. Do that manually before the workflow.

### Manual enablement

1. Portal → `flyt-prod-postgres` → Server parameters → `azure.extensions`.
2. Include `POSTGIS`, `UUID-OSSP`, and `PGCRYPTO`. Save and wait until the parameter is applied.
3. In an authorized session (not from the app startup):

```sql
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS pgcrypto;
SELECT PostGIS_Version();
SELECT extname FROM pg_extension WHERE extname IN ('postgis', 'uuid-ossp', 'pgcrypto');
```

4. Confirm a backup or PITR window (`FLYT_PRODUCTION_BACKUP_AND_RECOVERY.md`).
5. Run the GitHub workflow. Its extension step is read-only. If `PostGIS_Version()` fails, migrate deploy does not start.

## Networking

`DATABASE_URL` must use TLS (`sslmode=require` or Azure's equivalent).

GitHub-hosted `ubuntu-latest` can connect only if the server accepts that runner. When the server is private, set the `production` environment variable `MIGRATION_RUNNER` to a self-hosted runner label that is inside the VNet and can resolve the Postgres private DNS zone. Do not add a public firewall rule solely for GitHub-hosted IPs unless that is an explicit operations decision.

`DIRECT_URL` is optional. When the secret is empty, the workflow sets it from `DATABASE_URL` for that step. Prisma schema requires the variable to be present because `directUrl = env("DIRECT_URL")`.

## After migrate

- Workflow green, and the final status step says the database is up to date.
- Deploy API, then confirm `GET /health/ready` is 200.
- Deploy worker, then confirm worker `/health` is 200 from inside the network.
- Do not create paid rides, send SMS, or trigger SOS as a migration check.

## Failure handling

| Result | Action |
|---|---|
| Missing extension | Allow-list and create the extension manually, then re-run. Do not skip the check. |
| `P1001` | Fix DNS, firewall, or the runner network. Do not retry blindly. |
| Failed migration | Stop. Use PITR if the schema is partial. Do not hand-edit `_prisma_migrations` without a Prisma recovery plan. |
| Destructive scan exits 1 | Read the printed file and line. Acknowledge only after backup review. |
