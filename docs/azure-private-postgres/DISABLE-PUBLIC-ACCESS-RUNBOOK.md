# Runbook — Remove Public PostgreSQL Access (LAST step, approval-gated)

**Prerequisite:** MIGRATION-RUNBOOK Gates 0–5 green, i.e. runner, flyt-api and
flyt-worker *all* prove private DNS (`10.0.1.x`) + TLS + auth, and one approved
production migration has run through the private path. If any host still
resolves publicly, STOP — this runbook would cause an outage.

Current state being dismantled (live, 2026-12-02): `publicNetworkAccess:
Enabled`, 16 firewall rules — NAT `20.192.11.126`, 8 unique App Service
outbound IPs (duplicated as `appsvc*`/`appsvcx*`), Mac `223.223.141.93`.

## Procedure (change window, two operators)

```bash
# 0. Snapshot the current state for rollback (keep with the change record):
az postgres flexible-server show -g rg-flyt-production -n flyt-prod-postgres \
  --query network -o json > /secure/path/pg-network-before.json
az postgres flexible-server firewall-rule list -g rg-flyt-production -s flyt-prod-postgres \
  -o json > /secure/path/pg-firewall-before.json

# 1. Re-verify all three hosts RIGHT NOW (private IP + TLS + auth):
#    runner + flyt-api + flyt-worker: test-postgres-private-connectivity.sh

# 2. Remove the Mac rule first (least production risk, proves rule hygiene):
az postgres flexible-server firewall-rule delete -g rg-flyt-production \
  -s flyt-prod-postgres -n ClientIPAddress_2026-12-1_18-4-39 --yes

# 3. Healthy? (api /health/ready = 200, worker /health = 200, queues drain)
#    Only then disable public network access:
az postgres flexible-server update -g rg-flyt-production -n flyt-prod-postgres \
  --public-network-access Disabled

# 4. Private path is now the ONLY path. Verify immediately:
#    - test-postgres-private-connectivity.sh from runner, api, worker (still private ✔)
#    - GET /health/ready (api) 200 with database:true; worker /health 200
#    - Redis/queue health in /health payload; smoke: npm run smoke:api (SMOKE_API_BASE_URL set)
#    - one read-only psql from the Mac must FAIL (expected: public access off)

# 5. Only after step 4 passes, delete the now-obsolete public firewall rules
#    (AppServiceNAT, appsvc1-8, appsvcx1-6). They are inert with public access
#    disabled; removing them documents intent and prevents accidental re-use.
for r in AppServiceNAT appsvc1 appsvc2 appsvc3 appsvc4 appsvc5 appsvc6 appsvc7 appsvc8 \
         appsvcx1 appsvcx2 appsvcx3 appsvcx4 appsvcx5 appsvcx6; do
  az postgres flexible-server firewall-rule delete -g rg-flyt-production \
    -s flyt-prod-postgres -n "$r" --yes
done
```

Do **not** delete: the server, the private DNS zones, the NAT gateway (App
Services still egress through it for internet), or the Redis PE.

## Rollback (if step 4 fails)

Re-enable public access and restore only the NAT rule first — that single
rule restores today's working api/worker path:

```bash
az postgres flexible-server update -g rg-flyt-production -n flyt-prod-postgres \
  --public-network-access Enabled
az postgres flexible-server firewall-rule create -g rg-flyt-production \
  -s flyt-prod-postgres -n AppServiceNAT --start-ip-address 20.192.11.126 --end-ip-address 20.192.11.126
# Re-verify /health/ready + /health; full rule restore (if needed) replays
# pg-firewall-before.json. Then investigate the private failure offline.
```

Keep the private endpoint + DNS in place during rollback (they are additive);
removing them is ROLLBACK-RUNBOOK.md, not an emergency action.
