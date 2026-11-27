-- Service Areas: operating cities + zone operational controls + PostGIS geom

CREATE TYPE "OperatingCityStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'COMING_SOON', 'TEMPORARILY_SUSPENDED');
CREATE TYPE "ServiceZoneStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'COMING_SOON', 'TEMPORARILY_SUSPENDED', 'MAINTENANCE');

CREATE TABLE "operating_cities" (
    "id" VARCHAR(64) NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "state" VARCHAR(80) NOT NULL,
    "country" VARCHAR(80) NOT NULL DEFAULT 'India',
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
    "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
    "status" "OperatingCityStatus" NOT NULL DEFAULT 'ACTIVE',
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "radius_km" DOUBLE PRECISION NOT NULL DEFAULT 60,
    "boundary_geojson" TEXT,
    "launch_date" TIMESTAMPTZ(6),
    "accepting_bookings" BOOLEAN NOT NULL DEFAULT true,
    "supported_categories" JSONB,
    "supported_modes" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "operating_cities_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "operating_cities_code_key" ON "operating_cities"("code");
CREATE INDEX "operating_cities_status_idx" ON "operating_cities"("status");

-- Seed launch cities (idempotent)
INSERT INTO "operating_cities" (
  "id", "code", "name", "state", "country", "timezone", "currency", "status",
  "latitude", "longitude", "radius_km", "boundary_geojson", "accepting_bookings",
  "supported_modes", "created_at", "updated_at"
) VALUES
(
  'hyderabad', 'HYD', 'Hyderabad', 'Telangana', 'India', 'Asia/Kolkata', 'INR', 'ACTIVE',
  17.385, 78.4867, 60,
  '{"type":"Polygon","coordinates":[[[78.3,17.3],[78.55,17.3],[78.55,17.55],[78.3,17.55],[78.3,17.3]]]}',
  true, '["STANDARD","SHE","SILVER"]', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
),
(
  'kolkata', 'KOL', 'Kolkata', 'West Bengal', 'India', 'Asia/Kolkata', 'INR', 'ACTIVE',
  22.5726, 88.3639, 70,
  '{"type":"Polygon","coordinates":[[[88.15,22.25],[88.55,22.25],[88.55,23.05],[88.15,23.05],[88.15,22.25]]]}',
  true, '["STANDARD","SHE","SILVER"]', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
)
ON CONFLICT ("id") DO NOTHING;

ALTER TABLE "service_zones"
  ADD COLUMN IF NOT EXISTS "city_id" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "description" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "status" "ServiceZoneStatus" NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS "priority" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "center_lat" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "center_lng" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "area_sq_km" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "accepting_bookings" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "dispatch_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "scheduled_rides_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "operating_hours" JSONB,
  ADD COLUMN IF NOT EXISTS "supported_categories" JSONB,
  ADD COLUMN IF NOT EXISTS "supported_modes" JSONB,
  ADD COLUMN IF NOT EXISTS "restriction_reason" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "restriction_starts_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "restriction_ends_at" TIMESTAMPTZ(6);

-- Backfill city_id from known city display names
UPDATE "service_zones" SET "city_id" = 'hyderabad'
WHERE lower("city") IN ('hyderabad') AND "city_id" IS NULL;
UPDATE "service_zones" SET "city_id" = 'kolkata'
WHERE lower("city") IN ('kolkata') AND "city_id" IS NULL;
UPDATE "service_zones" SET "status" = CASE WHEN "is_active" THEN 'ACTIVE'::"ServiceZoneStatus" ELSE 'INACTIVE'::"ServiceZoneStatus" END
WHERE true;

ALTER TABLE "service_zones"
  ADD CONSTRAINT "service_zones_city_id_fkey"
  FOREIGN KEY ("city_id") REFERENCES "operating_cities"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX IF NOT EXISTS "service_zones_city_id_status_idx" ON "service_zones"("city_id", "status");
CREATE INDEX IF NOT EXISTS "service_zones_city_is_active_idx" ON "service_zones"("city", "is_active");

-- PostGIS polygon column for authoritative spatial queries
ALTER TABLE "service_zones" ADD COLUMN IF NOT EXISTS "geom" geography(Polygon, 4326);
CREATE INDEX IF NOT EXISTS "service_zones_geom_gix" ON "service_zones" USING GIST ("geom");

-- Sync geom from existing GeoJSON where present and valid
UPDATE "service_zones"
SET "geom" = ST_SetSRID(ST_GeomFromGeoJSON("boundary_geojson"), 4326)::geography
WHERE "boundary_geojson" IS NOT NULL
  AND "geom" IS NULL
  AND "boundary_geojson"::jsonb->>'type' = 'Polygon';

-- Derive center + area when geometry exists
UPDATE "service_zones"
SET
  "center_lat" = ST_Y(ST_Centroid("geom"::geometry)),
  "center_lng" = ST_X(ST_Centroid("geom"::geometry)),
  "area_sq_km" = ST_Area("geom") / 1000000.0
WHERE "geom" IS NOT NULL
  AND ("center_lat" IS NULL OR "center_lng" IS NULL OR "area_sq_km" IS NULL);
