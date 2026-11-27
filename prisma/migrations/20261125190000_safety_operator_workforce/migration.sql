-- Safety Operator workforce management upgrade

-- Extend status enum (Postgres requires ADD VALUE outside transactions in some versions;
-- Prisma wraps migrations in a transaction — use DO blocks for idempotency).
DO $$ BEGIN
  ALTER TYPE "SafetyOperatorStatus" ADD VALUE IF NOT EXISTS 'TRAINING';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE "SafetyOperatorStatus" ADD VALUE IF NOT EXISTS 'SUSPENDED';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE "SafetyOperatorStatus" ADD VALUE IF NOT EXISTS 'INACTIVE';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SafetyOperatorShift" AS ENUM ('MORNING', 'EVENING', 'NIGHT', 'FLEXIBLE');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SafetyOperatorEmploymentType" AS ENUM ('FULL_TIME', 'PART_TIME', 'CONTRACT');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "safety_operators"
  ADD COLUMN IF NOT EXISTS "operator_code" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "alternate_phone" VARCHAR(20),
  ADD COLUMN IF NOT EXISTS "email" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "city" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "department" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "role_title" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "team" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "shift" "SafetyOperatorShift",
  ADD COLUMN IF NOT EXISTS "employment_type" "SafetyOperatorEmploymentType",
  ADD COLUMN IF NOT EXISTS "joining_date" DATE,
  ADD COLUMN IF NOT EXISTS "date_of_birth" DATE,
  ADD COLUMN IF NOT EXISTS "gender" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "emergency_contact_name" VARCHAR(120),
  ADD COLUMN IF NOT EXISTS "emergency_contact_phone" VARCHAR(20),
  ADD COLUMN IF NOT EXISTS "supervisor_id" UUID,
  ADD COLUMN IF NOT EXISTS "can_handle_assistance" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "can_handle_sos" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "can_escalate_incidents" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "is_supervisor" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "shift_starts_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "shift_ends_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "suspended_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "suspended_until" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "suspension_reason" VARCHAR(500);

CREATE UNIQUE INDEX IF NOT EXISTS "safety_operators_operator_code_key"
  ON "safety_operators"("operator_code");

CREATE INDEX IF NOT EXISTS "safety_operators_city_operator_status_idx"
  ON "safety_operators"("city", "operator_status");

CREATE INDEX IF NOT EXISTS "safety_operators_shift_operator_status_idx"
  ON "safety_operators"("shift", "operator_status");

CREATE INDEX IF NOT EXISTS "safety_operators_phone_idx"
  ON "safety_operators"("phone");

DO $$ BEGIN
  ALTER TABLE "safety_operators"
    ADD CONSTRAINT "safety_operators_supervisor_id_fkey"
    FOREIGN KEY ("supervisor_id") REFERENCES "safety_operators"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "safety_operator_audit_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "operator_id" UUID NOT NULL,
  "actor_id" UUID,
  "action" VARCHAR(64) NOT NULL,
  "previous_status" VARCHAR(32),
  "new_status" VARCHAR(32),
  "previous_state" JSONB,
  "new_state" JSONB,
  "reason" VARCHAR(500),
  "ip_address" VARCHAR(64),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "safety_operator_audit_events_pkey" PRIMARY KEY ("id")
);

DO $$ BEGIN
  ALTER TABLE "safety_operator_audit_events"
    ADD CONSTRAINT "safety_operator_audit_events_operator_id_fkey"
    FOREIGN KEY ("operator_id") REFERENCES "safety_operators"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "safety_operator_audit_events_operator_id_created_at_idx"
  ON "safety_operator_audit_events"("operator_id", "created_at");

CREATE INDEX IF NOT EXISTS "safety_operator_audit_events_action_created_at_idx"
  ON "safety_operator_audit_events"("action", "created_at");

-- Backfill operator codes for existing rows
UPDATE "safety_operators"
SET "operator_code" = 'OP-' || UPPER(SUBSTRING(REPLACE("id"::text, '-', '') FROM 1 FOR 6))
WHERE "operator_code" IS NULL;
