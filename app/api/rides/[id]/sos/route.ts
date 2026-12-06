import { handle, ok, requireUser } from "@/lib/http";
import { cancelSos, startSos } from "@/lib/sos";

export const POST = handle(async (_req: Request, { params }: { params: { id: string } }) => {
  const u = await requireUser("PASSENGER");
  return ok(await startSos(params.id, u.id, "MANUAL"));
});

export const DELETE = handle(async (_req: Request, { params }: { params: { id: string } }) => {
  const u = await requireUser("PASSENGER"); // role check here AND ownership check inside cancelSos
  await cancelSos(params.id, u.id);
  return ok({ ok: true });
});
