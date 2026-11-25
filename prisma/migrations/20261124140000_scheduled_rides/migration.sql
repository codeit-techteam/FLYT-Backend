-- Scheduled rides: RideType, TimingPreference, SCHEDULED status, schedule fields

CREATE TYPE "RideType" AS ENUM ('IMMEDIATE', 'SCHEDULED');
CREATE TYPE "TimingPreference" AS ENUM ('DEPART', 'ARRIVE');

ALTER TYPE "RideStatus" ADD VALUE IF NOT EXISTS 'SCHEDULED';

ALTER TABLE "fare_quotes"
  ADD COLUMN IF NOT EXISTS "scheduled_pickup_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "timing_preference" "TimingPreference",
  ADD COLUMN IF NOT EXISTS "arrival_buffer_minutes" INTEGER;

ALTER TABLE "rides"
  ADD COLUMN IF NOT EXISTS "ride_type" "RideType" NOT NULL DEFAULT 'IMMEDIATE',
  ADD COLUMN IF NOT EXISTS "scheduled_pickup_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "desired_arrival_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "timing_preference" "TimingPreference",
  ADD COLUMN IF NOT EXISTS "scheduled_dispatch_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "dispatch_started_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "scheduling_metadata" JSONB;

CREATE INDEX IF NOT EXISTS "rides_customer_id_ride_type_status_idx"
  ON "rides"("customer_id", "ride_type", "status");

CREATE INDEX IF NOT EXISTS "rides_pilot_id_scheduled_pickup_at_idx"
  ON "rides"("pilot_id", "scheduled_pickup_at");

CREATE INDEX IF NOT EXISTS "rides_ride_type_status_scheduled_dispatch_at_idx"
  ON "rides"("ride_type", "status", "scheduled_dispatch_at");
