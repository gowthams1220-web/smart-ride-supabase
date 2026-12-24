import { randomBytes } from "crypto";
import { prisma } from "./db";
import { AlertKind, appUrl, buildAlertText, normalizePhoneDigits, smsUrl, toE164, whatsappUrl } from "./message";

export type GatewayResult = { status: "SENT" | "FAILED" | "NOT_CONFIGURED"; detail: string };
export type LocInput = { lat: number; lng: number; accuracy?: number };

export function validCoords(v: unknown): LocInput | null {
  if (!v || typeof v !== "object") return null;
  const { lat, lng, accuracy } = v as { lat?: unknown; lng?: unknown; accuracy?: unknown };
  if (typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return {
    lat,
    lng,
    ...(typeof accuracy === "number" && Number.isFinite(accuracy) && accuracy >= 0 ? { accuracy } : {}),
  };
}

export async function recordLocation(rideId: string, source: "DRIVER" | "PASSENGER", loc: LocInput | null) {
  if (!loc) return;
  await prisma.locationPing.create({
    data: { rideId, source, lat: loc.lat, lng: loc.lng, accuracy: loc.accuracy ?? null, at: new Date() },
  });
}
export type ContactDispatch = {
  contactId: string;
  name: string;
  phone: string;
  trackUrl: string;
  text: string;
  whatsappUrl: string;
  smsUrl: string;
  waStatus: GatewayResult["status"];
  waDetail: string;
  smsStatus: GatewayResult["status"];
  smsDetail: string;
};
export type AlertDispatchSummary = {
  location: { lat: number; lng: number; at: Date } | null;
  allWaSent: boolean;
  allSmsSent: boolean;
  smsAllUrl: string | null;
  contacts: ContactDispatch[];
};

export async function latestLocation(rideId: string) {
  const p = await prisma.locationPing.findFirst({ where: { rideId }, orderBy: { at: "desc" } });
  return p ? { lat: p.lat, lng: p.lng, accuracy: p.accuracy, at: p.at, source: p.source } : null;
}

export async function ensureLinks(rideId: string, hours = 12) {
  const ride = await prisma.ride.findUnique({ where: { id: rideId }, include: { passenger: { include: { contacts: true } }, links: true } });
  if (!ride) return [];
  const expiresAt = new Date(Date.now() + hours * 3600_000);
  const toUpdate = ride.links.filter((l) => l.expiresAt < expiresAt).map((l) => l.id);
  const existingContactIds = new Set(ride.links.map((l) => l.contactId));
  const missing = ride.passenger.contacts.filter((c) => !existingContactIds.has(c.id));
  await Promise.all([
    toUpdate.length ? prisma.shareLink.updateMany({ where: { id: { in: toUpdate } }, data: { expiresAt } }) : Promise.resolve(),
    missing.length
      ? prisma.shareLink.createMany({
          data: missing.map((c) => ({ token: randomBytes(24).toString("base64url"), rideId, contactId: c.id, expiresAt })),
        })
      : Promise.resolve(),
  ]);
  return prisma.shareLink.findMany({ where: { rideId } });
}

async function postTwilio(to: string, from: string, body: string, messagingServiceSid?: string): Promise<GatewayResult> {
  const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !token || (!from && !messagingServiceSid)) return { status: "NOT_CONFIGURED", detail: "Twilio credentials not set." };
  try {
    const params = new URLSearchParams({ To: to, Body: body });
    if (from) params.set("From", from);
    else if (messagingServiceSid) params.set("MessagingServiceSid", messagingServiceSid);
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: "POST",
      headers: { Authorization: "Basic " + Buffer.from(`${sid}:${token}`).toString("base64"), "Content-Type": "application/x-www-form-urlencoded" },
      body: params,
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return { status: "FAILED", detail: `Gateway error ${res.status}` };
    return { status: "SENT", detail: `Sent to ${to}` };
  } catch (e) { return { status: "FAILED", detail: e instanceof Error ? e.message : "Network error" }; }
}

export async function sendSms(to: string, body: string): Promise<GatewayResult> {
  const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN, from = process.env.TWILIO_FROM ?? "", msgSid = process.env.TWILIO_MESSAGING_SERVICE_SID ?? "";
  if (!sid || !token || (!from && !msgSid)) return { status: "NOT_CONFIGURED", detail: `No SMS gateway configured for ${toE164(to)}. Use SMS tap fallback.` };
  return postTwilio(toE164(to), from, body, msgSid);
}

/** Automatically send a WhatsApp alert via Meta WhatsApp Cloud API or Twilio WhatsApp API when configured. */
export async function sendWhatsapp(to: string, body: string): Promise<GatewayResult> {
  const waToken = process.env.WHATSAPP_TOKEN, waPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (waToken && waPhoneId) {
    try {
      const recipient = normalizePhoneDigits(to);
      const res = await fetch(`https://graph.facebook.com/v20.0/${waPhoneId}/messages`, {
        method: "POST",
        headers: { Authorization: `Bearer ${waToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", to: recipient, type: "text", text: { preview_url: true, body } }),
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        return { status: "FAILED", detail: `WhatsApp Cloud error ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ""}` };
      }
      return { status: "SENT", detail: `WhatsApp sent to ${toE164(to)}` };
    } catch (e) { return { status: "FAILED", detail: e instanceof Error ? e.message : "Network error" }; }
  }

  const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN, waFrom = process.env.TWILIO_WHATSAPP_FROM;
  if (sid && token && waFrom) {
    const cleanFrom = waFrom.startsWith("whatsapp:") ? waFrom : `whatsapp:${toE164(waFrom)}`;
    return postTwilio(`whatsapp:${toE164(to)}`, cleanFrom, body);
  }

  return { status: "NOT_CONFIGURED", detail: `No WhatsApp gateway configured for ${toE164(to)}. Use WhatsApp tap fallback.` };
}

async function sendWebhookAlert(payload: Record<string, unknown>): Promise<boolean> {
  const hook = process.env.ALERT_WEBHOOK_URL;
  if (!hook) return false;
  try {
    const res = await fetch(hook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(6000),
    });
    return res.ok;
  } catch { return false; }
}

/**
 * Notify every trusted contact across three channels (web live link, WhatsApp, and SMS) using
 * their respective mobile numbers. Falls back to pickup coordinates if no live GPS ping exists yet.
 */
export async function alertContacts(rideId: string, type: AlertKind): Promise<AlertDispatchSummary | null> {
  const ride = await prisma.ride.findUnique({ where: { id: rideId }, include: { passenger: { include: { contacts: true } }, driver: true } });
  if (!ride || ride.passenger.contacts.length === 0) return null;
  const links = await ensureLinks(rideId);
  const ping = await latestLocation(rideId);
  const loc = ping
    ? { lat: ping.lat, lng: ping.lng, at: ping.at }
    : { lat: ride.pickupLat, lng: ride.pickupLng, at: ride.startedAt ?? ride.createdAt };

  const contactMessages = ride.passenger.contacts.map((c) => {
    const link = links.find((l) => l.contactId === c.id);
    const url = link ? `${appUrl()}/track/${link.token}` : appUrl();
    const text = buildAlertText(type, {
      passenger: ride.passenger.name,
      driverName: ride.driver?.name ?? "Not assigned",
      driverPhone: ride.driver?.phone ?? "-",
      plate: ride.driver?.vehiclePlate ?? "-",
      rideId: ride.id,
      loc,
      link: url,
    });
    return {
      contact: c,
      phone: toE164(c.phone),
      url,
      text,
      whatsappLink: whatsappUrl(c.phone, text),
      smsLink: smsUrl([c.phone], text),
    };
  });

  const webhookOk = await sendWebhookAlert({
    type,
    rideId: ride.id,
    passenger: ride.passenger.name,
    driver: ride.driver ? { name: ride.driver.name, phone: ride.driver.phone, plate: ride.driver.vehiclePlate } : null,
    location: loc,
    contacts: contactMessages.map((m) => ({
      name: m.contact.name,
      phone: m.phone,
      text: m.text,
      trackUrl: m.url,
      whatsappUrl: m.whatsappLink,
      smsUrl: m.smsLink,
    })),
  });

  const contacts: ContactDispatch[] = await Promise.all(contactMessages.map(async (m) => {
    const [wa, sms] = await Promise.all([sendWhatsapp(m.contact.phone, m.text), sendSms(m.contact.phone, m.text)]);
    const waResult: GatewayResult = wa.status === "NOT_CONFIGURED" && webhookOk
      ? { status: "SENT", detail: `Dispatched via webhook for ${m.phone}` }
      : wa;
    const smsResult: GatewayResult = sms.status === "NOT_CONFIGURED" && webhookOk
      ? { status: "SENT", detail: `Dispatched via webhook for ${m.phone}` }
      : sms;

    await prisma.alert.createMany({
      data: [
        { rideId, contactId: m.contact.id, type, channel: "WEB_LINK", status: "LINK_LIVE", detail: m.url },
        { rideId, contactId: m.contact.id, type, channel: "WHATSAPP", status: waResult.status, detail: waResult.detail },
        { rideId, contactId: m.contact.id, type, channel: "SMS_GATEWAY", status: smsResult.status, detail: smsResult.detail },
      ],
    });

    return {
      contactId: m.contact.id,
      name: m.contact.name,
      phone: m.phone,
      trackUrl: m.url,
      text: m.text,
      whatsappUrl: m.whatsappLink,
      smsUrl: m.smsLink,
      waStatus: waResult.status,
      waDetail: waResult.detail,
      smsStatus: smsResult.status,
      smsDetail: smsResult.detail,
    };
  }));

  return {
    location: loc,
    allWaSent: contacts.length > 0 && contacts.every((c) => c.waStatus === "SENT"),
    allSmsSent: contacts.length > 0 && contacts.every((c) => c.smsStatus === "SENT"),
    smsAllUrl: contacts.length > 0 ? smsUrl(contacts.map((c) => c.phone), contacts[0].text) : null,
    contacts,
  };
}
