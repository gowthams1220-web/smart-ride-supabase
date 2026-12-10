import { LatLng, haversine, simplify } from "./geo";

export type RouteOption = { coords: LatLng[]; distanceM: number; durationS: number };
const OSRM = () => process.env.OSRM_URL || "https://router.project-osrm.org";

const routeCache = new Map<string, { routes: RouteOption[]; fallback: boolean; at: number }>();
const CACHE_TTL_MS = 5 * 60_000;

function cacheKey(from: LatLng, to: LatLng) {
  return `${from[0].toFixed(4)},${from[1].toFixed(4)}->${to[0].toFixed(4)},${to[1].toFixed(4)}`;
}

async function osrm(from: LatLng, to: LatLng, alternatives: boolean): Promise<RouteOption[]> {
  const url = `${OSRM()}/route/v1/driving/${from[1]},${from[0]};${to[1]},${to[0]}?overview=full&geometries=geojson&alternatives=${alternatives ? "true" : "false"}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(3500), cache: "no-store" });
  if (!res.ok) throw new Error(`OSRM ${res.status}`);
  const j = await res.json();
  if (j.code !== "Ok" || !j.routes?.length) throw new Error("OSRM no route");
  return j.routes.map((r: { geometry: { coordinates: [number, number][] }; distance: number; duration: number }) => ({
    coords: simplify(r.geometry.coordinates.map(([lng, lat]) => [lat, lng] as LatLng)),
    distanceM: r.distance,
    durationS: r.duration,
  }));
}

/** Planned route + alternatives with short memory cache so booking does not refetch the same route. */
export async function getRoutes(from: LatLng, to: LatLng): Promise<{ routes: RouteOption[]; fallback: boolean }> {
  const key = cacheKey(from, to);
  const hit = routeCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return { routes: hit.routes, fallback: hit.fallback };

  try {
    const routes = (await osrm(from, to, true)).slice(0, 4);
    if (routeCache.size > 200) routeCache.clear();
    routeCache.set(key, { routes, fallback: false, at: Date.now() });
    return { routes, fallback: false };
  } catch (e) {
    console.warn("Routing fallback:", e);
    const d = haversine(from, to) * 1.3;
    const n = Math.max(2, Math.ceil(d / 100));
    const coords: LatLng[] = Array.from({ length: n + 1 }, (_, i) => [from[0] + ((to[0] - from[0]) * i) / n, from[1] + ((to[1] - from[1]) * i) / n] as LatLng);
    return { routes: [{ coords, distanceM: d, durationS: d / 8 }], fallback: true };
  }
}

export async function getRoute(from: LatLng, to: LatLng): Promise<RouteOption | null> {
  try { return (await osrm(from, to, false))[0]; } catch { return null; }
}
