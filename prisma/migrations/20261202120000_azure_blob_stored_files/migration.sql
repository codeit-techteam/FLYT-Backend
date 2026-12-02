-- Azure Blob Storage file metadata (additive, non-destructive).
-- Binary files live in Azure Blob (private containers); Postgres stores only metadata.
-- Legacy pilot_documents.storage_key / customers.avatar_url / pilots.avatar_url are untouched.

DO $$ BEGIN
  CREATE TYPE "StoredFileOwnerType" AS ENUM ('CUSTOMER', 'PILOT', 'ADMIN');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "StoredFileCategory" AS ENUM (
    'CUSTOMER_PROFILE', 'PILOT_PROFILE', 'PILOT_KYC', 'PILOT_VEHICLE',
    'CUSTOMER_DOCUMENT', 'RIDE_ATTACHMENT', 'ADMIN_UPLOAD'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "StoredFileUploadStatus" AS ENUM (
    'PENDING_UPLOAD', 'UPLOADED', 'PENDING_SCAN', 'PENDING_REVIEW',
    'VERIFIED', 'REJECTED', 'DELETED'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "stored_files" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "owner_type" "StoredFileOwnerType" NOT NULL,
    "category" "StoredFileCategory" NOT NULL,
    "document_type" VARCHAR(64),
    "storage_provider" VARCHAR(32) NOT NULL DEFAULT 'AZURE_BLOB',
    "container_name" VARCHAR(64) NOT NULL,
    "blob_name" VARCHAR(512) NOT NULL,
    "original_file_name" VARCHAR(255) NOT NULL,
    "mime_type" VARCHAR(128) NOT NULL,
    "file_size" BIGINT,
    "checksum" VARCHAR(64),
    "upload_status" "StoredFileUploadStatus" NOT NULL DEFAULT 'PENDING_UPLOAD',
    "verification_status" "DocumentStatus",
    "uploaded_at" TIMESTAMPTZ(6),
    "verified_at" TIMESTAMPTZ(6),
    "verified_by" UUID,
    "rejection_reason" TEXT,
    "expires_at" TIMESTAMPTZ(6),
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "stored_files_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "stored_files_container_name_blob_name_key"
  ON "stored_files"("container_name", "blob_name");
CREATE INDEX IF NOT EXISTS "stored_files_owner_type_owner_id_category_idx"
  ON "stored_files"("owner_type", "owner_id", "category");
CREATE INDEX IF NOT EXISTS "stored_files_upload_status_created_at_idx"
  ON "stored_files"("upload_status", "created_at");

ALTER TABLE "pilot_documents" ADD COLUMN IF NOT EXISTS "stored_file_id" UUID;

CREATE UNIQUE INDEX IF NOT EXISTS "pilot_documents_stored_file_id_key"
  ON "pilot_documents"("stored_file_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'pilot_documents_stored_file_id_fkey'
  ) THEN
    ALTER TABLE "pilot_documents"
      ADD CONSTRAINT "pilot_documents_stored_file_id_fkey"
      FOREIGN KEY ("stored_file_id") REFERENCES "stored_files"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
