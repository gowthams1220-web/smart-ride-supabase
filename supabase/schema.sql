-- Smart Ride database for Supabase (generated from prisma/schema.prisma).
-- Paste this whole file into Supabase > SQL Editor > New query, then press Run.
-- Safe to run once. It also turns ON row level security so the public API cannot read your tables.

CREATE TABLE "User" (
  "id" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "phone" TEXT,
  "name" TEXT NOT NULL,
  "passwordHash" TEXT NOT NULL DEFAULT '',
  "role" TEXT NOT NULL,
  "vehicleModel" TEXT,
  "vehicleColor" TEXT,
  "vehiclePlate" TEXT,
  "vehicleType" TEXT,
  "driverStatus" TEXT,
  "photo" TEXT,
  "licenceNumber" TEXT,
  "reviewedBy" TEXT,
  "reviewedAt" TIMESTAMPTZ(3),
  "reviewNote" TEXT,
  "upiId" TEXT,
  "lastTestAlertAt" TIMESTAMPTZ(3),
  "loginOtpId" TEXT,
  "loginOtpHash" TEXT,
  "loginOtpExpiresAt" TIMESTAMPTZ(3),
  "loginOtpSentAt" TIMESTAMPTZ(3),
  "loginOtpAttempts" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TrustedContact" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  CONSTRAINT "TrustedContact_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TrustedContact_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "Ride" (
  "id" TEXT NOT NULL,
  "passengerId" TEXT NOT NULL,
  "driverId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'REQUESTED',
  "vehicleType" TEXT NOT NULL,
  "pickupLat" DOUBLE PRECISION NOT NULL,
  "pickupLng" DOUBLE PRECISION NOT NULL,
  "pickupAddress" TEXT NOT NULL,
  "dropLat" DOUBLE PRECISION NOT NULL,
  "dropLng" DOUBLE PRECISION NOT NULL,
  "dropAddress" TEXT NOT NULL,
  "routeJson" JSONB NOT NULL,
  "altRoutesJson" JSONB NOT NULL,
  "estimateJson" JSONB NOT NULL,
  "finalJson" JSONB,
  "estDistanceM" DOUBLE PRECISION NOT NULL,
  "estDurationS" DOUBLE PRECISION NOT NULL,
  "actualDistanceM" DOUBLE PRECISION,
  "waitingSeconds" INTEGER NOT NULL DEFAULT 0,
  "startOtp" TEXT,
  "otpAttempts" INTEGER NOT NULL DEFAULT 0,
  "paymentMethod" TEXT NOT NULL DEFAULT 'UPI' CHECK ("paymentMethod" IN ('UPI', 'CASH')),
  "paymentTiming" TEXT NOT NULL DEFAULT 'POSTPAID' CHECK ("paymentTiming" IN ('PREPAID', 'POSTPAID')),
  "paymentStatus" TEXT NOT NULL DEFAULT 'PENDING' CHECK ("paymentStatus" IN ('PENDING', 'PAID', 'REFUND_DUE', 'REFUNDED')),
  "paidAmount" NUMERIC(10, 2),
  "paidAt" TIMESTAMPTZ(3),
  "upiRef" TEXT,
  "deviationState" TEXT NOT NULL DEFAULT 'ON_ROUTE',
  "safetyReason" TEXT,
  "devSince" TIMESTAMP(3),
  "devStartDestM" DOUBLE PRECISION,
  "devScore" DOUBLE PRECISION,
  "candidateJson" JSONB,
  "promptedAt" TIMESTAMP(3),
  "contactsAlertedAt" TIMESTAMP(3),
  "snoozeUntil" TIMESTAMP(3),
  "checkInAt" TIMESTAMPTZ(3),
  "stopSince" TIMESTAMPTZ(3),
  "stopLat" DOUBLE PRECISION,
  "stopLng" DOUBLE PRECISION,
  "sosState" TEXT NOT NULL DEFAULT 'NONE',
  "sosReason" TEXT,
  "sosStartedAt" TIMESTAMP(3),
  "sosCancelledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "acceptedAt" TIMESTAMP(3),
  "arrivedAt" TIMESTAMP(3),
  "startedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "Ride_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Ride_passengerId_fkey" FOREIGN KEY ("passengerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Ride_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE "ShareLink" (
  "id" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "rideId" TEXT NOT NULL,
  "contactId" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "lastViewedAt" TIMESTAMP(3),
  CONSTRAINT "ShareLink_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ShareLink_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "Ride"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ShareLink_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "TrustedContact"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "LocationPing" (
  "id" SERIAL NOT NULL,
  "rideId" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "lat" DOUBLE PRECISION NOT NULL,
  "lng" DOUBLE PRECISION NOT NULL,
  "accuracy" DOUBLE PRECISION,
  "speed" DOUBLE PRECISION,
  "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LocationPing_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LocationPing_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "Ride"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "Alert" (
  "id" TEXT NOT NULL,
  "rideId" TEXT NOT NULL,
  "contactId" TEXT,
  "type" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "detail" TEXT,
  "providerSid" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Alert_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Alert_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "Ride"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Alert_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "TrustedContact"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE "Escalation" (
  "id" TEXT NOT NULL,
  "rideId" TEXT NOT NULL,
  "service" TEXT NOT NULL,
  "requestedBy" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "reference" TEXT,
  "message" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Escalation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Escalation_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "Ride"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "AuditLog" (
  "id" SERIAL NOT NULL,
  "rideId" TEXT,
  "targetUserId" TEXT,
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "meta" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AuditLog_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "Ride"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE UNIQUE INDEX "User_vehiclePlate_key" ON "User"("vehiclePlate");
CREATE INDEX "User_driverStatus_idx" ON "User"("driverStatus");
CREATE INDEX "User_phone_idx" ON "User"("phone");
CREATE INDEX "TrustedContact_userId_idx" ON "TrustedContact"("userId");
CREATE INDEX "Ride_passengerId_idx" ON "Ride"("passengerId");
CREATE INDEX "Ride_driverId_idx" ON "Ride"("driverId");
CREATE INDEX "Ride_status_idx" ON "Ride"("status");
CREATE UNIQUE INDEX "ShareLink_token_key" ON "ShareLink"("token");
CREATE INDEX "ShareLink_rideId_idx" ON "ShareLink"("rideId");
CREATE INDEX "LocationPing_rideId_source_at_idx" ON "LocationPing"("rideId", "source", "at");
CREATE INDEX "Alert_rideId_idx" ON "Alert"("rideId");
CREATE INDEX "Escalation_rideId_idx" ON "Escalation"("rideId");
CREATE INDEX "AuditLog_rideId_idx" ON "AuditLog"("rideId");
CREATE INDEX "AuditLog_targetUserId_idx" ON "AuditLog"("targetUserId");

-- Security: no policies are created, so Supabase's public (anon) API cannot read or write these tables.
-- The app connects with the database owner role, which is not affected.
ALTER TABLE "User" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TrustedContact" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Ride" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ShareLink" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LocationPing" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Alert" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Escalation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditLog" ENABLE ROW LEVEL SECURITY;
