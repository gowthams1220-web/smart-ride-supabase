import { prisma } from "./db";
export async function audit(rideId: string, actor: string, action: string, meta?: Record<string, unknown>) {
  await prisma.auditLog.create({ data: { rideId, actor, action, meta: (meta ?? undefined) as never } });
}
