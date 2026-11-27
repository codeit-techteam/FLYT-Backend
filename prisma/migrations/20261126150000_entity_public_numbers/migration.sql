-- Production display IDs for Customers, Pilots, and Vehicles.
-- UUID primary keys are unchanged; these are ops-facing codes (CUS… / PLT… / VEH…).

-- ── Customers ────────────────────────────────────────────────────────────────
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "customer_number" VARCHAR(32);

UPDATE "customers"
SET "customer_number" = 'CUS' || UPPER(SUBSTRING(REPLACE("id"::text, '-', '') FROM 1 FOR 10))
WHERE "customer_number" IS NULL OR "customer_number" = '';

-- Resolve any theoretical collisions by appending a short suffix
DO $$
DECLARE
  dup TEXT;
  n INT;
  cid UUID;
BEGIN
  FOR dup IN
    SELECT "customer_number"
    FROM "customers"
    GROUP BY "customer_number"
    HAVING COUNT(*) > 1
  LOOP
    n := 0;
    FOR cid IN
      SELECT "id" FROM "customers" WHERE "customer_number" = dup ORDER BY "created_at"
    LOOP
      IF n > 0 THEN
        UPDATE "customers"
        SET "customer_number" = "customer_number" || LPAD(n::text, 2, '0')
        WHERE "id" = cid;
      END IF;
      n := n + 1;
    END LOOP;
  END LOOP;
END $$;

ALTER TABLE "customers" ALTER COLUMN "customer_number" SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "customers_customer_number_key"
  ON "customers"("customer_number");

-- ── Pilots ───────────────────────────────────────────────────────────────────
ALTER TABLE "pilots" ADD COLUMN IF NOT EXISTS "pilot_number" VARCHAR(32);

UPDATE "pilots"
SET "pilot_number" = 'PLT' || UPPER(SUBSTRING(REPLACE("id"::text, '-', '') FROM 1 FOR 10))
WHERE "pilot_number" IS NULL OR "pilot_number" = '';

DO $$
DECLARE
  r RECORD;
  dup TEXT;
  n INT;
  pid UUID;
BEGIN
  FOR dup IN
    SELECT "pilot_number"
    FROM "pilots"
    GROUP BY "pilot_number"
    HAVING COUNT(*) > 1
  LOOP
    n := 0;
    FOR pid IN
      SELECT "id" FROM "pilots" WHERE "pilot_number" = dup ORDER BY "created_at"
    LOOP
      IF n > 0 THEN
        UPDATE "pilots"
        SET "pilot_number" = "pilot_number" || LPAD(n::text, 2, '0')
        WHERE "id" = pid;
      END IF;
      n := n + 1;
    END LOOP;
  END LOOP;
END $$;

ALTER TABLE "pilots" ALTER COLUMN "pilot_number" SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "pilots_pilot_number_key"
  ON "pilots"("pilot_number");

-- ── Vehicles ─────────────────────────────────────────────────────────────────
ALTER TABLE "vehicles" ADD COLUMN IF NOT EXISTS "vehicle_number" VARCHAR(32);

UPDATE "vehicles"
SET "vehicle_number" = 'VEH' || UPPER(SUBSTRING(REPLACE("id"::text, '-', '') FROM 1 FOR 10))
WHERE "vehicle_number" IS NULL OR "vehicle_number" = '';

DO $$
DECLARE
  dup TEXT;
  n INT;
  vid UUID;
BEGIN
  FOR dup IN
    SELECT "vehicle_number"
    FROM "vehicles"
    GROUP BY "vehicle_number"
    HAVING COUNT(*) > 1
  LOOP
    n := 0;
    FOR vid IN
      SELECT "id" FROM "vehicles" WHERE "vehicle_number" = dup ORDER BY "created_at"
    LOOP
      IF n > 0 THEN
        UPDATE "vehicles"
        SET "vehicle_number" = "vehicle_number" || LPAD(n::text, 2, '0')
        WHERE "id" = vid;
      END IF;
      n := n + 1;
    END LOOP;
  END LOOP;
END $$;

ALTER TABLE "vehicles" ALTER COLUMN "vehicle_number" SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "vehicles_vehicle_number_key"
  ON "vehicles"("vehicle_number");
