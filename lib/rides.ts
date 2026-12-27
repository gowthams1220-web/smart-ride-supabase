import { Ride } from "@prisma/client";
import { prisma } from "./db";
import { audit } from "./audit";
import { HttpError } from "./http";
import { PROMPT_TIMEOUT_S } from "./deviation";
import { publicChannelInfo } from "./channels";
import { LocInput, alertContacts, ensureLinks, latestLocation, recordLocation, syncRecentTwilioStatuses } from "./notify";
import { Fare, VehicleType, computeFare, explainDifference } from "./fare";
import { LatLng, haversine } from "./geo";
import { evaluateCheckInDue, isWrongDestinationEnd } from "./safetyChecks";

const ACTIVE_SOS = ["ACTIVE", "ESCALATED_POLICE", "ESCALATED_AMBULANCE"];

/** Computes actual driven distance and final fare snapshot for completion or delayed confirmation. */
export async function finaliseFareData(ride: Ride, endAt = new Date()) {
  const pings = await prisma.locationPing.findMany({
    where: { rideId: ride.id, source: "DRIVER", at: { gte: ride.startedAt ?? ride.createdAt } },
    orderBy: { at: "asc" },
    select: { lat: true, lng: true },
  });
  let meters = 0;
  for (let i = 1; i < pings.length; i++) meters += haversine([pings[i - 1].lat, pings[i - 1].lng], [pings[i].lat, pings[i].lng]);
  const distanceM = pings.length >= 3 ? meters : ride.estDistanceM;
  const est = ride.estimateJson as unknown as Fare;
  const tolls = est.lines.find((l) => l.key === "tolls")?.amount ?? 0;
  const final = computeFare({
    vehicle: ride.vehicleType as VehicleType,
    distanceKm: distanceM / 1000,
    waitingSeconds: ride.waitingSeconds,
    tollsInr: tolls,
    at: ride.startedAt ?? endAt,
    kind: "FINAL",
  });

  const data: Record<string, unknown> = {
    actualDistanceM: distanceM,
    finalJson: { ...final, differences: explainDifference(est, final) },
  };
  if (ride.paymentTiming === "PREPAID" && ride.paidAmount != null && Number(ride.paidAmount) > 0) {
    data.paymentStatus = final.total > Number(ride.paidAmount) + 0.01 ? "PENDING" : "PAID";
  }
  return data;
}

/** Time-based safety state transitions driven on every ping and poll (serverless-friendly). */
export async function tick(rideId: string) {
  const ride = await prisma.ride.findUnique({ where: { id: rideId } });
  if (!ride || ["COMPLETED", "CANCELLED"].includes(ride.status)) return;

  const nowMs = Date.now();
  if (
    ride.deviationState === "PASSENGER_PROMPTED" &&
    ride.promptedAt &&
    nowMs - ride.promptedAt.getTime() > PROMPT_TIMEOUT_S() * 1000
  ) {
    const reason = ride.safetyReason ?? (ride.status === "COMPLETION_CHECK" ? "COMPLETION" : "DEVIATION");
    const r = await prisma.ride.updateMany({
      where: { id: rideId, deviationState: "PASSENGER_PROMPTED" },
      data: { deviationState: "CONTACTS_ALERTED", contactsAlertedAt: new Date(nowMs), safetyReason: reason },
    });
    if (r.count) {
      if (ride.status === "COMPLETION_CHECK") await ensureLinks(rideId, 12);
      await audit(rideId, "system", "NO_RESPONSE_CONTACTS_ALERTED", {
        timeoutS: PROMPT_TIMEOUT_S(),
        safetyReason: reason,
      });
      await alertContacts(rideId, "DEVIATION", reason);
    }
    return;
  }

  if (
    evaluateCheckInDue({
      status: ride.status,
      sosState: ride.sosState,
      deviationState: ride.deviationState,
      checkInAt: ride.checkInAt,
      nowMs,
    })
  ) {
    const r = await prisma.ride.updateMany({
      where: {
        id: rideId,
        status: { in: ["REQUESTED", "ACCEPTED", "ARRIVED", "STARTED"] },
        deviationState: { in: ["ON_ROUTE", "SUSPECTED"] },
        checkInAt: { not: null, lte: new Date(nowMs) },
      },
      data: {
        deviationState: "PASSENGER_PROMPTED",
        safetyReason: "CHECK_IN",
        promptedAt: new Date(nowMs),
      },
    });
    if (r.count) {
      await audit(rideId, "system", "CHECK_IN_TIMER_EXPIRED", { checkInAt: ride.checkInAt?.toISOString() });
    }
  }
}

const NEXT: Record<string, { to: string; by: "DRIVER" | "PASSENGER" }[]> = {
  REQUESTED: [{ to: "CANCELLED", by: "PASSENGER" }],
  ACCEPTED: [{ to: "ARRIVED", by: "DRIVER" }, { to: "CANCELLED", by: "PASSENGER" }, { to: "CANCELLED", by: "DRIVER" }],
  ARRIVED: [{ to: "STARTED", by: "DRIVER" }, { to: "CANCELLED", by: "PASSENGER" }, { to: "CANCELLED", by: "DRIVER" }],
  STARTED: [{ to: "COMPLETED", by: "DRIVER" }, { to: "CANCELLED", by: "PASSENGER" }, { to: "CANCELLED", by: "DRIVER" }],
};

export async function transition(
  rideId: string,
  to: string,
  actor: { id: string; role: "PASSENGER" | "DRIVER"; name: string },
  otp?: string,
  loc?: LocInput | null,
) {
  const ride = await prisma.ride.findUnique({ where: { id: rideId } });
  if (!ride) throw new HttpError(404, "Ride not found.");
  if (ride.passengerId !== actor.id && ride.driverId !== actor.id) throw new HttpError(403, "Not your ride.");
  if (!NEXT[ride.status]?.some((n) => n.to === to && n.by === actor.role)) {
    throw new HttpError(409, `Cannot move ride from ${ride.status} to ${to}.`);
  }
  if (to === "STARTED") {
    if (ride.otpAttempts >= 5) {
      throw new HttpError(429, "Too many wrong OTP attempts. Ask the passenger to contact support or cancel the ride.");
    }
    if (!otp || otp.trim() !== ride.startOtp) {
      await prisma.ride.update({ where: { id: rideId }, data: { otpAttempts: { increment: 1 } } });
      await audit(rideId, `DRIVER:${actor.name}`, "START_OTP_WRONG");
      throw new HttpError(403, "Wrong OTP. Ask the passenger for the 4-digit code shown in their app.");
    }
  }

  const now = new Date();
  let targetStatus = to;
  const data: Record<string, unknown> = { status: to };
  let completionDistanceM: number | null = null;

  if (to === "ARRIVED") data.arrivedAt = now;
  if (to === "STARTED") {
    data.startedAt = now;
    data.waitingSeconds = ride.arrivedAt ? Math.max(0, Math.round((now.getTime() - ride.arrivedAt.getTime()) / 1000)) : 0;
  }
  if (to === "COMPLETED") {
    if (loc) await recordLocation(rideId, actor.role, loc);
    const lastDriverPing = loc
      ? { lat: loc.lat, lng: loc.lng }
      : await prisma.locationPing.findFirst({
          where: { rideId, source: "DRIVER" },
          orderBy: { at: "desc" },
          select: { lat: true, lng: true },
        });
    const wrongCheck = isWrongDestinationEnd(lastDriverPing, [ride.dropLat, ride.dropLng], 500);
    completionDistanceM = wrongCheck.distanceM;
    data.completedAt = now;

    if (wrongCheck.wrongEnd) {
      targetStatus = "COMPLETION_CHECK";
      data.status = "COMPLETION_CHECK";
      if (!ACTIVE_SOS.includes(ride.sosState) && ride.deviationState !== "CONTACTS_ALERTED") {
        data.deviationState = "PASSENGER_PROMPTED";
        data.safetyReason = "COMPLETION";
        data.promptedAt = now;
      }
    } else {
      Object.assign(data, await finaliseFareData(ride, now));
    }
  }
  if (to === "CANCELLED") {
    data.completedAt = now;
    if (ride.paymentTiming === "PREPAID" && ride.paidAmount != null && Number(ride.paidAmount) > 0 && ride.paymentStatus !== "REFUNDED") {
      data.paymentStatus = "REFUND_DUE";
    }
    if (ride.deviationState === "SUSPECTED") {
      data.deviationState = "ON_ROUTE";
      data.safetyReason = null;
      data.devSince = null;
    }
  }

  const updated = await prisma.ride.updateMany({ where: { id: rideId, status: ride.status }, data: data as never });
  if (!updated.count) throw new HttpError(409, "Ride status already updated.");

  await audit(
    rideId,
    `${actor.role}:${actor.name}`,
    targetStatus === "COMPLETION_CHECK" ? "COMPLETION_CHECK_TRIGGERED" : `STATUS_${targetStatus}`,
    completionDistanceM != null ? { distanceToDropM: completionDistanceM } : undefined,
  );

  if (to === "STARTED") {
    await recordLocation(rideId, actor.role, loc ?? null);
    await ensureLinks(rideId);
    await alertContacts(rideId, "SHARE");
  }
  if (targetStatus === "COMPLETION_CHECK") {
    await ensureLinks(rideId, 12);
  }
  if (targetStatus === "COMPLETED" || to === "CANCELLED") {
    const emergencyOpen =
      ACTIVE_SOS.includes(ride.sosState) ||
      ride.deviationState === "CONTACTS_ALERTED" ||
      ride.deviationState === "PASSENGER_PROMPTED";
    if (!emergencyOpen) {
      await prisma.shareLink.updateMany({ where: { rideId }, data: { expiresAt: new Date(Date.now() + 15 * 60_000) } });
    }
  }
}

/** Full view for passenger / driver screens. */
export async function rideView(rideId: string, forDriver = false) {
  await tick(rideId);

  const ride = await prisma.ride.findUnique({
    where: { id: rideId },
    include: {
      passenger: { select: { id: true, name: true, phone: true } },
      driver: {
        select: {
          id: true,
          name: true,
          phone: true,
          vehicleModel: true,
          vehicleColor: true,
          vehiclePlate: true,
          vehicleType: true,
          photo: true,
          upiId: true,
        },
      },
      ...(forDriver
        ? {}
        : {
            links: { include: { contact: true } },
            escalations: { orderBy: { createdAt: "desc" } },
          }),
    },
  });
  if (!ride) return null;

  const [driverPings, passengerPing, rawAlerts] = await Promise.all([
    prisma.locationPing.findMany({ where: { rideId, source: "DRIVER" }, orderBy: { at: "desc" }, take: 40, select: { lat: true, lng: true, accuracy: true, at: true } }),
    forDriver ? Promise.resolve(null) : prisma.locationPing.findFirst({ where: { rideId, source: "PASSENGER" }, orderBy: { at: "desc" } }),
    forDriver ? Promise.resolve([]) : prisma.alert.findMany({ where: { rideId }, orderBy: { createdAt: "desc" }, take: 60, include: { contact: { select: { name: true, phone: true } } } }),
  ]);
  const alerts = forDriver ? rawAlerts : await syncRecentTwilioStatuses(rawAlerts);
  const driverPing = driverPings[0] ?? null;
  const trail = driverPings.map((p) => ({ lat: p.lat, lng: p.lng, at: p.at })).reverse();
  return {
    ride: {
      ...ride,
      links: "links" in ride ? ride.links : [],
      escalations: "escalations" in ride ? ride.escalations : [],
      paidAmount: ride.paidAmount != null ? Number(ride.paidAmount) : null,
    },
    driverPing,
    passengerPing,
    alerts,
    trail,
    promptTimeoutS: PROMPT_TIMEOUT_S(),
    ...(forDriver ? {} : { channels: publicChannelInfo() }),
  };
}

export { latestLocation };
export type LL = LatLng;
