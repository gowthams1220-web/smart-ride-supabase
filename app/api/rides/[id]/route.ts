import { HttpError, handle, ok, requireUser } from "@/lib/http";
import { rideView } from "@/lib/rides";
export const dynamic = "force-dynamic";

export const GET = handle(async (_req: Request, { params }: { params: { id: string } }) => {
  const u = await requireUser();
  const v = await rideView(params.id);
  if (!v) throw new HttpError(404, "Ride not found.");
  const { ride } = v;
  const mine = ride.passengerId === u.id || ride.driverId === u.id || (u.role === "DRIVER" && ride.status === "REQUESTED");
  if (!mine) throw new HttpError(403, "Not your ride.");
  // drivers must not see the passenger's trusted contacts or alert history
  if (u.role === "DRIVER") return ok({ ...v, ride: { ...v.ride, links: [], escalations: [], startOtp: null }, alerts: [], viewer: { id: u.id, role: u.role } });
  return ok({ ...v, viewer: { id: u.id, role: u.role } });
});
