# Rollback Runbook

Every change here is layered so it can be undone without touching the layer
below. Roll back only the layer that failed.

| Layer | Rollback | Data risk |
|---|---|---|
| Production migration (bad) | PITR to the pre-migration marker (FLYT_PRODUCTION_BACKUP_AND_RECOVERY.md). Never `prisma migrate reset`, never hand-edit `_prisma_migrations`. App rollback = redeploy previous workflow run. | Schema/data — use PITR, rehearse first |
| Public access disabled → outage | DISABLE-PUBLIC-ACCESS-RUNBOOK.md rollback: re-enable public + restore `AppServiceNAT 20.192.11.126`, verify health, restore remaining rules from `pg-firewall-before.json` if needed. | None (connectivity only) |
| PostgreSQL private endpoint / DNS | Delete zone group → PE → `privatelink.postgres.database.azure.com` link/zone (portal or `az network private-endpoint delete`, `az network private-dns zone delete`). Clients fall back to the public path **only if public access is still enabled** — if it isn't, re-enable it first (above). | None; DNS TTL is short, re-verify resolution after |
| Runner VM / subnet / NSG | Deregister runner in GitHub UI (`Settings → Actions → Runners`), `az vm delete` + NIC/disk cleanup, delete `flyt-migration-runner-subnet` + NSG. Migrations fall back to *no* runner — the old hosted `database-migrate.yml` only works while PostgreSQL is public; treat "no runner" as "no production migrations until restored". | None (runner holds no state worth keeping) |
| Bicep deployment (bad what-if) | What-if is read-only — nothing to roll back. A deployed Incremental change is undone by deleting exactly the created resources above (Incremental mode never deleted anything for you). | None |

## Runner recovery (not a rollback)

VM lost/corrupt → redeploy Bicep (same parameters; subnet/NSG are idempotent),
re-run Gate 2 registration with a fresh short-lived token, re-run Gate 4.
GitHub-side, remove the stale offline runner entry. Expected RTO: under an
hour; no migration may be scheduled until the new runner passes Gate 4.

## Backups of this configuration

Bicep + parameters template (in git), `pg-firewall-before.json` /
`pg-network-before.json` (operator-held, no secrets inside), GitHub workflow
run summaries (commit SHA + outcome). Database backup/PITR stays as already
documented — this change adds no new backup mechanism and removes none.
