# FLYT Migration Runner — Azure (approval-gated)

Private GitHub Actions runner VM for production Prisma migrations.
**Start with the audit:** `docs/azure-private-postgres/AUDIT.md`.
**Do not deploy without a human-reviewed what-if.**

| File | Purpose |
|---|---|
| `main.bicep` | Runner subnet (`10.0.1.128/27`) + NSG + no-public-IP VM + managed identity; PostgreSQL private endpoint + `privatelink` DNS **off by default** |
| `main.parameters.example.json` | Placeholder parameters — copy outside git before filling the SSH public key |
| `deploy-whatif.sh` | What-if by default; deploys (Incremental only) only with `CONFIRM_DEPLOY_MIGRATION_RUNNER=deploy-migration-runner-infra` |
| `install-github-runner.sh` | Run on the VM via Azure Run Command; short-lived token via env only |
| `test-postgres-private-connectivity.sh` | Read-only private DNS/TCP/TLS/auth proof — must pass on runner, `flyt-api`, and `flyt-worker` before public access is disabled |

Workflow: `.github/workflows/production-database-migrate.yml`
(labels `self-hosted, linux, x64, flyt-production, migration-runner`).
Runbooks: `docs/azure-private-postgres/MIGRATION-RUNBOOK.md`,
`DISABLE-PUBLIC-ACCESS-RUNBOOK.md`, `ROLLBACK-RUNBOOK.md`.
