import { Prisma, Ride } from "@prisma/client";
import { prisma } from "./db";
import { audit } from "./audit";
import { LatLng, distToPolyline, haversine, polylineLength } from "./geo";
import { getRoute } from "./routing";
import { isNight } from "./fare";

const BUFFER_M = () => Number(process.env.DEVIATION_BUFFER_M || 200);
const MIN_SECONDS = () => Number(process.env.DEVIATION_MIN_SECONDS || 45);
const TOLERANCE = () => Number(process.env.DEVIATION_REROUTE_TOLERANCE || 1.4);
export const PROMPT_TIMEOUT_S = () => Number(process.env.DEVIATION_PROMPT_TIMEOUT_S || 60);

type Cand = { coords: LatLng[]; fetchedAt: number; plausible: boolean };
type Ping = { lat: number; lng: number; accuracy?: number | null; speed?: number | null };

/**
 * Evaluate one vehicle ping. A deviation is only a potential risk:
 *  1. Inside the corridor of the planned route or any known alternative -> fine.
 *  2. Outside every corridor -> SUSPECTED. We ask the routing engine for a fresh route to the destination;
 *     if the vehicle keeps following a plausible new route it becomes a VALID alternative (no alert).
 *  3. Otherwise a score (distance off, duration, moving away, stopped, implausible reroute) decides.
 *  4. Above threshold -> PASSENGER_PROMPTED. tick() alerts contacts if the passenger does not answer.
 */
export async function evaluatePing(ride: Ride, p: Ping) {
  if (ride.status !== "STARTED" || ride.sosState === "ACTIVE") return;
  if (ride.snoozeUntil && ride.snoozeUntil > new Date()) return;
  if (p.accuracy && p.accuracy > 100) return; // too imprecise to judge

  const pos: LatLng = [p.lat, p.lng];
  const primary = ride.routeJson as unknown as LatLng[];
  const alts = ride.altRoutesJson as unknown as LatLng[][];
  const buffer = BUFFER_M();

  let minDist = Infinity;
  for (const r of [primary, ...alts]) minDist = Math.min(minDist, distToPolyline(pos, r).dist);

  if (minDist <= buffer) {
    if (ride.deviationState === "SUSPECTED" || ride.deviationState === "PASSENGER_PROMPTED") {
      await prisma.ride.update({ where: { id: ride.id }, data: { deviationState: "ON_ROUTE", devSince: null, devStartDestM: null, candidateJson: Prisma.DbNull, promptedAt: null, devScore: null } });
      await audit(ride.id, "system", "DEVIATION_AUTO_CLEARED", { reason: "vehicle back inside route corridor" });
    } else if (ride.devSince) {
      await prisma.ride.update({ where: { id: ride.id }, data: { devSince: null } });
    }
    return;
  }
  if (ride.deviationState === "CONTACTS_ALERTED" || ride.deviationState === "PASSENGER_PROMPTED") return; // waiting on a human

  const now = Date.now();
  const dest: LatLng = [ride.dropLat, ride.dropLng];
  const destNow = haversine(pos, dest);

  if (!ride.devSince) {
    await prisma.ride.update({ where: { id: ride.id }, data: { deviationState: "SUSPECTED", devSince: new Date(), devStartDestM: destNow } });
    await audit(ride.id, "system", "DEVIATION_SUSPECTED", { offCorridorM: Math.round(minDist) });
    return;
  }

  const durS = (now - ride.devSince.getTime()) / 1000;
  const startDest = ride.devStartDestM ?? destNow;
  const movingAway = destNow > startDest + 100;

  // Is the vehicle following a plausible fresh route? Then it is a valid alternative.
  let cand = ride.candidateJson as unknown as Cand | null;
  if (cand && cand.plausible && now - cand.fetchedAt >= 15_000 && distToPolyline(pos, cand.coords).dist <= buffer) {
    await prisma.ride.update({
      where: { id: ride.id },
      data: { altRoutesJson: [...alts, cand.coords] as never, deviationState: "ON_ROUTE", devSince: null, devStartDestM: null, candidateJson: Prisma.DbNull, devScore: null },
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
  const trigger = durS >= MIN_SECONDS() && score >= threshold;

  await prisma.ride.update({
    where: { id: ride.id },
    data: {
      devScore: Math.round(score), candidateJson: (cand ?? undefined) as never,
      ...(trigger ? { deviationState: "PASSENGER_PROMPTED", promptedAt: new Date() } : {}),
    },
  });
  if (trigger) await audit(ride.id, "system", "PASSENGER_PROMPTED", { score: Math.round(score), offCorridorM: Math.round(minDist), durationS: Math.round(durS), movingAway });
}
