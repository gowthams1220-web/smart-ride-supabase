"use client";
import { useCallback, useEffect, useRef, useState } from "react";

export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }
export class NetworkError extends Error { constructor(message = "Internet connection is required.") { super(message); } }

export function isConnectionError(e: unknown): boolean {
  return e instanceof NetworkError || (e instanceof ApiError && e.status >= 500);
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
  // Wait for 2 consecutive transport failures (unless browser already reports offline) to avoid UI/GPS flapping on a slow packet.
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
    throw new NetworkError("Internet connection is required. Booking and live location do not work offline.");
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts?.timeoutMs ?? 12000);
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
    throw new NetworkError(timedOut ? "Connection timed out. Active internet connection is required." : "No internet connection. Reconnect to mobile data or Wi-Fi.");
  } finally {
    clearTimeout(timer);
  }

  const j = await res.json().catch(() => ({}));
  if (res.status >= 502 && res.status <= 504) {
    setServerReachable(false);
    throw new ApiError(res.status, j.error || "Server connection unavailable. Check your internet and try again.");
  }
  setServerReachable(true);
  if (!res.ok) throw new ApiError(res.status, j.error || "Request failed");
  return j as T;
}

export function usePoll<T>(url: string | null, ms = 3500) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | NetworkError | Error | null>(null);
  const urlRef = useRef(url); urlRef.current = url;
  const msRef = useRef(ms); msRef.current = ms;
  const busy = useRef(false);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    if (!urlRef.current || busy.current) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setServerReachable(false);
      if (mounted.current) setError(new NetworkError("Internet connection is required."));
      return;
    }
    busy.current = true;
    try {
      const timeoutMs = Math.max(9000, (msRef.current || 3500) + 5000);
      const next = await api<T>(urlRef.current, "GET", undefined, { timeoutMs });
      if (mounted.current) { setData(next); setError(null); }
    } catch (e) {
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
    const schedule = () => {
      if (stop || ms <= 0) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      t = setTimeout(async () => {
        if (stop) return;
        if (typeof document === "undefined" || document.visibilityState !== "hidden") {
          await load();
        }
        schedule();
      }, ms);
    };
    const onOnline = () => {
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
      if (mounted.current) setError(new NetworkError("Internet connection is required."));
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
  return { data, error, reload: load };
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

export type Fix = { lat: number; lng: number; accuracy: number; at: number };

/** Capture the freshest available device GPS fix without rejecting when location is unavailable. */
export async function captureCurrentPosition(
  fallback?: Fix | null,
  timeoutMs = 4000,
): Promise<{ lat: number; lng: number; accuracy?: number } | null> {
  if (fallback && Date.now() - fallback.at <= 5000) {
    return { lat: fallback.lat, lng: fallback.lng, accuracy: fallback.accuracy };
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
    return { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy };
  }
  return fallback ? { lat: fallback.lat, lng: fallback.lng, accuracy: fallback.accuracy } : null;
}

/** Streams live GPS coordinates to the server while online (offline location mode disabled). */
export function usePinger(rideId: string, enabled: boolean, intervalMs: number) {
  const online = useOnline();
  const [last, setLast] = useState<Fix | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const fix = useRef<Fix | null>(null);
  const pushRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!enabled || !("geolocation" in navigator)) return;
    let cancelled = false;
    const onFix = (p: GeolocationPosition) => {
      if (cancelled) return;
      const first = !fix.current;
      fix.current = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, at: Date.now() };
      setLast(fix.current);
      setGeoError(null);
      if (first) pushRef.current?.();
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
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !online) { pushRef.current = null; return; }
    let stopped = false;
    let sending = false;
    let refreshingGeo = false;
    let lastPushedAt = 0;
    const push = async () => {
      if (stopped || sending || (typeof navigator !== "undefined" && !navigator.onLine)) return;
      const f = fix.current;
      // If watchPosition stopped firing (e.g. stationary cab), request a fresh heartbeat fix.
      if ((!f || Date.now() - f.at > 15000) && !refreshingGeo && typeof navigator !== "undefined" && "geolocation" in navigator) {
        refreshingGeo = true;
        navigator.geolocation.getCurrentPosition(
          (p) => {
            refreshingGeo = false;
            if (stopped) return;
            fix.current = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, at: Date.now() };
            setLast(fix.current);
            setGeoError(null);
          },
          () => { refreshingGeo = false; },
          { enableHighAccuracy: true, maximumAge: 5000, timeout: 8000 },
        );
      }
      if (!f || f.at === lastPushedAt) return;
      sending = true;
      lastPushedAt = f.at;
      try {
        await api(`/api/rides/${rideId}/ping`, "POST", { lat: f.lat, lng: f.lng, accuracy: f.accuracy }, { timeoutMs: 8000 });
      } catch {
        // Ignore single dropped tick; live GPS attempts on next interval while online.
      } finally {
        sending = false;
      }
    };
    pushRef.current = push;
    push();
    const t = setInterval(push, intervalMs);
    return () => {
      stopped = true;
      pushRef.current = null;
      clearInterval(t);
    };
  }, [enabled, online, rideId, intervalMs]);

  return { last, geoError };
}

export const inr = (n: number) => `Rs ${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export function ago(d: string | number | Date | null | undefined): string {
  if (!d) return "never";
  const s = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  return `${Math.floor(s / 3600)} h ago`;
}
