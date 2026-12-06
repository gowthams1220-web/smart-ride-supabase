import { prisma } from "@/lib/db";
import { HttpError, body, handle, ok, requireUser } from "@/lib/http";
export const dynamic = "force-dynamic";

export const POST = handle(async (req: Request) => {
  const u = await requireUser("PASSENGER");
  const b = await body<{ name?: string; phone?: string }>(req);
  const name = (b.name ?? "").trim(), phone = (b.phone ?? "").replace(/[\s-]/g, "");
  if (name.length < 2) throw new HttpError(400, "Enter the contact's name.");
  if (!/^\+?\d{10,13}$/.test(phone)) throw new HttpError(400, "Enter a valid phone number, e.g. +919876543210.");
  if ((await prisma.trustedContact.count({ where: { userId: u.id } })) >= 5) throw new HttpError(409, "You can add up to 5 trusted contacts.");
  return ok(await prisma.trustedContact.create({ data: { userId: u.id, name, phone } }), 201);
});

export const DELETE = handle(async (req: Request) => {
  const u = await requireUser("PASSENGER");
  const id = new URL(req.url).searchParams.get("id") ?? "";
  const r = await prisma.trustedContact.deleteMany({ where: { id, userId: u.id } });
  if (!r.count) throw new HttpError(404, "Contact not found.");
  return ok({ ok: true });
});
