import { LatLng, haversine } from "./geo";

export type SafetyReason = "DEVIATION" | "CHECK_IN" | "LONG_STOP" | "COMPLETION";

const ACTIVE_SOS = ["ACTIVE", "ESCALATED_POLICE", "ESCALATED_AMBULANCE"];
const CHECKIN_ACTIVE_STATUSES = ["REQUESTED", "ACCEPTED", "ARRIVED", "STARTED"];

export function getLongStopMinutes(rawEnv = process.env.LONG_STOP_MINUTES): number {
  const n = Number(rawEnv);
  return Number.isFinite(n) && n > 0 ? n : 3;
}

export function safetyReasonText(reason?: string | null): string {
  switch (reason) {
    case "CHECK_IN":
      return "check-in timer expired";
    case "LONG_STOP":
      return "long stop away from pickup/drop";
    case "COMPLETION":
      return "trip ended far from drop";
    case "DEVIATION":
    default:
      return "route deviation";
  }
}

/** Pure check-in timer trigger evaluation (fake-clock friendly). */
export function evaluateCheckInDue(input: {
  status: string;
  sosState: string;
  deviationState: string;
  checkInAt: Date | string | number | null | undefined;
  nowMs: number;
}): boolean {
  if (!CHECKIN_ACTIVE_STATUSES.includes(input.status)) return false;
  if (ACTIVE_SOS.includes(input.sosState)) return false;
  if (input.deviationState === "PASSENGER_PROMPTED" || input.deviationState === "CONTACTS_ALERTED") return false;
  if (!input.checkInAt) return false;
  const targetMs = input.checkInAt instanceof Date ? input.checkInAt.getTime() : new Date(input.checkInAt).getTime();
  return Number.isFinite(targetMs) && input.nowMs >= targetMs;
}

export type LongStopStepResult = {
  action: "IGNORE" | "CLEAR" | "SET_ANCHOR" | "RESET_ANCHOR" | "KEEP" | "PROMPT";
  nextStopSince: Date | null;
  nextStopLat: number | null;
  nextStopLng: number | null;
  stoppedS: number;
};

/**
 * Pure long-stop evaluation step (fake-clock friendly).
 * Prompts when vehicle stays stationary (< 1 m/s or moved < 30 m) longer than LONG_STOP_MINUTES (default 3 min)
 * outside 150 m of both pickup and drop, ignoring corridor stops shorter than 90 seconds (traffic lights).
 */
export function evaluateLongStopStep(
  state: {
    status: string;
    sosState: string;
    deviationState: string;
    snoozeUntil?: Date | string | number | null;
    stopSince?: Date | string | number | null;
    stopLat?: number | null;
    stopLng?: number | null;
  },
  ping: { lat: number; lng: number; accuracy?: number | null; speed?: number | null },
  geo: { pickupLat: number; pickupLng: number; dropLat: number; dropLng: number; onCorridor: boolean },
  nowMs: number,
  config?: {
    longStopMinutes?: number;
    corridorGraceS?: number;
    endpointRadiusM?: number;
    moveResetM?: number;
  },
): LongStopStepResult {
  const clearResult: LongStopStepResult = {
    action: "CLEAR",
    nextStopSince: null,
    nextStopLat: null,
    nextStopLng: null,
    stoppedS: 0,
  };
  const ignoreResult: LongStopStepResult = {
    action: "IGNORE",
    nextStopSince: state.stopSince ? new Date(state.stopSince) : null,
    nextStopLat: state.stopLat ?? null,
    nextStopLng: state.stopLng ?? null,
    stoppedS: 0,
  };

  if (state.status !== "STARTED" || ACTIVE_SOS.includes(state.sosState)) return clearResult;
  if (ping.accuracy != null && ping.accuracy > 100) return ignoreResult;
  if (state.deviationState === "PASSENGER_PROMPTED" || state.deviationState === "CONTACTS_ALERTED") return ignoreResult;

  if (state.snoozeUntil) {
    const snoozeMs = state.snoozeUntil instanceof Date ? state.snoozeUntil.getTime() : new Date(state.snoozeUntil).getTime();
    if (Number.isFinite(snoozeMs) && nowMs < snoozeMs) return clearResult;
  }

  const endpointRadiusM = config?.endpointRadiusM ?? 150;
  const pos: LatLng = [ping.lat, ping.lng];
  if (
    haversine(pos, [geo.pickupLat, geo.pickupLng]) <= endpointRadiusM ||
    haversine(pos, [geo.dropLat, geo.dropLng]) <= endpointRadiusM
  ) {
    return clearResult;
  }

  const moveResetM = config?.moveResetM ?? 30;
  const corridorGraceS = config?.corridorGraceS ?? 90;
  const thresholdS = (config?.longStopMinutes ?? getLongStopMinutes()) * 60;

  if (!state.stopSince || state.stopLat == null || state.stopLng == null) {
    return {
      action: "SET_ANCHOR",
      nextStopSince: new Date(nowMs),
      nextStopLat: ping.lat,
      nextStopLng: ping.lng,
      stoppedS: 0,
    };
  }

  const movedM = haversine([state.stopLat, state.stopLng], pos);
  const hasSpeed = ping.speed != null && Number.isFinite(ping.speed) && ping.speed >= 0;
  const movingFast = (hasSpeed && ping.speed! >= 1 && movedM >= moveResetM) || movedM >= 100 || (!hasSpeed && movedM >= moveResetM);

  if (movingFast) {
    return {
      action: "RESET_ANCHOR",
      nextStopSince: new Date(nowMs),
      nextStopLat: ping.lat,
      nextStopLng: ping.lng,
      stoppedS: 0,
    };
  }

  const startMs = state.stopSince instanceof Date ? state.stopSince.getTime() : new Date(state.stopSince).getTime();
  const stoppedS = Math.max(0, (nowMs - startMs) / 1000);

  if (geo.onCorridor && stoppedS < corridorGraceS) {
    return {
      action: "KEEP",
      nextStopSince: new Date(startMs),
      nextStopLat: state.stopLat,
      nextStopLng: state.stopLng,
      stoppedS,
    };
  }

  const requiredS = geo.onCorridor ? Math.max(thresholdS, corridorGraceS) : thresholdS;
  const triggered = stoppedS > requiredS;

  return {
    action: triggered ? "PROMPT" : "KEEP",
    nextStopSince: new Date(startMs),
    nextStopLat: state.stopLat,
    nextStopLng: state.stopLng,
    stoppedS,
  };
}

/**
 * Checks whether the driver completed the trip farther than thresholdM (default 500 m) from drop.
 */
export function isWrongDestinationEnd(
  lastDriverLoc: { lat: number; lng: number } | null | undefined,
  drop: LatLng,
  thresholdM = 500,
): { wrongEnd: boolean; distanceM: number | null } {
  if (!lastDriverLoc || !Number.isFinite(lastDriverLoc.lat) || !Number.isFinite(lastDriverLoc.lng)) {
    return { wrongEnd: false, distanceM: null };
  }
  const distanceM = Math.round(haversine([lastDriverLoc.lat, lastDriverLoc.lng], drop));
  return { wrongEnd: distanceM > thresholdM, distanceM };
}
