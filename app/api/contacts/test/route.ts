import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { TEST_ALERT_WINDOW_MS, checkRateLimit } from "@/lib/channels";
import { HttpError, body, handle, ok, requireUser } from "@/lib/http";
import { sendTestAlertToContact } from "@/lib/notify";

export const dynamic = "force-dynamic";

export const POST = handle(async (req: Request) => {
  const u = await requireUser("PASSENGER");
  const b = await body<{ contactId?: string }>(req);
  const contactId = (b.contactId ?? "").trim();
  if (!contactId) throw new HttpError(400, "Choose a trusted contact to test.");

  const contact = await prisma.trustedContact.findFirst({
    where: { id: contactId, userId: u.id },
  });
  if (!contact) throw new HttpError(404, "Trusted contact not found.");

  const now = new Date();
  const cutoff = new Date(now.getTime() - TEST_ALERT_WINDOW_MS);
  const claimed = await prisma.user.updateMany({
    where: {
      id: u.id,
      OR: [{ lastTestAlertAt: null }, { lastTestAlertAt: { lte: cutoff } }],
    },
    data: { lastTestAlertAt: now },
  });

  if (!claimed.count) {
    const fresh = await prisma.user.findUnique({
      where: { id: u.id },
      select: { lastTestAlertAt: true },
    });
    const limit = checkRateLimit(fresh?.lastTestAlertAt ?? now, now.getTime());
    return NextResponse.json(
      {
        error: `Please wait ${limit.retryAfterS}s before sending another test alert (limit: 1 per minute).`,
        retryAfterS: limit.retryAfterS,
        nextAllowedAt: limit.nextAllowedAt,
      },
      {
        status: 429,
        headers: { "Retry-After": String(Math.max(1, limit.retryAfterS)) },
      },
    );
  }

  const result = await sendTestAlertToContact(u.name, contact);
  const nextAllowedAt = new Date(now.getTime() + TEST_ALERT_WINDOW_MS).toISOString();
  return ok({ ok: true, ...result, nextAllowedAt });
});
