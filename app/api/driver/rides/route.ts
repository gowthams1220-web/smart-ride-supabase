import { prisma } from "@/lib/db";
import { handle, ok, requireUser } from "@/lib/http";
export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  const u = await requireUser("DRIVER");
  const sel = {
    id: true,
    status: true,
    vehicleType: true,
    pickupAddress: true,
    dropAddress: true,
    estimateJson: true,
    finalJson: true,
    estDistanceM: true,
    paymentMethod: true,
    paymentTiming: true,
    paymentStatus: true,
    paidAmount: true,
    passenger: { select: { name: true } },
  };
  const approved = u.driverStatus === "APPROVED";
  const [open, mine] = await Promise.all([
    approved
      ? prisma.ride.findMany({ where: { status: "REQUESTED", driverId: null }, orderBy: { createdAt: "desc" }, take: 20, select: sel })
      : Promise.resolve([]),
    prisma.ride.findMany({ where: { driverId: u.id }, orderBy: { createdAt: "desc" }, take: 10, select: sel }),
  ]);
  const mapRow = <T extends { status: string; paidAmount: unknown }>(r: T) => ({
    ...r,
    status: r.status === "COMPLETION_CHECK" ? "COMPLETED" : r.status,
    paidAmount: r.paidAmount != null ? Number(r.paidAmount) : null,
  });
  return ok({
    driverStatus: u.driverStatus ?? "PENDING",
    reviewNote: u.reviewNote ?? null,
    open: open.map(mapRow),
    mine: mine.map(mapRow),
  });
});
