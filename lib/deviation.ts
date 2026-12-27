import { Prisma, Ride } from "@prisma/client";
import { prisma } from "./db";
import { audit } from "./audit";
import { LatLng, distToPolyline, haversine, polylineLength } from "./geo";
import { getRoute } from "./routing";
import { isNight } from "./fare";
import { evaluateLongStopStep } from "./safetyChecks";

const BUFFER_M = () => Number(process.env.DEVIATION_BUFFER_M || 200);
const MIN_SECONDS = () => Number(process.env.DEVIATION_MIN_SECONDS || 45);
const TOLERANCE = () => Number(process.env.DEVIATION_REROUTE_TOLERANCE || 1.4);
export const PROMPT_TIMEOUT_S = () => Number(process.env.DEVIATION_PROMPT_TIMEOUT_S || 60);

type Cand = { coords: LatLng[]; fetchedAt: number; plausible: boolean };
type Ping = { lat: number; lng: number; accuracy?: number | null; speed?: number | null };

const ACTIVE_SOS = ["ACTIVE", "ESCALATED_POLICE", "ESCALATED_AMBULANCE"];

/**
 * Evaluate one driver GPS ping for route deviation and prolonged stops:
 *  1. Inside planned/alternative route corridor -> clear any pure route-deviation suspicion, then check long stop.
 *  2. Outside every corridor -> SUSPECTED, check plausible alternative route, score deviation.
 *  3. Either check crossing its threshold transitions to PASSENGER_PROMPTED with safetyReason (DEVIATION or LONG_STOP).
 */
export async function evaluatePing(ride: Ride, p: Ping) {
  if (ride.status !== "STARTED" || ACTIVE_SOS.includes(ride.sosState)) return;
  const now = Date.now();
  if (ride.snoozeUntil && ride.snoozeUntil.getTime() > now) return;
  if (p.accuracy && p.accuracy > 100) return;

  const pos: LatLng = [p.lat, p.lng];
  const primary = ride.routeJson as unknown as LatLng[];
  const alts = ride.altRoutesJson as unknown as LatLng[][];
  const buffer = BUFFER_M();

  let minDist = Infinity;
  for (const r of [primary, ...alts]) minDist = Math.min(minDist, distToPolyline(pos, r).dist);
  const onCorridor = minDist <= buffer;

  const stopStep = evaluateLongStopStep(
    {
      status: ride.status,
      sosState: ride.sosState,
      deviationState: ride.deviationState,
      snoozeUntil: ride.snoozeUntil,
      stopSince: ride.stopSince,
      stopLat: ride.stopLat,
      stopLng: ride.stopLng,
    },
    p,
    { pickupLat: ride.pickupLat, pickupLng: ride.pickupLng, dropLat: ride.dropLat, dropLng: ride.dropLng, onCorridor },
    now,
  );

  const stopData =
    stopStep.action === "IGNORE"
      ? {}
      : { stopSince: stopStep.nextStopSince, stopLat: stopStep.nextStopLat, stopLng: stopStep.nextStopLng };

  if (onCorridor) {
    const clearDeviationPrompt =
      ride.deviationState === "SUSPECTED" ||
      (ride.deviationState === "PASSENGER_PROMPTED" && (ride.safetyReason ?? "DEVIATION") === "DEVIATION");

    if (clearDeviationPrompt) {
      await prisma.ride.update({
        where: { id: ride.id },
        data: {
          deviationState: "ON_ROUTE",
          safetyReason: null,
          devSince: null,
          devStartDestM: null,
          candidateJson: Prisma.DbNull,
          promptedAt: null,
          devScore: null,
          ...stopData,
        },
      });
      await audit(ride.id, "system", "DEVIATION_AUTO_CLEARED", { reason: "vehicle back inside route corridor" });
      return;
    }

    if (stopStep.action === "PROMPT") {
      await prisma.ride.update({
        where: { id: ride.id },
        data: {
          ...stopData,
          devSince: null,
          deviationState: "PASSENGER_PROMPTED",
          safetyReason: "LONG_STOP",
          promptedAt: new Date(now),
        },
      });
      await audit(ride.id, "system", "PASSENGER_PROMPTED_LONG_STOP", { stoppedS: Math.round(stopStep.stoppedS), onCorridor: true });
      return;
    }

    if (ride.devSince || stopStep.action !== "IGNORE") {
      await prisma.ride.update({
        where: { id: ride.id },
        data: { ...(ride.devSince ? { devSince: null } : {}), ...stopData },
      });
    }
    return;
  }

  if (ride.deviationState === "CONTACTS_ALERTED" || ride.deviationState === "PASSENGER_PROMPTED") return;

  const dest: LatLng = [ride.dropLat, ride.dropLng];
  const destNow = haversine(pos, dest);

  if (!ride.devSince) {
    if (stopStep.action === "PROMPT") {
      await prisma.ride.update({
        where: { id: ride.id },
        data: {
          ...stopData,
          deviationState: "PASSENGER_PROMPTED",
          safetyReason: "LONG_STOP",
          promptedAt: new Date(now),
        },
      });
      await audit(ride.id, "system", "PASSENGER_PROMPTED_LONG_STOP", { stoppedS: Math.round(stopStep.stoppedS), onCorridor: false });
      return;
    }
    await prisma.ride.update({
      where: { id: ride.id },
      data: { deviationState: "SUSPECTED", devSince: new Date(now), devStartDestM: destNow, ...stopData },
    });
    await audit(ride.id, "system", "DEVIATION_SUSPECTED", { offCorridorM: Math.round(minDist) });
    return;
  }

  const durS = (now - ride.devSince.getTime()) / 1000;
  const startDest = ride.devStartDestM ?? destNow;
  const movingAway = destNow > startDest + 100;

  let cand = ride.candidateJson as unknown as Cand | null;
  if (cand && cand.plausible && now - cand.fetchedAt >= 15_000 && distToPolyline(pos, cand.coords).dist <= buffer) {
    await prisma.ride.update({
      where: { id: ride.id },
      data: {
        altRoutesJson: [...alts, cand.coords] as never,
        deviationState: "ON_ROUTE",
        safetyReason: null,
        devSince: null,
        devStartDestM: null,
        candidateJson: Prisma.DbNull,
        devScore: null,
        ...stopData,
      },
    });
    await audit(ride.id, "system", "ALTERNATIVE_ROUTE_ACCEPTED", { durationOffPlannedS: Math.round(durS) });
    return;
  }
  if (!cand || now - cand.fetchedAt > 30_000 || distToPolyline(pos, cand.coords).dist > buffer * 2) {
    const fresh = await getRoute(pos, dest);
    if (fresh) {
      const plannedRemaining = polylineLength(primary, distToPolyline(pos, primary).index);
      cand = { coords: fresh.coords, fetchedAt: now, plausible: fresh.distanceM <= plannedRemaining * TOLERANCE() + 500 };
    }
  }

  const stopped = (p.speed ?? 99) < 1;
  const score =
    (Math.min(minDist / buffer, 4) / 4) * 30 +
    Math.min(durS / 120, 1) * 35 +
    (movingAway ? 25 : 0) +
    (stopped && durS > 120 ? 10 : 0) +
    (cand && !cand.plausible ? 10 : 0);
  const threshold = isNight(new Date()) ? 50 : 60;
  const triggerDeviation = durS >= MIN_SECONDS() && score >= threshold;
  const triggerLongStop = !triggerDeviation && stopStep.action === "PROMPT";

  await prisma.ride.update({
    where: { id: ride.id },
    data: {
      devScore: Math.round(score),
      candidateJson: (cand ?? undefined) as never,
      ...stopData,
      ...(triggerDeviation
        ? { deviationState: "PASSENGER_PROMPTED", safetyReason: "DEVIATION", promptedAt: new Date(now) }
        : triggerLongStop
          ? { deviationState: "PASSENGER_PROMPTED", safetyReason: "LONG_STOP", promptedAt: new Date(now) }
          : {}),
    },
  });

  if (triggerDeviation) {
    await audit(ride.id, "system", "PASSENGER_PROMPTED", {
      safetyReason: "DEVIATION",
      score: Math.round(score),
      offCorridorM: Math.round(minDist),
      durationS: Math.round(durS),
      movingAway,
    });
  } else if (triggerLongStop) {
    await audit(ride.id, "system", "PASSENGER_PROMPTED_LONG_STOP", {
      stoppedS: Math.round(stopStep.stoppedS),
      onCorridor: false,
    });
  }
}
