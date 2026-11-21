-- AlterTable
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "profession" VARCHAR(64);
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "preferred_language" VARCHAR(8);

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "SavedPlaceKind" AS ENUM ('HOME', 'WORK', 'OTHER');
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "CustomerPaymentMethodType" AS ENUM ('UPI', 'CARD', 'WALLET', 'CASH');
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "TipStatus" AS ENUM ('PENDING', 'PAID', 'FAILED');
EXCEPTION WHEN duplicate_object THEN null;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "saved_places" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "kind" "SavedPlaceKind" NOT NULL DEFAULT 'OTHER',
    "label" VARCHAR(120) NOT NULL,
    "address" VARCHAR(500),
    "latitude" DECIMAL(10,7) NOT NULL,
    "longitude" DECIMAL(10,7) NOT NULL,
    "place_id" VARCHAR(255),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "saved_places_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "customer_payment_methods" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "type" "CustomerPaymentMethodType" NOT NULL,
    "label" VARCHAR(120) NOT NULL,
    "detail" VARCHAR(255),
    "vpa" VARCHAR(120),
    "provider" VARCHAR(64),
    "fingerprint" VARCHAR(128),
    "last4" VARCHAR(4),
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "customer_payment_methods_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ride_ratings" (
    "id" UUID NOT NULL,
    "ride_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "pilot_id" UUID NOT NULL,
    "stars" INTEGER NOT NULL,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "comment" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ride_ratings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ride_tips" (
    "id" UUID NOT NULL,
    "ride_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "pilot_id" UUID NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
    "status" "TipStatus" NOT NULL DEFAULT 'PENDING',
    "payment_method_id" VARCHAR(64),
    "provider_order_id" TEXT,
    "provider_payment_id" TEXT,
    "transaction_id" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "paid_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ride_tips_pkey" PRIMARY KEY ("id")
);

-- Indexes / uniques
CREATE INDEX IF NOT EXISTS "saved_places_customer_id_kind_idx" ON "saved_places"("customer_id", "kind");
CREATE INDEX IF NOT EXISTS "customer_payment_methods_customer_id_is_default_idx" ON "customer_payment_methods"("customer_id", "is_default");
CREATE UNIQUE INDEX IF NOT EXISTS "customer_payment_methods_customer_id_fingerprint_key" ON "customer_payment_methods"("customer_id", "fingerprint");
CREATE UNIQUE INDEX IF NOT EXISTS "ride_ratings_ride_id_key" ON "ride_ratings"("ride_id");
CREATE UNIQUE INDEX IF NOT EXISTS "ride_ratings_idempotency_key_key" ON "ride_ratings"("idempotency_key");
CREATE INDEX IF NOT EXISTS "ride_ratings_customer_id_created_at_idx" ON "ride_ratings"("customer_id", "created_at");
CREATE INDEX IF NOT EXISTS "ride_ratings_pilot_id_created_at_idx" ON "ride_ratings"("pilot_id", "created_at");
CREATE UNIQUE INDEX IF NOT EXISTS "ride_tips_provider_order_id_key" ON "ride_tips"("provider_order_id");
CREATE UNIQUE INDEX IF NOT EXISTS "ride_tips_provider_payment_id_key" ON "ride_tips"("provider_payment_id");
CREATE UNIQUE INDEX IF NOT EXISTS "ride_tips_idempotency_key_key" ON "ride_tips"("idempotency_key");
CREATE INDEX IF NOT EXISTS "ride_tips_ride_id_created_at_idx" ON "ride_tips"("ride_id", "created_at");
CREATE INDEX IF NOT EXISTS "ride_tips_customer_id_created_at_idx" ON "ride_tips"("customer_id", "created_at");

-- FKs
DO $$ BEGIN
  ALTER TABLE "saved_places" ADD CONSTRAINT "saved_places_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "customer_payment_methods" ADD CONSTRAINT "customer_payment_methods_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "ride_ratings" ADD CONSTRAINT "ride_ratings_ride_id_fkey"
    FOREIGN KEY ("ride_id") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "ride_ratings" ADD CONSTRAINT "ride_ratings_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "ride_ratings" ADD CONSTRAINT "ride_ratings_pilot_id_fkey"
    FOREIGN KEY ("pilot_id") REFERENCES "pilots"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "ride_tips" ADD CONSTRAINT "ride_tips_ride_id_fkey"
    FOREIGN KEY ("ride_id") REFERENCES "rides"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "ride_tips" ADD CONSTRAINT "ride_tips_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "ride_tips" ADD CONSTRAINT "ride_tips_pilot_id_fkey"
    FOREIGN KEY ("pilot_id") REFERENCES "pilots"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
