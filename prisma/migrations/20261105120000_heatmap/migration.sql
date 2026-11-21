-- Live Demand Heatmap (H3 aggregation)

CREATE TYPE "HeatmapIntensity" AS ENUM ('GREY', 'GREEN', 'YELLOW', 'ORANGE', 'RED');
CREATE TYPE "HeatmapDemandEventType" AS ENUM (
  'RIDE_REQUESTED',
  'RIDE_SEARCHING',
  'RIDE_OFFERED',
  'RIDE_ACCEPTED',
  'RIDE_CANCELLED',
  'RIDE_EXPIRED',
  'RIDE_NO_PILOT',
  'RIDE_COMPLETED'
);

CREATE TABLE "heatmap_configurations" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "city_id" VARCHAR(64) NOT NULL,
  "zone_id" UUID,
  "category_id" UUID,
  "resolution" INTEGER NOT NULL DEFAULT 8,
  "demand_window_seconds" INTEGER NOT NULL DEFAULT 300,
  "pilot_freshness_seconds" INTEGER NOT NULL DEFAULT 60,
  "green_threshold" DECIMAL(8,4) NOT NULL DEFAULT 0.5,
  "yellow_threshold" DECIMAL(8,4) NOT NULL DEFAULT 1.5,
  "orange_threshold" DECIMAL(8,4) NOT NULL DEFAULT 3.0,
  "red_threshold" DECIMAL(8,4) NOT NULL DEFAULT 5.0,
  "zero_supply_intensity" "HeatmapIntensity" NOT NULL DEFAULT 'RED',
  "ema_alpha" DECIMAL(5,4) NOT NULL DEFAULT 0.35,
  "hysteresis_margin" DECIMAL(8,4) NOT NULL DEFAULT 0.25,
  "broadcast_interval_ms" INTEGER NOT NULL DEFAULT 5000,
  "snapshot_interval_seconds" INTEGER NOT NULL DEFAULT 60,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "updated_by_admin_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX "heatmap_configurations_city_zone_category_key"
  ON "heatmap_configurations" ("city_id", "zone_id", "category_id");
CREATE INDEX "heatmap_configurations_city_enabled_idx"
  ON "heatmap_configurations" ("city_id", "enabled");

ALTER TABLE "heatmap_configurations"
  ADD CONSTRAINT "heatmap_configurations_zone_id_fkey"
  FOREIGN KEY ("zone_id") REFERENCES "service_zones"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "heatmap_configurations"
  ADD CONSTRAINT "heatmap_configurations_category_id_fkey"
  FOREIGN KEY ("category_id") REFERENCES "service_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "heatmap_demand_events" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "ride_id" UUID NOT NULL,
  "h3_cell_id" VARCHAR(32) NOT NULL,
  "resolution" INTEGER NOT NULL,
  "category_id" UUID NOT NULL,
  "city_id" VARCHAR(64) NOT NULL,
  "zone_id" UUID,
  "event_type" "HeatmapDemandEventType" NOT NULL,
  "is_active_demand" BOOLEAN NOT NULL DEFAULT false,
  "occurred_at" TIMESTAMPTZ(6) NOT NULL,
  "processed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX "heatmap_demand_events_ride_id_event_type_key"
  ON "heatmap_demand_events" ("ride_id", "event_type");
CREATE INDEX "heatmap_demand_events_cell_category_time_idx"
  ON "heatmap_demand_events" ("h3_cell_id", "category_id", "occurred_at");
CREATE INDEX "heatmap_demand_events_city_time_idx"
  ON "heatmap_demand_events" ("city_id", "occurred_at");
CREATE INDEX "heatmap_demand_events_active_time_idx"
  ON "heatmap_demand_events" ("is_active_demand", "occurred_at");

CREATE TABLE "heatmap_pilot_cells" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "pilot_id" UUID NOT NULL,
  "h3_cell_id" VARCHAR(32) NOT NULL,
  "resolution" INTEGER NOT NULL,
  "category_id" UUID NOT NULL,
  "city_id" VARCHAR(64) NOT NULL,
  "availability_status" VARCHAR(32) NOT NULL,
  "location_timestamp" TIMESTAMPTZ(6) NOT NULL,
  "is_eligible_supply" BOOLEAN NOT NULL DEFAULT false,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX "heatmap_pilot_cells_pilot_id_key" ON "heatmap_pilot_cells" ("pilot_id");
CREATE INDEX "heatmap_pilot_cells_cell_category_eligible_idx"
  ON "heatmap_pilot_cells" ("h3_cell_id", "category_id", "is_eligible_supply");
CREATE INDEX "heatmap_pilot_cells_city_updated_idx"
  ON "heatmap_pilot_cells" ("city_id", "updated_at");

CREATE TABLE "heatmap_cell_snapshots" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "city_id" VARCHAR(64) NOT NULL,
  "zone_id" UUID,
  "h3_cell_id" VARCHAR(32) NOT NULL,
  "resolution" INTEGER NOT NULL,
  "category_id" UUID NOT NULL,
  "active_demand" INTEGER NOT NULL,
  "available_pilots" INTEGER NOT NULL,
  "demand_pressure" DECIMAL(12,4) NOT NULL,
  "intensity" "HeatmapIntensity" NOT NULL,
  "smoothed_pressure" DECIMAL(12,4) NOT NULL,
  "calculated_at" TIMESTAMPTZ(6) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);

CREATE INDEX "heatmap_cell_snapshots_city_category_time_idx"
  ON "heatmap_cell_snapshots" ("city_id", "category_id", "calculated_at");
CREATE INDEX "heatmap_cell_snapshots_cell_time_idx"
  ON "heatmap_cell_snapshots" ("h3_cell_id", "calculated_at");

CREATE TABLE "heatmap_config_audits" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "config_id" UUID NOT NULL,
  "admin_id" UUID NOT NULL,
  "before_json" JSONB NOT NULL,
  "after_json" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);

CREATE INDEX "heatmap_config_audits_config_time_idx"
  ON "heatmap_config_audits" ("config_id", "created_at");
