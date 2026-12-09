/** Shared UPI deep-link and payment status helpers (server + client safe). */

export const PLATFORM_UPI_ID = process.env.NEXT_PUBLIC_PLATFORM_UPI_ID || "smartride@upi";

export function isValidUpiId(v: string): boolean {
  return /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32}$/.test(v.trim());
}

export function buildUpiLink(o: { pa: string; pn?: string; am: number; tn?: string; tr?: string }): string {
  const params = new URLSearchParams({
    pa: o.pa.trim(),
    pn: (o.pn || "Smart Ride").trim(),
    am: Math.max(0.01, Math.round(o.am * 100) / 100).toFixed(2),
    cu: "INR",
  });
  if (o.tn) params.set("tn", o.tn);
  if (o.tr) params.set("tr", o.tr);
  return `upi://pay?${params.toString()}`;
}

export type RidePaymentLike = {
  status: string;
  paymentMethod?: string | null;
  paymentTiming?: string | null;
  paymentStatus?: string | null;
  paidAmount?: number | string | null;
  estimateJson?: { total: number } | null;
  finalJson?: { total: number } | null;
};

const r2 = (n: number) => Math.round(n * 100) / 100;

export function paymentSummary(ride: RidePaymentLike) {
  const method = (ride.paymentMethod || "UPI").toUpperCase();
  const timing = (ride.paymentTiming || "POSTPAID").toUpperCase();
  const status = (ride.paymentStatus || "PENDING").toUpperCase();
  const estimateTotal = Number(ride.estimateJson?.total ?? 0);
  const finalTotal = ride.finalJson ? Number(ride.finalJson.total) : null;
  const targetTotal = finalTotal ?? estimateTotal;
  const paid = ride.paidAmount != null ? Number(ride.paidAmount) : 0;

  const balanceDue = ride.status === "CANCELLED" ? 0 : Math.max(0, r2(targetTotal - paid));
  const refundDue =
    ride.status === "CANCELLED"
      ? status === "REFUNDED"
        ? 0
        : paid
      : finalTotal != null
        ? Math.max(0, r2(paid - finalTotal))
        : 0;

  let label = `${method} · Pay after ride`;
  if (ride.status === "CANCELLED" && paid > 0) {
    label = status === "REFUNDED" ? `Refunded (Rs ${paid.toFixed(2)})` : `Refund due (Rs ${paid.toFixed(2)})`;
  } else if (timing === "PREPAID" && paid > 0) {
    label = balanceDue > 0 ? "Prepaid · Balance due" : "Previously paid (UPI)";
  } else if (status === "PAID" || (paid >= targetTotal && targetTotal > 0)) {
    label = `Paid (${method})`;
  } else if (method === "CASH") {
    label = "Cash · Pay after ride";
  }

  return { method, timing, status, estimateTotal, finalTotal, targetTotal, paid, balanceDue, refundDue, label };
}
