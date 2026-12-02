# Private DNS Guide — PostgreSQL

## The misconception this fixes

> "A private DNS zone exists, so PostgreSQL is private."

Live audit (2026-12-02) disproves that for FLYT: the zone
`flyt-prod-postgres.private.postgres.database.azure.com` is VNet-linked but
contains **only an SOA record**, the server has
`privateDnsZoneArmResourceId: null`, and there is **no private endpoint**.
Public DNS resolves the server to a public IP. A zone without records that
any client actually queries changes nothing.

## How resolution must work after the change

```
flyt-prod-postgres.postgres.database.azure.com
  └─ (VNet clients, via Azure DNS 168.63.129.16)
       privatelink.postgres.database.azure.com   ← NEW zone, VNet-linked
         └─ A  flyt-prod-postgres  →  10.0.1.x (PE NIC, private-endpoints subnet)
  └─ (internet clients) public CNAME → public IP (dies when public access is disabled)
```

Azure Database for PostgreSQL Flexible Server Private Link declares
`requiredZoneNames: [privatelink.postgres.database.azure.com]` (verified live
with `az network private-link-resource list`). That exact zone name is not
optional. The private-endpoint DNS zone group (in Bicep) writes the A record
automatically — never hand-create it.

## Rules

1. One `privatelink.postgres.database.azure.com` zone, linked to
   `rg-flyt-production-vnet` only, `registrationEnabled: false`.
2. Create zone + link **before/with** the endpoint, endpoint DNS zone group
   attached in the same deployment (`createPostgresPrivateEndpoint=true`).
3. Leave the old `flyt-prod-postgres.private.…` zone alone in this change
   (it's inert). Deleting it is a separate, verified cleanup.
4. Redis already proves the pattern: `privatelink.redis.azure.net` →
   `10.0.1.100`. Do not touch it.

## Verify (from runner AND each App Service, see APP-SERVICE-VNET-GUIDE)

```bash
bash infra/azure/migration-runner/test-postgres-private-connectivity.sh
# PASS requires: private 10.0.1.x resolution, TCP 5432, TLS (pg_stat_ssl.ssl=t),
# auth OK. A public IP in step 1 = STOP, public access stays enabled.
az network private-dns record-set list -g rg-flyt-production \
  -z privatelink.postgres.database.azure.com \
  --query "[].{name:name,a:aRecords[].ipv4Address}" -o json
```
