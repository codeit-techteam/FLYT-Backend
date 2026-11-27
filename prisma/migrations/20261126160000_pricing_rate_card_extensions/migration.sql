-- Rate card extensions: booking fee, free waiting, night/airport surcharges, tax, versioning, city.
-- Fare breakdown snapshot fields + quote config provenance.
-- Airport flag on service zones (explicit — never inferred from HeatMap colour).

ALTER TABLE "service_zones"
  ADD COLUMN IF NOT EXISTS "is_airport" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "pricing_configurations"
  ADD COLUMN IF NOT EXISTS "city_id" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "free_waiting_minutes" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "booking_fee" DECIMAL(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "night_surcharge_percent" DECIMAL(5, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "night_start_minute" INTEGER,
  ADD COLUMN IF NOT EXISTS "night_end_minute" INTEGER,
  ADD COLUMN IF NOT EXISTS "airport_surcharge" DECIMAL(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "tax_percent" DECIMAL(5, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "created_by_admin_id" UUID,
  ADD COLUMN IF NOT EXISTS "updated_by_admin_id" UUID;

CREATE INDEX IF NOT EXISTS "pricing_configurations_city_id_is_active_idx"
  ON "pricing_configurations"("city_id", "is_active");

CREATE INDEX IF NOT EXISTS "pricing_configurations_vehicle_category_id_is_active_idx"
  ON "pricing_configurations"("vehicle_category_id", "is_active");

-- Backfill city_id from linked zone when present.
UPDATE "pricing_configurations" pc
SET "city_id" = z."city_id"
FROM "service_zones" z
WHERE pc."zone_id" = z."id"
  AND pc."city_id" IS NULL
  AND z."city_id" IS NOT NULL;

ALTER TABLE "fare_quotes"
  ADD COLUMN IF NOT EXISTS "pricing_configuration_id" UUID,
  ADD COLUMN IF NOT EXISTS "pricing_configuration_version" INTEGER;

CREATE INDEX IF NOT EXISTS "fare_quotes_pricing_configuration_id_idx"
  ON "fare_quotes"("pricing_configuration_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fare_quotes_pricing_configuration_id_fkey'
  ) THEN
    ALTER TABLE "fare_quotes"
      ADD CONSTRAINT "fare_quotes_pricing_configuration_id_fkey"
      FOREIGN KEY ("pricing_configuration_id")
      REFERENCES "pricing_configurations"("id")
      ON DELETE SET NULL
      ON UPDATE CASCADE;
  END IF;
END $$;

ALTER TABLE "fare_breakdowns"
  ADD COLUMN IF NOT EXISTS "booking_fee" DECIMAL(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "night_surcharge" DECIMAL(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "airport_surcharge" DECIMAL(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "tax_amount" DECIMAL(12, 2) NOT NULL DEFAULT 0;
