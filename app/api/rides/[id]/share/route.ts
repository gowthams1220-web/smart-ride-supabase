import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { HttpError, handle, ok, requireUser } from "@/lib/http";
import { alertContacts } from "@/lib/notify";
import { recordPassengerLocation, validCoords } from "@/lib/sos";

export const POST = handle(async (req: Request, { params }: { params: { id: string } }) => {
  const u = await requireUser("PASSENGER");
  const ride = await prisma.ride.findUnique({ where: { id: params.id } });
  if (!ride) throw new HttpError(404, "Ride not found.");
  if (ride.passengerId !== u.id) throw new HttpError(403, "Not your ride.");
  const active = ["REQUESTED", "ACCEPTED", "ARRIVED", "STARTED"].includes(ride.status);
  const sosOpen = ["ACTIVE", "ESCALATED_POLICE", "ESCALATED_AMBULANCE"].includes(ride.sosState);
  if (!active && !sosOpen) throw new HttpError(409, "Ride has already ended.");

  const raw = await req.json().catch(() => null);
  const loc = validCoords(raw);
  await recordPassengerLocation(ride.id, loc);
  const dispatch = await alertContacts(ride.id, "SHARE");
  await audit(ride.id, `PASSENGER:${u.name}`, "LIVE_LOCATION_SHARED", { hasCurrentLocation: !!loc });
  return ok({ ok: true, dispatch });
});
