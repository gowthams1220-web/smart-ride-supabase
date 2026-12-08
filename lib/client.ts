"use client";
import { useCallback, useEffect, useRef, useState } from "react";

export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function api<T = any>(url: string, method = "GET", data?: unknown): Promise<T> {
  const res = await fetch(url, { method, headers: data ? { "Content-Type": "application/json" } : undefined, body: data ? JSON.stringify(data) : undefined, cache: "no-store" });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, j.error || "Request failed");
  return j as T;
}

export function usePoll<T>(url: string | null, ms = 3000) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | Error | null>(null);
  const urlRef = useRef(url); urlRef.current = url;
  const busy = useRef(false);
  const load = useCallback(async () => {
    if (!urlRef.current || busy.current) return;
    busy.current = true;
    try { setData(await api<T>(urlRef.current)); setError(null); }
    catch (e) { setError(e as Error); }
    finally { busy.current = false; }
  }, []);
  useEffect(() => {
    if (!url) return;
    let stop = false;
    let t: ReturnType<typeof setTimeout> | undefined;
    const loop = async () => {
      await load();
      if (!stop) t = setTimeout(loop, ms);
    };
    loop();
    return () => { stop = true; if (t) clearTimeout(t); };
  }, [url, ms, load]);
  return { data, error, reload: load };
}

export function useOnline() {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    setOnline(navigator.onLine);
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener("online", on); window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);
  return online;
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
          try { await api(`/api/rides/${rideId}/ping`, "POST", item); queue.current.shift(); }
          catch (e) { if (e instanceof ApiError) queue.current.shift(); else break; } // network error: keep and retry later
        }
        setQueued(queue.current.length);
      } finally {
        flushing = false;
      }
    };
    flushRef.current = flush;
    flush();
    const t = setInterval(flush, intervalMs);
    window.addEventListener("online", flush);
    return () => { flushRef.current = null; clearInterval(t); window.removeEventListener("online", flush); };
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
