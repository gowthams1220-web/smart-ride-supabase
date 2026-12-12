import { prisma } from "./db";
import { audit } from "./audit";
import { HttpError } from "./http";
import { PROMPT_TIMEOUT_S } from "./deviation";
import { LocInput, alertContacts, ensureLinks, latestLocation, recordLocation } from "./notify";
import { Fare, VehicleType, computeFare, explainDifference } from "./fare";
import { LatLng, haversine } from "./geo";

/** Time-based transitions. Called on every poll so no background worker is needed on serverless. */
export async function tick(rideId: string) {
  const ride = await prisma.ride.findUnique({ where: { id: rideId } });
  if (!ride || ride.status !== "STARTED") return;
  if (ride.deviationState === "PASSENGER_PROMPTED" && ride.promptedAt && Date.now() - ride.promptedAt.getTime() > PROMPT_TIMEOUT_S() * 1000) {
    const r = await prisma.ride.updateMany({ where: { id: rideId, deviationState: "PASSENGER_PROMPTED" }, data: { deviationState: "CONTACTS_ALERTED", contactsAlertedAt: new Date() } });
    if (r.count) { // atomic guard: only one poller sends the alert
      await audit(rideId, "system", "NO_RESPONSE_CONTACTS_ALERTED", { timeoutS: PROMPT_TIMEOUT_S() });
      await alertContacts(rideId, "DEVIATION");
    }
  }
}

const NEXT: Record<string, { to: string; by: "DRIVER" | "PASSENGER" }[]> = {
  REQUESTED: [{ to: "CANCELLED", by: "PASSENGER" }],
  ACCEPTED: [{ to: "ARRIVED", by: "DRIVER" }, { to: "CANCELLED", by: "PASSENGER" }, { to: "CANCELLED", by: "DRIVER" }],
  ARRIVED: [{ to: "STARTED", by: "DRIVER" }, { to: "CANCELLED", by: "PASSENGER" }, { to: "CANCELLED", by: "DRIVER" }],
  STARTED: [{ to: "COMPLETED", by: "DRIVER" }, { to: "CANCELLED", by: "PASSENGER" }, { to: "CANCELLED", by: "DRIVER" }],
};

export async function transition(rideId: string, to: string, actor: { id: string; role: "PASSENGER" | "DRIVER"; name: string }, otp?: string, loc?: LocInput | null) {
  const ride = await prisma.ride.findUnique({ where: { id: rideId } });
  if (!ride) throw new HttpError(404, "Ride not found.");
  if (ride.passengerId !== actor.id && ride.driverId !== actor.id) throw new HttpError(403, "Not your ride.");
  if (!NEXT[ride.status]?.some((n) => n.to === to && n.by === actor.role)) throw new HttpError(409, `Cannot move ride from ${ride.status} to ${to}.`);
  if (to === "STARTED") {
    if (ride.otpAttempts >= 5) throw new HttpError(429, "Too many wrong OTP attempts. Ask the passenger to contact support or cancel the ride.");
    if (!otp || otp.trim() !== ride.startOtp) {
      await prisma.ride.update({ where: { id: rideId }, data: { otpAttempts: { increment: 1 } } });
      await audit(rideId, `DRIVER:${actor.name}`, "START_OTP_WRONG");
      throw new HttpError(403, "Wrong OTP. Ask the passenger for the 4-digit code shown in their app.");
    }
  }
  const now = new Date();
  const data: Record<string, unknown> = { status: to };

  if (to === "ARRIVED") data.arrivedAt = now;
  if (to === "STARTED") {
    data.startedAt = now;
    data.waitingSeconds = ride.arrivedAt ? Math.max(0, Math.round((now.getTime() - ride.arrivedAt.getTime()) / 1000)) : 0;
  }
  if (to === "COMPLETED") {
    data.completedAt = now;
    const pings = await prisma.locationPing.findMany({ where: { rideId, source: "DRIVER", at: { gte: ride.startedAt ?? ride.createdAt } }, orderBy: { at: "asc" }, select: { lat: true, lng: true } });
    let meters = 0;
    for (let i = 1; i < pings.length; i++) meters += haversine([pings[i - 1].lat, pings[i - 1].lng], [pings[i].lat, pings[i].lng]);
    const distanceM = pings.length >= 3 ? meters : ride.estDistanceM; // not enough GPS data: bill the estimate
    data.actualDistanceM = distanceM;
    const est = ride.estimateJson as unknown as Fare;
    const tolls = est.lines.find((l) => l.key === "tolls")?.amount ?? 0;
    const final = computeFare({ vehicle: ride.vehicleType as VehicleType, distanceKm: distanceM / 1000, waitingSeconds: ride.waitingSeconds, tollsInr: tolls, at: ride.startedAt ?? now, kind: "FINAL" });
    data.finalJson = { ...final, differences: explainDifference(est, final) };
    if (ride.paymentTiming === "PREPAID" && ride.paidAmount != null && Number(ride.paidAmount) > 0) {
      data.paymentStatus = final.total > Number(ride.paidAmount) + 0.01 ? "PENDING" : "PAID";
    }
  }
  if (to === "CANCELLED") {
    data.completedAt = now;
    if (ride.paymentTiming === "PREPAID" && ride.paidAmount != null && Number(ride.paidAmount) > 0 && ride.paymentStatus !== "REFUNDED") {
      data.paymentStatus = "REFUND_DUE";
    }
    if (ride.deviationState === "SUSPECTED" || ride.deviationState === "PASSENGER_PROMPTED") {
      data.deviationState = "ON_ROUTE";
      data.devSince = null;
      data.promptedAt = null;
    }
  }
  const updated = await prisma.ride.updateMany({ where: { id: rideId, status: ride.status }, data: data as never });
  if (!updated.count) throw new HttpError(409, "Ride status already updated.");
  await audit(rideId, `${actor.role}:${actor.name}`, `STATUS_${to}`);

  if (to === "STARTED") {
    await recordLocation(rideId, actor.role, loc ?? null);
    await ensureLinks(rideId);
    await alertContacts(rideId, "SHARE");
  }
  if (to === "COMPLETED" || to === "CANCELLED") {
    // keep links alive only while an emergency is open; otherwise expire in 15 minutes
    if (ride.sosState === "NONE" || ride.sosState === "CANCELLED") {
      await prisma.shareLink.updateMany({ where: { rideId }, data: { expiresAt: new Date(Date.now() + 15 * 60_000) } });
    }
  }
}

/** Full view for the passenger / driver screens. */
export async function rideView(rideId: string, forDriver = false) {
  const ride = await prisma.ride.findUnique({
    where: { id: rideId },
    include: {
      passenger: { select: { id: true, name: true, phone: true } },
      driver: { select: { id: true, name: true, phone: true, vehicleModel: true, vehicleColor: true, vehiclePlate: true, upiId: true } },
      ...(forDriver ? {} : {
        links: { include: { contact: true } },
        escalations: { orderBy: { createdAt: "desc" } },
      }),
    },
  });
  if (!ride) return null;
  if (ride.status === "STARTED" && ride.deviationState === "PASSENGER_PROMPTED" && ride.promptedAt && Date.now() - ride.promptedAt.getTime() > PROMPT_TIMEOUT_S() * 1000) {
    const r = await prisma.ride.updateMany({ where: { id: rideId, deviationState: "PASSENGER_PROMPTED" }, data: { deviationState: "CONTACTS_ALERTED", contactsAlertedAt: new Date() } });
    if (r.count) {
      await audit(rideId, "system", "NO_RESPONSE_CONTACTS_ALERTED", { timeoutS: PROMPT_TIMEOUT_S() });
      await alertContacts(rideId, "DEVIATION");
      ride.deviationState = "CONTACTS_ALERTED";
    }
  }
  const [driverPings, passengerPing, alerts] = await Promise.all([
    prisma.locationPing.findMany({ where: { rideId, source: "DRIVER" }, orderBy: { at: "desc" }, take: 40, select: { lat: true, lng: true, accuracy: true, at: true } }),
    forDriver ? Promise.resolve(null) : prisma.locationPing.findFirst({ where: { rideId, source: "PASSENGER" }, orderBy: { at: "desc" } }),
    forDriver ? Promise.resolve([]) : prisma.alert.findMany({ where: { rideId }, orderBy: { createdAt: "desc" }, take: 60, include: { contact: { select: { name: true, phone: true } } } }),
  ]);
  const driverPing = driverPings[0] ?? null;
  const trail = driverPings.map((p) => ({ lat: p.lat, lng: p.lng, at: p.at })).reverse();
  return {
    ride: {
      ...ride,
      links: "links" in ride ? ride.links : [],
      escalations: "escalations" in ride ? ride.escalations : [],
      paidAmount: ride.paidAmount != null ? Number(ride.paidAmount) : null,
    },
    driverPing, passengerPing, alerts, trail, promptTimeoutS: PROMPT_TIMEOUT_S(),
  };
}

export { latestLocation };
export type LL = LatLng;
