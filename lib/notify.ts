import { randomBytes } from "crypto";
import { prisma } from "./db";
import {
  ContactReachState,
  GatewayResult,
  PublicChannelInfo,
  fetchTwilioMessageStatus,
  publicChannelInfo,
  reachState,
  sendSmsGateway,
  sendWebhookGateway,
  sendWhatsappGateway,
} from "./channels";
import { AlertKind, appUrl, buildAlertText, buildTestAlertText, smsUrl, toE164, whatsappUrl } from "./message";

export type { GatewayResult, ContactReachState, PublicChannelInfo };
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
  waAttempts: number;
  smsStatus: GatewayResult["status"];
  smsDetail: string;
  smsAttempts: number;
  reach: ContactReachState;
};

export type AlertDispatchSummary = {
  location: { lat: number; lng: number; at: Date } | null;
  allWaSent: boolean;
  allSmsSent: boolean;
  channels: PublicChannelInfo;
  smsAllUrl: string | null;
  contacts: ContactDispatch[];
};

export async function latestLocation(rideId: string) {
  const p = await prisma.locationPing.findFirst({ where: { rideId }, orderBy: { at: "desc" } });
  return p ? { lat: p.lat, lng: p.lng, accuracy: p.accuracy, speed: p.speed, at: p.at, source: p.source } : null;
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

export async function sendSms(to: string, body: string): Promise<GatewayResult> {
  return sendSmsGateway(to, body);
}

export async function sendWhatsapp(to: string, body: string): Promise<GatewayResult> {
  return sendWhatsappGateway(to, body);
}

/**
 * Notify every trusted contact across web live link, server WhatsApp, and server SMS with automatic retries.
 * Falls back to pickup coordinates if no live GPS ping exists yet.
 */
export async function alertContacts(
  rideId: string,
  type: AlertKind,
  reasonOverride?: string | null,
): Promise<AlertDispatchSummary | null> {
  const ride = await prisma.ride.findUnique({ where: { id: rideId }, include: { passenger: { include: { contacts: true } }, driver: true } });
  if (!ride || ride.passenger.contacts.length === 0) return null;
  const links = await ensureLinks(rideId);
  const ping = await latestLocation(rideId);
  const channels = publicChannelInfo();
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
      safetyReason: reasonOverride ?? ride.safetyReason,
      loc,
      link: url,
    });
    return {
      contact: c,
      link,
      phone: toE164(c.phone),
      url,
      text,
      whatsappLink: whatsappUrl(c.phone, text),
      smsLink: smsUrl([c.phone], text),
    };
  });

  const webhookOk = await sendWebhookGateway({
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
      ? { status: "SENT", detail: `Dispatched via webhook for ${m.phone}`, attempts: 1 }
      : wa;
    const smsResult: GatewayResult = sms.status === "NOT_CONFIGURED" && webhookOk
      ? { status: "SENT", detail: `Dispatched via webhook for ${m.phone}`, attempts: 1 }
      : sms;

    await prisma.alert.createMany({
      data: [
        { rideId, contactId: m.contact.id, type, channel: "WEB_LINK", status: "LINK_LIVE", detail: m.url, attempts: 1 },
        {
          rideId,
          contactId: m.contact.id,
          type,
          channel: "WHATSAPP",
          status: waResult.status,
          detail: waResult.detail,
          providerSid: waResult.providerSid ?? null,
          attempts: waResult.attempts || 1,
        },
        {
          rideId,
          contactId: m.contact.id,
          type,
          channel: "SMS_GATEWAY",
          status: smsResult.status,
          detail: smsResult.detail,
          providerSid: smsResult.providerSid ?? null,
          attempts: smsResult.attempts || 1,
        },
      ],
    });

    const reach = reachState({
      smsStatus: smsResult.status,
      waStatus: waResult.status,
      lastViewedAt: m.link?.lastViewedAt ?? null,
      anyConfigured: channels.anyConfigured,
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
      waAttempts: waResult.attempts,
      smsStatus: smsResult.status,
      smsDetail: smsResult.detail,
      smsAttempts: smsResult.attempts,
      reach,
    };
  }));

  return {
    location: loc,
    allWaSent: contacts.length > 0 && contacts.every((c) => c.waStatus === "SENT" || c.waStatus === "DELIVERED"),
    allSmsSent: contacts.length > 0 && contacts.every((c) => c.smsStatus === "SENT" || c.smsStatus === "DELIVERED"),
    channels,
    smsAllUrl: contacts.length > 0 ? smsUrl(contacts.map((c) => c.phone), contacts[0].text) : null,
    contacts,
  };
}

/** Sends a TEST-marked alert via SMS and WhatsApp for a single trusted contact before riding. */
export async function sendTestAlertToContact(
  passengerName: string,
  contact: { id: string; name: string; phone: string },
) {
  const channels = publicChannelInfo();
  const baseUrl = appUrl();
  const text = buildTestAlertText({ passenger: passengerName, contactName: contact.name, link: baseUrl });
  const phone = toE164(contact.phone);
  const waHref = whatsappUrl(contact.phone, text);
  const smsHref = smsUrl([contact.phone], text);

  const [waRaw, smsRaw] = await Promise.all([sendWhatsapp(contact.phone, text), sendSms(contact.phone, text)]);
  let wa = waRaw;
  let sms = smsRaw;

  if ((wa.status === "NOT_CONFIGURED" || sms.status === "NOT_CONFIGURED") && (process.env.ALERT_WEBHOOK_URL ?? "").trim()) {
    const webhookOk = await sendWebhookGateway({
      type: "TEST",
      passenger: passengerName,
      contacts: [{ name: contact.name, phone, text, whatsappUrl: waHref, smsUrl: smsHref }],
    });
    if (webhookOk) {
      if (wa.status === "NOT_CONFIGURED") wa = { status: "SENT", detail: `Dispatched via webhook for ${phone}`, attempts: 1 };
      if (sms.status === "NOT_CONFIGURED") sms = { status: "SENT", detail: `Dispatched via webhook for ${phone}`, attempts: 1 };
    }
  }

  return {
    contactId: contact.id,
    name: contact.name,
    phone,
    text,
    channels,
    reach: reachState({ smsStatus: sms.status, waStatus: wa.status, anyConfigured: channels.anyConfigured }),
    sms: { status: sms.status, detail: sms.detail, attempts: sms.attempts, url: smsHref },
    whatsapp: { status: wa.status, detail: wa.detail, attempts: wa.attempts, url: waHref },
  };
}

/**
 * Refreshes up to 8 recent SENT Twilio alerts that have a providerSid so SENT advances to DELIVERED or FAILED.
 */
export async function syncRecentTwilioStatuses<
  T extends { id: string; status: string; providerSid?: string | null; createdAt: Date },
>(alerts: T[]): Promise<T[]> {
  const channels = publicChannelInfo();
  if (!channels.anyConfigured) return alerts;
  const maxAgeMs = 30 * 60_000;
  const now = Date.now();
  const candidates = alerts
    .filter((a) => a.status === "SENT" && a.providerSid && now - new Date(a.createdAt).getTime() <= maxAgeMs)
    .slice(0, 8);
  if (candidates.length === 0) return alerts;

  const updates = await Promise.all(
    candidates.map(async (a) => {
      const next = await fetchTwilioMessageStatus(a.providerSid!);
      return next && next !== a.status ? { id: a.id, status: next } : null;
    }),
  );

  const byId = new Map<string, string>();
  for (const u of updates) {
    if (u) byId.set(u.id, u.status);
  }
  if (byId.size === 0) return alerts;

  await Promise.all(
    Array.from(byId.entries()).map(([id, status]) =>
      prisma.alert.update({ where: { id }, data: { status } }).catch(() => null),
    ),
  );

  return alerts.map((a) => {
    const nextStatus = byId.get(a.id);
    return nextStatus ? { ...a, status: nextStatus } : a;
  });
}
