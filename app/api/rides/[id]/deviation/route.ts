import { HttpError, body, handle, ok, requireUser } from "@/lib/http";
import { respondDeviation, validCoords } from "@/lib/sos";

export const POST = handle(async (req: Request, { params }: { params: { id: string } }) => {
  const u = await requireUser("PASSENGER");
  const b = await body<{ answer?: string; extendMinutes?: number | null; lat?: unknown; lng?: unknown; accuracy?: unknown }>(req);
  if (b.answer !== "OK" && b.answer !== "HELP") throw new HttpError(400, "Answer must be OK or HELP.");
  return ok(await respondDeviation(params.id, u.id, b.answer, validCoords(b), b.extendMinutes));
});
