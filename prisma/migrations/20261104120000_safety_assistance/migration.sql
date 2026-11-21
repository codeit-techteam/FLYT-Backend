-- CreateEnum
CREATE TYPE "SafetyAssistanceStatus" AS ENUM (
  'REQUESTED',
  'QUEUED',
  'ASSIGNED',
  'CALL_INITIATED',
  'CONNECTED',
  'MONITORING',
  'COMPLETED',
  'CANCELLED',
  'FAILED',
  'ESCALATED'
);

CREATE TYPE "SafetyOperatorStatus" AS ENUM (
  'OFFLINE',
  'AVAILABLE',
  'BUSY',
  'ON_BREAK'
);

CREATE TYPE "SafetyCallStatus" AS ENUM (
  'PENDING',
  'RINGING',
  'CONNECTED',
  'ENDED',
  'FAILED',
  'BUSY',
  'NO_ANSWER'
);

CREATE TYPE "SafetyAssistanceClosedReason" AS ENUM (
  'RIDE_COMPLETED',
  'RIDE_CANCELLED',
  'CUSTOMER_ENDED',
  'OPERATOR_ENDED',
  'ADMIN_ENDED',
  'CALL_FAILED',
  'NO_OPERATOR',
  'ESCALATED_TO_SOS',
  'SYSTEM'
);

-- CreateTable
CREATE TABLE "safety_operators" (
  "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
  "user_id" UUID NOT NULL,
  "display_name" VARCHAR(120) NOT NULL,
  "phone" VARCHAR(20) NOT NULL,
  "avatar_url" TEXT,
  "operator_status" "SafetyOperatorStatus" NOT NULL DEFAULT 'OFFLINE',
  "is_available" BOOLEAN NOT NULL DEFAULT false,
  "active_session_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "safety_operators_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "safety_assistance_sessions" (
  "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
  "ride_id" UUID NOT NULL,
  "customer_id" UUID NOT NULL,
  "pilot_id" UUID,
  "assigned_operator_id" UUID,
  "status" "SafetyAssistanceStatus" NOT NULL DEFAULT 'REQUESTED',
  "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "assigned_at" TIMESTAMPTZ(6),
  "call_initiated_at" TIMESTAMPTZ(6),
  "call_connected_at" TIMESTAMPTZ(6),
  "call_ended_at" TIMESTAMPTZ(6),
  "closed_at" TIMESTAMPTZ(6),
  "closed_reason" "SafetyAssistanceClosedReason",
  "notes" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "safety_assistance_sessions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "safety_assistance_events" (
  "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
  "session_id" UUID NOT NULL,
  "event_type" VARCHAR(64) NOT NULL,
  "actor_id" UUID,
  "event_metadata" JSONB,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "safety_assistance_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "safety_calls" (
  "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
  "session_id" UUID NOT NULL,
  "provider" VARCHAR(32) NOT NULL,
  "provider_call_id" TEXT,
  "status" "SafetyCallStatus" NOT NULL DEFAULT 'PENDING',
  "started_at" TIMESTAMPTZ(6),
  "connected_at" TIMESTAMPTZ(6),
  "ended_at" TIMESTAMPTZ(6),
  "duration_seconds" INTEGER,
  "failure_reason" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "safety_calls_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "sos_incidents" ADD COLUMN "assistance_session_id" UUID;

-- Indexes
CREATE UNIQUE INDEX "safety_operators_user_id_key" ON "safety_operators"("user_id");
CREATE UNIQUE INDEX "safety_operators_active_session_id_key" ON "safety_operators"("active_session_id");
CREATE INDEX "safety_operators_is_available_operator_status_idx" ON "safety_operators"("is_available", "operator_status");

CREATE INDEX "safety_assistance_sessions_customer_id_status_idx" ON "safety_assistance_sessions"("customer_id", "status");
CREATE INDEX "safety_assistance_sessions_ride_id_status_idx" ON "safety_assistance_sessions"("ride_id", "status");
CREATE INDEX "safety_assistance_sessions_assigned_operator_id_status_idx" ON "safety_assistance_sessions"("assigned_operator_id", "status");
CREATE INDEX "safety_assistance_sessions_status_requested_at_idx" ON "safety_assistance_sessions"("status", "requested_at");

CREATE INDEX "safety_assistance_events_session_id_created_at_idx" ON "safety_assistance_events"("session_id", "created_at");

CREATE INDEX "safety_calls_session_id_created_at_idx" ON "safety_calls"("session_id", "created_at");
CREATE INDEX "safety_calls_provider_provider_call_id_idx" ON "safety_calls"("provider", "provider_call_id");

CREATE UNIQUE INDEX "sos_incidents_assistance_session_id_key" ON "sos_incidents"("assistance_session_id");

-- ForeignKeys
ALTER TABLE "safety_operators" ADD CONSTRAINT "safety_operators_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "safety_assistance_sessions" ADD CONSTRAINT "safety_assistance_sessions_ride_id_fkey"
  FOREIGN KEY ("ride_id") REFERENCES "rides"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "safety_assistance_sessions" ADD CONSTRAINT "safety_assistance_sessions_customer_id_fkey"
  FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "safety_assistance_sessions" ADD CONSTRAINT "safety_assistance_sessions_pilot_id_fkey"
  FOREIGN KEY ("pilot_id") REFERENCES "pilots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "safety_assistance_sessions" ADD CONSTRAINT "safety_assistance_sessions_assigned_operator_id_fkey"
  FOREIGN KEY ("assigned_operator_id") REFERENCES "safety_operators"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "safety_operators" ADD CONSTRAINT "safety_operators_active_session_id_fkey"
  FOREIGN KEY ("active_session_id") REFERENCES "safety_assistance_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "safety_assistance_events" ADD CONSTRAINT "safety_assistance_events_session_id_fkey"
  FOREIGN KEY ("session_id") REFERENCES "safety_assistance_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "safety_calls" ADD CONSTRAINT "safety_calls_session_id_fkey"
  FOREIGN KEY ("session_id") REFERENCES "safety_assistance_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "sos_incidents" ADD CONSTRAINT "sos_incidents_assistance_session_id_fkey"
  FOREIGN KEY ("assistance_session_id") REFERENCES "safety_assistance_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
