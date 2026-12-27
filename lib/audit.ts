import { prisma } from "./db";

export async function audit(
  rideId: string | null,
  actor: string,
  action: string,
  meta?: Record<string, unknown>,
  targetUserId?: string | null,
) {
  await prisma.auditLog.create({
    data: {
      rideId,
      targetUserId: targetUserId ?? null,
      actor,
      action,
      meta: (meta ?? undefined) as never,
    },
  });
}
