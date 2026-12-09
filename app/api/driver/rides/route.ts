import { prisma } from "@/lib/db";
import { handle, ok, requireUser } from "@/lib/http";
export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  const u = await requireUser("DRIVER");
  const sel = { id: true, status: true, vehicleType: true, pickupAddress: true, dropAddress: true, estimateJson: true, finalJson: true, estDistanceM: true, paymentMethod: true, paymentTiming: true, paymentStatus: true, paidAmount: true, passenger: { select: { name: true } } };
  const [open, mine] = await Promise.all([
    prisma.ride.findMany({ where: { status: "REQUESTED", driverId: null }, orderBy: { createdAt: "desc" }, take: 20, select: sel }),
    prisma.ride.findMany({ where: { driverId: u.id }, orderBy: { createdAt: "desc" }, take: 10, select: sel }),
  ]);
  const mapRow = <T extends { paidAmount: unknown }>(r: T) => ({ ...r, paidAmount: r.paidAmount != null ? Number(r.paidAmount) : null });
  return ok({ open: open.map(mapRow), mine: mine.map(mapRow) });
});
