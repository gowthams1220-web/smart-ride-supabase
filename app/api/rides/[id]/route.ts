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
  // Drivers must never receive passenger SOS state, safety prompt status, contacts, or alert history
  if (u.role === "DRIVER") {
    const deviationState = ["PASSENGER_PROMPTED", "CONTACTS_ALERTED"].includes(v.ride.deviationState)
      ? "SUSPECTED"
      : v.ride.deviationState;
    return ok({
      ...v,
      ride: {
        ...v.ride,
        deviationState,
        promptedAt: null,
        contactsAlertedAt: null,
        snoozeUntil: null,
        candidateJson: null,
        sosState: "NONE",
        sosReason: null,
        sosStartedAt: null,
        sosCancelledAt: null,
        links: [],
        escalations: [],
        startOtp: null,
      },
      alerts: [],
      passengerPing: null,
      viewer: { id: u.id, role: u.role },
    });
  }
  return ok({ ...v, viewer: { id: u.id, role: u.role } });
});
