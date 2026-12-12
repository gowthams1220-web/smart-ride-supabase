import { HttpError, body, handle, ok, requireUser } from "@/lib/http";
import { validCoords } from "@/lib/notify";
import { transition } from "@/lib/rides";

export const POST = handle(async (req: Request, { params }: { params: { id: string } }) => {
  const u = await requireUser();
  const b = await body<{ to?: string; otp?: string; lat?: unknown; lng?: unknown; accuracy?: unknown }>(req);
  if (!b.to) throw new HttpError(400, "Missing target status.");
  await transition(params.id, b.to, { id: u.id, role: u.role as "PASSENGER" | "DRIVER", name: u.name }, b.otp, validCoords(b));
  return ok({ ok: true });
});
