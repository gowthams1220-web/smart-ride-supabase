import { handle, ok, requireUser } from "@/lib/http";
import { cancelSos, startSos, validCoords } from "@/lib/sos";

export const POST = handle(async (req: Request, { params }: { params: { id: string } }) => {
  const u = await requireUser("PASSENGER");
  const raw = await req.json().catch(() => null);
  const reason = raw && typeof raw === "object" && (raw as { reason?: unknown }).reason === "QUIET_TAP" ? "QUIET_TAP" : "MANUAL";
  return ok(await startSos(params.id, u.id, reason, validCoords(raw)));
});

export const DELETE = handle(async (_req: Request, { params }: { params: { id: string } }) => {
  const u = await requireUser("PASSENGER"); // role check here AND ownership check inside cancelSos
  await cancelSos(params.id, u.id);
  return ok({ ok: true });
});
