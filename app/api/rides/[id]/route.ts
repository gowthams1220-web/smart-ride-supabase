import { sanitizeForDriver } from "@/lib/driverView";
import { HttpError, handle, ok, requireUser } from "@/lib/http";
import { rideView } from "@/lib/rides";
export const dynamic = "force-dynamic";

export const GET = handle(async (_req: Request, { params }: { params: { id: string } }) => {
  const u = await requireUser();
  const isDriver = u.role === "DRIVER";
  const v = await rideView(params.id, isDriver);
  if (!v) throw new HttpError(404, "Ride not found.");
  const { ride } = v;
  const mine =
    ride.passengerId === u.id ||
    ride.driverId === u.id ||
    (isDriver && u.driverStatus === "APPROVED" && ride.status === "REQUESTED");
  if (!mine) throw new HttpError(403, "Not your ride.");
  // Drivers must never receive passenger SOS state, deviation prompt status, contacts, or alert history.
  if (isDriver) {
    return ok(sanitizeForDriver({ ...v, viewer: { id: u.id, role: u.role } }));
  }
  return ok({ ...v, viewer: { id: u.id, role: u.role } });
});
