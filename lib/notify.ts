import { randomBytes } from "crypto";
import { prisma } from "./db";
import { AlertKind, appUrl, buildAlertText } from "./message";

export async function latestLocation(rideId: string) {
  const p = await prisma.locationPing.findFirst({ where: { rideId }, orderBy: { at: "desc" } });
  return p ? { lat: p.lat, lng: p.lng, accuracy: p.accuracy, at: p.at, source: p.source } : null;
}

export async function ensureLinks(rideId: string, hours = 12) {
  const ride = await prisma.ride.findUnique({ where: { id: rideId }, include: { passenger: { include: { contacts: true } }, links: true } });
  if (!ride) return [];
  const expiresAt = new Date(Date.now() + hours * 3600_000);
  for (const c of ride.passenger.contacts) {
    const existing = ride.links.find((l) => l.contactId === c.id);
    if (existing) { if (existing.expiresAt < expiresAt) await prisma.shareLink.update({ where: { id: existing.id }, data: { expiresAt } }); }
    else await prisma.shareLink.create({ data: { token: randomBytes(24).toString("base64url"), rideId, contactId: c.id, expiresAt } });
  }
  return prisma.shareLink.findMany({ where: { rideId } });
}

export async function sendSms(to: string, body: string): Promise<{ status: "SENT" | "FAILED" | "NOT_CONFIGURED"; detail: string }> {
  const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN, from = process.env.TWILIO_FROM;
  if (!sid || !token || !from) return { status: "NOT_CONFIGURED", detail: "No SMS gateway configured. The live link is still active." };
  try {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: "POST",
      headers: { Authorization: "Basic " + Buffer.from(`${sid}:${token}`).toString("base64"), "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ To: to, From: from, Body: body }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { status: "FAILED", detail: `Gateway error ${res.status}` };
    return { status: "SENT", detail: "Accepted by SMS gateway" };
  } catch (e) { return { status: "FAILED", detail: e instanceof Error ? e.message : "Network error" }; }
}

/** Notify every trusted contact on two channels: live web link and gateway SMS. Each channel gets its own status row. */
export async function alertContacts(rideId: string, type: AlertKind) {
  const ride = await prisma.ride.findUnique({ where: { id: rideId }, include: { passenger: { include: { contacts: true } }, driver: true } });
  if (!ride) return;
  const links = await ensureLinks(rideId);
  const loc = await latestLocation(rideId);
  await Promise.all(ride.passenger.contacts.map(async (c) => {
    const link = links.find((l) => l.contactId === c.id);
    const url = link ? `${appUrl()}/track/${link.token}` : appUrl();
    const text = buildAlertText(type, {
      passenger: ride.passenger.name, driverName: ride.driver?.name ?? "Not assigned", driverPhone: ride.driver?.phone ?? "-",
      plate: ride.driver?.vehiclePlate ?? "-", rideId: ride.id, loc: loc ? { lat: loc.lat, lng: loc.lng, at: loc.at } : null, link: url,
    });
    await prisma.alert.create({ data: { rideId, contactId: c.id, type, channel: "WEB_LINK", status: "LINK_LIVE", detail: url } });
    const sms = await sendSms(c.phone, text);
    await prisma.alert.create({ data: { rideId, contactId: c.id, type, channel: "SMS_GATEWAY", status: sms.status, detail: sms.detail } });
  }));
}
