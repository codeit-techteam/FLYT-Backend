#!/usr/bin/env bash
# Private PostgreSQL connectivity test — safe from: runner VM, flyt-api and
# flyt-worker (Kudu/SSH or a VNet host). READ-ONLY. Never prints the password
# or full connection string. Run it BEFORE disabling public access, from all
# three hosts, and keep the output with the change record.
#
# Usage: DATABASE_URL must already be set in the environment (App Settings on
# App Service; GitHub production-environment secret on the runner). Do not
# paste it on the command line (shell history / process lists).
set -euo pipefail

: "${DATABASE_URL:?Set DATABASE_URL in the environment (never as an argument)}"
command -v psql >/dev/null || { echo "FAIL: psql (postgresql-client) is not installed"; exit 1; }

# Parse host/port/db with Node (present on all FLYT hosts) without echoing creds.
read -r PG_HOST PG_PORT PG_DB PG_SSLMODE <<<"$(node -e '
  const u = new URL(process.env.DATABASE_URL);
  console.log(u.hostname, u.port || "5432", (u.pathname || "/postgres").slice(1), u.searchParams.get("sslmode") || "");
')"
export PG_HOST
# psql/libpq rejects Prisma-only query params (schema). Strip them into a
# private variable used for psql only; never printed.
PG_PSQL_URL="$(node -e '
  const u = new URL(process.env.DATABASE_URL);
  u.searchParams.delete("schema"); u.searchParams.set("sslmode", "require");
  console.log(u.toString());
')"
echo "Target host: ${PG_HOST}:${PG_PORT} db=${PG_DB} sslmode=${PG_SSLMODE:-<unset>}"
[ "$PG_SSLMODE" = "require" ] || [ "$PG_SSLMODE" = "verify-full" ] || \
  echo "WARN: sslmode is not require/verify-full — TLS must be enforced before production sign-off."

echo "== 1. DNS (must return ONE private 10.0.1.x address, not a public IP) =="
RESOLVED="$(getent hosts "$PG_HOST" | awk '{print $1}' | head -1 || true)"
if [ -z "$RESOLVED" ] && command -v python3 >/dev/null; then
  RESOLVED="$(python3 -c 'import socket,os;print(socket.gethostbyname(os.environ["PG_HOST"]))' PG_HOST="$PG_HOST" 2>/dev/null || true)"
fi
echo "Resolved: ${RESOLVED:-<resolution failed>}"
case "$RESOLVED" in
  10.*|172.1[6-9].*|172.2?.*|172.3[01].*|192.168.*) echo "DNS: PRIVATE address ✔" ;;
  "") echo "FAIL: hostname did not resolve from this host (private DNS zone/link missing?)"; exit 1 ;;
  *) echo "FAIL: hostname resolved to a NON-private address ($RESOLVED). Private endpoint/DNS is not effective here — DO NOT disable public access."; exit 1 ;;
esac

echo "== 2. TCP 5432 =="
if command -v nc >/dev/null; then nc -vz -w 5 "$PG_HOST" "$PG_PORT";
else timeout 5 bash -c "exec 3<>/dev/tcp/${PG_HOST}/${PG_PORT}" && echo "tcp open"; fi

echo "== 3. TLS + auth + extensions (read-only; password never printed) =="
SSL_LINE="$(PGSSLMODE=require psql "$PG_PSQL_URL" -v ON_ERROR_STOP=1 --no-psqlrc -At -c \
  "SELECT 'auth_ok user='||current_user||' db='||current_database()||' ssl='||(SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid());")"
echo "$SSL_LINE"
case "$SSL_LINE" in *ssl=true*) ;; *) echo "FAIL: connection is not using TLS (ssl != true)"; exit 1 ;; esac
psql "$PG_PSQL_URL" -v ON_ERROR_STOP=1 --no-psqlrc -At -c \
  "SELECT 'extension='||extname FROM pg_extension WHERE extname IN ('postgis','uuid-ossp','pgcrypto') ORDER BY 1;"
psql "$PG_PSQL_URL" -v ON_ERROR_STOP=1 --no-psqlrc -At -c "SELECT 'postgis='||PostGIS_Version();"
unset PG_PSQL_URL

echo "== 4. Prisma (only where the backend checkout exists) =="
if [ -f package.json ] && grep -q '"prisma:migrate:status"' package.json; then
  export DIRECT_URL="${DIRECT_URL:-$DATABASE_URL}"
  npx prisma validate
  # Pending migrations are NOT a connectivity failure (deploy applies them
  # next), so report the status without failing this preflight.
  npm run prisma:migrate:status || echo "NOTE: prisma migrate status non-zero (pending or unreachable) — deploy step will surface real errors."
else
  echo "Skipped: no FLYT-Backend checkout in $(pwd) (expected on App Service Kudu — use the runner for this step)."
fi
echo "PASS: private DNS + TCP + TLS + auth from host $(hostname)"
