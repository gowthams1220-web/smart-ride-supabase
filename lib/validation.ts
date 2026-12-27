export const VEHICLE_TYPES = ["AUTO", "MINI", "SEDAN", "SUV"] as const;
export type VehicleTypeChoice = (typeof VEHICLE_TYPES)[number];

export const MAX_PHOTO_BYTES = 200 * 1024;
export const MIN_CHECKIN_MINUTES = 10;
export const MAX_CHECKIN_MINUTES = 180;

/** Normalises vehicle registration to compact uppercase alphanumeric (no spaces or hyphens). */
export function normalizeVehiclePlate(raw: string): string {
  return raw.trim().toUpperCase().replace(/[\s-]+/g, "");
}

/** Loose Indian licence-plate format check (standard state plates and BH series). */
export function isValidIndianPlate(raw: string): boolean {
  const compact = normalizeVehiclePlate(raw);
  if (compact.length < 6 || compact.length > 13) return false;
  return /^([A-Z]{2}\d{1,2}[A-Z]{0,3}\d{1,4}|\d{2}BH\d{4}[A-Z]{1,2})$/.test(compact);
}

/** Validates decoded byte length of a base64 JPEG data URL (enforces <= 200 KB). */
export function validateDriverPhotoDataUrl(
  input: unknown,
): { ok: true; dataUrl: string; bytes: number } | { ok: false; error: string } {
  if (typeof input !== "string" || !input.trim()) {
    return { ok: false, error: "Drivers must upload a profile photo." };
  }
  const trimmed = input.trim();
  const prefix = "data:image/jpeg;base64,";
  if (!trimmed.startsWith(prefix)) {
    return { ok: false, error: "Driver photo must be a JPEG image." };
  }
  const b64 = trimmed.slice(prefix.length);
  if (b64.length < 24 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 !== 0) {
    return { ok: false, error: "Driver photo data is invalid or corrupt." };
  }
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  const bytes = Math.floor((b64.length * 3) / 4) - padding;
  if (bytes <= 0) return { ok: false, error: "Driver photo is empty." };
  if (bytes > MAX_PHOTO_BYTES) {
    return { ok: false, error: "Driver photo must be at most 200 KB after JPEG compression." };
  }
  return { ok: true, dataUrl: trimmed, bytes };
}

/** Validates and clamps check-in duration (10 minutes to 3 hours). Returns null if clearing. */
export function parseCheckInMinutes(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = typeof raw === "string" ? Number(raw) : typeof raw === "number" ? raw : NaN;
  if (!Number.isFinite(n)) throw new Error("Check-in timer must be a number of minutes.");
  const mins = Math.round(n);
  if (mins < MIN_CHECKIN_MINUTES || mins > MAX_CHECKIN_MINUTES) {
    throw new Error(`Check-in timer must be between ${MIN_CHECKIN_MINUTES} minutes and 3 hours (${MAX_CHECKIN_MINUTES} minutes).`);
  }
  return mins;
}

/** Validates Indian / general driving licence number loosely. */
export function normalizeLicenceNumber(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, " ");
}

export function isValidLicenceNumber(raw: string): boolean {
  const clean = normalizeLicenceNumber(raw).replace(/[\s-]+/g, "");
  return clean.length >= 6 && clean.length <= 20 && /^[A-Z0-9]+$/.test(clean);
}
