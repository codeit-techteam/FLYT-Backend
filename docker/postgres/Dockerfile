# Native multi-arch Postgres + PostGIS for Apple Silicon and amd64 hosts.
# Avoids postgis/postgis:16-3.4 (amd64-only) crashing under QEMU on arm64 Macs.
FROM postgres:16-bookworm

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    postgresql-16-postgis-3 \
    postgresql-16-postgis-3-scripts \
  && rm -rf /var/lib/apt/lists/*
