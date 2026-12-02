#!/usr/bin/env bash
# Gate 4 — private PostgreSQL connectivity verification (repeatable, read-only).
#
# Run this ON the host being verified (runner VM / flyt-api / flyt-worker).
# It never prints DATABASE_URL, passwords, or tokens. It requires the approved
# secret to already be in the process environment (GitHub `production` secret
# on the runner; App Settings on App Services). Never pass secrets as
# arguments, and never paste them into Azure Run Command invocations.
#
# Evidence contract — every check prints GATE4:<CHECK>:PASS|FAIL and the
# script exits non-zero on the first failure. A host is Gate-4 VERIFIED only
# when the final line is: GATE4:RESULT:PASS
#
# Env:
#   EXPECTED_PG_IP   exact private IP the PG hostname must resolve to
#                    (default 10.0.1.101 — the audited private endpoint IP)
#   PG_HOSTNAME      override hostname (default: parsed from DATABASE_URL,
#                    else flyt-prod-postgres.postgres.database.azure.com)
#   DATABASE_URL     approved secret, environment only.
set -uo pipefail

EXPECTED_PG_IP="${EXPECTED_PG_IP:-10.0.1.101}"
FAIL=0
say() { printf '%s\n' "$*"; }
pass() { say "GATE4:$1:PASS${2:+ $2}"; }
fail() { say "GATE4:$1:FAIL${2:+ $2}"; FAIL=1; }

say "GATE4:EVIDENCE host=$(hostname) time_utc=$(date -u +%FT%TZ)"

# ---------------------------------------------------------------- hostname --
if [ -n "${DATABASE_URL:-}" ] && command -v node >/dev/null 2>&1; then
  PG_HOSTNAME="${PG_HOSTNAME:-$(node -e 'console.log(new URL(process.env.DATABASE_URL).hostname)' 2>/dev/null || echo '')}"
fi
PG_HOSTNAME="${PG_HOSTNAME:-flyt-prod-postgres.postgres.database.azure.com}"
say "GATE4:TARGET host=${PG_HOSTNAME} expected_ip=${EXPECTED_PG_IP}"

# --------------------------------------------------------------------- DNS --
RESOLVED="$(getent hosts "$PG_HOSTNAME" | awk '{print $1}' | head -1 || true)"
[ -z "$RESOLVED" ] && command -v node >/dev/null 2>&1 && \
  RESOLVED="$(node -e 'require("dns").lookup(process.argv[1],(e,a)=>{if(!e)console.log(a)})' "$PG_HOSTNAME" 2>/dev/null || true)"
if [ "$RESOLVED" = "$EXPECTED_PG_IP" ]; then
  pass DNS_PRIVATE "resolved=${RESOLVED}"
else
  fail DNS_PRIVATE "resolved=${RESOLVED:-<none>} expected=${EXPECTED_PG_IP} (public/other DNS = DO NOT disable public access)"
  say "GATE4:RESULT:FAIL dns"
  exit 1
fi

# --------------------------------------------------------------------- TCP --
if command -v nc >/dev/null 2>&1; then
  nc -vz -w 5 "$PG_HOSTNAME" 5432 >/dev/null 2>&1 && pass TCP_5432 || fail TCP_5432
else
  timeout 5 bash -c "cat < /dev/null > /dev/tcp/${PG_HOSTNAME}/5432" >/dev/null 2>&1 && pass TCP_5432 || fail TCP_5432
fi
[ "$FAIL" = 0 ] || { say "GATE4:RESULT:FAIL tcp"; exit 1; }

# -------------------------------------------------------------- TLS + auth --
# Prisma is the approved-secret path on every FLYT host that has the backend
# (runner checkout; App Service wwwroot). psql is used where a Prisma client
# is unavailable but psql exists. DATABASE_URL stays in the environment.
if [ -z "${DATABASE_URL:-}" ]; then
  fail AUTH "DATABASE_URL not present in this host environment (approved secret not injected here)"
  say "GATE4:RESULT:FAIL auth-not-configured"
  exit 1
fi

AUTH_OK=0
if command -v node >/dev/null 2>&1 && [ -f node_modules/@prisma/client/package.json ]; then
  if node - <<'NODE'
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient();
(async () => {
  const ssl = await p.$queryRawUnsafe('SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()');
  const who = await p.$queryRawUnsafe('SELECT current_database() AS db');
  if (ssl[0].ssl !== true) { console.error('ssl-not-true'); process.exit(2); }
  console.log(`prisma_auth_ok db=${who[0].db} ssl=true`);
  const ext = await p.$queryRawUnsafe(
    "SELECT extname::text AS e FROM pg_extension WHERE extname IN ('postgis','uuid-ossp','pgcrypto') ORDER BY 1");
  console.log(`extensions=${ext.map((r) => r.e).join(',')}`);
  await p.$disconnect();
})().catch(async (e) => { console.error(String(e.message || e).slice(0, 200)); try { await p.$disconnect(); } catch {} process.exit(1); });
NODE
  then
    pass TLS_AUTH_PRISMA "ssl=true (via PrismaClient, secret not printed)"
    AUTH_OK=1
  else
    fail TLS_AUTH_PRISMA "Prisma connection/TLS check failed (see redacted error above)"
  fi
fi

if [ "$AUTH_OK" = 0 ] && command -v psql >/dev/null 2>&1; then
  PG_PSQL_URL="$(node -e 'const u=new URL(process.env.DATABASE_URL);u.searchParams.delete("schema");u.searchParams.set("sslmode","require");console.log(u.toString())' 2>/dev/null || echo '')"
  if [ -n "$PG_PSQL_URL" ]; then
    SSL_LINE="$(PGSSLMODE=require psql "$PG_PSQL_URL" -v ON_ERROR_STOP=1 --no-psqlrc -At -c \
      "SELECT current_database()||' ssl='||(SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid())" 2>&1)" \
      && case "$SSL_LINE" in *ssl=true*) pass TLS_AUTH_PSQL "$SSL_LINE" ; AUTH_OK=1 ;; *) fail TLS_AUTH_PSQL "ssl not true: $SSL_LINE" ;; esac \
      || fail TLS_AUTH_PSQL "psql auth/TLS failed: $(printf '%s' "$SSL_LINE" | head -c 200)"
  fi
  unset PG_PSQL_URL
fi
[ "$AUTH_OK" = 1 ] || { say "GATE4:RESULT:FAIL tls-auth"; exit 1; }

# ------------------------------------------------------------------ Prisma --
if [ -f package.json ] && grep -q '"prisma:migrate:status"' package.json 2>/dev/null; then
  export DIRECT_URL="${DIRECT_URL:-$DATABASE_URL}"
  if npx prisma validate >/dev/null 2>&1; then pass PRISMA_VALIDATE; else fail PRISMA_VALIDATE; fi
  # Pending migrations are a Gate 5 input, not a connectivity failure: report only.
  npx prisma migrate status 2>&1 | sed 's/^/GATE4:PRISMA_STATUS: /' || \
    say "GATE4:PRISMA_STATUS: non-zero (pending migrations or error — Gate 5 decides)"
else
  say "GATE4:PRISMA:SKIP no backend checkout in $(pwd)"
fi

[ "$FAIL" = 0 ] && say "GATE4:RESULT:PASS" || say "GATE4:RESULT:FAIL checks"
exit "$FAIL"
