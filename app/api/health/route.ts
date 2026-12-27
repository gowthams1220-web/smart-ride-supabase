import { Prisma } from "@prisma/client";
import { getUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
export const dynamic = "force-dynamic";

// Open http://localhost:3000/api/health to verify database connectivity.
export async function GET() {
  const isProd = process.env.NODE_ENV === "production";
  const caller = isProd ? await getUser().catch(() => null) : null;
  const detailed = !isProd || caller?.role === "ADMIN";

  const env = {
    DATABASE_URL: !!process.env.DATABASE_URL,
    AUTH_SECRET: !!process.env.AUTH_SECRET,
    LOGIN_EMAIL: !!(process.env.EMAIL_WEBHOOK_URL?.trim() || process.env.RESEND_API_KEY?.trim()),
  };
  const out: Record<string, unknown> = detailed ? { env, db: "not checked" } : { db: "not checked" };

  try {
    await prisma.$queryRaw`SELECT 1`;
    try {
      await prisma.user.findFirst({
        select: {
          email: true,
          passwordHash: true,
          upiId: true,
          lastTestAlertAt: true,
          driverStatus: true,
          licenceNumber: true,
          loginOtpId: true,
          loginOtpExpiresAt: true,
        },
      });
      await prisma.ride.findFirst({
        select: { startOtp: true, paymentTiming: true, paymentStatus: true, safetyReason: true, checkInAt: true, stopSince: true },
      });
      await prisma.alert.findFirst({ select: { providerSid: true, attempts: true } });
      out.db = detailed ? "connected, tables up to date" : "connected";
      if (detailed) {
        out.users = await prisma.user.count();
        if (out.users === 0) out.hint = "No users yet. Sign up on the home page to create a passenger or driver account.";
      }
      out.ok = true;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && ["P2021", "P2022"].includes(e.code)) {
        out.db = detailed ? "connected, but tables are missing or out of date" : "out_of_date";
        if (detailed) out.hint = "Stop the server and run: npm run setup";
        out.ok = false;
      } else {
        throw e;
      }
    }
  } catch (e) {
    out.db = detailed ? "cannot connect" : "unavailable";
    if (detailed) {
      out.hint = "Check DATABASE_URL (Supabase pooler connection string), then retry.";
      if (!isProd) out.detail = e instanceof Error ? e.message.split("\n").slice(-2).join(" ").slice(0, 200) : "unknown";
    }
    out.ok = false;
  }

  if (detailed && !env.DATABASE_URL) {
    out.hint = "DATABASE_URL is not set. Create the .env file (see README step 3).";
  }
  return NextResponse.json(out, { status: out.ok ? 200 : 503 });
}
