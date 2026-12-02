# Migration Runbook — Private Runner

Order matters. Each gate must pass before the next step. **Do not run a
production migration "to test" the workflow** (§12): prove the path with the
read-only connectivity script and, if a migration rehearsal is needed, a
restored PITR copy — never the live server for a no-op experiment.

## Gate 0 — Approvals

- [ ] AUDIT.md reviewed; runner CIDR `10.0.1.128/27` confirmed non-overlapping.
- [ ] VM size/zone re-verified (`az vm list-skus -l centralindia …`), cost accepted (COST-ESTIMATE.md).
- [ ] `production` environment required reviewers enabled in GitHub UI.

## Gate 1 — Deploy runner only (PE stays OFF) — ✅ DONE 2026-12-02

Deployed `flyt-migration-runner-202612021106` (Incremental, what-if first:
4 create / 20 ignore). VM `flyt-migration-runner`: `Standard_B2s_v2`, zone 3,
private IP `10.0.1.132`, **no public IP**, subnet `flyt-migration-runner-subnet`
(NSG + shared `flyt-appservice-nat`), identity `ca6f1816-…`.
Break-glass keypair: operator-held at `~/.ssh/flyt-migration-runner` (private
key never in git; parameters copy at `~/.azure/flyt/runner.parameters.json`).
PostgreSQL remained public and `flyt-api /live` + `/health/ready` stayed 200.
On-VM prerequisites then installed via Run Command (`RUNNER_SKIP_REGISTRATION=true`):
Node v22.23.5, npm 10.9.9, psql 16.15, runner binary in `/opt/actions-runner`.
Note: Ubuntu apt defaults to HTTP which the NSG denies — the install script
rewrites apt sources to HTTPS first. Azure Run Command executes `sh`, so
scripts are delivered base64-wrapped and run with `bash`.
Pre-PE proof on the VM: Postgres hostname resolves to public `74.225.187.228`
and `test-postgres-private-connectivity.sh` exits 1 at the DNS gate, as designed.

## Gate 1 (reference) — Deploy runner only (PE stays OFF)

```bash
cp infra/azure/migration-runner/main.parameters.example.json /secure/path/runner.parameters.json  # outside git
# Fill SSH public key; set natGatewayId to the existing flyt-appservice-nat id (egress for a no-public-IP VM).
PARAMETERS_FILE=/secure/path/runner.parameters.json infra/azure/migration-runner/deploy-whatif.sh
# Human reviews what-if: only NSG + subnet + NIC + VM created. Then, approver re-runs with
# CONFIRM_DEPLOY_MIGRATION_RUNNER=deploy-migration-runner-infra
```

Management check (no SSH exposure):
`az vm run-command invoke -g rg-flyt-production -n flyt-migration-runner --command-id RunShellScript --scripts "id; ip -brief addr; resolvectl status | head"`

## Gate 2 — Register the runner

Requires a **repo-admin** GitHub account (registration tokens need admin;
the audit workstations' `gh` logins have only pull/push and get HTTP 403).
A repo admin mints the token (≤1h) and, without pasting it into chat/tickets,
runs the install script on the VM (Run Command executes `sh`, hence the
base64 + `bash` delivery used for the prerequisite install):

```bash
TOKEN="$(gh api -X POST repos/codeit-techteam/FLYT-Backend/actions/runners/registration-token --jq .token)"
B64="$(base64 -i infra/azure/migration-runner/install-github-runner.sh)"
az vm run-command invoke -g rg-flyt-production -n flyt-migration-runner --command-id RunShellScript \
  --scripts "echo $B64 | base64 -d > /tmp/install.sh && RUNNER_TOKEN=$TOKEN bash /tmp/install.sh"
unset TOKEN
```

Registration tokens are single-purpose and expire within the hour; anyone
with VM Run Command rights could see the invocation, so mint it immediately
before use and treat the window as sensitive.

Verify in GitHub UI: runner `flyt-migration-runner`, labels
`self-hosted, linux, x64, flyt-production, migration-runner`, status Idle.
(API listing returned 403 for the audit login — UI verification is required.)

## Gate 3 — Private endpoint — ✅ DONE 2026-12-02 (user-approved)

Deployed `flyt-pg-private-endpoint-20261202` (what-if: 4 creates only).
Private endpoint `flyt-postgres-private-endpoint`: connection **Approved**,
IP `10.0.1.101` (private-endpoints subnet, next to Redis `10.0.1.100`);
`privatelink.postgres.database.azure.com` A record `flyt-prod-postgres →
10.0.1.101`, VNet-linked. PostgreSQL public access **still Enabled**, no
firewall rule changed.
Verified from the runner (dummy credential, no real secret sent): DNS now
resolves `10.0.1.101` ✔, TCP 5432 ✔, server responds over the private path
(FATAL auth for the dummy user, as expected). Real-credential auth from the
runner is still untested — it arrives with runner registration (GitHub
secret) — do not paste `DATABASE_URL` into Run Command invocations.
`flyt-api /health` after Gate 3: database/redis/storage/queues all true —
but the API's pool predates the DNS change, so app-side *private* auth is
NOT yet proven. Gate 4 below (Kudu from each app, then an app restart in a
window to force new pools) is still required before disabling public access.

## Gate 3 (reference) — Private endpoint (separate approval + change window)

Re-run the Bicep deployment with `createPostgresPrivateEndpoint=true` (what-if
first; expect PE + `privatelink.postgres.database.azure.com` + link + zone
group only). Public access stays **Enabled** during this gate.

## Gate 4 — Prove privacy from all three hosts

Run `test-postgres-private-connectivity.sh` on: runner VM (Run Command),
flyt-api, flyt-worker (APP-SERVICE-VNET-GUIDE.md). All three must show a
private `10.0.1.x` address, TLS on, auth OK. Any failure → fix DNS/PE, do not
proceed, do not "try disabling public to see".

## Gate 5 — First approved production migration

1. Confirm backup/PITR marker (FLYT_PRODUCTION_BACKUP_AND_RECOVERY.md).
2. GitHub → Actions → **Production Database Migrate (Private Runner)** →
   Run workflow from `main`, `confirm=migrate-production`
   (+ `acknowledge-destructive-sql` only after reading the safety-scan output).
3. Approve the `production` environment. Watch: preflight → validate → safety
   scan → extensions → status → `prisma migrate deploy` → status (up to date).
4. Record commit SHA, run URL, outcome from the job summary (auto-written).

## Runner operations

| Task | Procedure |
|---|---|
| Patch | `AutomaticByPlatform` patching + unattended-upgrades; monthly manual check via Run Command (`apt list --upgradable`, reboot in window if kernel updated). |
| Restart recovery | VM restart → `systemctl status 'actions.runner.*'` (Restart=always drop-in); runner must reappear Idle in GitHub. Deallocate overnight is allowed only if no migration window is scheduled — runner must be started before dispatch. |
| Disk | 64GB OS disk; watch `_work` growth: `df -h; du -sh /opt/actions-runner/_work`. Clean with `rm -rf /opt/actions-runner/_work/*` (as runner user) between incidents. Enable Azure Monitor/DCR before calling monitoring "done" (no LAW exists yet). |
| Suspected compromise | Stop the service, delete the runner in GitHub UI, clean `_work`, rotate `DATABASE_URL` everywhere, re-register with a fresh token. Treat every secret the job could read as exposed. |
| Failure notification | GitHub environment/workflow failure emails to approvers + job summary; no paging integration exists — approver watches the run they approved. |

## Failure handling during migrate

`P1001` = network/DNS (Gate 4 material, stop). Failed/partial migration =
stop, PITR per backup doc, never hand-edit `_prisma_migrations`, never
`migrate reset`/`db push`/`migrate dev` in production.
