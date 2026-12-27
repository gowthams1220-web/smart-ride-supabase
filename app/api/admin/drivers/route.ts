import { prisma } from "@/lib/db";
import { handle, ok, requireUser } from "@/lib/http";
export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  await requireUser("ADMIN");

  const [drivers, activeRides, audits] = await Promise.all([
    prisma.user.findMany({
      where: { role: "DRIVER" },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        photo: true,
        licenceNumber: true,
        vehicleType: true,
        vehicleModel: true,
        vehicleColor: true,
        vehiclePlate: true,
        driverStatus: true,
        reviewedBy: true,
        reviewedAt: true,
        reviewNote: true,
        createdAt: true,
      },
    }),
    prisma.ride.findMany({
      where: { driverId: { not: null }, status: { in: ["ACCEPTED", "ARRIVED", "STARTED"] } },
      select: { driverId: true },
    }),
    prisma.auditLog.findMany({
      where: { targetUserId: { not: null } },
      orderBy: { createdAt: "desc" },
      take: 30,
      select: { id: true, targetUserId: true, actor: true, action: true, meta: true, createdAt: true },
    }),
  ]);

  const busyDriverIds = new Set(activeRides.map((r) => r.driverId).filter(Boolean) as string[]);
  const rows = drivers.map((d) => ({
    ...d,
    driverStatus: d.driverStatus ?? "PENDING",
    hasActiveRide: busyDriverIds.has(d.id),
  }));

  return ok({
    pending: rows.filter((d) => d.driverStatus === "PENDING"),
    approved: rows.filter((d) => d.driverStatus === "APPROVED"),
    rejected: rows.filter((d) => d.driverStatus === "REJECTED"),
    suspended: rows.filter((d) => d.driverStatus === "SUSPENDED"),
    audits,
  });
});
