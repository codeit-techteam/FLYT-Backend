-- Admin governance: city scoping on admins + invitation table (additive, non-destructive)

ALTER TABLE "admins" ADD COLUMN IF NOT EXISTS "allowed_city_ids" JSONB;
ALTER TABLE "admins" ADD COLUMN IF NOT EXISTS "invited_at" TIMESTAMPTZ(6);
ALTER TABLE "admins" ADD COLUMN IF NOT EXISTS "invitation_accepted_at" TIMESTAMPTZ(6);

CREATE TABLE IF NOT EXISTS "admin_invitations" (
    "id" UUID NOT NULL,
    "email" VARCHAR(255) NOT NULL,
    "full_name" VARCHAR(200) NOT NULL,
    "role_name" VARCHAR(64) NOT NULL,
    "allowed_city_ids" JSONB NOT NULL DEFAULT '[]',
    "token_hash" VARCHAR(128) NOT NULL,
    "invited_by_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "accepted_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "last_sent_at" TIMESTAMPTZ(6),
    "send_count" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "admin_invitations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "admin_invitations_token_hash_key" ON "admin_invitations"("token_hash");
CREATE INDEX IF NOT EXISTS "admin_invitations_email_idx" ON "admin_invitations"("email");
CREATE INDEX IF NOT EXISTS "admin_invitations_expires_at_idx" ON "admin_invitations"("expires_at");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'admin_invitations_invited_by_id_fkey'
  ) THEN
    ALTER TABLE "admin_invitations"
      ADD CONSTRAINT "admin_invitations_invited_by_id_fkey"
      FOREIGN KEY ("invited_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
