import { prisma } from "@/lib/db";
import { HttpError, body, handle, ok, requireUser } from "@/lib/http";
import { getRoutes } from "@/lib/routing";
import { VEHICLES, VehicleType, computeFare, estimateTolls } from "@/lib/fare";
import { parseCheckInMinutes } from "@/lib/validation";
import { randomBytes, randomInt } from "crypto";

export const dynamic = "force-dynamic";

type Pt = { lat: number; lng: number; address?: string };

export const POST = handle(async (req: Request) => {
  const u = await requireUser("PASSENGER");
  const b = await body<{
    pickup?: Pt;
    drop?: Pt;
    vehicleType?: string;
    paymentMethod?: string;
    paymentTiming?: string;
    prepaidConfirmed?: boolean;
    upiRef?: string;
    checkInMinutes?: number | null;
  }>(req);
  if (!b.pickup || !b.drop) throw new HttpError(400, "Pickup and drop are required.");
  if (!b.vehicleType || !(b.vehicleType in VEHICLES)) throw new HttpError(400, "Choose a vehicle type.");
  let checkInMins: number | null = null;
  try {
    checkInMins = parseCheckInMinutes(b.checkInMinutes);
  } catch (e) {
    throw new HttpError(400, e instanceof Error ? e.message : "Invalid check-in time.");
  }
  const paymentMethod = (b.paymentMethod || "UPI").toUpperCase();
  const paymentTiming = (b.paymentTiming || "POSTPAID").toUpperCase();
  if (paymentMethod !== "UPI" && paymentMethod !== "CASH") throw new HttpError(400, "Choose UPI or Cash.");
  if (paymentTiming !== "PREPAID" && paymentTiming !== "POSTPAID") throw new HttpError(400, "Choose pay before ride or pay after ride.");
  if (paymentTiming === "PREPAID" && paymentMethod !== "UPI") throw new HttpError(400, "Pay-before-ride requires UPI.");
  if (paymentTiming === "PREPAID" && !b.prepaidConfirmed) throw new HttpError(400, "Confirm upfront UPI payment before booking.");

  const [contacts, active, { routes }] = await Promise.all([
    prisma.trustedContact.findMany({ where: { userId: u.id }, select: { id: true } }),
    prisma.ride.findFirst({ where: { passengerId: u.id, status: { in: ["REQUESTED", "ACCEPTED", "ARRIVED", "STARTED"] } }, select: { id: true } }),
    getRoutes([b.pickup.lat, b.pickup.lng], [b.drop.lat, b.drop.lng]),
  ]);
  if (contacts.length < 1) throw new HttpError(409, "Add at least one trusted contact before booking.");
  if (active) throw new HttpError(409, "You already have an active ride.");

  const km = routes[0].distanceM / 1000;
  const estimate = computeFare({ vehicle: b.vehicleType as VehicleType, distanceKm: km, tollsInr: estimateTolls(km), kind: "ESTIMATE" });
  const upiRef = (b.upiRef ?? "").trim().slice(0, 64) || null;
  const prepaid = paymentTiming === "PREPAID";
  const expiresAt = new Date(Date.now() + 12 * 3600_000);
  const ride = await prisma.ride.create({
    data: {
      passengerId: u.id, vehicleType: b.vehicleType,
      pickupLat: b.pickup.lat, pickupLng: b.pickup.lng, pickupAddress: b.pickup.address || "Pinned pickup",
      dropLat: b.drop.lat, dropLng: b.drop.lng, dropAddress: b.drop.address || "Pinned drop",
      routeJson: routes[0].coords as never, altRoutesJson: routes.slice(1).map((r) => r.coords) as never,
      estimateJson: estimate as never, startOtp: String(randomInt(1000, 10000)), estDistanceM: routes[0].distanceM, estDurationS: routes[0].durationS,
      paymentMethod, paymentTiming,
      paymentStatus: prepaid ? "PAID" : "PENDING",
      paidAmount: prepaid ? estimate.total : null,
      paidAt: prepaid ? new Date() : null,
      upiRef: prepaid ? (upiRef ?? "UPI-PREPAID") : null,
      checkInAt: checkInMins !== null ? new Date(Date.now() + checkInMins * 60_000) : null,
      links: { create: contacts.map((c) => ({ token: randomBytes(24).toString("base64url"), contactId: c.id, expiresAt })) },
      audits: { create: { actor: `PASSENGER:${u.name}`, action: "RIDE_REQUESTED", meta: { estimateTotal: estimate.total, paymentMethod, paymentTiming, prepaid } as never } },
    },
  });
  return ok({ id: ride.id }, 201);
});

export const GET = handle(async () => {
  const u = await requireUser();
  const where = u.role === "PASSENGER" ? { passengerId: u.id } : { driverId: u.id };
  const rides = await prisma.ride.findMany({
    where, orderBy: { createdAt: "desc" }, take: 15,
    select: { id: true, status: true, pickupAddress: true, dropAddress: true, createdAt: true, estimateJson: true, finalJson: true, paymentMethod: true, paymentTiming: true, paymentStatus: true, paidAmount: true },
  });
  return ok(
    rides.map((r) => ({
      ...r,
      status: u.role === "DRIVER" && r.status === "COMPLETION_CHECK" ? "COMPLETED" : r.status,
      paidAmount: r.paidAmount != null ? Number(r.paidAmount) : null,
    })),
  );
});
