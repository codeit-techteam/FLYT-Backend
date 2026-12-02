# Environment Variables & Secrets Design

## Authentication method (documented, unchanged by this change)

PostgreSQL password authentication over TLS (`sslmode=require`), via
`DATABASE_URL` / `DIRECT_URL` (`DIRECT_URL` falls back to `DATABASE_URL` in
the workflow; Prisma requires the variable to exist). The runner VM's managed
identity does **not** authenticate to PostgreSQL — Azure PostgreSQL Microsoft
Entra authentication is a different design and is *not* silently adopted here.

## Where secrets live

| Secret | Store | Notes |
|---|---|---|
| `DATABASE_URL`, `DIRECT_URL` | GitHub Environment `production` secrets | Same values as App Settings on flyt-api/flyt-worker. Never in YAML, Bicep, parameters files, logs, or this repo. Workflow masks them; the test script never prints them. |
| Runner registration token | Operator's shell env only, ≤1h | Minted with `gh api -X POST …/actions/runners/registration-token` immediately before `install-github-runner.sh`. Never argv, never disk. |
| SSH public key | Bicep parameter at deploy time (copy of parameters file kept outside git) | Public key only. Password auth disabled. Management is Run Command first. |
| Azure deploy identity | Existing GitHub OIDC (`AZURE_CLIENT_ID/TENANT_ID/SUBSCRIPTION_ID`, environment `production`) | Unchanged. The migration workflow itself needs **no** Azure login — it only runs Prisma. The runner VM needs **no** Azure RBAC role by default. |

## Key Vault + Managed Identity (preferred future state, not required now)

There is **no Key Vault in the resource group today**. Creating one just to
hold `DATABASE_URL` adds a sync problem (GitHub secret ↔ KV ↔ App Settings)
without removing the GitHub secret (GitHub-hosted deploy workflows still read
App Settings, not KV, at migrate time — actually the self-hosted runner could
fetch from KV with its system-assigned identity: `Key Vault Secrets User` on a
single secret, fetched into the job env without printing).

Adopt it when: (a) KV exists with purge protection + private endpoint,
(b) rotation is automated, (c) someone owns the sync. Until then the honest
design is: GitHub `production` environment (required reviewers) + App Settings,
rotated together (AZURE_PRODUCTION_DEPLOYMENT.md §12 — rotation after any
credential exposure is still mandatory).

## Runner VM identity — least privilege

System-assigned managed identity, **zero role assignments by default**
(outputs its principal id for a future scoped grant). It is not a general
production shell: no inbound, Run Command only, job logs in GitHub, and the
only workflow allowed to target it is `production-database-migrate.yml`.

## GitHub settings the operator must confirm (UI, cannot be codified here)

- Environment `production`: required reviewers ON (audit found this still open).
- Runner group (if using runner groups): only FLYT-Backend, only
  `production`-environment workflows. Default group is acceptable only because
  the sole workflow is `workflow_dispatch` + environment-gated.
- Repo Actions permissions: no workflow from forks may target self-hosted —
  the workflow enforces `workflow_dispatch` + `main`/`release/*` refs.
