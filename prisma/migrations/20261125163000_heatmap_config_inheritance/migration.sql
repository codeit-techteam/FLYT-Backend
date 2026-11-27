-- HeatMap configuration inheritance.
-- Adds scope, nullable overrides, version, and audit metadata.
-- Existing rows are kept. Duplicate scope keys keep the newest row only.

CREATE TYPE "HeatmapConfigScope" AS ENUM ('GLOBAL', 'CITY', 'ZONE', 'CATEGORY');

ALTER TABLE "heatmap_configurations"
  ADD COLUMN "scope" "HeatmapConfigScope",
  ADD COLUMN "scope_key" VARCHAR(160),
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "created_by_admin_id" UUID;

UPDATE "heatmap_configurations"
SET
  "scope" = CASE
    WHEN "category_id" IS NOT NULL THEN 'CATEGORY'::"HeatmapConfigScope"
    WHEN "zone_id" IS NOT NULL THEN 'ZONE'::"HeatmapConfigScope"
    ELSE 'CITY'::"HeatmapConfigScope"
  END,
  "scope_key" = CASE
    WHEN "category_id" IS NOT NULL AND "zone_id" IS NOT NULL
      THEN 'zone-category:' || "zone_id"::text || ':' || "category_id"::text
    WHEN "category_id" IS NOT NULL
      THEN 'city-category:' || "city_id" || ':' || "category_id"::text
    WHEN "zone_id" IS NOT NULL
      THEN 'zone:' || "zone_id"::text
    ELSE 'city:' || "city_id"
  END
WHERE "scope_key" IS NULL;

WITH ranked AS (
  SELECT
    "id",
    ROW_NUMBER() OVER (
      PARTITION BY "scope_key"
      ORDER BY "updated_at" DESC, "created_at" DESC, "id" DESC
    ) AS rn
  FROM "heatmap_configurations"
  WHERE "scope_key" IS NOT NULL
)
DELETE FROM "heatmap_configurations"
WHERE "id" IN (SELECT "id" FROM ranked WHERE rn > 1);

ALTER TABLE "heatmap_configurations"
  ALTER COLUMN "scope" SET NOT NULL,
  ALTER COLUMN "scope_key" SET NOT NULL;

DROP INDEX IF EXISTS "heatmap_configurations_city_zone_category_key";

CREATE UNIQUE INDEX "heatmap_configurations_scope_key_key"
  ON "heatmap_configurations" ("scope_key");

ALTER TABLE "heatmap_configurations"
  ALTER COLUMN "city_id" DROP NOT NULL,
  ALTER COLUMN "resolution" DROP NOT NULL,
  ALTER COLUMN "resolution" DROP DEFAULT,
  ALTER COLUMN "demand_window_seconds" DROP NOT NULL,
  ALTER COLUMN "demand_window_seconds" DROP DEFAULT,
  ALTER COLUMN "pilot_freshness_seconds" DROP NOT NULL,
  ALTER COLUMN "pilot_freshness_seconds" DROP DEFAULT,
  ALTER COLUMN "green_threshold" DROP NOT NULL,
  ALTER COLUMN "green_threshold" DROP DEFAULT,
  ALTER COLUMN "yellow_threshold" DROP NOT NULL,
  ALTER COLUMN "yellow_threshold" DROP DEFAULT,
  ALTER COLUMN "orange_threshold" DROP NOT NULL,
  ALTER COLUMN "orange_threshold" DROP DEFAULT,
  ALTER COLUMN "red_threshold" DROP NOT NULL,
  ALTER COLUMN "red_threshold" DROP DEFAULT,
  ALTER COLUMN "zero_supply_intensity" DROP NOT NULL,
  ALTER COLUMN "zero_supply_intensity" DROP DEFAULT,
  ALTER COLUMN "ema_alpha" DROP NOT NULL,
  ALTER COLUMN "ema_alpha" DROP DEFAULT,
  ALTER COLUMN "hysteresis_margin" DROP NOT NULL,
  ALTER COLUMN "hysteresis_margin" DROP DEFAULT,
  ALTER COLUMN "broadcast_interval_ms" DROP NOT NULL,
  ALTER COLUMN "broadcast_interval_ms" DROP DEFAULT,
  ALTER COLUMN "snapshot_interval_seconds" DROP NOT NULL,
  ALTER COLUMN "snapshot_interval_seconds" DROP DEFAULT,
  ALTER COLUMN "enabled" DROP NOT NULL,
  ALTER COLUMN "enabled" DROP DEFAULT;

INSERT INTO "heatmap_configurations" (
  "scope",
  "scope_key",
  "city_id",
  "zone_id",
  "category_id",
  "resolution",
  "demand_window_seconds",
  "pilot_freshness_seconds",
  "green_threshold",
  "yellow_threshold",
  "orange_threshold",
  "red_threshold",
  "zero_supply_intensity",
  "ema_alpha",
  "hysteresis_margin",
  "broadcast_interval_ms",
  "snapshot_interval_seconds",
  "enabled",
  "version"
)
SELECT
  'GLOBAL'::"HeatmapConfigScope",
  'global',
  NULL,
  NULL,
  NULL,
  8,
  300,
  60,
  0.5,
  1.5,
  3.0,
  5.0,
  'RED'::"HeatmapIntensity",
  0.35,
  0.25,
  5000,
  60,
  true,
  1
WHERE NOT EXISTS (
  SELECT 1 FROM "heatmap_configurations" WHERE "scope_key" = 'global'
);

CREATE INDEX IF NOT EXISTS "heatmap_configurations_zone_id_idx"
  ON "heatmap_configurations" ("zone_id");
CREATE INDEX IF NOT EXISTS "heatmap_configurations_category_id_idx"
  ON "heatmap_configurations" ("category_id");

ALTER TABLE "heatmap_config_audits"
  ADD COLUMN "scope_key" VARCHAR(160),
  ADD COLUMN "version" INTEGER,
  ADD COLUMN "changed_fields" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE INDEX IF NOT EXISTS "heatmap_config_audits_scope_key_created_at_idx"
  ON "heatmap_config_audits" ("scope_key", "created_at");

ALTER TABLE "heatmap_cell_snapshots"
  ADD COLUMN "config_version" INTEGER,
  ADD COLUMN "demand_window_seconds" INTEGER,
  ADD COLUMN "pilot_freshness_seconds" INTEGER;
