import { prisma } from "@/lib/db";
import { HttpError, body, handle, num, ok, requireUser } from "@/lib/http";
import { evaluatePing } from "@/lib/deviation";
import { tick } from "@/lib/rides";

type RawPing = { lat: number; lng: number; accuracy?: number | null; speed?: number | null; at?: number | string | null };

function normalizePing(raw: RawPing, fallbackAt: Date) {
  const lat = num(raw.lat, "lat");
  const lng = num(raw.lng, "lng");
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new HttpError(400, "Invalid coordinates.");
  let at = fallbackAt;
  if (raw.at !== undefined && raw.at !== null) {
    const parsed = new Date(raw.at);
    const diff = Date.now() - parsed.getTime();
    if (Number.isFinite(parsed.getTime()) && diff >= -60_000 && diff <= 24 * 3600_000) {
      at = parsed;
    }
  }
  const accuracy = typeof raw.accuracy === "number" && Number.isFinite(raw.accuracy) && raw.accuracy >= 0 ? raw.accuracy : null;
  const speed = typeof raw.speed === "number" && Number.isFinite(raw.speed) && raw.speed >= 0 ? raw.speed : null;
  return { lat, lng, accuracy, speed, at };
}

export const POST = handle(async (req: Request, { params }: { params: { id: string } }) => {
  const u = await requireUser();
  const ride = await prisma.ride.findUnique({ where: { id: params.id } });
  if (!ride) throw new HttpError(404, "Ride not found.");
  const source = ride.driverId === u.id ? "DRIVER" : ride.passengerId === u.id ? "PASSENGER" : null;
  if (!source) throw new HttpError(403, "Not your ride.");

  const sosOpen = ["ACTIVE", "ESCALATED_POLICE", "ESCALATED_AMBULANCE"].includes(ride.sosState);
  const promptOpen = ["PASSENGER_PROMPTED", "CONTACTS_ALERTED"].includes(ride.deviationState);

  if (source === "DRIVER" && ["COMPLETED", "CANCELLED", "COMPLETION_CHECK"].includes(ride.status)) {
    throw new HttpError(409, "Ride has ended; location sharing stopped.");
  }
  if (source === "PASSENGER" && ["COMPLETED", "CANCELLED"].includes(ride.status) && !sosOpen && !promptOpen) {
    throw new HttpError(409, "Ride has ended; location sharing stopped.");
  }

  const b = await body<RawPing & { pings?: RawPing[] }>(req);
  const now = new Date();

  if (Array.isArray(b.pings) && b.pings.length > 0) {
    const clean = b.pings
      .slice(-50)
      .map((p) => normalizePing(p, now))
      .sort((a, z) => a.at.getTime() - z.at.getTime());

    await prisma.locationPing.createMany({
      data: clean.map((p) => ({ rideId: ride.id, source, lat: p.lat, lng: p.lng, accuracy: p.accuracy, speed: p.speed, at: p.at })),
    });
    const newest = clean[clean.length - 1];
    if (source === "DRIVER" && newest) {
      await evaluatePing(ride, { lat: newest.lat, lng: newest.lng, accuracy: newest.accuracy, speed: newest.speed });
    }
    await tick(ride.id);
    return ok({ ok: true, count: clean.length });
  }

  const p = normalizePing(b, now);
  await prisma.locationPing.create({ data: { rideId: ride.id, source, lat: p.lat, lng: p.lng, accuracy: p.accuracy, speed: p.speed, at: p.at } });
  if (source === "DRIVER") await evaluatePing(ride, { lat: p.lat, lng: p.lng, accuracy: p.accuracy, speed: p.speed });
  await tick(ride.id);
  return ok({ ok: true, count: 1 });
});
