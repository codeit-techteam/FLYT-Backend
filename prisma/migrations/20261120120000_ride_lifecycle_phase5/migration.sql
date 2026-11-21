-- Phase 5: ride lifecycle hardening (OTP security, status versioning, audit fields)

ALTER TABLE "rides" ADD COLUMN IF NOT EXISTS "payment_method" "PaymentMethod";
ALTER TABLE "rides" ADD COLUMN IF NOT EXISTS "status_version" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "rides" ADD COLUMN IF NOT EXISTS "start_otp_expires_at" TIMESTAMPTZ(6);
ALTER TABLE "rides" ADD COLUMN IF NOT EXISTS "start_otp_attempts" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "rides_customer_id_status_idx" ON "rides"("customer_id", "status");

-- One active ride per customer (closes check-then-create race)
CREATE UNIQUE INDEX IF NOT EXISTS "rides_one_active_per_customer_idx"
  ON "rides"("customer_id")
  WHERE "status" IN (
    'REQUESTED',
    'SEARCHING',
    'OFFERED',
    'ACCEPTED',
    'ARRIVED',
    'IN_PROGRESS'
  );

ALTER TABLE "ride_events" ADD COLUMN IF NOT EXISTS "from_status" "RideStatus";
ALTER TABLE "ride_events" ADD COLUMN IF NOT EXISTS "to_status" "RideStatus";

ALTER TABLE "ride_cancellations" ADD COLUMN IF NOT EXISTS "status_at_cancel" "RideStatus";
