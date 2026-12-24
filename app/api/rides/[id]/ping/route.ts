import { prisma } from "@/lib/db";
import { HttpError, body, handle, num, ok, requireUser } from "@/lib/http";
import { evaluatePing } from "@/lib/deviation";
import { tick } from "@/lib/rides";

export const POST = handle(async (req: Request, { params }: { params: { id: string } }) => {
  const u = await requireUser();
  const ride = await prisma.ride.findUnique({ where: { id: params.id } });
  if (!ride) throw new HttpError(404, "Ride not found.");
  const source = ride.driverId === u.id ? "DRIVER" : ride.passengerId === u.id ? "PASSENGER" : null;
  if (!source) throw new HttpError(403, "Not your ride.");
  const sosOpen = ["ACTIVE", "ESCALATED_POLICE", "ESCALATED_AMBULANCE"].includes(ride.sosState);
  if (["COMPLETED", "CANCELLED"].includes(ride.status) && (source === "DRIVER" || !sosOpen)) {
    throw new HttpError(409, "Ride has ended; location sharing stopped.");
  }

  const b = await body<{ lat: number; lng: number; accuracy?: number; speed?: number }>(req);
  const lat = num(b.lat, "lat"), lng = num(b.lng, "lng");
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new HttpError(400, "Invalid coordinates.");
  const at = new Date();
  await prisma.locationPing.create({ data: { rideId: ride.id, source, lat, lng, accuracy: b.accuracy ?? null, speed: b.speed ?? null, at } });
  if (source === "DRIVER") await evaluatePing(ride, { lat, lng, accuracy: b.accuracy, speed: b.speed });
  await tick(ride.id);
  return ok({ ok: true });
});
