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

## §12 Test matrix — honest status (2026-12-02)

| # | Test | Status |
|---|---|---|
| 1 | Runner online in GitHub | **BLOCKED** — VM deployed + runner binary installed 2026-12-02, but registration needs a repo-admin GitHub token (workstation `gh` logins: 403) |
| 2 | Runner receives an approved workflow | BLOCKED — needs 1 |
| 3 | Runner resolves private PostgreSQL DNS | TESTED ✔ 2026-12-02: negative before Gate 3 (public `74.225.187.228`, exit 1), private `10.0.1.101` after Gate 3 |
| 4 | Runner connects over TLS | PARTIAL 2026-12-02: private TCP 5432 ✔ and PG responds via PE (dummy-user FATAL); full TLS+auth proof BLOCKED until runner registration supplies the real secret |
| 5 | Runner authenticates | BLOCKED — needs runner registration / GitHub production secret on the VM |
| 6 | Prisma validates schema | TESTED locally 2026-12-02 (`prisma validate` ✔, `typecheck` ✔, 48 files/280 unit tests ✔); on runner: BLOCKED |
| 7 | `migrate deploy` in a safe (non-prod) env | NOT RUN by this change — rehearse against a PITR copy at Gate 5 prep; never "test" on live prod |
| 8 | Production workflow approval works | REQUIRES MANUAL CONFIGURATION — enable required reviewers, then dry-run the dispatch UI (workflow refuses without `migrate-production`) |
| 9 | Concurrent migrations prevented | IMPLEMENTED — shared `production-database-migrate` concurrency group across both migrate workflows, `cancel-in-progress: false` |
| 10 | Runner restarts successfully | PARTIAL: VM + systemd drop-in in place; service restart test BLOCKED until registration (no service exists yet) |
| 11 | API + Worker private connectivity | PARTIAL: PE/DNS live, api `/health` database:true; per-app private DNS/auth proof (Kudu + pool restart) still required at Gate 4 |
| 12 | Public access disabled without downtime | BLOCKED — last step by design (DISABLE-PUBLIC-ACCESS-RUNBOOK) |

"TESTED" is used only where a command actually ran in this change (local
validation in the final report). Everything Azure-side is honestly BLOCKED /
REQUIRES AZURE APPROVAL until the operator executes the gates.
