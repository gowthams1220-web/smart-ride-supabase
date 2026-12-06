import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { HttpError, body, handle, ok, requireUser } from "@/lib/http";
import { getRoutes } from "@/lib/routing";
import { VEHICLES, VehicleType, computeFare, estimateTolls } from "@/lib/fare";
import { ensureLinks } from "@/lib/notify";
import { randomInt } from "crypto";

export const dynamic = "force-dynamic";

type Pt = { lat: number; lng: number; address?: string };

export const POST = handle(async (req: Request) => {
  const u = await requireUser("PASSENGER");
  const b = await body<{ pickup?: Pt; drop?: Pt; vehicleType?: string }>(req);
  if (!b.pickup || !b.drop) throw new HttpError(400, "Pickup and drop are required.");
  if (!b.vehicleType || !(b.vehicleType in VEHICLES)) throw new HttpError(400, "Choose a vehicle type.");
  if ((await prisma.trustedContact.count({ where: { userId: u.id } })) < 1) throw new HttpError(409, "Add at least one trusted contact before booking.");
  const active = await prisma.ride.findFirst({ where: { passengerId: u.id, status: { in: ["REQUESTED", "ACCEPTED", "ARRIVED", "STARTED"] } } });
  if (active) throw new HttpError(409, "You already have an active ride.");

  const { routes } = await getRoutes([b.pickup.lat, b.pickup.lng], [b.drop.lat, b.drop.lng]);
  const km = routes[0].distanceM / 1000;
  const estimate = computeFare({ vehicle: b.vehicleType as VehicleType, distanceKm: km, tollsInr: estimateTolls(km), kind: "ESTIMATE" });
  const ride = await prisma.ride.create({
    data: {
      passengerId: u.id, vehicleType: b.vehicleType,
      pickupLat: b.pickup.lat, pickupLng: b.pickup.lng, pickupAddress: b.pickup.address || "Pinned pickup",
      dropLat: b.drop.lat, dropLng: b.drop.lng, dropAddress: b.drop.address || "Pinned drop",
      routeJson: routes[0].coords as never, altRoutesJson: routes.slice(1).map((r) => r.coords) as never,
      estimateJson: estimate as never, startOtp: String(randomInt(1000, 10000)), estDistanceM: routes[0].distanceM, estDurationS: routes[0].durationS,
    },
  });
  await ensureLinks(ride.id);
  await audit(ride.id, `PASSENGER:${u.name}`, "RIDE_REQUESTED", { estimateTotal: estimate.total });
  return ok({ id: ride.id }, 201);
});

export const GET = handle(async () => {
  const u = await requireUser();
  const where = u.role === "PASSENGER" ? { passengerId: u.id } : { driverId: u.id };
  const rides = await prisma.ride.findMany({ where, orderBy: { createdAt: "desc" }, take: 15, select: { id: true, status: true, pickupAddress: true, dropAddress: true, createdAt: true, estimateJson: true, finalJson: true } });
  return ok(rides);
});
