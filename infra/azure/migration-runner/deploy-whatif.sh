#!/usr/bin/env bash
# FLYT migration-runner IaC: what-if by default. Deployment requires explicit
# approval env var. NEVER run with --mode Complete.
set -euo pipefail
cd "$(dirname "$0")"

RG="${AZURE_RESOURCE_GROUP:-rg-flyt-production}"
PARAMS="${PARAMETERS_FILE:-main.parameters.example.json}"
DEPLOYMENT_NAME="flyt-migration-runner-$(date -u +%Y%m%d%H%M)"

command -v az >/dev/null || { echo "azure-cli is required"; exit 1; }
[ -f "$PARAMS" ] || { echo "Parameters file not found: $PARAMS"; exit 1; }
if grep -q 'REPLACE_WITH' "$PARAMS"; then
  echo "Refusing: $PARAMS still contains REPLACE_WITH placeholders (SSH key / NAT id)."
  echo "Copy it outside git, fill real values there, and set PARAMETERS_FILE to that copy."
  exit 1
fi

echo "== Bicep build (validation only) =="
az bicep build --file main.bicep --stdout >/dev/null

echo "== What-if (no changes will be made) =="
az deployment group what-if \
  --resource-group "$RG" --name "$DEPLOYMENT_NAME" \
  --mode Incremental --template-file main.bicep --parameters "@$PARAMS"

if [ "${CONFIRM_DEPLOY_MIGRATION_RUNNER:-}" != "deploy-migration-runner-infra" ]; then
  cat <<'EOF'

STOP — what-if only. To deploy, a human approver must re-run with:
  CONFIRM_DEPLOY_MIGRATION_RUNNER=deploy-migration-runner-infra ./deploy-whatif.sh
Review the what-if diff first: no subnet/PostgreSQL/App Service may show as
Delete or Replace. createPostgresPrivateEndpoint must stay false unless the
private-endpoint change window was separately approved.
EOF
  exit 0
fi

echo "== Deploy (Incremental, approved) =="
az deployment group create \
  --resource-group "$RG" --name "$DEPLOYMENT_NAME" \
  --mode Incremental --template-file main.bicep --parameters "@$PARAMS" \
  --query '{name:name,state:properties.provisioningState,outputs:properties.outputs}' -o json
echo "Deployed. Next: install-github-runner.sh via Azure Run Command (see MIGRATION-RUNBOOK.md). Do not run production migrations yet."
