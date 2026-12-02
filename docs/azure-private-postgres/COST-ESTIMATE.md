# Cost Estimate — Migration Runner

> Estimates only, Central India pay-as-you-go, verify in the Azure Pricing
> Calculator / what-if before approving. Nothing here was purchased.

| Item | Choice | Estimate (USD/mo) | Notes |
|---|---|---|---|
| VM | `Standard_B2s_v2` (2 vCPU / 8 GB), zone 3, Ubuntu 24.04 | ~55–75 | Cheapest size that survives `npm ci` + Prisma comfortably. `B2s_v2` was zone-restricted (1–2) at audit — confirm zone 3 / quota at deploy. Burstable credits are fine for a mostly-idle runner. |
| OS disk | 64 GB Premium_LRS, delete-with-VM | ~5–10 | Standard_LRS saves a few dollars; Premium chosen for npm I/O. |
| Egress NAT | Reuse existing `flyt-appservice-nat` | 0 incremental | Already paid for App Services. (A dedicated NAT Gateway + PIP would be ~$32+/mo — not recommended.) |
| Networking | Subnet/NSG/private DNS zone | ~0–1 | Private DNS zones are near-free; PE ~$7/mo when created (`flyt-postgres-private-endpoint`, $0.01/h + traffic). |
| Bastion (optional, default OFF) | Basic, only if enabled | ~$87+ (always-on) | Run Command avoids this entirely. |
| Monitoring | AMA extension free; Log Analytics per-GB | 0 until a workspace/DCR is approved | No LAW exists yet — creating one is a separate decision. |
| **Total (runner, as designed)** | | **~$60–85/mo** (+~$7 when the PE lands) | |

Cost controls: deallocate the VM outside migration windows (`az vm deallocate`)
— disk cost remains, compute stops; runner must be started before dispatching.
There is no per-migration Azure charge. GitHub self-hosted runner minutes are
not billed by GitHub.

Alternatives considered: GitHub-hosted runner + temporary firewall rule
(rejected: keeps public PostgreSQL), Azure Container Apps Job / Container
Instance inside the VNet (viable serverless runner host; rejected for now —
more moving parts than one small VM for a manual, low-frequency workflow, and
`prisma migrate deploy` + repo checkout fit the runner model directly).
