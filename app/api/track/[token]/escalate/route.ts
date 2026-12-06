import { HttpError, body, handle, ok } from "@/lib/http";
import { escalate } from "@/lib/sos";
import { Service } from "@/lib/dispatch";

export const POST = handle(async (req: Request, { params }: { params: { token: string } }) => {
  const b = await body<{ service?: string; confirmed?: boolean }>(req);
  if (!b.confirmed) throw new HttpError(400, "Escalation must be confirmed.");
  return ok(await escalate(params.token, b.service as Service));
});
