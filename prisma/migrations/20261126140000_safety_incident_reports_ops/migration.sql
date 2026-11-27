-- Safety Incident Reports: investigation workflow extensions
-- Non-destructive: adds enums/values/columns/tables; preserves existing reports.

-- New enum values for status lifecycle
ALTER TYPE "SafetyReportStatus" ADD VALUE IF NOT EXISTS 'ACKNOWLEDGED';
ALTER TYPE "SafetyReportStatus" ADD VALUE IF NOT EXISTS 'UNDER_INVESTIGATION';
ALTER TYPE "SafetyReportStatus" ADD VALUE IF NOT EXISTS 'ESCALATED';

-- Severity
DO $$ BEGIN
  CREATE TYPE "SafetyReportSeverity" AS ENUM ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Note types
DO $$ BEGIN
  CREATE TYPE "SafetyReportNoteType" AS ENUM ('INTERNAL', 'INVESTIGATION', 'RESOLUTION');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Timeline event types
DO $$ BEGIN
  CREATE TYPE "SafetyReportEventType" AS ENUM (
    'CREATED',
    'ACKNOWLEDGED',
    'STATUS_CHANGED',
    'SEVERITY_CHANGED',
    'ASSIGNED',
    'UNASSIGNED',
    'NOTE_ADDED',
    'INFO_REQUESTED',
    'ESCALATED',
    'RESOLVED',
    'CLOSED',
    'REOPENED',
    'VIEWED',
    'EXPORTED'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Extend safety_incident_reports
ALTER TABLE "safety_incident_reports"
  ADD COLUMN IF NOT EXISTS "subject_customer_id" UUID,
  ADD COLUMN IF NOT EXISTS "subject_pilot_id" UUID,
  ADD COLUMN IF NOT EXISTS "city_id" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "severity" "SafetyReportSeverity" NOT NULL DEFAULT 'MEDIUM',
  ADD COLUMN IF NOT EXISTS "assigned_to_admin_id" UUID,
  ADD COLUMN IF NOT EXISTS "acknowledged_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "investigation_started_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "escalated_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "closed_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "escalate_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "resolution_category" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "resolution_summary" TEXT,
  ADD COLUMN IF NOT EXISTS "action_taken" TEXT;

CREATE INDEX IF NOT EXISTS "safety_incident_reports_severity_created_at_idx"
  ON "safety_incident_reports"("severity", "created_at");

CREATE INDEX IF NOT EXISTS "safety_incident_reports_assigned_to_admin_id_status_idx"
  ON "safety_incident_reports"("assigned_to_admin_id", "status");

CREATE INDEX IF NOT EXISTS "safety_incident_reports_reporter_role_created_at_idx"
  ON "safety_incident_reports"("reporter_role", "created_at");

CREATE INDEX IF NOT EXISTS "safety_incident_reports_city_id_created_at_idx"
  ON "safety_incident_reports"("city_id", "created_at");

-- Investigation notes (internal — never exposed to Customer/Pilot apps)
CREATE TABLE IF NOT EXISTS "safety_incident_report_notes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "report_id" UUID NOT NULL,
  "author_id" UUID NOT NULL,
  "note_type" "SafetyReportNoteType" NOT NULL DEFAULT 'INTERNAL',
  "body" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "safety_incident_report_notes_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "safety_incident_report_notes_report_id_created_at_idx"
  ON "safety_incident_report_notes"("report_id", "created_at");

DO $$ BEGIN
  ALTER TABLE "safety_incident_report_notes"
    ADD CONSTRAINT "safety_incident_report_notes_report_id_fkey"
    FOREIGN KEY ("report_id") REFERENCES "safety_incident_reports"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Immutable timeline / audit events for each report
CREATE TABLE IF NOT EXISTS "safety_incident_report_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "report_id" UUID NOT NULL,
  "event_type" "SafetyReportEventType" NOT NULL,
  "actor_id" UUID,
  "actor_role" VARCHAR(32),
  "description" TEXT,
  "previous_value" TEXT,
  "new_value" TEXT,
  "metadata" JSONB,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "safety_incident_report_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "safety_incident_report_events_report_id_created_at_idx"
  ON "safety_incident_report_events"("report_id", "created_at");

CREATE INDEX IF NOT EXISTS "safety_incident_report_events_event_type_created_at_idx"
  ON "safety_incident_report_events"("event_type", "created_at");

DO $$ BEGIN
  ALTER TABLE "safety_incident_report_events"
    ADD CONSTRAINT "safety_incident_report_events_report_id_fkey"
    FOREIGN KEY ("report_id") REFERENCES "safety_incident_reports"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
