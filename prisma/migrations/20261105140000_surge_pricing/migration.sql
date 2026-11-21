-- Surge Pricing Engine: policies, snapshots, audits, fare quote lifecycle fields.
-- HeatMap intensity remains independent of fare multipliers.

-- Enums
CREATE TYPE "FareQuoteStatus" AS ENUM ('CREATED', 'ACTIVE', 'EXPIRED', 'ACCEPTED', 'CANCELLED', 'SUPERSEDED');
CREATE TYPE "SurgeEligibilityStatus" AS ENUM ('ELIGIBLE', 'INELIGIBLE', 'DEGRADED', 'UNMET_DEMAND', 'DISABLED', 'EXCLUDED');
CREATE TYPE "SurgeMultiplierSource" AS ENUM ('DEMAND', 'MANUAL', 'FALLBACK', 'NONE');
CREATE TYPE "PricingAuditAction" AS ENUM ('CREATED', 'UPDATED', 'ENABLED', 'DISABLED', 'PUBLISHED', 'EMERGENCY_DISABLED', 'PREVIEWED', 'APPROVED');

-- Manual surge override flag
ALTER TABLE "surge_configurations"
  ADD COLUMN IF NOT EXISTS "is_manual_override" BOOLEAN NOT NULL DEFAULT false;

-- Fare quote lifecycle + surge provenance
ALTER TABLE "fare_quotes"
  ADD COLUMN IF NOT EXISTS "status" "FareQuoteStatus" NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS "h3_cell_id" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "surge_policy_id" UUID,
  ADD COLUMN IF NOT EXISTS "surge_policy_version" INTEGER,
  ADD COLUMN IF NOT EXISTS "demand_snapshot_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "accepted_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "cancelled_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "superseded_by_id" UUID;

CREATE INDEX IF NOT EXISTS "fare_quotes_status_expires_at_idx" ON "fare_quotes"("status", "expires_at");
CREATE INDEX IF NOT EXISTS "fare_quotes_surge_policy_id_idx" ON "fare_quotes"("surge_policy_id");

-- Surge pricing policies
CREATE TABLE "surge_pricing_policies" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "name" VARCHAR(160) NOT NULL,
  "city_id" VARCHAR(64) NOT NULL,
  "zone_id" UUID,
  "category_id" UUID,
  "h3_cell_id" VARCHAR(32),
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "priority" INTEGER NOT NULL DEFAULT 100,
  "demand_window_seconds" INTEGER NOT NULL DEFAULT 300,
  "minimum_demand" INTEGER NOT NULL DEFAULT 2,
  "minimum_supply" INTEGER NOT NULL DEFAULT 0,
  "maximum_multiplier" DECIMAL(4,2) NOT NULL DEFAULT 1.50,
  "entry_pressure" DECIMAL(8,4) NOT NULL DEFAULT 0.5,
  "exit_pressure" DECIMAL(8,4) NOT NULL DEFAULT 0.35,
  "smoothing_alpha" DECIMAL(5,4) NOT NULL DEFAULT 0.35,
  "neighbour_ring_k" INTEGER NOT NULL DEFAULT 1,
  "max_data_age_seconds" INTEGER NOT NULL DEFAULT 90,
  "unmet_demand_multiplier" DECIMAL(4,2) NOT NULL DEFAULT 1.25,
  "thresholds" JSONB NOT NULL,
  "surgeable_components" JSONB NOT NULL DEFAULT '["baseFare","distanceCharge","timeCharge","waitingCharge","extras"]',
  "days_of_week" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
  "active_from_minute" INTEGER,
  "active_to_minute" INTEGER,
  "effective_from" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "effective_until" TIMESTAMPTZ(6),
  "version" INTEGER NOT NULL DEFAULT 1,
  "published" BOOLEAN NOT NULL DEFAULT false,
  "emergency_disabled" BOOLEAN NOT NULL DEFAULT false,
  "created_by_admin_id" UUID,
  "approved_by_admin_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "surge_pricing_policies_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "surge_pricing_policies_city_id_enabled_published_idx"
  ON "surge_pricing_policies"("city_id", "enabled", "published");
CREATE INDEX "surge_pricing_policies_zone_id_category_id_enabled_idx"
  ON "surge_pricing_policies"("zone_id", "category_id", "enabled");
CREATE INDEX "surge_pricing_policies_priority_effective_from_idx"
  ON "surge_pricing_policies"("priority", "effective_from");

ALTER TABLE "surge_pricing_policies"
  ADD CONSTRAINT "surge_pricing_policies_zone_id_fkey"
  FOREIGN KEY ("zone_id") REFERENCES "service_zones"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "surge_pricing_policies"
  ADD CONSTRAINT "surge_pricing_policies_category_id_fkey"
  FOREIGN KEY ("category_id") REFERENCES "service_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Snapshots
CREATE TABLE "surge_pricing_snapshots" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "h3_cell_id" VARCHAR(32) NOT NULL,
  "city_id" VARCHAR(64) NOT NULL,
  "zone_id" UUID,
  "category_id" UUID NOT NULL,
  "active_demand" INTEGER NOT NULL,
  "available_supply" INTEGER NOT NULL,
  "demand_pressure" DECIMAL(12,4) NOT NULL,
  "smoothed_pressure" DECIMAL(12,4) NOT NULL,
  "proposed_multiplier" DECIMAL(4,2) NOT NULL,
  "applied_multiplier" DECIMAL(4,2) NOT NULL,
  "eligibility_status" "SurgeEligibilityStatus" NOT NULL,
  "eligibility_reason" TEXT,
  "multiplier_source" "SurgeMultiplierSource" NOT NULL DEFAULT 'NONE',
  "policy_id" UUID,
  "policy_version" INTEGER,
  "data_freshness_seconds" INTEGER NOT NULL DEFAULT 0,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "calculated_at" TIMESTAMPTZ(6) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "surge_pricing_snapshots_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "surge_pricing_snapshots_city_id_category_id_calculated_at_idx"
  ON "surge_pricing_snapshots"("city_id", "category_id", "calculated_at");
CREATE INDEX "surge_pricing_snapshots_h3_cell_id_category_id_calculated_at_idx"
  ON "surge_pricing_snapshots"("h3_cell_id", "category_id", "calculated_at");
CREATE INDEX "surge_pricing_snapshots_policy_id_calculated_at_idx"
  ON "surge_pricing_snapshots"("policy_id", "calculated_at");

ALTER TABLE "surge_pricing_snapshots"
  ADD CONSTRAINT "surge_pricing_snapshots_policy_id_fkey"
  FOREIGN KEY ("policy_id") REFERENCES "surge_pricing_policies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Audit logs
CREATE TABLE "pricing_audit_logs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "policy_id" UUID,
  "actor_id" UUID NOT NULL,
  "action" "PricingAuditAction" NOT NULL,
  "previous_value" JSONB,
  "new_value" JSONB,
  "reason" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "pricing_audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "pricing_audit_logs_policy_id_created_at_idx" ON "pricing_audit_logs"("policy_id", "created_at");
CREATE INDEX "pricing_audit_logs_actor_id_created_at_idx" ON "pricing_audit_logs"("actor_id", "created_at");

ALTER TABLE "pricing_audit_logs"
  ADD CONSTRAINT "pricing_audit_logs_policy_id_fkey"
  FOREIGN KEY ("policy_id") REFERENCES "surge_pricing_policies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Fare quote FKs (after policies exist)
ALTER TABLE "fare_quotes"
  ADD CONSTRAINT "fare_quotes_surge_policy_id_fkey"
  FOREIGN KEY ("surge_policy_id") REFERENCES "surge_pricing_policies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "fare_quotes"
  ADD CONSTRAINT "fare_quotes_superseded_by_id_fkey"
  FOREIGN KEY ("superseded_by_id") REFERENCES "fare_quotes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
