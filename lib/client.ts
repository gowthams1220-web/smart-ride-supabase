"use client";
import { useCallback, useEffect, useRef, useState } from "react";

export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }
export class NetworkError extends Error { constructor(message = "Network connection lost. Check mobile data or Wi-Fi.") { super(message); } }

export function isConnectionError(e: unknown): boolean {
  return e instanceof NetworkError || (e instanceof ApiError && e.status >= 500);
}

// Track live server reachability alongside navigator.onLine so flaky Wi-Fi / captive portals also trigger offline fallbacks.
let serverReachable = true;
const reachabilityListeners = new Set<(ok: boolean) => void>();
function setServerReachable(ok: boolean) {
  if (serverReachable === ok) return;
  serverReachable = ok;
  reachabilityListeners.forEach((fn) => fn(ok));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function api<T = any>(url: string, method = "GET", data?: unknown, opts?: { timeoutMs?: number }): Promise<T> {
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
    throw new NetworkError(timedOut ? "Connection timed out. Check your internet connection." : "No internet connection. Check mobile data or Wi-Fi.");
  } finally {
    clearTimeout(timer);
  }

  const j = await res.json().catch(() => ({}));
  if (res.status >= 502 && res.status <= 504) {
    setServerReachable(false);
    throw new ApiError(res.status, j.error || "Network gateway temporarily unavailable. Retrying...");
  }
  setServerReachable(true);
  if (!res.ok) throw new ApiError(res.status, j.error || "Request failed");
  return j as T;
}

export function usePoll<T>(url: string | null, ms = 3000) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | NetworkError | Error | null>(null);
  const urlRef = useRef(url); urlRef.current = url;
  const busy = useRef(false);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    if (!urlRef.current || busy.current) return;
    busy.current = true;
    try {
      const next = await api<T>(urlRef.current, "GET", undefined, { timeoutMs: Math.max(8000, ms + 4000) });
      if (mounted.current) { setData(next); setError(null); }
    } catch (e) {
      if (mounted.current) setError(e as Error);
    } finally {
      busy.current = false;
    }
  }, [ms]);

  useEffect(() => {
    mounted.current = true;
    if (!url) return;
    let stop = false;
    let t: ReturnType<typeof setTimeout> | undefined;
    const loop = async () => {
      await load();
      if (!stop) t = setTimeout(loop, ms);
    };
    const onRecover = () => {
      if (!stop && document.visibilityState !== "hidden") load();
    };
    loop();
    window.addEventListener("online", onRecover);
    window.addEventListener("focus", onRecover);
    document.addEventListener("visibilitychange", onRecover);
    return () => {
      stop = true;
      mounted.current = false;
      if (t) clearTimeout(t);
      window.removeEventListener("online", onRecover);
      window.removeEventListener("focus", onRecover);
      document.removeEventListener("visibilitychange", onRecover);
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

/** Streams this device's GPS to the ride. Queues pings while offline and flushes them when back online. */
export function usePinger(rideId: string, enabled: boolean, intervalMs: number) {
  const [last, setLast] = useState<Fix | null>(null);
  const [queued, setQueued] = useState(0);
  const [geoError, setGeoError] = useState<string | null>(null);
  const fix = useRef<Fix | null>(null);
  const queue = useRef<{ lat: number; lng: number; accuracy: number; speed?: number; at: string }[]>([]);
  const flushRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!enabled || !("geolocation" in navigator)) return;
    let cancelled = false;
    const onFix = (p: GeolocationPosition) => {
      if (cancelled) return;
      const first = !fix.current;
      fix.current = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, at: Date.now() };
      setLast(fix.current);
      setGeoError(null);
      if (first) flushRef.current?.();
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
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 },
    );
    // keep the screen awake so the browser keeps sending location
    let lock: { release: () => Promise<void> } | null = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (navigator as any).wakeLock?.request("screen").then((l: any) => (lock = l)).catch(() => {});
    return () => { cancelled = true; navigator.geolocation.clearWatch(w); lock?.release().catch(() => {}); };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) { flushRef.current = null; return; }
    let flushing = false;
    let lastPushedAt = 0;
    const flush = async () => {
      if (flushing) return;
      flushing = true;
      try {
        const f = fix.current;
        if (f && f.at !== lastPushedAt && Date.now() - f.at < 20000) {
          lastPushedAt = f.at;
          queue.current.push({ lat: f.lat, lng: f.lng, accuracy: f.accuracy, at: new Date(f.at).toISOString() });
        }
        if (queue.current.length > 300) queue.current.splice(0, queue.current.length - 300);
        while (queue.current.length) {
          const item = queue.current[0];
          try { await api(`/api/rides/${rideId}/ping`, "POST", item, { timeoutMs: 8000 }); queue.current.shift(); }
          catch (e) {
            if (e instanceof ApiError && e.status >= 400 && e.status < 500) queue.current.shift();
            else break; // keep queued across network disconnects and transient 5xx responses
          }
        }
        setQueued(queue.current.length);
      } finally {
        flushing = false;
      }
    };
    const onRecover = () => { if (document.visibilityState !== "hidden") flush(); };
    flushRef.current = flush;
    flush();
    const t = setInterval(flush, intervalMs);
    window.addEventListener("online", onRecover);
    document.addEventListener("visibilitychange", onRecover);
    return () => {
      flushRef.current = null;
      clearInterval(t);
      window.removeEventListener("online", onRecover);
      document.removeEventListener("visibilitychange", onRecover);
    };
  }, [enabled, rideId, intervalMs]);

  return { last, queued, geoError };
}

export const inr = (n: number) => `Rs ${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export function ago(d: string | number | Date | null | undefined): string {
  if (!d) return "never";
  const s = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  return `${Math.floor(s / 3600)} h ago`;
}
