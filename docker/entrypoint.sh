#!/bin/sh
set -e

# Azure App Service / multi-instance deployments must run migrations from the
# dedicated GitHub Actions workflow (database-migrate.yml), not on every boot.
# Set RUN_MIGRATIONS_ON_START=true only for single-instance Docker Compose.
if [ "${RUN_MIGRATIONS_ON_START:-false}" = "true" ]; then
  echo "Running Prisma migrations (RUN_MIGRATIONS_ON_START=true)..."
  npx prisma migrate deploy
else
  echo "Skipping Prisma migrate on start (use database-migrate workflow / RUN_MIGRATIONS_ON_START=true)"
fi

echo "Starting application..."
exec "$@"
