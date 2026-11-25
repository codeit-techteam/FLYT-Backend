-- Safety incident reports (non-SOS intake) for Customer + Pilot apps.

DO $$ BEGIN
  CREATE TYPE "SafetyReportCategory" AS ENUM (
    'SAFETY_CONCERN',
    'ACCIDENT_INJURY',
    'RIDER_BEHAVIOR',
    'HARASSMENT',
    'MEDICAL_EMERGENCY',
    'THEFT',
    'THREAT',
    'VEHICLE_ISSUE',
    'ROUTE_LOCATION',
    'OTHER'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "SafetyReportStatus" AS ENUM (
    'SUBMITTED',
    'UNDER_REVIEW',
    'NEEDS_INFO',
    'RESOLVED',
    'CLOSED',
    'REJECTED'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "SafetyReportContactMethod" AS ENUM ('PHONE', 'EMAIL', 'IN_APP');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "SafetyReportReporterRole" AS ENUM ('CUSTOMER', 'PILOT');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "safety_incident_reports" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "report_number" VARCHAR(32) NOT NULL,
  "user_id" UUID NOT NULL,
  "reporter_role" "SafetyReportReporterRole" NOT NULL,
  "customer_id" UUID,
  "pilot_id" UUID,
  "ride_id" UUID,
  "category" "SafetyReportCategory" NOT NULL,
  "description" TEXT NOT NULL,
  "preferred_contact_method" "SafetyReportContactMethod" NOT NULL DEFAULT 'IN_APP',
  "status" "SafetyReportStatus" NOT NULL DEFAULT 'SUBMITTED',
  "occurred_at" TIMESTAMPTZ(6),
  "latitude" DECIMAL(10, 7),
  "longitude" DECIMAL(10, 7),
  "accuracy" DECIMAL(8, 2),
  "evidence_uri" TEXT,
  "idempotency_key" VARCHAR(128),
  "admin_notes" TEXT,
  "reviewed_by_admin_id" UUID,
  "reviewed_at" TIMESTAMPTZ(6),
  "resolved_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "safety_incident_reports_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "safety_incident_reports_report_number_key"
  ON "safety_incident_reports"("report_number");

CREATE UNIQUE INDEX IF NOT EXISTS "safety_incident_reports_idempotency_key_key"
  ON "safety_incident_reports"("idempotency_key");

CREATE INDEX IF NOT EXISTS "safety_incident_reports_user_id_created_at_idx"
  ON "safety_incident_reports"("user_id", "created_at");

CREATE INDEX IF NOT EXISTS "safety_incident_reports_status_created_at_idx"
  ON "safety_incident_reports"("status", "created_at");

CREATE INDEX IF NOT EXISTS "safety_incident_reports_ride_id_idx"
  ON "safety_incident_reports"("ride_id");

CREATE INDEX IF NOT EXISTS "safety_incident_reports_category_created_at_idx"
  ON "safety_incident_reports"("category", "created_at");

DO $$ BEGIN
  ALTER TABLE "safety_incident_reports"
    ADD CONSTRAINT "safety_incident_reports_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "safety_incident_reports"
    ADD CONSTRAINT "safety_incident_reports_ride_id_fkey"
    FOREIGN KEY ("ride_id") REFERENCES "rides"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
