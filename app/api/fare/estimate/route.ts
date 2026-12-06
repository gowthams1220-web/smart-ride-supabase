import { HttpError, body, handle, ok, requireUser } from "@/lib/http";
import { getRoutes } from "@/lib/routing";
import { VEHICLES, VehicleType, computeFare, estimateTolls } from "@/lib/fare";
import { LatLng } from "@/lib/geo";

export const POST = handle(async (req: Request) => {
  await requireUser();
  const b = await body<{ pickup?: { lat: number; lng: number }; drop?: { lat: number; lng: number } }>(req);
  if (!b.pickup || !b.drop) throw new HttpError(400, "Pickup and drop are required.");
  const from: LatLng = [Number(b.pickup.lat), Number(b.pickup.lng)], to: LatLng = [Number(b.drop.lat), Number(b.drop.lng)];
  if (![...from, ...to].every(isFinite)) throw new HttpError(400, "Invalid coordinates.");
  const { routes, fallback } = await getRoutes(from, to);
  const main = routes[0];
  const km = main.distanceM / 1000;
  const fares = Object.fromEntries((Object.keys(VEHICLES) as VehicleType[]).map((v) => [v, computeFare({ vehicle: v, distanceKm: km, tollsInr: estimateTolls(km), kind: "ESTIMATE" })]));
  return ok({ distanceKm: Math.round(km * 10) / 10, durationMin: Math.round(main.durationS / 60), routes: routes.map((r) => r.coords), fallback, fares });
});
