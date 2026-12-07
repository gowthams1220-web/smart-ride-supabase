import { prisma } from "@/lib/db";
import { handle, ok, requireUser } from "@/lib/http";
export const dynamic = "force-dynamic";
export const GET = handle(async () => {
  const u = await requireUser();
  const contacts = u.role === "PASSENGER" ? await prisma.trustedContact.findMany({ where: { userId: u.id }, orderBy: { name: "asc" } }) : [];
  return ok({ user: { id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role, vehiclePlate: u.vehiclePlate, vehicleModel: u.vehicleModel, vehicleColor: u.vehicleColor }, contacts });
});
