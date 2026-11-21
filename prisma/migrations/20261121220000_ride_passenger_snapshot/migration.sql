-- Passenger a fare was priced for. Booking re-checks this snapshot
-- so Silver / SHE cannot be moved onto a different rider after the quote.
ALTER TABLE "fare_quotes" ADD COLUMN "passenger" JSONB;
ALTER TABLE "rides" ADD COLUMN "passenger" JSONB;
