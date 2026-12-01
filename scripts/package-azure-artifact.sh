#!/usr/bin/env bash
# Assemble a Linux-ready Azure App Service zip.
# Run this on ubuntu-latest in GitHub Actions. A macOS zip will contain the
# wrong native binaries for Azure and must not be deployed.
#
# Usage: ./scripts/package-azure-artifact.sh api|worker
set -euo pipefail

ROLE="${1:-}"
if [[ "${ROLE}" != "api" && "${ROLE}" != "worker" ]]; then
  echo "Usage: $0 api|worker" >&2
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAGE="${ROOT}/.azure-deploy"
ZIP="${ROOT}/flyt-${ROLE}.zip"

if [[ ! -f "${ROOT}/dist/server.js" || ! -f "${ROOT}/dist/workers/index.js" ]]; then
  echo "dist/ is missing. Run npm run build before packaging." >&2
  exit 1
fi

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "WARNING: packaging on $(uname -s). Deploy only artifacts built on Linux (GitHub Actions ubuntu-latest)." >&2
fi

rm -rf "${STAGE}"
mkdir -p "${STAGE}/scripts"
rm -f "${ZIP}"

# prisma generate reads env() in schema.prisma and does not open a connection.
export DATABASE_URL="${DATABASE_URL:-postgresql://ci:ci@127.0.0.1:5432/ci?schema=public}"
export DIRECT_URL="${DIRECT_URL:-${DATABASE_URL}}"

cp "${ROOT}/package.json" "${ROOT}/package-lock.json" "${STAGE}/"
cp -R "${ROOT}/dist" "${STAGE}/dist"
cp -R "${ROOT}/prisma" "${STAGE}/prisma"

if [[ "${ROLE}" == "api" ]]; then
  cp "${ROOT}/openapi.yaml" "${STAGE}/"
  cp "${ROOT}/scripts/smoke-api.mjs" "${STAGE}/scripts/"
  rm -rf "${STAGE}/dist/workers"
else
  cp "${ROOT}/scripts/smoke-worker.mjs" "${STAGE}/scripts/"
  rm -f "${STAGE}/dist/server.js"
fi

PRISMA_VERSION="$(node -p "require('${ROOT}/package-lock.json').packages['node_modules/prisma'].version")"

(
  cd "${STAGE}"
  npm ci --omit=dev
  npm install --no-save --no-package-lock "prisma@${PRISMA_VERSION}"
  npx prisma generate
  test -d node_modules/@prisma/client
  test -d node_modules/.prisma
  test -d node_modules/argon2
  rm -f .env .env.* .npmrc
)

if [[ "${ROLE}" == "api" ]]; then
  test -f "${STAGE}/dist/server.js"
  test ! -e "${STAGE}/dist/workers/index.js"
else
  test -f "${STAGE}/dist/workers/index.js"
  test -f "${STAGE}/dist/workers/health-server.js"
  test ! -e "${STAGE}/dist/server.js"
  if grep -q "initSocketGateway" "${STAGE}/dist/workers/index.js"; then
    echo "Worker bundle must not start Socket.IO" >&2
    exit 1
  fi
fi

(
  cd "${STAGE}"
  zip -qr "${ZIP}" . -x "*.map" -x "*/.DS_Store" -x "*/__tests__/*"
)

node --input-type=module -e "
import { execFileSync } from 'node:child_process';
const zip = process.argv[1];
const listing = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' });
const bad = listing.split('\n').filter((name) => {
  const base = name.split('/').pop() ?? '';
  return base === '.env' || base.startsWith('.env.') || base === '.npmrc' || base === 'id_rsa' || base === 'credentials.json';
});
if (bad.length) {
  console.error('Refusing artifact that contains sensitive paths:');
  for (const name of bad) console.error(name);
  process.exit(1);
}
console.log('Artifact secret scan OK (' + listing.split('\n').filter(Boolean).length + ' files)');
" "${ZIP}"

ls -lh "${ZIP}"
rm -rf "${STAGE}"
echo "Wrote ${ZIP}"
