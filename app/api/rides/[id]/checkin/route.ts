import { body, handle, ok, requireUser } from "@/lib/http";
import { setRideCheckIn } from "@/lib/sos";

export const POST = handle(async (req: Request, { params }: { params: { id: string } }) => {
  const u = await requireUser("PASSENGER");
  const b = await body<{ minutes?: number | null }>(req);
  return ok(await setRideCheckIn(params.id, u.id, b.minutes ?? null));
});
