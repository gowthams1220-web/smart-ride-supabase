import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { HttpError, handle, ok, requireUser } from "@/lib/http";

export const POST = handle(async (_req: Request, { params }: { params: { id: string } }) => {
  const u = await requireUser("DRIVER");
  if (u.driverStatus !== "APPROVED") {
    const msg =
      u.driverStatus === "SUSPENDED"
        ? "Your driver account is suspended and cannot accept new rides."
        : u.driverStatus === "REJECTED"
          ? "Your driver verification was rejected."
          : "Your account is waiting for approval.";
    throw new HttpError(403, msg);
  }
  const busy = await prisma.ride.findFirst({ where: { driverId: u.id, status: { in: ["ACCEPTED", "ARRIVED", "STARTED"] } } });
  if (busy) throw new HttpError(409, "Finish your current ride first.");
  const r = await prisma.ride.updateMany({ where: { id: params.id, status: "REQUESTED", driverId: null }, data: { driverId: u.id, status: "ACCEPTED", acceptedAt: new Date() } });
  if (!r.count) throw new HttpError(409, "Ride is no longer available.");
  await audit(params.id, `DRIVER:${u.name}`, "RIDE_ACCEPTED");
  return ok({ ok: true });
});
