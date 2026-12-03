# Gate 6 — Public Access Removal: Execution Plan (PREPARED, NOT EXECUTED)

**Status: NOT READY** (Gate 2 blocked, Gate 4 incomplete). Nothing in this
document has been run. Disabling public access or deleting any firewall rule
requires a new, explicit human approval naming Gate 6.

## 1. Firewall inventory (live, 2026-12-02 12:34 UTC, 16 rules)

| Rule | IP | Used by today | Obsolete when private path proven? |
|---|---|---|---|
| `AppServiceNAT` | `20.192.11.126` | flyt-api + flyt-worker egress via NAT → public PG. **This is the live production DB path right now.** | Yes — after Gate 4 + pool restarts, apps connect to `10.0.1.101` directly |
| `appsvc1`–`appsvc8` | 8 unique App Service outbound IPs | Historical/direct App Service egress (apps are NAT-routed today; these may serve non-VNet or pre-NAT traffic) | Yes, after confirming no app traffic egresses outside the NAT (route-all is on) |
| `appsvcx1`–`appsvcx6` | duplicates of 6 of the above | Duplicates (same IPs as `appsvc*`) | Yes — duplicates, first candidates |
| `ClientIPAddress_2026-12-1_18-4-39` | `223.223.141.93` | Operator Mac (local `prisma migrate status` used it 2026-12-02 ✔) | Yes once migrations run only via the runner; removing it first is the lowest-risk rehearsal |

`allowazureservices` (0.0.0.0) is **not** present — good, do not add it.

## 2. Private-access confirmation required before Gate 6 (all must be ✔)

| Host | DNS `10.0.1.101` | TCP | TLS + real auth | Prisma | State 2026-12-02 |
|---|---|---|---|---|---|
| Runner VM | ✔ verified 12:08 UTC | ✔ | ✘ dummy only; real auth needs Gate 2 secret injection | validate ✔ (local), on-VM pending | **INCOMPLETE** |
| flyt-api | ✔ verified in-container 12:15 UTC | ✔ | ✘ in-host Prisma query timed out; post-PE process (started 11:44 UTC) has `database:true`, which is supporting — not direct — proof | app runs Prisma in prod | **INCOMPLETE** |
| flyt-worker | ✘ tunnel refused `403 Ip Forbidden` (public access Disabled) | ✘ | ✘ | ✘ | **NOT VERIFIED** |

Plus: approved pool-refresh restarts of api + worker after Gate 4 in-host
proof, then `/health` + `/health/ready` re-verified on fresh pools.

## 3. Dependencies that could break if Gate 6 is done early

- **flyt-api / flyt-worker DB pools** — if any pool still targets the public IP (pre-PE connections), disabling public access severs rides, dispatch, SOS, queues. Highest risk.
- **Old `database-migrate.yml`** (remote, active) falls back to `ubuntu-latest` — it *requires* public access + firewall. It becomes unusable by design; disable that workflow on GitHub before/with Gate 6 so nobody dispatches it expecting success.
- **Operator Mac access** — local Prisma commands (`migrate status`) stop working once the Mac rule is removed *and* public access is off. Expected; migrations move to the runner.
- **GitHub-hosted deploy workflows** — unaffected (they don't touch PG directly; dummy CI URLs only).
- **Anything else using the public endpoint**: unknown external scripts, PgAdmin, BI tools hitting `*.postgres.database.azure.com` publicly. Inventory owners before the window; Azure PG connection logs are the check.
- Redis is independent (already private) and unaffected.

## 4. Exact Azure operations (for the approved window — do not run yet)

```bash
# 0. Save state for rollback (no secrets in these files):
az postgres flexible-server show -g rg-flyt-production -n flyt-prod-postgres --query network -o json > pg-network-before.json
az postgres flexible-server firewall-rule list -g rg-flyt-production -s flyt-prod-postgres -o json > pg-firewall-before.json
# 1. Re-run verify-gate4.sh PASS on runner + api + worker (post-restart pools).
# 2. Remove the Mac rule first, re-verify api/worker health:
az postgres flexible-server firewall-rule delete -g rg-flyt-production -s flyt-prod-postgres -n 'ClientIPAddress_2026-12-1_18-4-39' --yes
# 3. Disable public access (THE Gate 6 operation):
az postgres flexible-server update -g rg-flyt-production -n flyt-prod-postgres --public-network-access Disabled
# 4. Verify privately (runner/api/worker Gate 4 PASS; /health + /health/ready 200; queues draining).
# 5. Only then delete AppServiceNAT + appsvc* + appsvcx* (inert under Disabled, removed for intent).
```

Portal equivalent: `flyt-prod-postgres` → Networking → uncheck
“Allow public access to this resource through the internet using a public IP address” → Save.

## 5. Rollback

```bash
az postgres flexible-server update -g rg-flyt-production -n flyt-prod-postgres --public-network-access Enabled
az postgres flexible-server firewall-rule create -g rg-flyt-production -s flyt-prod-postgres \
  -n AppServiceNAT --start-ip-address 20.192.11.126 --end-ip-address 20.192.11.126
# Verify /health/ready; restore the full rule set from pg-firewall-before.json if needed.
# Private endpoint + DNS stay in place (additive, harmless on the public path).
```

## 6. Approval record (fill at execution time)

Approver: __________  Window: __________  Gate 4 evidence links: __________
Gate 5 migration run: __________  Restarts approved: __________
