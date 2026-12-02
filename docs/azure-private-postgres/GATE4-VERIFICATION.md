# Gate 4 Verification — Method, Evidence, Restart Rule

Repeatable script: `infra/azure/migration-runner/verify-gate4.sh`
(exit 0 + `GATE4:RESULT:PASS` is the only VERIFIED outcome; a green
`/health` alone is supporting evidence, never Gate 4 proof).

## How each host is tested (Azure-supported, no secret handling)

| Host | Access method | Why it's safe |
|---|---|---|
| Runner VM | Azure Run Command (`az vm run-command invoke`), script delivered base64+`bash` | Azure AD/RBAC-audited control plane. Only a **dummy** credential is ever used in Run Command (proves DNS/TCP/server-response). Real auth happens inside the GitHub workflow, where the `production` secret is injected by GitHub — never typed by an operator. |
| `flyt-api` | `az webapp ssh` (Azure-tunneled SSH; Azure CLI negotiates auth internally) or Portal → Advanced Tools (Kudu) → SSH, signed in with Azure AD | No publishing credentials are retrieved or printed. `DATABASE_URL` is read from the app's own App Settings environment inside the session — it is never echoed (commands use `process.env` directly). |
| `flyt-worker` | Same as API. Worker `publicNetworkAccess=Disabled` may make SCM/SSH unreachable from the internet — then Gate 4 for the worker is recorded as NOT VERIFIED until an operator runs the same commands in an approved window (portal/diagnostic access arranged by Azure admins). Its VNet integration config is verified identically from ARM either way. | No temporary public-access toggle without explicit approval. |

## Commands run inside each host

```bash
getent hosts flyt-prod-postgres.postgres.database.azure.com   # MUST print 10.0.1.101
timeout 5 bash -c 'cat < /dev/null > /dev/tcp/flyt-prod-postgres.postgres.database.azure.com/5432' && echo tcp-open
# TLS + real auth + extensions, secret stays in env (prints only db name + ssl flag):
node - <<'NODE'
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient();
(async () => {
  const ssl = await p.$queryRawUnsafe('SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()');
  console.log('ssl=' + ssl[0].ssl);                       // MUST be true
  const ext = await p.$queryRawUnsafe("SELECT extname::text AS e FROM pg_extension WHERE extname IN ('postgis','uuid-ossp','pgcrypto')");
  console.log('extensions=' + ext.map(r => r.e).join(',')); // postgis,uuid-ossp,pgcrypto
  await p.$disconnect();
})().catch(e => { console.error(String(e.message).slice(0, 200)); process.exit(1); });
NODE
# On the runner checkout additionally: npx prisma validate && npx prisma migrate status
```

Expected public IP to watch for as a failure signature:
`74.225.187.228` (audited public address). Any resolution other than
`10.0.1.101` = FAIL, public access stays enabled.

## Connection-pool refresh (restart) rule

Existing Prisma pools keep old (possibly public-IP) connections alive, so a
host that connected before the private DNS zone existed can look healthy
while never having used the private path. Force fresh pools with an app
restart **only in an explicitly approved window**:

```bash
az webapp restart -g rg-flyt-production -n flyt-api     # approval required
az webapp restart -g rg-flyt-production -n flyt-worker  # approval required
```

Then re-run the in-host commands above (a *new* process must resolve +
connect). No restart was performed for the current Gate 4 round.

## Evidence recorded for the 2026-12-02 round

See the final Gate report (chat + SECURITY-CHECKLIST.md). Summary: runner
DNS/TCP verified pre- and post-PE (public → `10.0.1.101`); real-credential
auth on the runner is pending Gate 2 (GitHub-secret injection); API/Worker
in-host results are recorded per host, never inferred from `/health`.
