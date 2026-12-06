export function appUrl() {
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
  return (process.env.NEXT_PUBLIC_APP_URL || (vercel ? `https://${vercel}` : "http://localhost:3000")).replace(/\/$/, "");
}
export const mapsLink = (lat: number, lng: number) => `https://maps.google.com/?q=${lat},${lng}`;

export type AlertKind = "SOS" | "SOS_CANCELLED" | "DEVIATION" | "DEVIATION_CLEARED" | "SHARE";
export type AlertCtx = {
  passenger: string; driverName: string; driverPhone: string; plate: string; rideId: string;
  loc?: { lat: number; lng: number; at: Date } | null; link: string;
};

const t = (d: Date) => d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });

export function buildAlertText(kind: AlertKind, c: AlertCtx): string {
  const loc = c.loc ? `Last location ${c.loc.lat.toFixed(5)},${c.loc.lng.toFixed(5)} at ${t(c.loc.at)} ${mapsLink(c.loc.lat, c.loc.lng)}` : "Location not available yet";
  const ride = `Driver ${c.driverName} ${c.driverPhone}, vehicle ${c.plate}, ride ${c.rideId}.`;
  switch (kind) {
    case "SOS": return `SMART RIDE SOS: ${c.passenger} pressed SOS and may need help. ${ride} ${loc}. Live tracking and emergency options: ${c.link}`;
    case "SOS_CANCELLED": return `Smart Ride: ${c.passenger} cancelled the SOS on ride ${c.rideId}. If you already contacted emergency services, please tell them the situation changed.`;
    case "DEVIATION": return `Smart Ride notice: ${c.passenger}'s cab went off the planned route and ${c.passenger} has not confirmed they are safe. This is a possible risk, not a confirmed emergency. Try calling them. ${ride} ${loc}. Live: ${c.link}`;
    case "DEVIATION_CLEARED": return `Smart Ride: ${c.passenger} confirmed they are safe on ride ${c.rideId}. The route deviation alert is cleared.`;
    case "SHARE": return `${c.passenger} is on a Smart Ride trip and shared live tracking with you. ${ride} Track: ${c.link}`;
  }
}

/** Compact text for the passenger's own phone to send by SMS when mobile data is down. */
export function buildOfflineSms(o: { passenger: string; driverName: string; driverPhone: string; plate: string; rideId: string; lat?: number; lng?: number; at?: Date }): string {
  const loc = o.lat != null && o.lng != null ? `GPS ${o.lat.toFixed(5)},${o.lng.toFixed(5)} ${o.at ? t(o.at) : ""} ${mapsLink(o.lat, o.lng)}` : "GPS unavailable";
  return `SOS! ${o.passenger} needs help. Cab ${o.plate}, driver ${o.driverName} ${o.driverPhone}. Ride ${o.rideId}. ${loc}`;
}
