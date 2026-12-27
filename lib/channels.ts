import { normalizePhoneDigits, toE164 } from "./message";
import { ChannelStatus, ContactReachState, GatewayStatus, isChannelDelivered, reachState } from "./reach";
import { isRetryableHttpStatus, runWithRetries } from "./retry";

export type { ChannelStatus, ContactReachState, GatewayStatus };
export { isChannelDelivered, reachState };

export type GatewayResult = {
  status: GatewayStatus;
  detail: string;
  providerSid?: string | null;
  attempts: number;
};

export type PublicChannelInfo = {
  smsConfigured: boolean;
  whatsappConfigured: boolean;
  anyConfigured: boolean;
  smsFrom: string | null;
  smsViaMessagingService: boolean;
  whatsappFrom: string | null;
  whatsappJoinCode: string | null;
  isSandboxWhatsapp: boolean;
};

export type GatewayOptions = {
  maxAttempts?: number;
  retryDelayMs?: number;
  timeoutMs?: number;
};

export type RateLimitResult = {
  allowed: boolean;
  retryAfterS: number;
  nextAllowedAt: string | null;
};

export const TEST_ALERT_WINDOW_MS = 60_000;

function normalizeTwilioSender(raw?: string | null): string {
  const v = (raw ?? "").trim().replace(/^whatsapp:/i, "").trim();
  if (!v) return "";
  return /[a-zA-Z]/.test(v) ? v : toE164(v);
}

function cleanDisplayPhone(raw?: string | null): string | null {
  const s = normalizeTwilioSender(raw);
  return s || null;
}

/**
 * Exposes non-secret sender phone numbers and configuration flags for client UI & /api/me.
 * Never returns API keys, auth tokens, Account SIDs, Messaging Service SIDs, or webhook URLs.
 */
export function publicChannelInfo(env: Record<string, string | undefined> = process.env): PublicChannelInfo {
  const sid = (env.TWILIO_ACCOUNT_SID ?? "").trim();
  const token = (env.TWILIO_AUTH_TOKEN ?? "").trim();
  const smsFromRaw = (env.TWILIO_FROM ?? "").trim();
  const smsMessagingServiceSid = (env.TWILIO_MESSAGING_SERVICE_SID ?? "").trim();
  const waFromRaw = (env.TWILIO_WHATSAPP_FROM ?? "").trim();
  const joinCode = (env.TWILIO_WHATSAPP_JOIN_CODE ?? "").trim();
  const waToken = (env.WHATSAPP_TOKEN ?? "").trim();
  const waPhoneId = (env.WHATSAPP_PHONE_NUMBER_ID ?? "").trim();
  const webhookUrl = (env.ALERT_WEBHOOK_URL ?? "").trim();

  const hasTwilioAuth = Boolean(sid && token);
  const smsFrom = hasTwilioAuth ? cleanDisplayPhone(smsFromRaw) : null;
  const smsViaMessagingService = Boolean(hasTwilioAuth && !smsFrom && smsMessagingServiceSid);
  const smsConfigured = Boolean((hasTwilioAuth && (smsFrom || smsMessagingServiceSid)) || webhookUrl);

  const twilioWaFrom = hasTwilioAuth ? cleanDisplayPhone(waFromRaw) : null;
  const whatsappConfigured = Boolean((waToken && waPhoneId) || twilioWaFrom || webhookUrl);
  const whatsappFrom = twilioWaFrom;
  const isSandboxWhatsapp =
    Boolean(whatsappFrom && whatsappFrom.replace(/\D/g, "") === "14155238886") || Boolean(joinCode);

  return {
    smsConfigured,
    whatsappConfigured,
    anyConfigured: smsConfigured || whatsappConfigured,
    smsFrom,
    smsViaMessagingService,
    whatsappFrom,
    whatsappJoinCode: joinCode || null,
    isSandboxWhatsapp,
  };
}

/** Pure per-user 1-per-minute rate-limit evaluator for manual test alerts. */
export function checkRateLimit(
  lastSentAt: Date | string | number | null | undefined,
  nowMs = Date.now(),
  windowMs = TEST_ALERT_WINDOW_MS,
): RateLimitResult {
  if (lastSentAt === null || lastSentAt === undefined) {
    return { allowed: true, retryAfterS: 0, nextAllowedAt: null };
  }
  const prevMs = lastSentAt instanceof Date ? lastSentAt.getTime() : new Date(lastSentAt).getTime();
  if (!Number.isFinite(prevMs)) {
    return { allowed: true, retryAfterS: 0, nextAllowedAt: null };
  }
  const elapsed = Math.max(0, nowMs - prevMs);
  if (elapsed >= windowMs) {
    return { allowed: true, retryAfterS: 0, nextAllowedAt: null };
  }
  const remainingMs = windowMs - elapsed;
  return {
    allowed: false,
    retryAfterS: Math.max(1, Math.ceil(remainingMs / 1000)),
    nextAllowedAt: new Date(prevMs + windowMs).toISOString(),
  };
}

/** Maps Twilio REST message status strings into Smart Ride delivery states. */
export function mapTwilioMessageStatus(rawStatus?: string | null): "SENT" | "DELIVERED" | "FAILED" {
  const s = (rawStatus ?? "").trim().toLowerCase();
  if (s === "delivered" || s === "read") return "DELIVERED";
  if (s === "failed" || s === "undelivered" || s === "canceled") return "FAILED";
  return "SENT";
}

function extractSafeErrorMessage(rawText: string, httpStatus: number): string {
  try {
    const parsed = JSON.parse(rawText) as { message?: unknown };
    if (typeof parsed?.message === "string" && parsed.message.trim()) {
      return `Gateway error ${httpStatus}: ${parsed.message.trim().slice(0, 120)}`;
    }
  } catch {
    // Non-JSON response body.
  }
  return `Gateway error ${httpStatus}`;
}

export async function postTwilioWithRetry(
  to: string,
  from: string,
  body: string,
  messagingServiceSid?: string,
  opts?: GatewayOptions,
): Promise<GatewayResult> {
  const sid = (process.env.TWILIO_ACCOUNT_SID ?? "").trim();
  const token = (process.env.TWILIO_AUTH_TOKEN ?? "").trim();
  if (!sid || !token || (!from && !messagingServiceSid)) {
    return { status: "NOT_CONFIGURED", detail: "Twilio credentials not set.", attempts: 0 };
  }

  const maxAttempts = Math.max(1, opts?.maxAttempts ?? 3);
  const retryDelayMs = opts?.retryDelayMs ?? 250;
  const timeoutMs = opts?.timeoutMs ?? 6000;
  const params = new URLSearchParams({ To: to, Body: body });
  if (from) params.set("From", from);
  else if (messagingServiceSid) params.set("MessagingServiceSid", messagingServiceSid);

  return runWithRetries<GatewayResult>(maxAttempts, retryDelayMs, async (attempt) => {
    try {
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
        method: "POST",
        headers: {
          Authorization: "Basic " + Buffer.from(`${sid}:${token}`).toString("base64"),
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: params,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text().catch(() => "");
      if (res.ok) {
        let providerSid: string | null = null;
        let mappedStatus: "SENT" | "DELIVERED" | "FAILED" = "SENT";
        try {
          const parsed = JSON.parse(text) as { sid?: unknown; status?: unknown };
          if (typeof parsed?.sid === "string" && parsed.sid) providerSid = parsed.sid;
          if (typeof parsed?.status === "string") mappedStatus = mapTwilioMessageStatus(parsed.status);
        } catch {
          // Plain 2xx response without JSON payload.
        }
        return {
          done: true,
          value: {
            status: mappedStatus,
            detail: mappedStatus === "DELIVERED" ? `Delivered to ${to}` : `Sent to ${to}`,
            providerSid,
            attempts: attempt,
          },
        };
      }
      const errDetail = extractSafeErrorMessage(text, res.status);
      const failure: GatewayResult = {
        status: "FAILED",
        detail: attempt > 1 ? `${errDetail} (after ${attempt} attempts)` : errDetail,
        attempts: attempt,
      };
      return isRetryableHttpStatus(res.status) ? { done: false, fallback: failure } : { done: true, value: failure };
    } catch (e) {
      const errDetail = e instanceof Error ? e.message : "Network error";
      return {
        done: false,
        fallback: {
          status: "FAILED",
          detail: attempt > 1 ? `${errDetail} (after ${attempt} attempts)` : errDetail,
          attempts: attempt,
        },
      };
    }
  });
}

export async function sendSmsGateway(to: string, body: string, opts?: GatewayOptions): Promise<GatewayResult> {
  const sid = (process.env.TWILIO_ACCOUNT_SID ?? "").trim();
  const token = (process.env.TWILIO_AUTH_TOKEN ?? "").trim();
  const from = normalizeTwilioSender(process.env.TWILIO_FROM);
  const msgSid = (process.env.TWILIO_MESSAGING_SERVICE_SID ?? "").trim();
  if (!sid || !token || (!from && !msgSid)) {
    return {
      status: "NOT_CONFIGURED",
      detail: `No SMS gateway configured for ${toE164(to)}. Site owner must set TWILIO_* env vars.`,
      attempts: 0,
    };
  }
  return postTwilioWithRetry(toE164(to), from, body, msgSid, opts);
}

export async function sendWhatsappGateway(to: string, body: string, opts?: GatewayOptions): Promise<GatewayResult> {
  const waToken = (process.env.WHATSAPP_TOKEN ?? "").trim();
  const waPhoneId = (process.env.WHATSAPP_PHONE_NUMBER_ID ?? "").trim();
  if (waToken && waPhoneId) {
    const maxAttempts = Math.max(1, opts?.maxAttempts ?? 3);
    const retryDelayMs = opts?.retryDelayMs ?? 250;
    const timeoutMs = opts?.timeoutMs ?? 6000;
    const recipient = normalizePhoneDigits(to);

    return runWithRetries<GatewayResult>(maxAttempts, retryDelayMs, async (attempt) => {
      try {
        const res = await fetch(`https://graph.facebook.com/v20.0/${waPhoneId}/messages`, {
          method: "POST",
          headers: { Authorization: `Bearer ${waToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            to: recipient,
            type: "text",
            text: { preview_url: true, body },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        const errText = await res.text().catch(() => "");
        if (res.ok) {
          let providerSid: string | null = null;
          try {
            const parsed = JSON.parse(errText) as { messages?: { id?: string }[] };
            providerSid = parsed?.messages?.[0]?.id ?? null;
          } catch {
            // Optional message id.
          }
          return {
            done: true,
            value: { status: "SENT", detail: `WhatsApp sent to ${toE164(to)}`, providerSid, attempts: attempt },
          };
        }
        const detail = `WhatsApp Cloud error ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ""}`;
        const failure: GatewayResult = { status: "FAILED", detail, attempts: attempt };
        return isRetryableHttpStatus(res.status) ? { done: false, fallback: failure } : { done: true, value: failure };
      } catch (e) {
        return {
          done: false,
          fallback: { status: "FAILED", detail: e instanceof Error ? e.message : "Network error", attempts: attempt },
        };
      }
    });
  }

  const sid = (process.env.TWILIO_ACCOUNT_SID ?? "").trim();
  const token = (process.env.TWILIO_AUTH_TOKEN ?? "").trim();
  const waFrom = normalizeTwilioSender(process.env.TWILIO_WHATSAPP_FROM);
  if (sid && token && waFrom) {
    return postTwilioWithRetry(`whatsapp:${toE164(to)}`, `whatsapp:${waFrom}`, body, undefined, opts);
  }

  return {
    status: "NOT_CONFIGURED",
    detail: `No WhatsApp gateway configured for ${toE164(to)}. Site owner must set TWILIO_WHATSAPP_FROM.`,
    attempts: 0,
  };
}

export async function sendWebhookGateway(payload: Record<string, unknown>, opts?: GatewayOptions): Promise<boolean> {
  const hook = (process.env.ALERT_WEBHOOK_URL ?? "").trim();
  if (!hook) return false;
  try {
    const res = await fetch(hook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(opts?.timeoutMs ?? 6000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Polls Twilio message delivery status for a sent SID so SENT upgrades to DELIVERED or FAILED. */
export async function fetchTwilioMessageStatus(
  providerSid: string,
  opts?: { timeoutMs?: number },
): Promise<"SENT" | "DELIVERED" | "FAILED" | null> {
  const sid = (process.env.TWILIO_ACCOUNT_SID ?? "").trim();
  const token = (process.env.TWILIO_AUTH_TOKEN ?? "").trim();
  if (!sid || !token || !providerSid) return null;
  if (!/^(SM|MM)[a-zA-Z0-9_-]+$/.test(providerSid)) return null;
  try {
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages/${encodeURIComponent(providerSid)}.json`,
      {
        method: "GET",
        headers: {
          Authorization: "Basic " + Buffer.from(`${sid}:${token}`).toString("base64"),
        },
        signal: AbortSignal.timeout(opts?.timeoutMs ?? 2500),
      },
    );
    if (!res.ok) return null;
    const j = (await res.json().catch(() => null)) as { status?: unknown } | null;
    if (!j || typeof j.status !== "string") return null;
    return mapTwilioMessageStatus(j.status);
  } catch {
    return null;
  }
}

/** Resolves live Twilio statuses for pending-delivery SIDs via fetch and returns final reachState. */
export async function evaluateReachWithTwilioRefresh(input: {
  smsStatus?: GatewayStatus | ChannelStatus | null;
  waStatus?: GatewayStatus | ChannelStatus | null;
  smsSid?: string | null;
  waSid?: string | null;
  lastViewedAt?: string | Date | null;
  anyConfigured?: boolean;
  pending?: boolean;
}): Promise<{ smsStatus: string | null; waStatus: string | null; state: ContactReachState }> {
  let smsStatus = input.smsStatus ?? null;
  let waStatus = input.waStatus ?? null;

  const [nextSms, nextWa] = await Promise.all([
    smsStatus === "SENT" && input.smsSid ? fetchTwilioMessageStatus(input.smsSid) : Promise.resolve(null),
    waStatus === "SENT" && input.waSid ? fetchTwilioMessageStatus(input.waSid) : Promise.resolve(null),
  ]);
  if (nextSms) smsStatus = nextSms;
  if (nextWa) waStatus = nextWa;

  const state = reachState({
    smsStatus,
    waStatus,
    lastViewedAt: input.lastViewedAt,
    anyConfigured: input.anyConfigured,
    pending: input.pending,
  });
  return { smsStatus, waStatus, state };
}
