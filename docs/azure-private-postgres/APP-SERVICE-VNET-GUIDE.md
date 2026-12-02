# App Service VNet Integration Guide — flyt-api & flyt-worker

## Status: integration already done — do not redo it

Live audit (2026-12-02): **both** apps are integrated into
`flyt-appservice-integration` (`10.0.1.0/26`, delegated
`Microsoft.Web/serverFarms`) with `vnetRouteAllEnabled=true` and
`WEBSITE_VNET_ROUTE_ALL=1`, behind NAT gateway `flyt-appservice-nat`
(`20.192.11.126`). Worker additionally has `publicNetworkAccess=Disabled`.

Consequences:

- **Do not** put App Service integration in `flyt-migration-runner-subnet`
  (brief §8) — it has its own subnet, and moving it would break the NAT path.
- **Do not** redefine `Microsoft.Web/sites` in the runner Bicep.
- Once the PostgreSQL private endpoint + `privatelink.postgres.database.azure.com`
  link exist, both apps get private resolution automatically (shared VNet DNS).
  The only App Service change expected in the whole programme is **none**.

## Verify private connectivity from each app (gate for disabling public access)

Kudu/Advanced Tools or `az webapp ssh` where available; never print secrets:

```bash
az webapp show -g rg-flyt-production -n flyt-api \
  --query '{subnet:virtualNetworkSubnetId,routeAll:siteConfig.vnetRouteAllEnabled}' -o json
# On the app host, with DATABASE_URL taken from App Settings (do not echo it):
getent hosts flyt-prod-postgres.postgres.database.azure.com   # must be 10.0.1.x AFTER the PE step
getent hosts flyt-prod-redis.centralindia.redis.azure.net     # 10.0.1.100 today (or your Redis host)
bash infra/azure/migration-runner/test-postgres-private-connectivity.sh
curl -s -o /dev/null -w '%{http_code}\n' https://flyt-api.azurewebsites.net/health/ready  # expect 200
```

Pass criteria per app: private DNS, TLS auth (script step 3), `/health/ready`
(api) and `/health` (worker, from inside the VNet) return 200 with database
and Redis healthy. **If either app fails, public PostgreSQL access stays
enabled** and the NAT/firewall rules stay (DISABLE-PUBLIC-ACCESS-RUNBOOK.md).

## Redis (no action)

Managed Redis is private-only with a working PE/DNS (`10.0.1.100`). If Redis
resolution breaks after unrelated DNS work, re-check the
`privatelink.redis.azure.net` VNet link before touching Redis itself.
