import { LatLng, haversine, simplify } from "./geo";

export type RouteOption = { coords: LatLng[]; distanceM: number; durationS: number };
const OSRM = () => process.env.OSRM_URL || "https://router.project-osrm.org";

async function osrm(from: LatLng, to: LatLng, alternatives: boolean): Promise<RouteOption[]> {
  const url = `${OSRM()}/route/v1/driving/${from[1]},${from[0]};${to[1]},${to[0]}?overview=full&geometries=geojson&alternatives=${alternatives ? "true" : "false"}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(6000), cache: "no-store" });
  if (!res.ok) throw new Error(`OSRM ${res.status}`);
  const j = await res.json();
  if (j.code !== "Ok" || !j.routes?.length) throw new Error("OSRM no route");
  return j.routes.map((r: { geometry: { coordinates: [number, number][] }; distance: number; duration: number }) => ({
    coords: simplify(r.geometry.coordinates.map(([lng, lat]) => [lat, lng] as LatLng)),
    distanceM: r.distance,
    durationS: r.duration,
  }));
}

/** Planned route + alternatives. Falls back to a straight line so the demo still works if OSRM is down. */
export async function getRoutes(from: LatLng, to: LatLng): Promise<{ routes: RouteOption[]; fallback: boolean }> {
  try { return { routes: (await osrm(from, to, true)).slice(0, 4), fallback: false }; }
  catch (e) {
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
