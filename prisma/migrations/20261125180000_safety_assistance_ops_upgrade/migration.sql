-- Live Assistance ops upgrade: priority, resolution notes, operator capacity + last active

CREATE TYPE "SafetyAssistancePriority" AS ENUM ('CRITICAL', 'HIGH', 'MEDIUM', 'NORMAL');

ALTER TABLE "safety_operators"
  ADD COLUMN IF NOT EXISTS "max_concurrent_sessions" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "last_active_at" TIMESTAMPTZ(6);

ALTER TABLE "safety_assistance_sessions"
  ADD COLUMN IF NOT EXISTS "priority" "SafetyAssistancePriority" NOT NULL DEFAULT 'HIGH',
  ADD COLUMN IF NOT EXISTS "request_reason" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "resolution_notes" TEXT;

CREATE INDEX IF NOT EXISTS "safety_assistance_sessions_priority_status_requested_at_idx"
  ON "safety_assistance_sessions"("priority", "status", "requested_at");
