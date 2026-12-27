import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { createSession } from "@/lib/auth";
import {
  LOGIN_OTP_MAX_ATTEMPTS,
  LOGIN_OTP_RESEND_MS,
  LOGIN_OTP_TTL_MS,
  dispatchLoginApproval,
  generateChallengeId,
  generateLoginOtp,
  hashLoginOtp,
  maskEmail,
  maskPhone,
  verifyLoginOtpHash,
} from "@/lib/loginApproval";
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

async function findUserByIdentifier(rawIdentifier: string) {
  const rawId = rawIdentifier.trim();
  if (!rawId) throw new HttpError(400, "Enter your email address or mobile number.");
  const emailAttempt = rawId.toLowerCase();
  const strippedPhone = rawId.replace(/[\s-]/g, "");
  const isPhoneInput = /^\+?\d{10,13}$/.test(strippedPhone);
  const e164Phone = isPhoneInput ? toE164(strippedPhone) : null;

  return isPhoneInput
    ? await prisma.user.findFirst({
        where: { OR: [{ phone: e164Phone! }, { phone: strippedPhone }, { email: emailAttempt }] },
      })
    : await prisma.user.findUnique({ where: { email: emailAttempt } });
}

async function clearLoginChallenge(userId: string) {
  await prisma.user.update({
    where: { id: userId },
    data: {
      loginOtpId: null,
      loginOtpHash: null,
      loginOtpExpiresAt: null,
      loginOtpSentAt: null,
      loginOtpAttempts: 0,
    },
  });
}

async function sendChallengeAndRespond(user: {
  id: string;
  email: string;
  phone: string | null;
  name: string;
}, challengeId?: string) {
  const activeChallengeId = challengeId ?? generateChallengeId();
  const otp = generateLoginOtp();
  const otpHash = hashLoginOtp(user.id, activeChallengeId, otp);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + LOGIN_OTP_TTL_MS);

  const dispatch = await dispatchLoginApproval({
    email: user.email,
    phone: user.phone,
    name: user.name,
    otp,
  });

  if (!dispatch.deliveredAny) {
    if (
      dispatch.email.status === "NOT_CONFIGURED" &&
      (dispatch.sms.status === "NOT_CONFIGURED" || dispatch.sms.status === "SKIPPED")
    ) {
      throw new HttpError(
        503,
        "Login approval code could not be sent because no email or SMS gateway is configured. Site owner must set EMAIL_WEBHOOK_URL (Gmail Apps Script) or RESEND_API_KEY in Environment Variables.",
      );
    }
    throw new HttpError(503, `Could not send login verification code: ${dispatch.email.detail}`);
  }

  await prisma.user.update({
    where: { id: user.id },
    data: {
      loginOtpId: activeChallengeId,
      loginOtpHash: otpHash,
      loginOtpExpiresAt: expiresAt,
      loginOtpSentAt: now,
      loginOtpAttempts: 0,
    },
  });

  return ok({
    requiresVerification: true,
    challengeId: activeChallengeId,
    maskedEmail: maskEmail(user.email),
    maskedPhone:
      dispatch.sms.status === "SENT" || dispatch.sms.status === "DELIVERED" ? maskPhone(user.phone) : null,
    expiresInS: Math.floor(LOGIN_OTP_TTL_MS / 1000),
    resendAfterS: Math.floor(LOGIN_OTP_RESEND_MS / 1000),
    delivery: {
      email: { status: dispatch.email.status, provider: dispatch.email.provider },
      sms: { status: dispatch.sms.status },
    },
  });
}

export const POST = handle(async (req: Request) => {
  const b = await body<{
    mode?: string;
    identifier?: string;
    email?: string;
    phone?: string;
    password?: string;
    name?: string;
    role?: string;
    challengeId?: string;
    otp?: string;
    vehicleModel?: string;
    vehicleColor?: string;
    vehiclePlate?: string;
    vehicleType?: string;
    licenceNumber?: string;
    photo?: string;
    upiId?: string;
  }>(req);

  if (b.mode === "verify_login") {
    const challengeId = (b.challengeId ?? "").trim();
    const otp = (b.otp ?? "").replace(/\s+/g, "");
    if (!challengeId) throw new HttpError(400, "Missing login verification session. Please log in again.");
    if (!/^\d{6}$/.test(otp)) throw new HttpError(400, "Enter the 6-digit approval code from your email/SMS.");

    const user = await findUserByIdentifier(b.identifier ?? b.email ?? b.phone ?? "");
    if (!user || !user.loginOtpId || user.loginOtpId !== challengeId || !user.loginOtpHash || !user.loginOtpExpiresAt) {
      throw new HttpError(401, "This verification session has expired or is invalid. Please log in again.");
    }
    if (user.loginOtpExpiresAt.getTime() <= Date.now()) {
      await clearLoginChallenge(user.id);
      throw new HttpError(401, "Verification code expired. Please log in again.");
    }
    if (user.loginOtpAttempts >= LOGIN_OTP_MAX_ATTEMPTS) {
      await clearLoginChallenge(user.id);
      throw new HttpError(429, "Too many wrong codes entered. Please log in again to get a new code.");
    }

    const valid = verifyLoginOtpHash(user.id, challengeId, otp, user.loginOtpHash);
    if (!valid) {
      const updated = await prisma.user.update({
        where: { id: user.id },
        data: { loginOtpAttempts: { increment: 1 } },
        select: { loginOtpAttempts: true },
      });
      if (updated.loginOtpAttempts >= LOGIN_OTP_MAX_ATTEMPTS) {
        await clearLoginChallenge(user.id);
        throw new HttpError(429, "Too many wrong codes entered. Please log in again to receive a new code.");
      }
      const left = LOGIN_OTP_MAX_ATTEMPTS - updated.loginOtpAttempts;
      throw new HttpError(401, `Invalid approval code. Check your email and try again (${left} attempt${left === 1 ? "" : "s"} left).`);
    }

    const consumed = await prisma.user.updateMany({
      where: {
        id: user.id,
        loginOtpId: challengeId,
        loginOtpHash: user.loginOtpHash,
        loginOtpExpiresAt: { gt: new Date() },
        loginOtpAttempts: { lt: LOGIN_OTP_MAX_ATTEMPTS },
      },
      data: {
        loginOtpId: null,
        loginOtpHash: null,
        loginOtpExpiresAt: null,
        loginOtpSentAt: null,
        loginOtpAttempts: 0,
      },
    });
    if (consumed.count !== 1) {
      throw new HttpError(401, "This verification code was already used or expired. Please log in again.");
    }

    await createSession(user.id);
    return ok({ id: user.id, role: user.role, name: user.name, driverStatus: user.driverStatus });
  }

  if (b.mode === "resend_login_otp") {
    const challengeId = (b.challengeId ?? "").trim();
    if (!challengeId) throw new HttpError(400, "Missing verification session. Please log in again.");

    const user = await findUserByIdentifier(b.identifier ?? b.email ?? b.phone ?? "");
    if (!user || !user.loginOtpId || user.loginOtpId !== challengeId || !user.loginOtpHash || !user.loginOtpExpiresAt) {
      throw new HttpError(401, "Verification session expired. Please log in again.");
    }
    if (user.loginOtpSentAt) {
      const elapsed = Date.now() - user.loginOtpSentAt.getTime();
      if (elapsed < LOGIN_OTP_RESEND_MS) {
        const retryAfterS = Math.max(1, Math.ceil((LOGIN_OTP_RESEND_MS - elapsed) / 1000));
        throw new HttpError(429, `Please wait ${retryAfterS}s before requesting another code.`);
      }
    }
    return sendChallengeAndRespond(user, challengeId);
  }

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

  const user = await findUserByIdentifier(b.identifier ?? b.email ?? b.phone ?? "");
  if (!user || !verifyPassword(password, user.passwordHash)) {
    throw new HttpError(401, "Incorrect email/phone or password.");
  }

  return sendChallengeAndRespond(user);
});
