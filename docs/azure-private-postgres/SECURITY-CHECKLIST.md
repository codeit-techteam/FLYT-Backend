# Security Checklist & Test Matrix

## Checklist

- [x] Runner VM: no public IP, NSG denies all inbound, SSH key-only, password auth off
- [x] NSG outbound allow-list (Postgres→VirtualNetwork:5432, DNS/platform, HTTPS, NTP) + explicit deny-all; public Postgres egress is denied by design
- [ ] Azure egress is shared NAT (`flyt-appservice-nat`) — confirm NAT association in what-if; NSGs can't filter FQDNs, so GitHub/npm endpoint restriction is best-effort (443/Internet). Azure Firewall is the future FQDN control.
- [x] Management via Azure Run Command (control plane, Azure AD + RBAC logged); Bastion optional in Bicep, off by default; port 22 never opened
- [x] Trusted Launch (Secure Boot + vTPM), platform disk encryption, AutomaticByPlatform patching + unattended-upgrades, boot diagnostics
- [ ] Monitoring: no Log Analytics workspace exists yet → AMA/DCR is wired in Bicep (`dataCollectionRuleId`) but **not active** until a DCR is approved. Do not claim monitoring done before then. Disk/job failure alerting likewise pending that workspace.
- [x] Runner runs as non-root `actions-runner`, systemd `Restart=always`, `NoNewPrivileges`, `PrivateTmp`, one-repo registration, labels pin jobs to this VM
- [x] No untrusted code on the runner: workflow is `workflow_dispatch`-only, refuses non-`main`/`release/*` refs, `environment: production`, concurrency-locked; fork PRs can never dispatch it
- [x] Tokens: registration token short-lived + env-only; no GitHub/Azure secret in Bicep, parameters examples, scripts, or workflow YAML (verified by grep in this change)
- [ ] GitHub `production` environment required reviewers — **operator must enable in UI** (audit: still outstanding). Without it, "approval" is just the typed confirmation string.
- [ ] Prefer ephemeral runners / `_work` cleanup cadence (MIGRATION-RUNBOOK) — operator discipline, not enforced by code on a persistent VM
- [x] Production secrets stay in GitHub environment + App Settings (ENV-AND-SECRETS.md); VM managed identity has zero RBAC by default
- [x] Least privilege: migration workflow has `contents: read` only, no Azure login; IaC deploys Incremental-only via a human-run script
- [ ] Credential rotation after past exposure (Postgres/Redis/JWT) — still required per AZURE_PRODUCTION_DEPLOYMENT.md §12; independent of this change

## Public-repository runner risk (audited 2026-12-03)

`codeit-techteam/FLYT-Backend` is **PUBLIC** (`visibility: public`, verified
via API; GitHub's own "Add runner" page warns against self-hosted runners on
public repos). Controls that keep this safe today, and their limits:

- Only `ci.yml` triggers on `pull_request`/`push`, and it runs on
  `ubuntu-latest` — fork PR code can never reach the self-hosted runner.
- Every production-capable workflow (`production-database-migrate.yml`,
  `runner-self-test.yml`, deploy workflows) is `workflow_dispatch`-only
  (write-access humans), and the migration workflow additionally requires
  the `production` environment and `main`/`release/*` refs.
- Residual risks: (a) anyone with write access can dispatch to a runner that
  sits inside the production VNet — treat write access as production access;
  (b) a future edit adding a PR trigger with the runner labels would be
  catastrophic — protect `production-database-migrate.yml` with CODEOWNERS /
  rulesets; (c) Actions permissions and fork-PR approval policies could not
  be read with the workstation login (API 403), so an admin must confirm:
  Settings → Actions → General → "Fork pull request workflows" = require
  approval for all forks, and workflow permissions = read-only.
- **Recommendation: make the repository private.** It holds production
  deployment workflows, OIDC federation subjects, and infra docs; nothing in
  it needs public visibility. If it must stay public, move production
  workflows/runner to a private repo and keep this boundary documented.

## §12 Test matrix — honest status (2026-12-02)

| # | Test | Status |
|---|---|---|
| 1 | Runner online in GitHub | **BLOCKED** — re-verified 2026-12-03 06:08 UTC: no `.runner`/`.credentials`, 0 systemd units; GitHub UI confirms "no runners configured". Secure encrypted token delivery is prepared (one-time VM key); a repo admin must return ciphertext (MIGRATION-RUNBOOK Gate 2) |
| 2 | Runner receives an approved workflow | BLOCKED — needs 1. Harmless proof workflow created: `runner-self-test.yml` (dispatch-only, no environment/secrets, DNS/TCP only) |
| 3 | Runner resolves private PostgreSQL DNS | TESTED ✔ 2026-12-02: negative before Gate 3 (public `74.225.187.228`, exit 1), private `10.0.1.101` after Gate 3 |
| 4 | Runner connects over TLS | PARTIAL 2026-12-02 12:08 UTC (`verify-gate4.sh`): DNS_PRIVATE PASS, TCP_5432 PASS, real TLS+auth NOT tested (dummy credential by design; real secret only via GitHub after Gate 2) → Gate 4 Runner FAILED (incomplete) |
| 5 | Runner authenticates | BLOCKED — needs runner registration / GitHub production secret on the VM |
| 6 | Prisma validates schema | TESTED locally 2026-12-02 (`prisma validate` ✔, `typecheck` ✔, 48 files/280 unit tests ✔); on runner: BLOCKED |
| 7 | `migrate deploy` in a safe (non-prod) env | NOT RUN by this change — rehearse against a PITR copy at Gate 5 prep; never "test" on live prod |
| 8 | Production workflow approval works | REQUIRES MANUAL CONFIGURATION — enable required reviewers, then dry-run the dispatch UI (workflow refuses without `migrate-production`) |
| 9 | Concurrent migrations prevented | IMPLEMENTED — shared `production-database-migrate` concurrency group across both migrate workflows, `cancel-in-progress: false` |
| 10 | Runner restarts successfully | BLOCKED — unit is created+enabled by `register-runner.sh` at registration; reboot test is a scheduled post-registration check (VM reboot was NOT performed) |
| 11 | API + Worker private connectivity | PARTIAL 2026-12-02: api in-container DNS `10.0.1.101` + TCP ✔ (12:15 UTC via Azure-tunneled SSH), in-host Prisma TLS query timed out → API FAILED (incomplete); worker tunnel `403 Ip Forbidden`, no in-host test → Worker FAILED. Restarts NOT approved/performed |
| 12 | Public access disabled without downtime | BLOCKED — last step by design (DISABLE-PUBLIC-ACCESS-RUNBOOK) |

"TESTED" is used only where a command actually ran in this change (local
validation in the final report). Everything Azure-side is honestly BLOCKED /
REQUIRES AZURE APPROVAL until the operator executes the gates.
