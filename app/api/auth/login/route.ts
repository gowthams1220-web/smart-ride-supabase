import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { createSession } from "@/lib/auth";
import { toE164 } from "@/lib/message";
import { hashPassword, verifyPassword } from "@/lib/password";
import { HttpError, body, handle, ok } from "@/lib/http";
import { isValidUpiId } from "@/lib/upi";
import {
  VEHICLE_TYPES,
  VehicleTypeChoice,
  isValidIndianPlate,
  isValidLicenceNumber,
  normalizeLicenceNumber,
  normalizeVehiclePlate,
  validateDriverPhotoDataUrl,
} from "@/lib/validation";

export const POST = handle(async (req: Request) => {
  const b = await body<{
    mode?: string;
    identifier?: string;
    email?: string;
    phone?: string;
    password?: string;
    name?: string;
    role?: string;
    vehicleModel?: string;
    vehicleColor?: string;
    vehiclePlate?: string;
    vehicleType?: string;
    licenceNumber?: string;
    photo?: string;
    upiId?: string;
  }>(req);

  const password = b.password ?? "";
  if (password.length < 6) throw new HttpError(400, "Password must be at least 6 characters.");

  if (b.mode === "signup") {
    const email = (b.email ?? "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "Enter a valid email address.");
    if (await prisma.user.findUnique({ where: { email } })) {
      throw new HttpError(409, "An account with this email already exists. Please log in.");
    }

    const name = (b.name ?? "").trim();
    if (name.length < 2) throw new HttpError(400, "Enter your full name.");
    // ADMIN accounts can never be created through public sign-up.
    if (b.role !== "PASSENGER" && b.role !== "DRIVER") throw new HttpError(400, "Choose passenger or driver.");

    const rawPhone = (b.phone ?? "").replace(/[\s-]/g, "");
    if (b.role === "DRIVER" && !rawPhone) throw new HttpError(400, "Drivers must enter a mobile number.");
    let phone: string | null = null;
    if (rawPhone) {
      if (!/^\+?\d{10,13}$/.test(rawPhone)) throw new HttpError(400, "Enter a valid phone number, e.g. +919876543210.");
      phone = toE164(rawPhone);
    }

    let driverFields: {
      vehicleModel: string | null;
      vehicleColor: string | null;
      vehiclePlate: string | null;
      vehicleType: string | null;
      licenceNumber: string | null;
      photo: string | null;
      driverStatus: string | null;
      upiId: string | null;
    } = {
      vehicleModel: null,
      vehicleColor: null,
      vehiclePlate: null,
      vehicleType: null,
      licenceNumber: null,
      photo: null,
      driverStatus: null,
      upiId: null,
    };

    if (b.role === "DRIVER") {
      const rawPlate = b.vehiclePlate ?? "";
      if (!isValidIndianPlate(rawPlate)) {
        throw new HttpError(400, "Enter a valid vehicle registration number, e.g. TN63 AB 1234 or 22 BH 1234 AA.");
      }
      const plate = normalizeVehiclePlate(rawPlate);
      if (await prisma.user.findUnique({ where: { vehiclePlate: plate }, select: { id: true } })) {
        throw new HttpError(409, "A driver account with this vehicle registration number already exists.");
      }

      const model = (b.vehicleModel ?? "").trim();
      const color = (b.vehicleColor ?? "").trim();
      if (model.length < 2) throw new HttpError(400, "Enter the vehicle model.");
      if (color.length < 2) throw new HttpError(400, "Enter the vehicle colour.");

      const licence = b.licenceNumber ?? "";
      if (!isValidLicenceNumber(licence)) throw new HttpError(400, "Enter a valid driving licence number.");

      const photoCheck = validateDriverPhotoDataUrl(b.photo);
      if (!photoCheck.ok) throw new HttpError(400, photoCheck.error);

      const vtRaw = (b.vehicleType ?? "MINI").trim().toUpperCase();
      const vehicleType = (VEHICLE_TYPES as readonly string[]).includes(vtRaw) ? (vtRaw as VehicleTypeChoice) : "MINI";

      const rawUpi = (b.upiId ?? "").trim();
      if (rawUpi && !isValidUpiId(rawUpi)) throw new HttpError(400, "Enter a valid UPI ID, e.g. name@okaxis.");

      driverFields = {
        vehicleModel: model,
        vehicleColor: color,
        vehiclePlate: plate,
        vehicleType,
        licenceNumber: normalizeLicenceNumber(licence),
        photo: photoCheck.dataUrl,
        driverStatus: "PENDING",
        upiId: rawUpi || null,
      };
    }

    try {
      const user = await prisma.user.create({
        data: {
          email,
          phone,
          name,
          role: b.role,
          passwordHash: hashPassword(password),
          ...driverFields,
        },
      });
      await createSession(user.id);
      return ok({ id: user.id, role: user.role, name: user.name, driverStatus: user.driverStatus });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        throw new HttpError(409, "An account with this email or vehicle registration number already exists.");
      }
      throw e;
    }
  }

  const rawId = (b.identifier ?? b.email ?? b.phone ?? "").trim();
  if (!rawId) throw new HttpError(400, "Enter your email address or mobile number.");
  const emailAttempt = rawId.toLowerCase();
  const strippedPhone = rawId.replace(/[\s-]/g, "");
  const isPhoneInput = /^\+?\d{10,13}$/.test(strippedPhone);
  const e164Phone = isPhoneInput ? toE164(strippedPhone) : null;

  const user = isPhoneInput
    ? await prisma.user.findFirst({
        where: { OR: [{ phone: e164Phone! }, { phone: strippedPhone }, { email: emailAttempt }] },
      })
    : await prisma.user.findUnique({ where: { email: emailAttempt } });

  if (!user || !verifyPassword(password, user.passwordHash)) {
    throw new HttpError(401, "Incorrect email/phone or password.");
  }
  await createSession(user.id);
  return ok({ id: user.id, role: user.role, name: user.name, driverStatus: user.driverStatus });
});
