-- Cumulative safe migration for existing Smart Ride Supabase databases.
-- Paste this into Supabase > SQL Editor > New query and press Run.
-- Uses IF NOT EXISTS and UPDATE statements so existing rows keep working.

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "vehicleType" TEXT,
  ADD COLUMN IF NOT EXISTS "driverStatus" TEXT,
  ADD COLUMN IF NOT EXISTS "photo" TEXT,
  ADD COLUMN IF NOT EXISTS "licenceNumber" TEXT,
  ADD COLUMN IF NOT EXISTS "reviewedBy" TEXT,
  ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "reviewNote" TEXT,
  ADD COLUMN IF NOT EXISTS "lastTestAlertAt" TIMESTAMPTZ(3);

-- Normalise existing vehicle plates to compact uppercase and preserve existing drivers as APPROVED.
UPDATE "User"
SET "vehiclePlate" = NULLIF(UPPER(REGEXP_REPLACE(TRIM("vehiclePlate"), '[\s-]+', '', 'g')), '')
WHERE "vehiclePlate" IS NOT NULL;

UPDATE "User"
SET "driverStatus" = 'APPROVED'
WHERE "role" = 'DRIVER' AND "driverStatus" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "User_vehiclePlate_key" ON "User"("vehiclePlate");
CREATE INDEX IF NOT EXISTS "User_driverStatus_idx" ON "User"("driverStatus");
CREATE INDEX IF NOT EXISTS "User_phone_idx" ON "User"("phone");

ALTER TABLE "Ride"
  ADD COLUMN IF NOT EXISTS "safetyReason" TEXT,
  ADD COLUMN IF NOT EXISTS "checkInAt" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "stopSince" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "stopLat" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "stopLng" DOUBLE PRECISION;

UPDATE "Ride"
SET "safetyReason" = 'DEVIATION'
WHERE "deviationState" IN ('PASSENGER_PROMPTED', 'CONTACTS_ALERTED')
  AND "safetyReason" IS NULL;

ALTER TABLE "Alert"
  ADD COLUMN IF NOT EXISTS "providerSid" TEXT,
  ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "AuditLog"
  ALTER COLUMN "rideId" DROP NOT NULL;

ALTER TABLE "AuditLog"
  ADD COLUMN IF NOT EXISTS "targetUserId" TEXT;

CREATE INDEX IF NOT EXISTS "AuditLog_targetUserId_idx" ON "AuditLog"("targetUserId");
