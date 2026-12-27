"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { clearGpsQueue, enqueueGpsFix, readGpsQueue, saveLastGpsFix } from "./gpsQueue";

export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }
export class NetworkError extends Error { constructor(message = "Internet connection is required.") { super(message); } }

export function isConnectionError(e: unknown): boolean {
  return e instanceof NetworkError || (e instanceof ApiError && e.status >= 500);
}

/** Detects low-bandwidth / 2G cellular connections via Network Information API when available. */
export function isSlowConnection(): boolean {
  try {
    if (typeof navigator === "undefined") return false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const conn = (navigator as any).connection;
    if (!conn) return false;
    return Boolean(conn.saveData) || conn.effectiveType === "slow-2g" || conn.effectiveType === "2g";
  } catch {
    return false;
  }
}

let serverReachable = true;
let netFailures = 0;
const reachabilityListeners = new Set<(ok: boolean) => void>();
function setServerReachable(ok: boolean) {
  if (ok) {
    netFailures = 0;
    if (serverReachable) return;
    serverReachable = true;
    reachabilityListeners.forEach((fn) => fn(true));
    return;
  }
  netFailures += 1;
  // Wait for 2 consecutive transport failures (unless browser already reports offline) to avoid UI/GPS flapping on slow 2G packets.
  const hardOffline = typeof navigator !== "undefined" && navigator.onLine === false;
  if (!hardOffline && netFailures < 2) return;
  if (!serverReachable) return;
  serverReachable = false;
  reachabilityListeners.forEach((fn) => fn(false));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function api<T = any>(url: string, method = "GET", data?: unknown, opts?: { timeoutMs?: number }): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    setServerReachable(false);
    throw new NetworkError("No internet connection.");
  }
  const slow = isSlowConnection();
  const ctrl = new AbortController();
  const defaultTimeout = slow ? 18000 : 12000;
  const timer = setTimeout(() => ctrl.abort(), opts?.timeoutMs ?? defaultTimeout);
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: data ? { "Content-Type": "application/json" } : undefined,
      body: data ? JSON.stringify(data) : undefined,
      cache: "no-store",
      signal: ctrl.signal,
    });
  } catch (e) {
    setServerReachable(false);
    const timedOut = e instanceof Error && e.name === "AbortError";
    throw new NetworkError(timedOut ? "Slow connection timed out. Retrying automatically." : "No internet connection.");
  } finally {
    clearTimeout(timer);
  }

  const j = await res.json().catch(() => ({}));
  if (res.status >= 502 && res.status <= 504) {
    setServerReachable(false);
    throw new ApiError(res.status, j.error || "Server temporarily unreachable on weak signal.");
  }
  setServerReachable(true);
  if (!res.ok) throw new ApiError(res.status, j.error || "Request failed");
  return j as T;
}

/**
 * Polling hook with low-internet resilience: extends timeouts and applies bounded backoff
 * on flaky/2G connections instead of flooding the radio.
 */
export function usePoll<T>(url: string | null, ms = 3500) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | NetworkError | Error | null>(null);
  const [slowNetwork, setSlowNetwork] = useState(false);
  const urlRef = useRef(url); urlRef.current = url;
  const msRef = useRef(ms); msRef.current = ms;
  const errCountRef = useRef(0);
  const busy = useRef(false);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    if (!urlRef.current || busy.current) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setServerReachable(false);
      errCountRef.current = Math.min(4, errCountRef.current + 1);
      if (mounted.current) setError(new NetworkError("No internet connection."));
      return;
    }
    busy.current = true;
    try {
      const slow = isSlowConnection();
      if (mounted.current) setSlowNetwork(slow);
      const timeoutMs = Math.max(slow ? 15000 : 10000, (msRef.current || 3500) + 6000);
      const next = await api<T>(urlRef.current, "GET", undefined, { timeoutMs });
      errCountRef.current = 0;
      if (mounted.current) { setData(next); setError(null); }
    } catch (e) {
      errCountRef.current = Math.min(4, errCountRef.current + 1);
      if (mounted.current) setError(e as Error);
    } finally {
      busy.current = false;
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    if (!url) return;
    let stop = false;
    let t: ReturnType<typeof setTimeout> | undefined;

    const nextDelay = () => {
      const slow = isSlowConnection();
      const base = slow ? Math.max(ms, 5500) : ms;
      if (errCountRef.current === 0) return base;
      return Math.min(14000, Math.round(base * (1 + errCountRef.current * 0.6)));
    };

    const schedule = () => {
      if (stop || ms <= 0) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      t = setTimeout(async () => {
        if (stop) return;
        if (typeof document === "undefined" || document.visibilityState !== "hidden") {
          await load();
        }
        schedule();
      }, nextDelay());
    };
    const onOnline = () => {
      errCountRef.current = 0;
      setServerReachable(true);
      if (!stop && document.visibilityState !== "hidden") {
        if (t) clearTimeout(t);
        load().then(schedule);
      }
    };
    const onVisibility = () => {
      if (stop) return;
      if (document.visibilityState === "visible") {
        if (t) clearTimeout(t);
        load().then(schedule);
      } else if (t) {
        clearTimeout(t);
      }
    };
    const onOffline = () => {
      setServerReachable(false);
      if (mounted.current) setError(new NetworkError("No internet connection."));
    };
    load().then(schedule);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop = true;
      mounted.current = false;
      if (t) clearTimeout(t);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [url, ms, load]);
  return { data, error, slowNetwork, reload: load };
}

export function useOnline() {
  const [browserOnline, setBrowserOnline] = useState(true);
  const [reachable, setReachable] = useState(serverReachable);
  useEffect(() => {
    setBrowserOnline(navigator.onLine);
    setReachable(serverReachable);
    const on = () => { setBrowserOnline(true); setServerReachable(true); };
    const off = () => setBrowserOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    reachabilityListeners.add(setReachable);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
      reachabilityListeners.delete(setReachable);
    };
  }, []);
  return browserOnline && reachable;
}

export type Fix = { lat: number; lng: number; accuracy: number; speed?: number | null; at: number };

/** Capture the freshest available device GPS fix without rejecting when location is unavailable. */
export async function captureCurrentPosition(
  fallback?: Fix | null,
  timeoutMs = 4000,
): Promise<{ lat: number; lng: number; accuracy?: number; speed?: number } | null> {
  if (fallback && Date.now() - fallback.at <= 5000) {
    return {
      lat: fallback.lat,
      lng: fallback.lng,
      accuracy: fallback.accuracy,
      ...(typeof fallback.speed === "number" && Number.isFinite(fallback.speed) ? { speed: fallback.speed } : {}),
    };
  }
  if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
    return fallback ? { lat: fallback.lat, lng: fallback.lng, accuracy: fallback.accuracy } : null;
  }
  const ask = (opts: PositionOptions) =>
    new Promise<GeolocationPosition | null>((resolve) => {
      try {
        navigator.geolocation.getCurrentPosition(
          (pos) => resolve(pos),
          () => resolve(null),
          opts,
        );
      } catch {
        resolve(null);
      }
    });

  const pos =
    (await ask({ enableHighAccuracy: true, maximumAge: 0, timeout: timeoutMs })) ??
    (await ask({ enableHighAccuracy: false, maximumAge: 30000, timeout: 1500 }));
  if (pos) {
    return {
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      accuracy: pos.coords.accuracy,
      ...(typeof pos.coords.speed === "number" && Number.isFinite(pos.coords.speed) ? { speed: pos.coords.speed } : {}),
    };
  }
  return fallback ? { lat: fallback.lat, lng: fallback.lng, accuracy: fallback.accuracy } : null;
}

/**
 * Streams live GPS coordinates to the server while online, keeps tracking device GPS locally when
 * offline or on weak signal, buffers unsent fixes, and batch-uploads them when connection returns.
 */
export function usePinger(rideId: string, enabled: boolean, intervalMs: number) {
  const online = useOnline();
  const [last, setLast] = useState<Fix | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [queuedCount, setQueuedCount] = useState(0);
  const [flushingQueue, setFlushingQueue] = useState(false);
  const [slowNetwork, setSlowNetwork] = useState(false);
  const fix = useRef<Fix | null>(null);
  const pushRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    setQueuedCount(readGpsQueue(rideId).length);
  }, [rideId]);

  useEffect(() => {
    if (!enabled || typeof navigator === "undefined" || !("geolocation" in navigator)) return;
    let cancelled = false;
    const onFix = (p: GeolocationPosition) => {
      if (cancelled) return;
      const first = !fix.current;
      const nextFix: Fix = {
        lat: p.coords.latitude,
        lng: p.coords.longitude,
        accuracy: p.coords.accuracy,
        speed: typeof p.coords.speed === "number" && Number.isFinite(p.coords.speed) ? p.coords.speed : null,
        at: Date.now(),
      };
      fix.current = nextFix;
      setLast(nextFix);
      setGeoError(null);
      saveLastGpsFix(rideId, nextFix);

      // Buffer immediately if offline right now so location history & SMS remain fresh.
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        const q = enqueueGpsFix(rideId, nextFix);
        setQueuedCount(q.length);
      } else if (first) {
        pushRef.current?.();
      }
    };
    const w = navigator.geolocation.watchPosition(
      onFix,
      (e) => {
        if (cancelled) return;
        setGeoError(e.message || "Location permission denied");
        if (e.code !== 1) {
          navigator.geolocation.getCurrentPosition(onFix, () => {}, { enableHighAccuracy: false, maximumAge: 60000, timeout: 10000 });
        }
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 },
    );
    let lock: { release: () => Promise<void> } | null = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (navigator as any).wakeLock?.request("screen").then((l: any) => (lock = l)).catch(() => {});
    return () => { cancelled = true; navigator.geolocation.clearWatch(w); lock?.release().catch(() => {}); };
  }, [enabled, rideId]);

  useEffect(() => {
    if (!enabled) { pushRef.current = null; return; }
    let stopped = false;
    let sending = false;
    let refreshingGeo = false;
    let lastPushedAt = 0;

    const push = async () => {
      if (stopped || sending) return;
      const slow = isSlowConnection();
      setSlowNetwork(slow);
      const f = fix.current;
      // Heartbeat refresh for stationary cab GPS (runs even offline so SMS stays accurate!).
      if ((!f || Date.now() - f.at > 15000) && !refreshingGeo && typeof navigator !== "undefined" && "geolocation" in navigator) {
        refreshingGeo = true;
        navigator.geolocation.getCurrentPosition(
          (p) => {
            refreshingGeo = false;
            if (stopped) return;
            const nextFix: Fix = {
              lat: p.coords.latitude,
              lng: p.coords.longitude,
              accuracy: p.coords.accuracy,
              speed: typeof p.coords.speed === "number" && Number.isFinite(p.coords.speed) ? p.coords.speed : null,
              at: Date.now(),
            };
            fix.current = nextFix;
            setLast(nextFix);
            setGeoError(null);
            saveLastGpsFix(rideId, nextFix);
            if (typeof navigator !== "undefined" && navigator.onLine === false) {
              setQueuedCount(enqueueGpsFix(rideId, nextFix).length);
            }
          },
          () => { refreshingGeo = false; },
          { enableHighAccuracy: true, maximumAge: 5000, timeout: 8000 },
        );
      }

      const offlineNow = !online || (typeof navigator !== "undefined" && navigator.onLine === false);
      if (offlineNow) {
        if (f && f.at !== lastPushedAt) {
          lastPushedAt = f.at;
          setQueuedCount(enqueueGpsFix(rideId, f).length);
        }
        return;
      }

      const queued = readGpsQueue(rideId);
      const hasNewLive = !!f && f.at !== lastPushedAt;
      if (!hasNewLive && queued.length === 0) return;

      sending = true;
      const sentAt = f?.at ?? lastPushedAt;
      if (hasNewLive) lastPushedAt = sentAt;

      try {
        if (queued.length > 0) {
          setFlushingQueue(true);
          const batch = hasNewLive && f ? [...queued, f] : queued;
          await api(`/api/rides/${rideId}/ping`, "POST", { pings: batch }, { timeoutMs: slow ? 16000 : 10000 });
          clearGpsQueue(rideId);
          setQueuedCount(0);
        } else if (f) {
          await api(
            `/api/rides/${rideId}/ping`,
            "POST",
            { lat: f.lat, lng: f.lng, accuracy: f.accuracy, ...(typeof f.speed === "number" ? { speed: f.speed } : {}), at: f.at },
            { timeoutMs: slow ? 15000 : 9000 },
          );
        }
      } catch (e) {
        if (isConnectionError(e) && f) {
          setQueuedCount(enqueueGpsFix(rideId, f).length);
        }
      } finally {
        sending = false;
        setFlushingQueue(false);
      }
    };

    pushRef.current = push;
    push();
    const effectiveInterval = isSlowConnection() ? Math.max(intervalMs, 7000) : intervalMs;
    const t = setInterval(push, effectiveInterval);
    return () => {
      stopped = true;
      pushRef.current = null;
      clearInterval(t);
    };
  }, [enabled, online, rideId, intervalMs]);

  return { last, geoError, queuedCount, flushingQueue, slowNetwork };
}

export const inr = (n: number) => `Rs ${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export function ago(d: string | number | Date | null | undefined): string {
  if (!d) return "never";
  const s = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  return `${Math.floor(s / 3600)} h ago`;
}
