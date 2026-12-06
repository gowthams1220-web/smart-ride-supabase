export type LatLng = [number, number]; // [lat, lng]
const R = 6371000;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversine(a: LatLng, b: LatLng): number {
  const dLat = rad(b[0] - a[0]), dLng = rad(b[1] - a[1]);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** Distance in metres from point p to segment a-b (local equirectangular projection). */
export function pointToSegmentM(p: LatLng, a: LatLng, b: LatLng): number {
  const k = Math.cos(rad(p[0]));
  const px = rad(p[1]) * k * R, py = rad(p[0]) * R;
  const ax = rad(a[1]) * k * R, ay = rad(a[0]) * R;
  const bx = rad(b[1]) * k * R, by = rad(b[0]) * R;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Nearest distance to a polyline and the index of the nearest segment start. */
export function distToPolyline(p: LatLng, line: LatLng[]): { dist: number; index: number } {
  if (line.length === 0) return { dist: Infinity, index: 0 };
  if (line.length === 1) return { dist: haversine(p, line[0]), index: 0 };
  let best = Infinity, idx = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const d = pointToSegmentM(p, line[i], line[i + 1]);
    if (d < best) { best = d; idx = i; }
  }
  return { dist: best, index: idx };
}

export function polylineLength(line: LatLng[], from = 0): number {
  let sum = 0;
  for (let i = from; i < line.length - 1; i++) sum += haversine(line[i], line[i + 1]);
  return sum;
}

/** Drop points closer than minGapM to keep stored routes small. Always keeps first and last. */
export function simplify(line: LatLng[], minGapM = 25): LatLng[] {
  if (line.length <= 2) return line;
  const out: LatLng[] = [line[0]];
  for (let i = 1; i < line.length - 1; i++) if (haversine(out[out.length - 1], line[i]) >= minGapM) out.push(line[i]);
  out.push(line[line.length - 1]);
  return out;
}

export function moveToward(from: LatLng, to: LatLng, meters: number): LatLng {
  const d = haversine(from, to);
  if (d <= meters || d === 0) return to;
  const f = meters / d;
  return [from[0] + (to[0] - from[0]) * f, from[1] + (to[1] - from[1]) * f];
}

const M_PER_DEG = 111320;
/** Unit direction (metres, x=east y=north) for a "wrong turn": mostly sideways to the road, partly away from the destination. */
export function detourDirection(pos: LatLng, nextOnRoute: LatLng, dest: LatLng): [number, number] {
  const k = Math.cos(rad(pos[0]));
  const norm = (v: [number, number]): [number, number] => { const l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l]; };
  const h = norm([(nextOnRoute[1] - pos[1]) * k * M_PER_DEG, (nextOnRoute[0] - pos[0]) * M_PER_DEG]);
  const away = norm([(pos[1] - dest[1]) * k * M_PER_DEG, (pos[0] - dest[0]) * M_PER_DEG]);
  const perp: [number, number] = [-h[1], h[0]];
  return norm([perp[0] * 0.8 + away[0] * 0.6, perp[1] * 0.8 + away[1] * 0.6]);
}
export function moveMeters(pos: LatLng, dir: [number, number], meters: number): LatLng {
  const k = Math.cos(rad(pos[0]));
  return [pos[0] + (dir[1] * meters) / M_PER_DEG, pos[1] + (dir[0] * meters) / (M_PER_DEG * k)];
}
