-- Incremental safe migration for Email/Gmail Login Approval OTP verification.
-- Paste into Supabase > SQL Editor > New query and press Run.
-- Safe to run on existing databases (uses IF NOT EXISTS).

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "loginOtpId" TEXT,
  ADD COLUMN IF NOT EXISTS "loginOtpHash" TEXT,
  ADD COLUMN IF NOT EXISTS "loginOtpExpiresAt" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "loginOtpSentAt" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "loginOtpAttempts" INTEGER NOT NULL DEFAULT 0;
