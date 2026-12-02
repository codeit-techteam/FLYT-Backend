#!/usr/bin/env bash
# Install the GitHub Actions self-hosted runner on flyt-migration-runner.
# Run as root ON THE VM, normally via Azure Run Command:
#   az vm run-command invoked with this script + a short-lived token supplied
#   through the RUNNER_TOKEN environment variable at invocation time.
#
# SECURITY (do not weaken):
# - Registration token is SHORT-LIVED (<=1h) and read from the environment,
#   never from argv (ps-visible), never written to disk/logs, never committed.
#   Mint one immediately before use:
#     gh api -X POST repos/codeit-techteam/FLYT-Backend/actions/runners/registration-token --jq .token
# - Runner executes as dedicated non-root user `actions-runner`, not root.
# - Register for ONE repo only. Never run untrusted fork/PR workflows on this
#   runner: the production workflow is workflow_dispatch-only and gated by the
#   GitHub `production` environment (required reviewers).
# - Prefer --ephemeral for a fresh runner per job where operations allow it;
#   a persistent runner must be patched + its work directory cleaned (below).
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/codeit-techteam/FLYT-Backend}"
RUNNER_NAME="${RUNNER_NAME:-flyt-migration-runner}"
RUNNER_LABELS="${RUNNER_LABELS:-flyt-production,migration-runner}"
RUNNER_USER="actions-runner"
RUNNER_HOME="/opt/actions-runner"
NODE_MAJOR="${NODE_MAJOR:-22}" # FLYT-Backend: engines >=20, production target Node 22, package-lock npm ci

[ "$(id -u)" = "0" ] || { echo "Run as root (via Azure Run Command)."; exit 1; }
if [ "${RUNNER_SKIP_REGISTRATION:-false}" != "true" ] && [ -z "${RUNNER_TOKEN:-}" ]; then
  echo "RUNNER_TOKEN is empty. Mint a short-lived registration token and pass it via the environment only,"
  echo "or set RUNNER_SKIP_REGISTRATION=true to install prerequisites only (no runner will appear in GitHub)."
  exit 1
fi
case "$REPO_URL" in
  https://github.com/codeit-techteam/FLYT-Backend) ;;
  *) echo "Refusing unexpected REPO_URL: $REPO_URL"; exit 1 ;;
esac

export DEBIAN_FRONTEND=noninteractive
# The runner NSG allows outbound 443 only (no HTTP). Ubuntu's Azure mirror
# defaults to http://, which would be denied, so rewrite apt sources to HTTPS
# (mirror verified to serve HTTPS) before updating. Idempotent.
for f in /etc/apt/sources.list.d/ubuntu.sources /etc/apt/sources.list; do
  [ -f "$f" ] || continue
  sed -i \
    -e 's|http://azure.archive.ubuntu.com|https://azure.archive.ubuntu.com|g' \
    -e 's|http://archive.ubuntu.com|https://archive.ubuntu.com|g' \
    -e 's|http://security.ubuntu.com|https://security.ubuntu.com|g' "$f"
done
apt-get update
# postgresql-client: psql connectivity/TLS checks. jq/curl/ca-certificates:
# runner bootstrap. unattended-upgrades: automatic security updates.
apt-get install -y --no-install-recommends \
  ca-certificates curl jq git sudo postgresql-client unattended-upgrades \
  libicu74 libssl3 zlib1g
dpkg-reconfigure -f noninteractive unattended-upgrades || true

# Node.js (NodeSource, HTTPS) — version must satisfy FLYT-Backend engines.
if ! node -v 2>/dev/null | grep -Eq "^v${NODE_MAJOR}\."; then
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash -
  apt-get install -y nodejs
fi
corepack enable || true # npm ships with Node; package-lock.json is the lockfile (npm ci in workflows).

id "$RUNNER_USER" >/dev/null 2>&1 || useradd -m -s /bin/bash "$RUNNER_USER"
mkdir -p "$RUNNER_HOME" /var/log/flyt-runner
chown "$RUNNER_USER:$RUNNER_USER" "$RUNNER_HOME" /var/log/flyt-runner

# Latest supported runner release (no token needed for release metadata).
RUNNER_VERSION="${RUNNER_VERSION:-$(curl -fsSL https://api.github.com/repos/actions/runner/releases/latest | jq -r .tag_name | sed 's/^v//')}"
[ -n "$RUNNER_VERSION" ] && [ "$RUNNER_VERSION" != "null" ] || { echo "Could not resolve runner version"; exit 1; }
TARBALL="actions-runner-linux-x64-${RUNNER_VERSION}.tar.gz"
if [ ! -x "$RUNNER_HOME/run.sh" ]; then
  curl -fsSL -o "/tmp/${TARBALL}" "https://github.com/actions/runner/releases/download/v${RUNNER_VERSION}/${TARBALL}"
  # GitHub publishes the SHA-256 next to the release asset; verify when present.
  curl -fsSL "https://github.com/actions/runner/releases/download/v${RUNNER_VERSION}/${TARBALL}.sha256" -o "/tmp/${TARBALL}.sha256" 2>/dev/null \
    && (cd /tmp && sha256sum -c "${TARBALL}.sha256") || echo "WARN: no published .sha256 asset; proceeding on HTTPS trust."
  sudo -u "$RUNNER_USER" tar -xzf "/tmp/${TARBALL}" -C "$RUNNER_HOME"
  rm -f "/tmp/${TARBALL}"
fi

if [ "${RUNNER_SKIP_REGISTRATION:-false}" = "true" ]; then
  cat <<EOF
Prerequisites installed: $(node -v), npm $(npm -v), $(psql --version), runner binary v${RUNNER_VERSION} (unregistered).
No service was created and nothing appears in GitHub. Re-run WITHOUT RUNNER_SKIP_REGISTRATION
and with a short-lived RUNNER_TOKEN once a repo admin can mint one.
EOF
  exit 0
fi

EPHEMERAL_FLAG=""
[ "${RUNNER_EPHEMERAL:-false}" = "true" ] && EPHEMERAL_FLAG="--ephemeral"

cd "$RUNNER_HOME"
# Token is expanded from env by root, passed to config, then unset. Config
# stores a runner credential (not this token) under .credentials (0600 dir).
sudo -u "$RUNNER_USER" ./config.sh --unattended --replace \
  --url "$REPO_URL" --token "$RUNNER_TOKEN" \
  --name "$RUNNER_NAME" --labels "$RUNNER_LABELS" --work _work $EPHEMERAL_FLAG
unset RUNNER_TOKEN

./svc.sh install "$RUNNER_USER"
# svc.sh generates actions.runner.*.service; force restart-on-failure.
SVC="$(systemctl list-unit-files 'actions.runner.*' --no-legend | awk '{print $1}' | head -1)"
[ -n "$SVC" ] || { echo "Runner systemd service not found after svc.sh install"; exit 1; }
mkdir -p "/etc/systemd/system/${SVC}.d"
cat > "/etc/systemd/system/${SVC}.d/flyt-hardening.conf" <<'EOF'
[Service]
Restart=always
RestartSec=10
# Runner jobs need network + npm caches; do not over-sandbox (breaks npm ci).
NoNewPrivileges=true
PrivateTmp=true
EOF
systemctl daemon-reload
./svc.sh start
./svc.sh status || true

cat <<EOF
Runner '${RUNNER_NAME}' installed as ${RUNNER_USER} with labels: self-hosted,linux,x64,${RUNNER_LABELS}
Verify in GitHub: repo Settings > Actions > Runners (must show Idle, never run a test production migration).
Cleanup duty (persistent runner): patch monthly, and after any suspicious job run
  sudo -u ${RUNNER_USER} rm -rf ${RUNNER_HOME}/_work/*  and re-register if compromise is suspected.
EOF
