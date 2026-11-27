-- SOS responder ops: admin disable/pause fields, participation audit, cancel action.

-- AlterEnum: add CANCEL_RESPONDER to SosOperatorActionType
ALTER TYPE "SosOperatorActionType" ADD VALUE IF NOT EXISTS 'CANCEL_RESPONDER';

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "SosResponderParticipationAction" AS ENUM (
    'OPT_IN',
    'OPT_OUT',
    'PAUSE',
    'RESUME',
    'ADMIN_DISABLE',
    'ADMIN_ENABLE'
  );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- AlterTable sos_responder_profiles
ALTER TABLE "sos_responder_profiles"
  ADD COLUMN IF NOT EXISTS "paused_by_pilot" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "paused_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "pause_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "admin_disabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "admin_disabled_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "admin_disable_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "admin_disabled_by" UUID;

CREATE INDEX IF NOT EXISTS "sos_responder_profiles_admin_disabled_idx"
  ON "sos_responder_profiles"("admin_disabled");

CREATE INDEX IF NOT EXISTS "sos_responder_profiles_paused_by_pilot_idx"
  ON "sos_responder_profiles"("paused_by_pilot");

-- CreateTable participation audit
CREATE TABLE IF NOT EXISTS "sos_responder_participation_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "pilot_id" UUID NOT NULL,
  "actor_type" VARCHAR(16) NOT NULL,
  "actor_id" UUID,
  "action" "SosResponderParticipationAction" NOT NULL,
  "reason" TEXT,
  "metadata" JSONB,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sos_responder_participation_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "sos_responder_participation_events_pilot_id_created_at_idx"
  ON "sos_responder_participation_events"("pilot_id", "created_at");

CREATE INDEX IF NOT EXISTS "sos_responder_participation_events_action_created_at_idx"
  ON "sos_responder_participation_events"("action", "created_at");

DO $$ BEGIN
  ALTER TABLE "sos_responder_participation_events"
    ADD CONSTRAINT "sos_responder_participation_events_pilot_id_fkey"
    FOREIGN KEY ("pilot_id") REFERENCES "pilots"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
