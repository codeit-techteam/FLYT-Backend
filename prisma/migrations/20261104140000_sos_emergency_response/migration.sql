-- SOS Emergency Response System — expand schema for Customer + Pilot SOS,
-- emergency contact verification, responder network, compensation & audit.

-- ── Enums ────────────────────────────────────────────────────────────────────

ALTER TYPE "SosStatus" ADD VALUE IF NOT EXISTS 'TRIGGERED';
ALTER TYPE "SosStatus" ADD VALUE IF NOT EXISTS 'INCIDENT_CREATED';
ALTER TYPE "SosStatus" ADD VALUE IF NOT EXISTS 'CONTACTS_NOTIFIED';
ALTER TYPE "SosStatus" ADD VALUE IF NOT EXISTS 'ADMIN_ALERTED';
ALTER TYPE "SosStatus" ADD VALUE IF NOT EXISTS 'RESPONDER_SEARCHING';
ALTER TYPE "SosStatus" ADD VALUE IF NOT EXISTS 'RESPONDER_OFFERED';
ALTER TYPE "SosStatus" ADD VALUE IF NOT EXISTS 'RESPONDER_ACCEPTED';
ALTER TYPE "SosStatus" ADD VALUE IF NOT EXISTS 'RESPONDER_EN_ROUTE';
ALTER TYPE "SosStatus" ADD VALUE IF NOT EXISTS 'RESPONDER_ARRIVED';
ALTER TYPE "SosStatus" ADD VALUE IF NOT EXISTS 'ASSISTANCE_ACTIVE';
ALTER TYPE "SosStatus" ADD VALUE IF NOT EXISTS 'EMERGENCY_HANDOVER';
ALTER TYPE "SosStatus" ADD VALUE IF NOT EXISTS 'NO_LOCATION';
ALTER TYPE "SosStatus" ADD VALUE IF NOT EXISTS 'NO_RESPONDER_AVAILABLE';
ALTER TYPE "SosStatus" ADD VALUE IF NOT EXISTS 'CLOSED';
ALTER TYPE "SosStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';
ALTER TYPE "SosStatus" ADD VALUE IF NOT EXISTS 'FALSE_ALARM_REVIEW';
ALTER TYPE "SosStatus" ADD VALUE IF NOT EXISTS 'FAILED';

DO $$ BEGIN
  CREATE TYPE "SosTriggeredByRole" AS ENUM ('CUSTOMER', 'PILOT', 'ADMIN', 'SYSTEM');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "SosIncidentType" AS ENUM ('CUSTOMER_SOS', 'PILOT_SOS', 'ASSISTANCE_ESCALATION', 'MANUAL_ADMIN');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "SosSeverity" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "SosOfferStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "SosAssignmentStatus" AS ENUM ('ASSIGNED', 'EN_ROUTE', 'ARRIVED', 'ASSISTANCE_ACTIVE', 'COMPLETED', 'CANCELLED', 'REASSIGNED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "SosVerificationStatus" AS ENUM ('UNVERIFIED', 'PENDING_REVIEW', 'VERIFIED', 'REJECTED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "SosNotificationType" AS ENUM (
    'SOS_TRIGGERED', 'CONTACT_ALERT', 'ADMIN_ALERT', 'RESPONDER_OFFER',
    'RESPONDER_ASSIGNED', 'STATUS_UPDATE', 'INCIDENT_CLOSED',
    'COMPENSATION_UPDATE', 'ESCALATION'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "SosDeliveryStatus" AS ENUM ('QUEUED', 'SENT', 'ACCEPTED', 'DELIVERED', 'FAILED', 'SKIPPED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "SosCompensationApprovalStatus" AS ENUM ('ESTIMATED', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "SosCompensationPayoutStatus" AS ENUM ('NOT_APPLICABLE', 'PENDING', 'PROCESSING', 'PAID', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "SosCooldownStatus" AS ENUM ('ACTIVE', 'EXPIRED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "SosOperatorActionType" AS ENUM (
    'ACKNOWLEDGE', 'CALL_AFFECTED', 'CONTACT_EMERGENCY_CONTACT', 'VIEW_LOCATION',
    'MANUAL_OFFER', 'ASSIGN_RESPONDER', 'REASSIGN_RESPONDER', 'RECORD_ARRIVAL',
    'RECORD_ASSISTANCE', 'ESCALATE_EMERGENCY_SERVICES', 'EMERGENCY_HANDOVER',
    'ADD_NOTE', 'APPROVE_COMPENSATION', 'REJECT_COMPENSATION', 'RESOLVE',
    'CLOSE', 'MARK_FALSE_ALARM'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ── Emergency contacts: user-scoped + verification ───────────────────────────

ALTER TABLE "emergency_contacts"
  ADD COLUMN IF NOT EXISTS "user_id" UUID,
  ADD COLUMN IF NOT EXISTS "relationship" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "is_verified" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "verified_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "notify_on_sos" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "allow_live_link" BOOLEAN NOT NULL DEFAULT false;

UPDATE "emergency_contacts" ec
SET "user_id" = c."user_id",
    "relationship" = COALESCE(ec."relationship", ec."relation")
FROM "customers" c
WHERE ec."customer_id" = c."id"
  AND ec."user_id" IS NULL;

-- Drop orphan contacts that cannot be mapped (should be none in normal DBs)
DELETE FROM "emergency_contacts" WHERE "user_id" IS NULL;

ALTER TABLE "emergency_contacts"
  ALTER COLUMN "user_id" SET NOT NULL,
  ALTER COLUMN "customer_id" DROP NOT NULL;

DO $$ BEGIN
  ALTER TABLE "emergency_contacts"
    ADD CONSTRAINT "emergency_contacts_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "emergency_contacts_user_id_phone_key"
  ON "emergency_contacts"("user_id", "phone");
CREATE INDEX IF NOT EXISTS "emergency_contacts_user_id_idx"
  ON "emergency_contacts"("user_id");

-- ── Expand sos_incidents ─────────────────────────────────────────────────────

ALTER TABLE "sos_incidents"
  ADD COLUMN IF NOT EXISTS "incident_number" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "triggered_by_user_id" UUID,
  ADD COLUMN IF NOT EXISTS "triggered_by_role" "SosTriggeredByRole",
  ADD COLUMN IF NOT EXISTS "incident_type" "SosIncidentType" NOT NULL DEFAULT 'CUSTOMER_SOS',
  ADD COLUMN IF NOT EXISTS "severity" "SosSeverity" NOT NULL DEFAULT 'CRITICAL',
  ADD COLUMN IF NOT EXISTS "trigger_latitude" DECIMAL(10,7),
  ADD COLUMN IF NOT EXISTS "trigger_longitude" DECIMAL(10,7),
  ADD COLUMN IF NOT EXISTS "trigger_accuracy" DECIMAL(8,2),
  ADD COLUMN IF NOT EXISTS "trigger_location_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "last_latitude" DECIMAL(10,7),
  ADD COLUMN IF NOT EXISTS "last_longitude" DECIMAL(10,7),
  ADD COLUMN IF NOT EXISTS "last_location_accuracy" DECIMAL(8,2),
  ADD COLUMN IF NOT EXISTS "last_location_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "location_stale" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "location_share_token" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "location_share_expires_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "idempotency_key" VARCHAR(128),
  ADD COLUMN IF NOT EXISTS "search_radius_meters" INTEGER NOT NULL DEFAULT 2000,
  ADD COLUMN IF NOT EXISTS "search_stage" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "contacts_notified_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "admin_alerted_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "acknowledged_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "acknowledged_by_admin_id" UUID,
  ADD COLUMN IF NOT EXISTS "closed_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "resolution_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "escalation_notes" TEXT,
  ADD COLUMN IF NOT EXISTS "emergency_handover_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "emergency_handover_ref" VARCHAR(128);

-- Backfill trigger identity from customer
UPDATE "sos_incidents" si
SET
  "triggered_by_user_id" = c."user_id",
  "triggered_by_role" = 'CUSTOMER',
  "incident_type" = CASE
    WHEN si."assistance_session_id" IS NOT NULL THEN 'ASSISTANCE_ESCALATION'::"SosIncidentType"
    ELSE 'CUSTOMER_SOS'::"SosIncidentType"
  END,
  "trigger_latitude" = si."latitude",
  "trigger_longitude" = si."longitude",
  "last_latitude" = si."latitude",
  "last_longitude" = si."longitude",
  "trigger_location_at" = si."created_at",
  "last_location_at" = si."created_at",
  "incident_number" = COALESCE(
    si."incident_number",
    'SOS' || UPPER(SUBSTRING(REPLACE(si."id"::text, '-', '') FROM 1 FOR 10))
  )
FROM "customers" c
WHERE si."customer_id" = c."id"
  AND si."triggered_by_user_id" IS NULL;

-- Any remaining without customer (should not exist) get a system placeholder removal
DELETE FROM "sos_incidents" WHERE "triggered_by_user_id" IS NULL;

ALTER TABLE "sos_incidents"
  ALTER COLUMN "triggered_by_user_id" SET NOT NULL,
  ALTER COLUMN "triggered_by_role" SET NOT NULL,
  ALTER COLUMN "incident_number" SET NOT NULL,
  ALTER COLUMN "customer_id" DROP NOT NULL;

-- NOTE: Do not SET status to newly-added enum values in this same transaction.
-- PostgreSQL requires new enum values to be committed first. Existing OPEN rows remain valid.

CREATE UNIQUE INDEX IF NOT EXISTS "sos_incidents_incident_number_key"
  ON "sos_incidents"("incident_number");
CREATE UNIQUE INDEX IF NOT EXISTS "sos_incidents_idempotency_key_key"
  ON "sos_incidents"("idempotency_key");
CREATE UNIQUE INDEX IF NOT EXISTS "sos_incidents_location_share_token_key"
  ON "sos_incidents"("location_share_token");
CREATE INDEX IF NOT EXISTS "sos_incidents_triggered_by_user_id_status_idx"
  ON "sos_incidents"("triggered_by_user_id", "status");
CREATE INDEX IF NOT EXISTS "sos_incidents_customer_id_created_at_idx"
  ON "sos_incidents"("customer_id", "created_at");
CREATE INDEX IF NOT EXISTS "sos_incidents_pilot_id_created_at_idx"
  ON "sos_incidents"("pilot_id", "created_at");
CREATE INDEX IF NOT EXISTS "sos_incidents_ride_id_idx"
  ON "sos_incidents"("ride_id");

DO $$ BEGIN
  ALTER TABLE "sos_incidents"
    ADD CONSTRAINT "sos_incidents_triggered_by_user_id_fkey"
    FOREIGN KEY ("triggered_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ── New SOS tables ───────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "sos_location_history" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "incident_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "latitude" DECIMAL(10,7) NOT NULL,
  "longitude" DECIMAL(10,7) NOT NULL,
  "accuracy" DECIMAL(8,2),
  "heading" DECIMAL(6,2),
  "speed" DECIMAL(8,2),
  "source" VARCHAR(32) NOT NULL DEFAULT 'device',
  "recorded_at" TIMESTAMPTZ(6) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sos_location_history_incident_id_fkey"
    FOREIGN KEY ("incident_id") REFERENCES "sos_incidents"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "sos_location_history_incident_id_recorded_at_idx"
  ON "sos_location_history"("incident_id", "recorded_at");
CREATE INDEX IF NOT EXISTS "sos_location_history_user_id_recorded_at_idx"
  ON "sos_location_history"("user_id", "recorded_at");

CREATE TABLE IF NOT EXISTS "sos_responder_profiles" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "pilot_id" UUID NOT NULL UNIQUE,
  "opted_in" BOOLEAN NOT NULL DEFAULT false,
  "opted_in_at" TIMESTAMPTZ(6),
  "opted_out_at" TIMESTAMPTZ(6),
  "total_responses" INTEGER NOT NULL DEFAULT 0,
  "verified_completions" INTEGER NOT NULL DEFAULT 0,
  "reliability_score" DECIMAL(5,2) NOT NULL DEFAULT 50,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sos_responder_profiles_pilot_id_fkey"
    FOREIGN KEY ("pilot_id") REFERENCES "pilots"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "sos_responder_profiles_opted_in_idx"
  ON "sos_responder_profiles"("opted_in");

CREATE TABLE IF NOT EXISTS "sos_responder_offers" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "incident_id" UUID NOT NULL,
  "pilot_id" UUID NOT NULL,
  "distance_meters" DECIMAL(10,2) NOT NULL,
  "estimated_eta_seconds" INTEGER,
  "score" DECIMAL(8,4) NOT NULL,
  "score_breakdown" JSONB,
  "offer_status" "SosOfferStatus" NOT NULL DEFAULT 'PENDING',
  "offered_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "responded_at" TIMESTAMPTZ(6),
  "rejection_reason" TEXT,
  "batch_index" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sos_responder_offers_incident_id_fkey"
    FOREIGN KEY ("incident_id") REFERENCES "sos_incidents"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "sos_responder_offers_pilot_id_fkey"
    FOREIGN KEY ("pilot_id") REFERENCES "pilots"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "sos_responder_offers_incident_id_pilot_id_batch_index_key"
  ON "sos_responder_offers"("incident_id", "pilot_id", "batch_index");
CREATE INDEX IF NOT EXISTS "sos_responder_offers_pilot_id_offer_status_idx"
  ON "sos_responder_offers"("pilot_id", "offer_status");
CREATE INDEX IF NOT EXISTS "sos_responder_offers_incident_id_offer_status_idx"
  ON "sos_responder_offers"("incident_id", "offer_status");
CREATE INDEX IF NOT EXISTS "sos_responder_offers_expires_at_idx"
  ON "sos_responder_offers"("expires_at");

CREATE TABLE IF NOT EXISTS "sos_responder_assignments" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "incident_id" UUID NOT NULL UNIQUE,
  "pilot_id" UUID NOT NULL,
  "offer_id" UUID,
  "status" "SosAssignmentStatus" NOT NULL DEFAULT 'ASSIGNED',
  "verification_status" "SosVerificationStatus" NOT NULL DEFAULT 'UNVERIFIED',
  "assigned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "accepted_at" TIMESTAMPTZ(6),
  "en_route_at" TIMESTAMPTZ(6),
  "arrived_at" TIMESTAMPTZ(6),
  "assistance_started_at" TIMESTAMPTZ(6),
  "assistance_completed_at" TIMESTAMPTZ(6),
  "completion_notes" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sos_responder_assignments_incident_id_fkey"
    FOREIGN KEY ("incident_id") REFERENCES "sos_incidents"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "sos_responder_assignments_pilot_id_fkey"
    FOREIGN KEY ("pilot_id") REFERENCES "pilots"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "sos_responder_assignments_pilot_id_status_idx"
  ON "sos_responder_assignments"("pilot_id", "status");

CREATE TABLE IF NOT EXISTS "sos_operator_actions" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "incident_id" UUID NOT NULL,
  "admin_user_id" UUID NOT NULL,
  "action_type" "SosOperatorActionType" NOT NULL,
  "notes" TEXT,
  "metadata" JSONB,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sos_operator_actions_incident_id_fkey"
    FOREIGN KEY ("incident_id") REFERENCES "sos_incidents"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "sos_operator_actions_incident_id_created_at_idx"
  ON "sos_operator_actions"("incident_id", "created_at");
CREATE INDEX IF NOT EXISTS "sos_operator_actions_admin_user_id_created_at_idx"
  ON "sos_operator_actions"("admin_user_id", "created_at");

CREATE TABLE IF NOT EXISTS "sos_notifications" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "incident_id" UUID NOT NULL,
  "recipient_user_id" UUID,
  "emergency_contact_id" UUID,
  "channel" "NotificationChannel" NOT NULL,
  "notification_type" "SosNotificationType" NOT NULL,
  "delivery_status" "SosDeliveryStatus" NOT NULL DEFAULT 'QUEUED',
  "provider_reference" VARCHAR(128),
  "payload" JSONB,
  "attempted_at" TIMESTAMPTZ(6),
  "delivered_at" TIMESTAMPTZ(6),
  "failure_reason" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sos_notifications_incident_id_fkey"
    FOREIGN KEY ("incident_id") REFERENCES "sos_incidents"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "sos_notifications_emergency_contact_id_fkey"
    FOREIGN KEY ("emergency_contact_id") REFERENCES "emergency_contacts"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "sos_notifications_incident_id_notification_type_idx"
  ON "sos_notifications"("incident_id", "notification_type");
CREATE INDEX IF NOT EXISTS "sos_notifications_delivery_status_created_at_idx"
  ON "sos_notifications"("delivery_status", "created_at");

CREATE TABLE IF NOT EXISTS "sos_compensations" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "incident_id" UUID NOT NULL UNIQUE,
  "responder_pilot_id" UUID NOT NULL,
  "base_reward" DECIMAL(12,2) NOT NULL,
  "additional_reward" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "total_reward" DECIMAL(12,2) NOT NULL,
  "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
  "approval_status" "SosCompensationApprovalStatus" NOT NULL DEFAULT 'ESTIMATED',
  "payout_status" "SosCompensationPayoutStatus" NOT NULL DEFAULT 'NOT_APPLICABLE',
  "approved_by" UUID,
  "rejected_reason" TEXT,
  "transaction_reference" VARCHAR(128),
  "approved_at" TIMESTAMPTZ(6),
  "paid_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sos_compensations_incident_id_fkey"
    FOREIGN KEY ("incident_id") REFERENCES "sos_incidents"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "sos_compensations_responder_pilot_id_fkey"
    FOREIGN KEY ("responder_pilot_id") REFERENCES "pilots"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "sos_compensations_responder_pilot_id_approval_status_idx"
  ON "sos_compensations"("responder_pilot_id", "approval_status");
CREATE INDEX IF NOT EXISTS "sos_compensations_approval_status_created_at_idx"
  ON "sos_compensations"("approval_status", "created_at");

CREATE TABLE IF NOT EXISTS "sos_responder_cooldowns" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "pilot_id" UUID NOT NULL,
  "incident_id" UUID NOT NULL,
  "starts_at" TIMESTAMPTZ(6) NOT NULL,
  "ends_at" TIMESTAMPTZ(6) NOT NULL,
  "status" "SosCooldownStatus" NOT NULL DEFAULT 'ACTIVE',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sos_responder_cooldowns_pilot_id_fkey"
    FOREIGN KEY ("pilot_id") REFERENCES "pilots"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "sos_responder_cooldowns_incident_id_fkey"
    FOREIGN KEY ("incident_id") REFERENCES "sos_incidents"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "sos_responder_cooldowns_pilot_id_status_ends_at_idx"
  ON "sos_responder_cooldowns"("pilot_id", "status", "ends_at");
CREATE INDEX IF NOT EXISTS "sos_responder_cooldowns_ends_at_idx"
  ON "sos_responder_cooldowns"("ends_at");

CREATE TABLE IF NOT EXISTS "sos_incident_events" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "incident_id" UUID NOT NULL,
  "actor_id" UUID,
  "actor_role" VARCHAR(32),
  "event_type" VARCHAR(64) NOT NULL,
  "metadata" JSONB,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sos_incident_events_incident_id_fkey"
    FOREIGN KEY ("incident_id") REFERENCES "sos_incidents"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "sos_incident_events_incident_id_created_at_idx"
  ON "sos_incident_events"("incident_id", "created_at");
CREATE INDEX IF NOT EXISTS "sos_incident_events_event_type_created_at_idx"
  ON "sos_incident_events"("event_type", "created_at");

CREATE TABLE IF NOT EXISTS "sos_config" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "key" VARCHAR(64) NOT NULL UNIQUE,
  "search_radii_meters" INTEGER[] NOT NULL DEFAULT ARRAY[2000, 5000, 10000],
  "offer_timeout_seconds" INTEGER NOT NULL DEFAULT 18,
  "offer_batch_size" INTEGER NOT NULL DEFAULT 3,
  "weight_eta" DECIMAL(4,3) NOT NULL DEFAULT 0.45,
  "weight_distance" DECIMAL(4,3) NOT NULL DEFAULT 0.25,
  "weight_availability" DECIMAL(4,3) NOT NULL DEFAULT 0.15,
  "weight_quality" DECIMAL(4,3) NOT NULL DEFAULT 0.15,
  "base_reward_inr" DECIMAL(12,2) NOT NULL DEFAULT 100,
  "additional_reward_inr" DECIMAL(12,2) NOT NULL DEFAULT 50,
  "max_reward_inr" DECIMAL(12,2) NOT NULL DEFAULT 250,
  "cooldown_minutes" INTEGER NOT NULL DEFAULT 60,
  "max_emergency_contacts" INTEGER NOT NULL DEFAULT 5,
  "location_share_ttl_minutes" INTEGER NOT NULL DEFAULT 120,
  "stale_location_seconds" INTEGER NOT NULL DEFAULT 90,
  "allow_unverified_live_link" BOOLEAN NOT NULL DEFAULT false,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO "sos_config" ("id", "key")
VALUES (gen_random_uuid(), 'default')
ON CONFLICT ("key") DO NOTHING;
