import { prisma } from "@/lib/db";
import { haversine } from "@/lib/geo";
import { HttpError, handle, ok } from "@/lib/http";
import { tick } from "@/lib/rides";
import { latestLocation } from "@/lib/notify";
export const dynamic = "force-dynamic";

export const GET = handle(async (_req: Request, { params }: { params: { token: string } }) => {
  const link = await prisma.shareLink.findUnique({ where: { token: params.token }, include: { contact: true } });
  if (!link) throw new HttpError(404, "Tracking link not found.");
  if (link.expiresAt < new Date()) throw new HttpError(410, "This tracking link has expired.");
  await tick(link.rideId);
  await prisma.shareLink.update({ where: { id: link.id }, data: { lastViewedAt: new Date() } });
  const ride = await prisma.ride.findUnique({
    where: { id: link.rideId },
    include: {
      passenger: { select: { name: true, phone: true } },
      driver: {
        select: {
          name: true,
          phone: true,
          vehicleModel: true,
          vehicleColor: true,
          vehiclePlate: true,
          vehicleType: true,
          photo: true,
        },
      },
      escalations: { orderBy: { createdAt: "desc" }, take: 5 },
    },
  });
  if (!ride) throw new HttpError(404, "Ride not found.");

  const [loc, driverPing, passengerPing] = await Promise.all([
    latestLocation(ride.id),
    prisma.locationPing.findFirst({
      where: { rideId: ride.id, source: "DRIVER" },
      orderBy: { at: "desc" },
      select: { lat: true, lng: true, accuracy: true, speed: true, at: true },
    }),
    prisma.locationPing.findFirst({
      where: { rideId: ride.id, source: "PASSENGER" },
      orderBy: { at: "desc" },
      select: { lat: true, lng: true, accuracy: true, speed: true, at: true },
    }),
  ]);

  const trail = await prisma.locationPing.findMany({
    where: { rideId: ride.id, ...(loc ? { source: loc.source } : {}) },
    orderBy: { at: "desc" },
    take: 40,
    select: { lat: true, lng: true, at: true },
  });

  const activePoint = loc ?? driverPing ?? passengerPing;
  const distanceToDropM = activePoint
    ? haversine([activePoint.lat, activePoint.lng], [ride.dropLat, ride.dropLng])
    : null;
  const distanceToDropKm = distanceToDropM !== null ? Math.round(distanceToDropM / 100) / 10 : null;
  const speedMps = activePoint?.speed && activePoint.speed > 0.5 ? activePoint.speed : 8.3; // ~30 km/h fallback
  const estimatedMinLeft =
    distanceToDropM !== null && ["STARTED", "ARRIVED", "ACCEPTED"].includes(ride.status)
      ? Math.max(1, Math.round(distanceToDropM / speedMps / 60))
      : null;

  const sosOpen = ["ACTIVE", "ESCALATED_POLICE", "ESCALATED_AMBULANCE"].includes(ride.sosState);
  const deviationOpen = ride.deviationState === "CONTACTS_ALERTED";
  return ok({
    contactName: link.contact.name,
    ride: {
      id: ride.id,
      status: ride.status,
      sosState: ride.sosState,
      deviationState: deviationOpen ? ride.deviationState : "ON_ROUTE",
      safetyReason: deviationOpen ? (ride.safetyReason ?? (ride.status === "COMPLETION_CHECK" ? "COMPLETION" : "DEVIATION")) : null,
      passenger: ride.passenger,
      driver: ride.driver,
      pickup: ride.pickupAddress,
      drop: ride.dropAddress,
      pickupLat: ride.pickupLat,
      pickupLng: ride.pickupLng,
      dropLat: ride.dropLat,
      dropLng: ride.dropLng,
      route: ride.routeJson,
      sosStartedAt: ride.sosStartedAt,
    },
    location: loc,
    driverLocation: driverPing,
    passengerLocation: passengerPing,
    distanceToDropKm,
    estimatedMinLeft,
    trail: trail.reverse(),
    canEscalate: sosOpen || deviationOpen,
    escalations: ride.escalations.map((e) => ({ service: e.service, status: e.status, provider: e.provider, message: e.message, at: e.createdAt, reference: e.reference })),
  });
});
