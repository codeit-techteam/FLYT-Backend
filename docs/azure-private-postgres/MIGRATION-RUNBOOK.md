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

## Gate 2 — Register the runner (BLOCKED pending admin ciphertext, 2026-12-03)

Fresh audit 2026-12-03 06:08 UTC: VM has runner binary **2.338.2**,
`config.sh`/`run.sh`, non-root `actions-runner` (uid 1001), Node v22.23.5,
psql 16.15 — but **no `.runner`, no `.credentials`, 0 systemd units**, and
GitHub Settings → Actions → Runners shows *"There are no runners configured"*.
Registration is therefore NOT complete. Do not dispatch any self-hosted
workflow (it would queue forever) and never register with a token taken
from a screenshot — tokens expire in 1 hour; the token visible in the
2026-12-02 screenshots is dead.

### Registration script (implemented, idempotent)

`infra/azure/migration-runner/register-runner.sh` — uses the existing
`/opt/actions-runner` only (never downloads), validates the repo URL, runs
as `actions-runner`, skips registration when already registered (service
re-verified, no token used), quarantines incomplete local state to
`/var/backups/flyt-runner-registration/<ts>`, installs/enables/starts the
systemd unit (this install has **no `svc.sh`**, so the script writes the
equivalent unit `actions.runner.codeit-techteam-FLYT-Backend.flyt-migration-runner`),
and forces `set +x`, unsets the token, and refuses plaintext tokens in argv.

### Secure token delivery (exact administrator action)

Plaintext tokens must never cross chat, screenshots, shell history, files,
or Azure Run Command arguments (Run Command scripts are stored/logged).
Use the one-time encrypted delivery built into the script:

1. (Done 2026-12-03) On the VM: `register-runner.sh --prepare-token-key`
   generated a one-time RSA keypair; private key stays root-only on the VM.
   The public key is saved on the operator Mac at
   `~/.azure/flyt/runner-reg-pub.pem` (public keys are safe to share).
2. A **repo admin** opens
   github.com/codeit-techteam/FLYT-Backend/settings/actions/runners/new
   (Linux, x64) and copies the fresh `--token` value into a local shell
   variable WITHOUT printing it, e.g. on the operator Mac:
   ```bash
   read -s -r -p "Fresh registration token (hidden): " TOKEN; echo
   printf '%s' "$TOKEN" | openssl pkeyutl -encrypt -pubin \
     -inkey ~/.azure/flyt/runner-reg-pub.pem \
     -pkeyopt rsa_padding_mode:oaep | base64 > /tmp/runner-token.b64
   unset TOKEN
   ```
   The token expires within the hour — do steps 2–4 in one sitting, and do
   not screenshot the page (the Configure box prints the token).
3. Send ONLY the base64 ciphertext (`/tmp/runner-token.b64`) back. Ciphertext
   is safe to paste into chat/Run Command. Then delete the local file.
4. Operator runs on the VM via Run Command:
   `RUNNER_TOKEN_ENCRYPTED_B64=<ciphertext> bash /root/register-runner.sh`
   (script delivered like the other infra scripts; it decrypts in memory,
   shreds the one-time key, registers, starts the service, and prints
   `REGISTER:OK` without the token).
5. Verify: GitHub UI shows `flyt-migration-runner` **Idle** with labels
   `self-hosted, linux, x64, flyt-production, migration-runner`;
   `systemctl is-active actions.runner.codeit-techteam-FLYT-Backend.flyt-migration-runner`.
6. Only then: push a harmless **Runner Self-Test (Private)** dispatch
   (`.github/workflows/runner-self-test.yml`) to prove targeting — no
   environment, no secrets, no migration. A VM reboot test is a separate
   scheduled check after that (unit is enabled).

If step 2 cannot be done by an admin, Gate 2 stays BLOCKED. There is no
tokenless or permission-bypassing registration path.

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
