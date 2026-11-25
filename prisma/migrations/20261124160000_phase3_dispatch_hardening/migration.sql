-- Phase 3/4 dispatch hardening: concurrency constraints + persisted attempt count

ALTER TABLE "rides" ADD COLUMN IF NOT EXISTS "dispatch_attempt_count" INTEGER NOT NULL DEFAULT 0;

-- One active assigned ride per pilot (mirrors rides_one_active_per_customer_idx)
CREATE UNIQUE INDEX IF NOT EXISTS "rides_one_active_per_pilot_idx"
  ON "rides"("pilot_id")
  WHERE "pilot_id" IS NOT NULL
    AND "status" IN (
      'ACCEPTED',
      'ARRIVED',
      'IN_PROGRESS'
    );

-- At most one PENDING offer per ride (enforces sequential dispatch)
CREATE UNIQUE INDEX IF NOT EXISTS "ride_offers_one_pending_per_ride_idx"
  ON "ride_offers"("ride_id")
  WHERE "status" = 'PENDING';

CREATE INDEX IF NOT EXISTS "rides_status_requested_at_idx"
  ON "rides"("status", "requested_at");
