import { haversine } from "./geo";

export type QueuedGpsFix = {
  lat: number;
  lng: number;
  accuracy?: number | null;
  speed?: number | null;
  at: number;
};

const MAX_QUEUE_FIXES = 50;
const queueKey = (rideId: string) => `sr_gps_queue_${rideId}`;
const lastFixKey = (rideId: string) => `sr_last_gps_${rideId}`;

function readJson<T>(key: string): T | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown | null) {
  try {
    if (typeof window === "undefined") return;
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota or restricted context errors.
  }
}

export function saveLastGpsFix(rideId: string, fix: QueuedGpsFix) {
  writeJson(lastFixKey(rideId), fix);
}

export function readLastGpsFix(rideId: string): QueuedGpsFix | null {
  const f = readJson<QueuedGpsFix>(lastFixKey(rideId));
  if (!f || typeof f.lat !== "number" || typeof f.lng !== "number" || typeof f.at !== "number") return null;
  return f;
}

export function readGpsQueue(rideId: string): QueuedGpsFix[] {
  const list = readJson<QueuedGpsFix[]>(queueKey(rideId));
  if (!Array.isArray(list)) return [];
  return list.filter(
    (p) => p && typeof p.lat === "number" && typeof p.lng === "number" && typeof p.at === "number",
  );
}

/**
 * Buffers an unsent GPS fix into localStorage while offline / on low internet,
 * deduplicating nearly identical stationary pings and capping size at 50 entries.
 */
export function enqueueGpsFix(rideId: string, fix: QueuedGpsFix): QueuedGpsFix[] {
  const current = readGpsQueue(rideId);
  const last = current[current.length - 1];
  if (last) {
    const movedM = haversine([last.lat, last.lng], [fix.lat, fix.lng]);
    if (movedM < 15 && Math.abs(fix.at - last.at) < 10_000) {
      return current;
    }
  }
  const next = [...current, fix].slice(-MAX_QUEUE_FIXES);
  writeJson(queueKey(rideId), next);
  return next;
}

export function clearGpsQueue(rideId: string) {
  writeJson(queueKey(rideId), null);
}
