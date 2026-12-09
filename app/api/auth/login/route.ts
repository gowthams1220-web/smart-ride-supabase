import { prisma } from "@/lib/db";
import { createSession } from "@/lib/auth";
import { hashPassword, verifyPassword } from "@/lib/password";
import { HttpError, body, handle, ok } from "@/lib/http";
import { isValidUpiId } from "@/lib/upi";

export const POST = handle(async (req: Request) => {
  const b = await body<{ mode?: string; email?: string; phone?: string; password?: string; name?: string; role?: string; vehicleModel?: string; vehicleColor?: string; vehiclePlate?: string; upiId?: string }>(req);
  const email = (b.email ?? "").trim().toLowerCase();
  const password = b.password ?? "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "Enter a valid email address.");
  if (password.length < 6) throw new HttpError(400, "Password must be at least 6 characters.");

  if (b.mode === "signup") {
    if (await prisma.user.findUnique({ where: { email } })) throw new HttpError(409, "An account with this email already exists. Please log in.");
    const name = (b.name ?? "").trim();
    if (name.length < 2) throw new HttpError(400, "Enter your name.");
    if (b.role !== "PASSENGER" && b.role !== "DRIVER") throw new HttpError(400, "Choose passenger or driver.");
    if (b.role === "DRIVER" && !(b.vehiclePlate ?? "").trim()) throw new HttpError(400, "Drivers must enter a vehicle registration number.");
    const rawUpi = (b.upiId ?? "").trim();
    if (b.role === "DRIVER" && rawUpi && !isValidUpiId(rawUpi)) throw new HttpError(400, "Enter a valid UPI ID, e.g. name@okaxis.");
    const rawPhone = (b.phone ?? "").replace(/[\s-]/g, "");
    const phone = rawPhone ? (/^\+?\d{10,13}$/.test(rawPhone) ? rawPhone : (() => { throw new HttpError(400, "Enter a valid phone number, e.g. +919876543210."); })()) : null;
    const user = await prisma.user.create({
      data: {
        email, phone, name, role: b.role, passwordHash: hashPassword(password),
        vehicleModel: b.role === "DRIVER" ? b.vehicleModel?.trim() || null : null,
        vehicleColor: b.role === "DRIVER" ? b.vehicleColor?.trim() || null : null,
        vehiclePlate: b.role === "DRIVER" ? b.vehiclePlate!.trim().toUpperCase() : null,
        upiId: b.role === "DRIVER" ? rawUpi || null : null,
      },
    });
    await createSession(user.id);
    return ok({ id: user.id, role: user.role, name: user.name });
  }

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !verifyPassword(password, user.passwordHash)) throw new HttpError(401, "Incorrect email or password.");
  await createSession(user.id);
  return ok({ id: user.id, role: user.role, name: user.name });
});
