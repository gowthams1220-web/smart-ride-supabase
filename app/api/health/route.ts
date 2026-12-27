import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
export const dynamic = "force-dynamic";

// Open http://localhost:3000/api/health to see what is wrong with the setup.
export async function GET() {
  const env = {
    DATABASE_URL: !!process.env.DATABASE_URL,
    AUTH_SECRET: !!process.env.AUTH_SECRET,
    LOGIN_EMAIL: !!(process.env.EMAIL_WEBHOOK_URL?.trim() || process.env.RESEND_API_KEY?.trim()),
  };
  const out: Record<string, unknown> = { env, db: "not checked" };
  try {
    await prisma.$queryRaw`SELECT 1`;
    try {
      await prisma.user.findFirst({ select: { email: true, passwordHash: true, upiId: true, lastTestAlertAt: true, driverStatus: true, licenceNumber: true, loginOtpId: true, loginOtpExpiresAt: true } });
      await prisma.ride.findFirst({ select: { startOtp: true, paymentTiming: true, paymentStatus: true, safetyReason: true, checkInAt: true, stopSince: true } });
      await prisma.alert.findFirst({ select: { providerSid: true, attempts: true } });
      out.db = "connected, tables up to date";
      out.users = await prisma.user.count();
      out.ok = true;
      if (out.users === 0) out.hint = "No users yet. Sign up on the home page to create a passenger or driver account.";
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && ["P2021", "P2022"].includes(e.code)) {
        out.db = "connected, but tables are missing or out of date";
        out.hint = "Stop the server and run: npm run setup";
        out.ok = false;
      } else {
        throw e;
      }
    }
  } catch (e) {
    out.db = "cannot connect";
    out.hint = "Check DATABASE_URL (Supabase pooler connection string), then retry.";
    if (process.env.NODE_ENV !== "production") out.detail = e instanceof Error ? e.message.split("\n").slice(-2).join(" ").slice(0, 200) : "unknown";
    out.ok = false;
  }
  if (!env.DATABASE_URL) out.hint = "DATABASE_URL is not set. Create the .env file (see README step 3).";
  return NextResponse.json(out, { status: out.ok ? 200 : 503 });
}
