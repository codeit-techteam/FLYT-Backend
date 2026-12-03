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
No service was created and nothing appears in GitHub. Next step is
register-runner.sh (NOT a re-run of this installer) once a repo admin can
supply a short-lived registration token securely.
EOF
  exit 0
fi

# Registration is delegated to the idempotent register-runner.sh (same
# directory in git). It is the ONLY supported registration path: it refuses
# to re-download, skips already-registered runners, recovers partial state,
# and installs the systemd unit even though this install has no svc.sh
# (verified on flyt-migration-runner). Deliver both scripts to the VM.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -x "$SCRIPT_DIR/register-runner.sh" ]; then
  RUNNER_TOKEN="${RUNNER_TOKEN:-}" REPO_URL="$REPO_URL" RUNNER_NAME="$RUNNER_NAME" \
    RUNNER_LABELS="$RUNNER_LABELS" RUNNER_USER="$RUNNER_USER" RUNNER_HOME="$RUNNER_HOME" \
    RUNNER_EPHEMERAL="${RUNNER_EPHEMERAL:-false}" \
    bash "$SCRIPT_DIR/register-runner.sh"
else
  cat <<'EOF'
Prerequisites + runner binary are installed, but register-runner.sh was not
delivered alongside this script, so registration was NOT attempted.
Deliver infra/azure/migration-runner/register-runner.sh to the VM and run it
as root (it prompts hidden for the token, or accepts RUNNER_TOKEN from the
session environment). Do not improvise a svc.sh-based install: this runner
package has no svc.sh, and register-runner.sh installs the systemd unit.
EOF
  exit 1
fi
