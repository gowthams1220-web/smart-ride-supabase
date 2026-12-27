import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { audit } from "./audit";
import { HttpError } from "./http";
import { LocInput, alertContacts, ensureLinks, latestLocation, recordLocation, validCoords } from "./notify";
import { EmergencyPayload, Service, dispatchEmergency, reverseGeocode } from "./dispatch";
import { finaliseFareData } from "./rides";
import { parseCheckInMinutes } from "./validation";

const ACTIVE = ["ACTIVE", "ESCALATED_POLICE", "ESCALATED_AMBULANCE"];
export { recordLocation, validCoords };
export type { LocInput };

export async function startSos(
  rideId: string,
  passengerId: string,
  reason: "MANUAL" | "QUIET_TAP" | "DEVIATION_HELP",
  loc?: LocInput | null,
) {
  const ride = await prisma.ride.findUnique({ where: { id: rideId } });
  if (!ride) throw new HttpError(404, "Ride not found.");
  if (ride.passengerId !== passengerId) throw new HttpError(403, "Only the passenger can start SOS.");
  if (["REQUESTED", "CANCELLED"].includes(ride.status)) {
    throw new HttpError(409, "SOS is available once a driver has accepted the ride.");
  }
  if (ACTIVE.includes(ride.sosState)) {
    await recordLocation(rideId, "PASSENGER", loc ?? null);
    return { already: true, dispatch: null };
  }
  const r = await prisma.ride.updateMany({
    where: { id: rideId, sosState: { in: ["NONE", "CANCELLED"] } },
    data: { sosState: "ACTIVE", sosReason: reason, sosStartedAt: new Date(), sosCancelledAt: null },
  });
  if (!r.count) return { already: true, dispatch: null };
  await recordLocation(rideId, "PASSENGER", loc ?? null);
  await ensureLinks(rideId, 12);
  await audit(rideId, "PASSENGER", "SOS_STARTED", { reason, hasCurrentLocation: !!loc });
  const dispatch = await alertContacts(rideId, "SOS");
  return { already: false, dispatch };
}

/** Only the passenger can cancel. Enforced here on the server, never by UI alone. */
export async function cancelSos(rideId: string, userId: string) {
  const ride = await prisma.ride.findUnique({ where: { id: rideId }, include: { escalations: true } });
  if (!ride) throw new HttpError(404, "Ride not found.");
  if (ride.passengerId !== userId) throw new HttpError(403, "Only the passenger can cancel SOS.");
  if (!ACTIVE.includes(ride.sosState)) throw new HttpError(409, "No active SOS to cancel.");
  await prisma.ride.update({ where: { id: rideId }, data: { sosState: "CANCELLED", sosCancelledAt: new Date() } });
  await audit(rideId, "PASSENGER", "SOS_CANCELLED", { hadEscalations: ride.escalations.length });
  await alertContacts(rideId, "SOS_CANCELLED");
}

export async function respondDeviation(
  rideId: string,
  userId: string,
  answer: "OK" | "HELP",
  loc?: LocInput | null,
  extendMinutesRaw?: unknown,
) {
  const ride = await prisma.ride.findUnique({ where: { id: rideId } });
  if (!ride) throw new HttpError(404, "Ride not found.");
  if (ride.passengerId !== userId) throw new HttpError(403, "Only the passenger can answer the safety check.");
  if (answer === "HELP") {
    await audit(rideId, "PASSENGER", "SAFETY_HELP_REQUESTED", { safetyReason: ride.safetyReason ?? "DEVIATION" });
    return startSos(rideId, userId, "DEVIATION_HELP", loc);
  }

  const wasAlerted = ride.deviationState === "CONTACTS_ALERTED";
  const prevReason = ride.safetyReason ?? (ride.status === "COMPLETION_CHECK" ? "COMPLETION" : "DEVIATION");
  let extendMinutes: number | null = null;
  if (extendMinutesRaw !== undefined && extendMinutesRaw !== null && extendMinutesRaw !== "") {
    try {
      extendMinutes = parseCheckInMinutes(extendMinutesRaw);
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Invalid check-in extension.");
    }
  }

  const updateData: Record<string, unknown> = {
    deviationState: "ON_ROUTE",
    safetyReason: null,
    devSince: null,
    devStartDestM: null,
    promptedAt: null,
    devScore: null,
    stopSince: null,
    stopLat: null,
    stopLng: null,
    candidateJson: Prisma.DbNull,
  };

  if (ride.status === "COMPLETION_CHECK") {
    updateData.status = "COMPLETED";
    Object.assign(updateData, await finaliseFareData(ride, ride.completedAt ?? new Date()));
  } else if (prevReason === "CHECK_IN") {
    updateData.checkInAt = extendMinutes ? new Date(Date.now() + extendMinutes * 60_000) : null;
  } else {
    updateData.snoozeUntil = new Date(Date.now() + 5 * 60_000);
  }

  await prisma.ride.update({ where: { id: rideId }, data: updateData as never });

  if (ride.status === "COMPLETION_CHECK" && !ACTIVE.includes(ride.sosState)) {
    await prisma.shareLink.updateMany({ where: { rideId }, data: { expiresAt: new Date(Date.now() + 15 * 60_000) } });
  }

  await audit(rideId, "PASSENGER", "SAFETY_CHECK_CONFIRMED_SAFE", {
    safetyReason: prevReason,
    contactsHadBeenAlerted: wasAlerted,
    extendedMinutes: extendMinutes,
    finalisedCompletion: ride.status === "COMPLETION_CHECK",
  });

  if (wasAlerted) await alertContacts(rideId, "DEVIATION_CLEARED", prevReason);
  return { already: false, dispatch: null };
}

/** Allows passenger to set, extend, or clear the Check-in timer (10 min to 3 h) before/during trip. */
export async function setRideCheckIn(rideId: string, passengerId: string, rawMinutes: unknown) {
  const ride = await prisma.ride.findUnique({ where: { id: rideId } });
  if (!ride) throw new HttpError(404, "Ride not found.");
  if (ride.passengerId !== passengerId) throw new HttpError(403, "Only the passenger can configure check-in timers.");
  if (["COMPLETED", "CANCELLED"].includes(ride.status)) throw new HttpError(409, "Ride has already ended.");

  let mins: number | null;
  try {
    mins = parseCheckInMinutes(rawMinutes);
  } catch (e) {
    throw new HttpError(400, e instanceof Error ? e.message : "Invalid check-in time.");
  }

  const checkInAt = mins !== null ? new Date(Date.now() + mins * 60_000) : null;
  const clearingPrompt = ride.deviationState === "PASSENGER_PROMPTED" && ride.safetyReason === "CHECK_IN";
  await prisma.ride.update({
    where: { id: rideId },
    data: {
      checkInAt,
      ...(clearingPrompt ? { deviationState: "ON_ROUTE", safetyReason: null, promptedAt: null } : {}),
    },
  });
  await audit(rideId, "PASSENGER", checkInAt ? "CHECK_IN_SET" : "CHECK_IN_CLEARED", {
    minutes: mins,
    checkInAt: checkInAt?.toISOString() ?? null,
  });
  return { checkInAt };
}

export async function escalate(token: string, service: Service) {
  if (service !== "POLICE" && service !== "AMBULANCE") throw new HttpError(400, "Choose Police or Ambulance.");
  const link = await prisma.shareLink.findUnique({ where: { token }, include: { contact: true } });
  if (!link || link.expiresAt < new Date()) throw new HttpError(410, "This tracking link has expired.");
  const ride = await prisma.ride.findUnique({ where: { id: link.rideId }, include: { passenger: true, driver: true } });
  if (!ride) throw new HttpError(404, "Ride not found.");
  const emergency = ACTIVE.includes(ride.sosState) || ride.deviationState === "CONTACTS_ALERTED";
  if (!emergency) throw new HttpError(409, "Escalation is only available during an active SOS or unconfirmed safety check.");

  const recent = await prisma.escalation.findFirst({ where: { rideId: ride.id, service, createdAt: { gte: new Date(Date.now() - 60_000) } } });
  if (recent) throw new HttpError(429, `A ${service.toLowerCase()} request was already sent in the last minute.`);

  const loc = await latestLocation(ride.id);
  const geo = loc ? await reverseGeocode([loc.lat, loc.lng]) : null;
  const trail = await prisma.locationPing.findMany({ where: { rideId: ride.id }, orderBy: { at: "desc" }, take: 20, select: { lat: true, lng: true, at: true } });
  const now = new Date();
  const payload: EmergencyPayload = {
    service, rideId: ride.id, timestamp: now.toISOString(),
    passenger: { name: ride.passenger.name, phone: ride.passenger.phone ?? "Not provided" },
    driver: { name: ride.driver?.name ?? "Unknown", phone: ride.driver?.phone ?? "Unknown" },
    vehicle: { plate: ride.driver?.vehiclePlate ?? "Unknown", model: ride.driver?.vehicleModel ?? null, color: ride.driver?.vehicleColor ?? null },
    location: loc ? { lat: loc.lat, lng: loc.lng, accuracy: loc.accuracy, timestamp: loc.at.toISOString(), ...(geo ?? {}) } : null,
    trail: trail.map((t) => ({ lat: t.lat, lng: t.lng, at: t.at.toISOString() })),
    requestedBy: { name: link.contact.name, phone: link.contact.phone },
  };
  const result = await dispatchEmergency(payload);
  await prisma.escalation.create({
    data: { rideId: ride.id, service, requestedBy: link.contact.name, provider: result.provider, status: result.status, reference: result.reference, message: result.message, payload: payload as never },
  });
  await prisma.ride.update({ where: { id: ride.id }, data: { sosState: service === "POLICE" ? "ESCALATED_POLICE" : "ESCALATED_AMBULANCE", sosStartedAt: ride.sosStartedAt ?? now, sosReason: ride.sosReason ?? "CONTACT_ESCALATION" } });
  await audit(ride.id, `CONTACT:${link.contact.name}`, `ESCALATED_${service}`, { provider: result.provider, status: result.status });
  return { ...result, service, payloadPreview: { location: payload.location } };
}
