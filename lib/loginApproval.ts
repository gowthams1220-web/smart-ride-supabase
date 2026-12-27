import crypto from "node:crypto";
import { publicChannelInfo, sendSmsGateway } from "./channels";

export const LOGIN_OTP_TTL_MS = 10 * 60 * 1000;
export const LOGIN_OTP_RESEND_MS = 30 * 1000;
export const LOGIN_OTP_MAX_ATTEMPTS = 5;

export type EmailGatewayStatus = "SENT" | "FAILED" | "NOT_CONFIGURED";
export type EmailProvider = "gmail-webhook" | "resend";

export type EmailResult = {
  status: EmailGatewayStatus;
  provider: EmailProvider | null;
  detail: string;
};

export type PublicEmailChannelInfo = {
  emailConfigured: boolean;
  provider: EmailProvider | null;
  emailFrom: string | null;
};

export type LoginApprovalDispatch = {
  deliveredAny: boolean;
  email: EmailResult;
  sms: { status: "SENT" | "DELIVERED" | "FAILED" | "NOT_CONFIGURED" | "SKIPPED"; detail: string };
};

function otpSigningSecret(overrideSecret?: string): string {
  if (overrideSecret) return overrideSecret;
  const s = (process.env.AUTH_SECRET ?? "").trim();
  if (!s && process.env.NODE_ENV === "production") {
    throw new Error("AUTH_SECRET is not set.");
  }
  return s || "dev-secret-change-me";
}

export function generateLoginOtp(): string {
  return crypto.randomInt(100_000, 1_000_000).toString();
}

export function generateChallengeId(): string {
  return crypto.randomUUID();
}

export function hashLoginOtp(userId: string, challengeId: string, otp: string, secret?: string): string {
  const cleanOtp = otp.trim();
  return crypto
    .createHmac("sha256", otpSigningSecret(secret))
    .update(`${userId}:${challengeId}:${cleanOtp}`)
    .digest("hex");
}

export function verifyLoginOtpHash(
  userId: string,
  challengeId: string,
  otp: string,
  expectedHash: string,
  secret?: string,
): boolean {
  const cleanOtp = otp.trim();
  if (!/^\d{6}$/.test(cleanOtp) || !expectedHash) return false;
  const computed = hashLoginOtp(userId, challengeId, cleanOtp, secret);
  const a = Buffer.from(computed, "hex");
  const b = Buffer.from(expectedHash, "hex");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

export function maskEmail(email: string): string {
  const trimmed = (email ?? "").trim();
  const at = trimmed.indexOf("@");
  if (at <= 0) return "***";
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

export function maskPhone(phone?: string | null): string | null {
  const raw = (phone ?? "").trim();
  if (!raw) return null;
  if (raw.length <= 4) return "****";
  const prefix = raw.startsWith("+") ? raw.slice(0, Math.min(3, raw.length - 4)) : "";
  const tail = raw.slice(-4);
  return `${prefix}${"*".repeat(Math.max(4, raw.length - prefix.length - 4))}${tail}`;
}

export function publicEmailChannelInfo(env: Record<string, string | undefined> = process.env): PublicEmailChannelInfo {
  const webhook = (env.EMAIL_WEBHOOK_URL ?? "").trim();
  const resend = (env.RESEND_API_KEY ?? "").trim();
  const from = (env.EMAIL_FROM ?? "").trim() || null;
  const provider: EmailProvider | null = webhook ? "gmail-webhook" : resend ? "resend" : null;
  return {
    emailConfigured: !!provider,
    provider,
    emailFrom: resend ? from ?? "Smart Ride <onboarding@resend.dev>" : from,
  };
}

export function buildLoginApprovalMessage(params: { name: string; otp: string }): {
  subject: string;
  text: string;
  html: string;
} {
  const safeName = (params.name || "User").trim();
  const subject = `Smart Ride login verification code: ${params.otp}`;
  const text = [
    `Hi ${safeName},`,
    "",
    `Your Smart Ride login verification code is: ${params.otp}`,
    "",
    "Enter this 6-digit code on the Smart Ride login page to approve signing in.",
    "This code expires in 10 minutes. Never share it with anyone.",
    "If you did not try to log in, ignore this message and update your password.",
  ].join("\n");
  const html = `<div style="font-family:system-ui,Segoe UI,sans-serif;line-height:1.5;color:#0F1E26">
<p>Hi ${escapeHtml(safeName)},</p>
<p>Your Smart Ride login verification code is:</p>
<p style="font-size:28px;font-weight:800;letter-spacing:4px;margin:12px 0;color:#0B7A75">${escapeHtml(params.otp)}</p>
<p>Enter this 6-digit code on the Smart Ride login page to approve signing in. It expires in 10 minutes.</p>
<p style="color:#5A6B75;font-size:13px">If you did not try to log in, ignore this email and change your password.</p>
</div>`;
  return { subject, text, html };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function sendViaGmailWebhook(params: {
  webhookUrl: string;
  secret?: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  otp: string;
  timeoutMs: number;
}): Promise<EmailResult> {
  try {
    const res = await fetch(params.webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        to: params.to,
        subject: params.subject,
        text: params.text,
        html: params.html,
        otp: params.otp,
        purpose: "LOGIN_APPROVAL",
        appName: "Smart Ride",
        ...(params.secret ? { secret: params.secret } : {}),
      }),
      signal: AbortSignal.timeout(params.timeoutMs),
    });

    const contentType = res.headers.get("content-type") ?? "";
    const bodyText = await res.text().catch(() => "");

    if (!res.ok) {
      return {
        status: "FAILED",
        provider: "gmail-webhook",
        detail: `Gmail webhook returned HTTP ${res.status}.`,
      };
    }

    // Google Apps Script deployments restricted to "Only myself" redirect/return a Google Sign-In HTML page.
    if (contentType.includes("text/html") && /accounts\.google\.com|<title>\s*Sign in/i.test(bodyText)) {
      return {
        status: "FAILED",
        provider: "gmail-webhook",
        detail: "Gmail Apps Script web app is not public. Redeploy it with 'Who has access: Anyone'.",
      };
    }

    if (bodyText.trim().startsWith("{")) {
      try {
        const parsed = JSON.parse(bodyText) as { ok?: unknown; error?: unknown };
        if (parsed.ok === false) {
          return {
            status: "FAILED",
            provider: "gmail-webhook",
            detail: typeof parsed.error === "string" && parsed.error ? parsed.error : "Gmail webhook rejected request.",
          };
        }
      } catch {
        // Non-JSON 200 response from custom webhook is acceptable.
      }
    }

    return { status: "SENT", provider: "gmail-webhook", detail: "Verification email sent via Gmail webhook." };
  } catch (e) {
    return {
      status: "FAILED",
      provider: "gmail-webhook",
      detail: e instanceof Error ? e.message : "Gmail webhook network error.",
    };
  }
}

async function sendViaResend(params: {
  apiKey: string;
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  timeoutMs: number;
}): Promise<EmailResult> {
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: params.from,
        to: [params.to],
        subject: params.subject,
        text: params.text,
        html: params.html,
      }),
      signal: AbortSignal.timeout(params.timeoutMs),
    });

    if (!res.ok) {
      const errJson = (await res.json().catch(() => null)) as { message?: unknown; name?: unknown } | null;
      const reason =
        errJson && typeof errJson.message === "string" ? errJson.message.slice(0, 140) : `HTTP ${res.status}`;
      return { status: "FAILED", provider: "resend", detail: `Resend rejected email: ${reason}` };
    }

    return { status: "SENT", provider: "resend", detail: "Verification email sent via Resend." };
  } catch (e) {
    return {
      status: "FAILED",
      provider: "resend",
      detail: e instanceof Error ? e.message : "Resend network error.",
    };
  }
}

export async function sendLoginApprovalEmail(params: {
  to: string;
  name: string;
  otp: string;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
}): Promise<EmailResult> {
  const env = params.env ?? process.env;
  const timeoutMs = params.timeoutMs ?? 8000;
  const msg = buildLoginApprovalMessage({ name: params.name, otp: params.otp });

  const webhookUrl = (env.EMAIL_WEBHOOK_URL ?? "").trim();
  const webhookSecret = (env.EMAIL_WEBHOOK_SECRET ?? "").trim() || undefined;
  const resendKey = (env.RESEND_API_KEY ?? "").trim();
  const resendFrom = (env.EMAIL_FROM ?? "").trim() || "Smart Ride <onboarding@resend.dev>";

  if (!webhookUrl && !resendKey) {
    return {
      status: "NOT_CONFIGURED",
      provider: null,
      detail: "Email gateway is not configured. Set EMAIL_WEBHOOK_URL (Gmail Apps Script) or RESEND_API_KEY.",
    };
  }

  let lastResult: EmailResult | null = null;
  if (webhookUrl) {
    lastResult = await sendViaGmailWebhook({
      webhookUrl,
      secret: webhookSecret,
      to: params.to,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
      otp: params.otp,
      timeoutMs,
    });
    if (lastResult.status === "SENT") return lastResult;
  }

  if (resendKey) {
    lastResult = await sendViaResend({
      apiKey: resendKey,
      from: resendFrom,
      to: params.to,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
      timeoutMs,
    });
    if (lastResult.status === "SENT") return lastResult;
  }

  return (
    lastResult ?? {
      status: "FAILED",
      provider: null,
      detail: "Could not send login verification email.",
    }
  );
}

/**
 * Sends a 6-digit login approval code via Email/Gmail (primary) and Twilio SMS (if user has a phone & SMS is configured).
 */
export async function dispatchLoginApproval(params: {
  email: string;
  phone?: string | null;
  name: string;
  otp: string;
}): Promise<LoginApprovalDispatch> {
  const emailPromise = sendLoginApprovalEmail({
    to: params.email,
    name: params.name,
    otp: params.otp,
  });

  const smsConfigured = publicChannelInfo().smsConfigured;
  const smsPromise =
    params.phone && smsConfigured
      ? sendSmsGateway(
          params.phone,
          `Smart Ride login approval code: ${params.otp}. Valid for 10 minutes. Do not share this code.`,
          { maxAttempts: 2 },
        ).then((r) => ({
          status: r.status === "SENT" || r.status === "DELIVERED" ? r.status : ("FAILED" as const),
          detail: r.detail,
        }))
      : Promise.resolve({
          status: !params.phone ? ("SKIPPED" as const) : ("NOT_CONFIGURED" as const),
          detail: !params.phone ? "No mobile number on account." : "Twilio SMS is not configured.",
        });

  const [email, sms] = await Promise.all([emailPromise, smsPromise]);
  const deliveredAny = email.status === "SENT" || sms.status === "SENT" || sms.status === "DELIVERED";
  return { deliveredAny, email, sms };
}
