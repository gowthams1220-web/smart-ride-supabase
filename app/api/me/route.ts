import { prisma } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { HttpError, body, handle, ok, requireUser } from "@/lib/http";
import { isValidUpiId } from "@/lib/upi";
export const dynamic = "force-dynamic";
export const GET = handle(async () => {
  const u = await getUser(true);
  if (!u) throw new HttpError(401, "Please log in.");
  const contacts = u.role === "PASSENGER" && "contacts" in u ? u.contacts : [];
  return ok({ user: { id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role, vehiclePlate: u.vehiclePlate, vehicleModel: u.vehicleModel, vehicleColor: u.vehicleColor, upiId: u.upiId }, contacts });
});

export const PATCH = handle(async (req: Request) => {
  const u = await requireUser();
  const b = await body<{ upiId?: string | null }>(req);
  const rawUpi = (b.upiId ?? "").trim();
  if (rawUpi && !isValidUpiId(rawUpi)) throw new HttpError(400, "Enter a valid UPI ID, e.g. driver@okaxis.");
  const updated = await prisma.user.update({ where: { id: u.id }, data: { upiId: rawUpi || null } });
  return ok({ upiId: updated.upiId });
});
