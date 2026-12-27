import { prisma } from "@/lib/db";
import { HttpError, handle, ok } from "@/lib/http";
export const dynamic = "force-dynamic";

// Privacy: delete location trails 7 days after a ride ends, and purge expired tracking links.
export const GET = handle(async (req: Request) => {
  const secret = (process.env.CRON_SECRET ?? "").trim();
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    throw new HttpError(401, "Unauthorized");
  }
  const cutoff = new Date(Date.now() - 7 * 86400_000);
  const pings = await prisma.locationPing.deleteMany({
    where: {
      ride: {
        status: { in: ["COMPLETED", "CANCELLED"] },
        OR: [{ completedAt: { lt: cutoff } }, { completedAt: null, createdAt: { lt: cutoff } }],
      },
    },
  });
  const links = await prisma.shareLink.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 86400_000) } } });
  return ok({ deletedPings: pings.count, deletedLinks: links.count });
});
