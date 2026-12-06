export type VehicleType = "AUTO" | "MINI" | "SEDAN";
export const VEHICLES: Record<VehicleType, { label: string; base: number; perKm: number; waitPerMin: number }> = {
  AUTO: { label: "Auto", base: 30, perKm: 12, waitPerMin: 1.5 },
  MINI: { label: "Mini", base: 50, perKm: 14, waitPerMin: 2 },
  SEDAN: { label: "Sedan", base: 70, perKm: 18, waitPerMin: 2.5 },
};
export const FREE_WAIT_MIN = 3;
export const BOOKING_FEE = 10;
export const NIGHT_SURCHARGE = 0.25; // on base + distance, 22:00-05:00 IST
export const GST = 0.05;

export type FareLine = { key: string; label: string; detail: string; amount: number };
export type Fare = { vehicle: VehicleType; lines: FareLine[]; total: number; currency: "INR"; kind: "ESTIMATE" | "FINAL"; distanceKm: number; waitingMin: number };

const r2 = (n: number) => Math.round(n * 100) / 100;

export function isNight(d: Date): boolean {
  const h = parseInt(d.toLocaleString("en-US", { timeZone: "Asia/Kolkata", hour: "numeric", hour12: false }), 10) % 24;
  return h >= 22 || h < 5;
}

/** Demo toll model: Rs 65 per full 30 km. Replace with a real toll-plaza dataset in production. */
export function estimateTolls(distanceKm: number): number { return Math.floor(distanceKm / 30) * 65; }

export function computeFare(o: { vehicle: VehicleType; distanceKm: number; waitingSeconds?: number; tollsInr?: number; at?: Date; kind: "ESTIMATE" | "FINAL" }): Fare {
  const v = VEHICLES[o.vehicle];
  const km = r2(o.distanceKm);
  const waitMin = (o.waitingSeconds ?? 0) / 60;
  const chargeableWait = Math.max(0, waitMin - FREE_WAIT_MIN);
  const lines: FareLine[] = [];
  const base = v.base, dist = r2(km * v.perKm), wait = r2(chargeableWait * v.waitPerMin);
  lines.push({ key: "base", label: "Base fare", detail: `${v.label} flat charge`, amount: base });
  lines.push({ key: "distance", label: "Distance charge", detail: `${km} km x Rs ${v.perKm}/km`, amount: dist });
  lines.push({ key: "waiting", label: "Waiting charge", detail: `${chargeableWait.toFixed(1)} chargeable min (first ${FREE_WAIT_MIN} min free) x Rs ${v.waitPerMin}/min`, amount: wait });
  let taxable = base + dist + wait;
  if (isNight(o.at ?? new Date())) {
    const n = r2((base + dist) * NIGHT_SURCHARGE);
    lines.push({ key: "night", label: "Night surcharge", detail: "25% on base + distance, 10 pm to 5 am", amount: n });
    taxable += n;
  }
  lines.push({ key: "booking", label: "Booking fee", detail: "Platform fee", amount: BOOKING_FEE });
  taxable += BOOKING_FEE;
  const gst = r2(taxable * GST);
  lines.push({ key: "gst", label: "GST", detail: "5% on fare and fees (tolls excluded)", amount: gst });
  const tolls = r2(o.tollsInr ?? 0);
  lines.push({ key: "tolls", label: "Tolls", detail: o.kind === "ESTIMATE" ? "Estimated, billed at actuals" : "Tolls on route", amount: tolls });
  const total = r2(taxable + gst + tolls);
  return { vehicle: o.vehicle, lines, total, currency: "INR", kind: o.kind, distanceKm: km, waitingMin: r2(waitMin) };
}

export function explainDifference(est: Fare, fin: Fare): string[] {
  const out: string[] = [];
  const d = (k: string) => (fin.lines.find((l) => l.key === k)?.amount ?? 0) - (est.lines.find((l) => l.key === k)?.amount ?? 0);
  if (Math.abs(d("distance")) >= 0.5) out.push(`Distance charge ${d("distance") > 0 ? "rose" : "fell"} by Rs ${Math.abs(d("distance")).toFixed(2)} (driven ${fin.distanceKm} km vs estimated ${est.distanceKm} km).`);
  if (d("waiting") > 0) out.push(`Waiting charge of Rs ${d("waiting").toFixed(2)} was added after the free ${FREE_WAIT_MIN} minutes.`);
  if (Math.abs(d("tolls")) > 0) out.push(`Tolls changed by Rs ${d("tolls").toFixed(2)}.`);
  if (Math.abs(d("night")) > 0) out.push("Night surcharge differs because the ride ran across the 10 pm / 5 am boundary.");
  if (out.length === 0) out.push("Final fare matches the estimate.");
  return out;
}
