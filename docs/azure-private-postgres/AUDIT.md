# FLYT — Azure Private PostgreSQL & Migration Runner Audit

**Date:** 2026-12-02 · **Scope:** live Azure read-only audit (`az`, subscription
`238be5bc…`, `rg-flyt-production`, Central India) + all four FLYT repos.
**Nothing in Azure was created, changed, or deleted for this audit.** (The runner VM was deployed later the same day under explicit Gate 1 approval — see MIGRATION-RUNBOOK.md Gate 1 record; PostgreSQL/App Services were not changed.)
No production migration was run.

## Verdict up front

**Do NOT uncheck "Allow public access" yet.** Today `flyt-api`/`flyt-worker`
reach PostgreSQL over its **public** endpoint through a NAT egress IP that is
firewall-allow-listed. Private Link is supported by the server but is **not
configured**: there is no PostgreSQL private endpoint, and the private DNS
zone that exists has **no A record**. Disabling public access now would take
the live API and worker down. The safe sequence is in
`DISABLE-PUBLIC-ACCESS-RUNBOOK.md`.

## Target architecture

```mermaid
flowchart LR
  GH["GitHub Actions<br/>environment: production<br/>required reviewers"] -->|"workflow_dispatch only<br/>confirm=migrate-production"| R
  subgraph VNET["rg-flyt-production-vnet — 10.0.0.0/24 + 10.0.1.0/24"]
    R["flyt-migration-runner VM (NEW)<br/>10.0.1.128/27 · no public IP<br/>labels: flyt-production, migration-runner"]
    APPSVC["flyt-appservice-integration 10.0.1.0/26<br/>flyt-api + flyt-worker (already integrated)<br/>NAT egress 20.192.11.126"]
    PE["flyt-private-endpoints-subnet 10.0.1.96/27<br/>Redis PE 10.0.1.100 today<br/>+ PostgreSQL PE (PROPOSED)"]
    R -->|"5432, NSG: VirtualNetwork only"| PE
    APPSVC -->|"5432 once privatelink DNS is live"| PE
    PE --> PG
  end
  PG["flyt-prod-postgres<br/>PG16 · Standard_D2ads_v6<br/>TODAY: public Enabled, private: none<br/>GOAL: public Disabled after tests pass"]
  GH -. "runner service (443 out, via shared NAT)" .-> NAT["flyt-appservice-nat (existing)"]
  R --- NAT
```

## 1. VNet & subnets (live)

`rg-flyt-production-vnet`, address space `10.0.0.0/24`, `10.0.1.0/24`.
**No NSGs and no route tables exist anywhere in the resource group today.**

| Subnet | Prefix | Delegation / use | Note |
|---|---|---|---|
| `default` | `10.0.0.0/24` | `Microsoft.DBforPostgreSQL/flexibleServers` | Whole first /24, delegated, apparently unused by the (public) server |
| `flyt-appservice-integration` | `10.0.1.0/26` | `Microsoft.Web/serverFarms`, NAT `flyt-appservice-nat` attached | Both App Services integrate here |
| `flyt-postgres-subnet` | `10.0.1.64/27` | `Microsoft.DBforPostgreSQL/flexibleServers` | Delegated-subnet remnant; server is **not** in it |
| `flyt-private-endpoints-subnet` | `10.0.1.96/27` | Redis PE (`10.0.1.100`) | Proposed home for the PostgreSQL PE |

**Free:** `10.0.1.128/25`. Proposed: runner `10.0.1.128/27`; keep
`10.0.1.160/27` spare; reserve `10.0.1.192/26` for a future
`AzureBastionSubnet`. No overlap with anything above. Creating the runner
subnet modifies no existing subnet.

## 2. PostgreSQL networking (live) — the critical part

| Check | Live result |
|---|---|
| `publicNetworkAccess` | **`Enabled`** |
| `network.delegatedSubnetResourceId` | **null** (not VNet-integrated) |
| `network.privateDnsZoneArmResourceId` | **null** |
| Private endpoint connections | **none** (`privateEndpointConnections: []`) |
| Private Link support | **Yes** — `privateLinkResources: postgresqlServer`, required zone `privatelink.postgres.database.azure.com` |
| `azure.extensions` | `POSTGIS,UUID-OSSP,PGCRYPTO` ✔ (22 migrations already applied; see deployment audit) |
| Public DNS from Mac | `flyt-prod-postgres.postgres.database.azure.com` → CNAME → **public `74.225.187.228`** |
| Firewall rules (16) | `AppServiceNAT 20.192.11.126`; `appsvc1–8` + duplicate `appsvcx1–6` (8 unique App Service outbound IPs); `ClientIPAddress_2026-12-1_18-4-39 223.223.141.93` (Mac) |

Private DNS zones in the RG:

| Zone | VNet link | Records | Serves what? |
|---|---|---|---|
| `flyt-prod-postgres.private.postgres.database.azure.com` | yes | **SOA only** | Nothing today — this is the *delegated-subnet* zone naming. It does **not** make `…postgres.database.azure.com` resolve privately, and it is the wrong zone for a private endpoint. Do not delete it without checking for references; do not rely on it either. |
| `privatelink.redis.azure.net` | yes | `flyt-prod-redis.centralindia → 10.0.1.100` | Redis PE ✔ |
| `privatelink.postgres.database.azure.com` | — | — | **Does not exist. Must be created with the PostgreSQL PE** (Bicep flag, approval-gated). |

## 3. App Services (live)

| | `flyt-api` | `flyt-worker` |
|---|---|---|
| State / Always On / HTTPS-only | Running / true / true | Running / true / true |
| VNet integration | `flyt-appservice-integration`, `vnetRouteAllEnabled=true`, `WEBSITE_VNET_ROUTE_ALL=1` | same |
| Public access | Enabled | **Disabled** (deploy workflow toggles it for SCM — existing, accepted) |
| Health path | `/health/ready` | `/health` |
| DB path **today** | VNet → NAT `20.192.11.126` → **public** Postgres (firewall rule `AppServiceNAT`) | same |

So §8 of the brief is *half done*: integration + route-all + private Redis
already work; only PostgreSQL still hairpins to the public endpoint. Once the
PE + `privatelink` zone exist, both apps resolve privately **with no App
Service change** (Azure DNS is VNet-wide). Redis: Managed Redis
`Balanced_B0`, `publicNetworkAccess=Disabled`, PE in place — no change needed.

## 4. Resource inventory (live, abbreviated)

Present: `flyt-api`, `flyt-worker`, `flyt-prod-plan`, `flyt-prod-postgres`,
`flyt-prod-redis` + PE/NIC, `flytproductionacr`, `flytproductionstorage`,
`oidc-msi-8d40`, `flyt-api-id-a9a1`, NAT GW + PIP, both DNS zones, VNet,
worker Application Insights.
**Absent:** any VM, Bastion, Key Vault, Log Analytics workspace, NSG, route
table, Azure Firewall. (Hence: runner management = Azure Run Command by
default; secrets = GitHub `production` environment, see ENV-AND-SECRETS.md.)

## 5. Repositories & workflows

- **FLYT-Backend** (`codeit-techteam/FLYT-Backend`, origin): Node **22**
  (`engines>=20`), npm + `package-lock.json`, Prisma 6.5,
  `prisma:migrate:deploy = prisma migrate deploy`, 22 migration dirs,
  datasource `url=DATABASE_URL, directUrl=DIRECT_URL`, `sslmode=require`
  already in the production URLs (hostnames only inspected; no secrets printed).
  Existing `database-migrate.yml` already had: `production` environment,
  `migrate-production` confirmation, destructive-SQL scan, extension check,
  shared concurrency group — **but** `runs-on: ${{ vars.MIGRATION_RUNNER ||
  'ubuntu-latest' }}`, i.e. it silently falls back to a public hosted runner.
  That fallback is removed in the new `production-database-migrate.yml`.
  GitHub environment `production` exists (an environment oddly named
  `DATABASE_URL` also exists — harmless, clean up in GitHub UI if unused).
  Listing repo runners via API returned 403 for the current `gh` login —
  runner registration must be verified in the GitHub UI, not assumed.
- **FLYT, FLYT-Pilot, FLYT-ADMIN:** no `.github/workflows`, no Azure IaC, no
  migration surface. Correctly untouched. (Expo rules read: routes/theme
  conventions there are irrelevant to this infra task; no Expo code changed.)
- **Existing IaC:** none anywhere (no Bicep/Terraform). Bicep is therefore the
  right new choice, scoped to `infra/azure/migration-runner/`.

## 6. VM sizing (live SKU check, Central India)

`Standard_B2s_v2`, `Standard_D2s_v5`, `Standard_D2as_v5` are present but
**zone-restricted (zones 1–2) for this subscription** → Bicep defaults to
`Standard_B2s_v2` in **zone 3** (operator must re-run
`az vm list-skus -l centralindia --resource-type virtualMachines` at deploy
time; quota output returned empty and must be confirmed in what-if/portal).
Estimate: COST-ESTIMATE.md. `az vm list-usage` returned no rows — treat quota
as **unverified**, not as zero.

## 6b. Deployment preview actually run (what-if, read-only)

`az bicep build` passes (Bicep 0.49.2). `az deployment group what-if`
(Incremental, dummy SSH key in a throwaway `/tmp` parameter file) was run
twice against the live resource group:

- Runner only: **Create** VM, NIC, NSG, `flyt-migration-runner-subnet`;
  everything existing shows **Ignore** — no Delete/Replace/Modify.
- With `createPostgresPrivateEndpoint=true`: additionally **Create**
  `privatelink.postgres.database.azure.com`, its VNet link, the PostgreSQL
  private endpoint, and its DNS zone group. Still create-only.

First what-if attempt failed preflight on NSG rule descriptions >140 chars —
fixed and re-validated. Ubuntu image check: `ubuntu-24_04-lts` SKU `server`
is x64 Gen2 (`server-gen1` is the Gen1 SKU), matching the Bicep default.

## 7. What was implemented in this change (repo only)

See FINAL status table in the PR description / `index` below. In short:
Bicep (runner subnet/NSG/VM/identity, approval-gated PE+DNS), runner install
script, private-connectivity test script, what-if deploy script, the new
private-runner workflow, and the docs in this folder. **No Azure resource was
created or modified; no workflow was run; no migration was executed.**

## Doc index

| Doc | Covers |
|---|---|
| `PRIVATE-DNS-GUIDE.md` | Why the current zone doesn't work; PE + `privatelink` zone design |
| `APP-SERVICE-VNET-GUIDE.md` | Verifying api/worker private Postgres + Redis (no re-integration needed) |
| `MIGRATION-RUNBOOK.md` | Runner registration → first approved migration → recovery |
| `DISABLE-PUBLIC-ACCESS-RUNBOOK.md` | Firewall cleanup + disabling public access, with verification gates |
| `ROLLBACK-RUNBOOK.md` | Undoing each step (runner, PE, DNS, public-access change) |
| `ENV-AND-SECRETS.md` | Secret/auth design (GitHub env secrets now; Key Vault + MI option) |
| `SECURITY-CHECKLIST.md` | §11 operational security + test matrix (§12) with honest statuses |
| `COST-ESTIMATE.md` | VM/NAT/Bastion cost estimate and how to verify |
