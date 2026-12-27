import { safetyReasonText } from "./safetyChecks";

export function appUrl() {
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
  return (process.env.NEXT_PUBLIC_APP_URL || (vercel ? `https://${vercel}` : "http://localhost:3000")).replace(/\/$/, "");
}
export const mapsLink = (lat: number, lng: number) => `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
export const osmLink = (lat: number, lng: number) => `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=16/${lat}/${lng}`;

export type AlertKind = "SOS" | "SOS_CANCELLED" | "DEVIATION" | "DEVIATION_CLEARED" | "SHARE";
export type AlertCtx = {
  passenger: string;
  driverName: string;
  driverPhone: string;
  plate: string;
  rideId: string;
  safetyReason?: string | null;
  loc?: { lat: number; lng: number; at: Date; accuracy?: number | null } | null;
  link: string;
};

const t = (d: Date) => d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });

/** Strip formatting and return country-prefixed digits (defaults 10-digit numbers to India 91). */
export function normalizePhoneDigits(phone: string): string {
  const digits = phone.replace(/\D/g, "").replace(/^0+/, "");
  return digits.length === 10 ? `91${digits}` : digits;
}

/** Return E.164 phone number (+<digits>) for gateway APIs and device messaging links. */
export function toE164(phone: string): string {
  const digits = normalizePhoneDigits(phone);
  return digits ? `+${digits}` : phone.trim();
}

export function buildAlertText(kind: AlertKind, c: AlertCtx): string {
  const acc = c.loc?.accuracy && c.loc.accuracy > 0 ? ` (±${Math.round(c.loc.accuracy)}m)` : "";
  const loc = c.loc
    ? `Location ${c.loc.lat.toFixed(5)},${c.loc.lng.toFixed(5)}${acc} at ${t(c.loc.at)} (${mapsLink(c.loc.lat, c.loc.lng)})`
    : "Location not available yet";
  const ride = `Driver ${c.driverName} ${c.driverPhone}, vehicle ${c.plate}, ride ${c.rideId}.`;
  const reasonDesc = safetyReasonText(c.safetyReason);
  switch (kind) {
    case "SOS":
      return `SMART RIDE SOS: ${c.passenger} pressed SOS and may need help. ${ride} ${loc}. Live tracking and any map app: ${c.link}`;
    case "SOS_CANCELLED":
      return `Smart Ride: ${c.passenger} cancelled the SOS on ride ${c.rideId}. If you already contacted emergency services, please tell them the situation changed.`;
    case "DEVIATION":
      return `Smart Ride notice: Possible risk (${reasonDesc}) for ${c.passenger}, who did not confirm they are safe. This is a possible risk, not a confirmed emergency. Try calling them. ${ride} ${loc}. Live: ${c.link}`;
    case "DEVIATION_CLEARED":
      return `Smart Ride: ${c.passenger} confirmed they are safe on ride ${c.rideId}. The safety check (${reasonDesc}) is cleared.`;
    case "SHARE":
      return `${c.passenger} started a Smart Ride trip and shared live location with you. ${ride} ${loc}. Live tracking & any map app: ${c.link}`;
  }
}

/** Builds an SMS body carrying live device GPS coordinates directly when internet is unavailable. */
export function buildOfflineLocationSmsText(c: {
  passenger: string;
  driverName: string;
  driverPhone: string;
  plate: string;
  rideId: string;
  loc: { lat: number; lng: number; at: Date; accuracy?: number | null };
  link: string;
  urgent?: boolean;
}): string {
  const acc = c.loc.accuracy && c.loc.accuracy > 0 ? `, ±${Math.round(c.loc.accuracy)}m` : "";
  const prefix = c.urgent ? "SMART RIDE SOS (OFFLINE SMS)" : "Smart Ride LIVE LOCATION (No-Internet SMS)";
  return `${prefix} from ${c.passenger}: GPS ${c.loc.lat.toFixed(5)},${c.loc.lng.toFixed(5)} at ${t(c.loc.at)}${acc}. Map: ${mapsLink(c.loc.lat, c.loc.lng)} · Cab ${c.plate} (${c.driverName} ${c.driverPhone}), ride ${c.rideId}. Online link: ${c.link}`;
}

/** Builds a test alert clearly marked TEST so contacts verify delivery before any ride. */
export function buildTestAlertText(c: { passenger: string; contactName: string; link: string }): string {
  return `TEST ONLY — Smart Ride test alert for ${c.contactName} from ${c.passenger}. Please save this Smart Ride number so real SOS and trip alerts arrive reliably. No emergency right now. ${c.link}`;
}

export function smsUrl(phones: string[], text: string): string {
  const list = phones.map((p) => toE164(p)).join(",");
  return `sms:${list}?body=${encodeURIComponent(text)}`;
}

export function whatsappUrl(phone: string, text: string): string {
  const digits = normalizePhoneDigits(phone);
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}
