#!/usr/bin/env bash
# Register the EXISTING GitHub Actions runner on flyt-migration-runner (Gate 2).
#
# Idempotent. Uses the binary already installed at /opt/actions-runner —
# this script NEVER downloads a runner, creates a VM, or touches Azure or
# PostgreSQL. Re-running it on a registered runner only re-verifies the
# systemd service and exits 0 (no token needed, nothing re-registered).
#
# Token hygiene (do not weaken):
# - The token is accepted ONLY via the RUNNER_TOKEN environment variable or
#   an interactive hidden prompt (read -s) on a terminal. It is never taken
#   from a command-line argument, never typed into a shell command line
#   (so it cannot land in shell history), never written to a file, and never
#   printed. xtrace is forced off and the variable is unset on exit.
# - GitHub's own config.sh requires the token as ITS argument; that is the
#   single unavoidable exposure, visible only to processes on this VM for
#   the seconds registration takes. Do not run other users' code then.
# - Registration tokens expire within 1 hour. Mint one immediately before
#   running this script. Never screenshot, paste, or commit one.
#
# Run as root ON THE VM. Token delivery, safest first:
#   A. Encrypted: `./register-runner.sh --prepare-token-key` on the VM prints
#      a one-time PUBLIC key. The admin encrypts the token with it locally;
#      only ciphertext (RUNNER_TOKEN_ENCRYPTED_B64) crosses Azure Run Command
#      — safe in arguments/logs. The private key never leaves the VM and is
#      shredded after registration.
#   B. Interactive hidden prompt / RUNNER_TOKEN session env on the VM (see
#      docs/azure-private-postgres/MIGRATION-RUNBOOK.md Gate 2).
# Azure Run Command itself must never carry a plaintext token.
set -euo pipefail
set +x
umask 077

REPO_URL="${REPO_URL:-https://github.com/codeit-techteam/FLYT-Backend}"
RUNNER_NAME="${RUNNER_NAME:-flyt-migration-runner}"
CUSTOM_LABELS="${RUNNER_LABELS:-flyt-production,migration-runner}"
RUNNER_USER="${RUNNER_USER:-actions-runner}"
RUNNER_HOME="${RUNNER_HOME:-/opt/actions-runner}"
UNIT="actions.runner.codeit-techteam-FLYT-Backend.${RUNNER_NAME}.service"
TOKEN_VALUE=""

cleanup() { TOKEN_VALUE=""; unset RUNNER_TOKEN || true; }
trap cleanup EXIT

[ "$(id -u)" = "0" ] || { echo "Run as root on the VM."; exit 1; }

# One-time keypair for encrypted token delivery (mode A). Public key is safe
# to print/copy; private key is root-only on the VM and deleted after use.
KEY_DIR="/root/.flyt-runner-registration"
if [ "${1:-}" = "--prepare-token-key" ]; then
  mkdir -p "$KEY_DIR" && chmod 700 "$KEY_DIR"
  [ -f "$KEY_DIR/key.pem" ] || openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out "$KEY_DIR/key.pem" 2>/dev/null
  chmod 600 "$KEY_DIR/key.pem"
  openssl pkey -in "$KEY_DIR/key.pem" -pubout 2>/dev/null
  echo "--- Send the admin ONLY the public key above. They return ciphertext, never a plaintext token."
  exit 0
fi
case "$REPO_URL" in
  https://github.com/codeit-techteam/FLYT-Backend) ;;
  *) echo "Refusing unexpected REPO_URL: $REPO_URL"; exit 1 ;;
esac
id "$RUNNER_USER" >/dev/null 2>&1 || { echo "Runner user $RUNNER_USER does not exist (prerequisites missing)."; exit 1; }
for f in config.sh run.sh bin/Runner.Listener; do
  [ -e "$RUNNER_HOME/$f" ] || { echo "Missing $RUNNER_HOME/$f — existing installation is incomplete. Do NOT re-download over it; escalate."; exit 1; }
done
[ "$(stat -c %U "$RUNNER_HOME")" = "$RUNNER_USER" ] || \
  echo "WARN: $RUNNER_HOME is not owned by $RUNNER_USER (continuing; config runs as $RUNNER_USER)."

unit_exists() { systemctl list-unit-files "$UNIT" 2>/dev/null | grep -q "$UNIT"; }

ensure_service() {
  if [ -x "$RUNNER_HOME/svc.sh" ]; then
    # Official path when svc.sh is present (it is NOT on this VM's install).
    if ! unit_exists; then (cd "$RUNNER_HOME" && ./svc.sh install "$RUNNER_USER"); fi
  elif ! unit_exists; then
    # svc.sh absent (verified on this VM): install the equivalent unit that
    # svc.sh would generate. run.sh is the runner's documented entrypoint.
    cat > "/etc/systemd/system/${UNIT}" <<EOF
[Unit]
Description=GitHub Actions Runner (${RUNNER_NAME})
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=${RUNNER_HOME}/run.sh
User=${RUNNER_USER}
WorkingDirectory=${RUNNER_HOME}
Environment=HOME=/home/${RUNNER_USER}
KillMode=process
KillSignal=SIGTERM
TimeoutStopSec=5min
Restart=always
RestartSec=10
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
    chmod 644 "/etc/systemd/system/${UNIT}"
  fi
  systemctl daemon-reload
  systemctl enable "$UNIT" >/dev/null 2>&1 || true
  systemctl restart "$UNIT"
  for _ in 1 2 3 4 5 6; do
    systemctl is-active --quiet "$UNIT" && break
    sleep 5
  done
  systemctl is-active "$UNIT"
}

# ------------------------------------------------------------ state check --
registered_ok=0
if [ -f "$RUNNER_HOME/.runner" ] && command -v python3 >/dev/null 2>&1; then
  if sudo -u "$RUNNER_USER" python3 - "$RUNNER_HOME/.runner" "$REPO_URL" "$RUNNER_NAME" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
url = (d.get("gitHubUrl") or "").rstrip("/")
sys.exit(0 if url == sys.argv[2] and d.get("agentName") == sys.argv[3] else 1)
PY
  then registered_ok=1; fi
fi

if [ "$registered_ok" = "1" ]; then
  echo "Already registered as '${RUNNER_NAME}' for ${REPO_URL}. Verifying service only (no token used)."
  ensure_service
  systemctl --no-pager --lines=0 status "$UNIT" | head -8
  echo "REGISTER:ALREADY-REGISTERED service=${UNIT}"
  exit 0
fi

# ------------------------------------------- recover incomplete local state --
PARTIAL=0
for f in .runner .credentials .credentials_rsaparams; do
  [ -e "$RUNNER_HOME/$f" ] && PARTIAL=1
done
if [ "$PARTIAL" = "1" ]; then
  echo "Incomplete/corrupt local registration detected (no valid .runner)."
  unit_exists && systemctl stop "$UNIT" || true
  BACKUP_DIR="/var/backups/flyt-runner-registration/$(date -u +%Y%m%dT%H%M%SZ)"
  mkdir -p "$BACKUP_DIR" && chmod 700 "$BACKUP_DIR"
  for f in .runner .credentials .credentials_rsaparams; do
    [ -e "$RUNNER_HOME/$f" ] && mv "$RUNNER_HOME/$f" "$BACKUP_DIR/"
  done
  echo "Partial files quarantined to ${BACKUP_DIR} (root-only). If GitHub lists an offline"
  echo "runner named '${RUNNER_NAME}', an admin must delete that entry (or set RUNNER_REPLACE=true)."
fi

# ---------------------------------------------------------------- token in --
if [ -n "${RUNNER_TOKEN_ENCRYPTED_B64:-}" ]; then
  [ -f "$KEY_DIR/key.pem" ] || { echo "Encrypted token supplied but $KEY_DIR/key.pem is missing (run --prepare-token-key first)."; exit 1; }
  TOKEN_VALUE="$(printf '%s' "$RUNNER_TOKEN_ENCRYPTED_B64" | base64 -d | \
    openssl pkeyutl -decrypt -inkey "$KEY_DIR/key.pem" -pkeyopt rsa_padding_mode:oaep 2>/dev/null)" \
    || { echo "Token decryption failed (wrong key or corrupt ciphertext)."; exit 1; }
  unset RUNNER_TOKEN_ENCRYPTED_B64
  rm -rf "$KEY_DIR" # one-time key: shredded immediately after decryption
  echo "Token received via one-time encrypted delivery (ciphertext only crossed Run Command)."
elif [ -n "${RUNNER_TOKEN:-}" ]; then
  TOKEN_VALUE="$RUNNER_TOKEN"
  unset RUNNER_TOKEN
elif [ -t 0 ]; then
  read -r -s -p "Short-lived GitHub runner registration token (input hidden): " TOKEN_VALUE
  echo
else
  cat <<'EOF'
ERROR: No registration token available and stdin is not a terminal.
Secure options (pick one, never put the token in a command line / chat / file):
  A. Encrypted delivery: run `./register-runner.sh --prepare-token-key` here,
     give the admin the printed PUBLIC key; they return base64 ciphertext;
     re-run with RUNNER_TOKEN_ENCRYPTED_B64=<ciphertext> in the session env.
  B. Interactive session on the VM (Azure portal SSH/Bastion arranged by an
     admin), then: ./register-runner.sh  (hidden prompt), or export
     RUNNER_TOKEN once in that session (typed, never echoed) and run it.
A repo admin mints the token at
  github.com/codeit-techteam/FLYT-Backend/settings/actions/runners/new
or: gh api -X POST repos/codeit-techteam/FLYT-Backend/actions/runners/registration-token
It expires within 1 hour. The token photographed/screenshot earlier is dead.
EOF
  exit 1
fi
[ "${#TOKEN_VALUE}" -ge 10 ] || { echo "Token looks empty/too short — refusing."; exit 1; }

REPLACE_FLAG=""
{ [ "${RUNNER_REPLACE:-false}" = "true" ] || [ "$PARTIAL" = "1" ]; } && REPLACE_FLAG="--replace"
EPHEMERAL_FLAG=""
if [ "${RUNNER_EPHEMERAL:-false}" = "true" ]; then
  EPHEMERAL_FLAG="--ephemeral"
  echo "NOTE: ephemeral runner requested — it de-registers after one job and the"
  echo "systemd service must NOT be auto-restarted into a dead registration."
fi

cd "$RUNNER_HOME"
sudo -u "$RUNNER_USER" -H ./config.sh --unattended \
  --url "$REPO_URL" --token "$TOKEN_VALUE" \
  --name "$RUNNER_NAME" --labels "$CUSTOM_LABELS" --work _work \
  $REPLACE_FLAG $EPHEMERAL_FLAG
TOKEN_VALUE=""

[ -f "$RUNNER_HOME/.runner" ] || { echo "config.sh finished but .runner is missing — registration failed."; exit 1; }

# Token must not appear in the runner journal/config logs.
if journalctl -u "$UNIT" --no-pager 2>/dev/null | grep -q 'registration-token\|--token'; then
  echo "WARN: possible token reference in journal — inspect before proceeding."
fi

if [ "${RUNNER_EPHEMERAL:-false}" = "true" ]; then
  echo "Ephemeral runner configured. Start ONE job session with: sudo -u ${RUNNER_USER} ${RUNNER_HOME}/run.sh"
  echo "REGISTER:OK-EPHEMERAL name=${RUNNER_NAME} repo=${REPO_URL} labels=self-hosted,linux,x64,${CUSTOM_LABELS}"
  exit 0
fi

ensure_service
systemctl --no-pager --lines=0 status "$UNIT" | head -8
echo "REGISTER:OK name=${RUNNER_NAME} repo=${REPO_URL} labels=self-hosted,linux,x64,${CUSTOM_LABELS}"
echo "Verify in GitHub: Settings > Actions > Runners must show '${RUNNER_NAME}' as Idle."
echo "Reboot proof is a separate, scheduled test (systemd unit is enabled above)."
