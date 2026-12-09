import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { HttpError, body, handle, ok, requireUser } from "@/lib/http";

export const POST = handle(async (req: Request, { params }: { params: { id: string } }) => {
  const u = await requireUser();
  const ride = await prisma.ride.findUnique({ where: { id: params.id } });
  if (!ride) throw new HttpError(404, "Ride not found.");
  if (ride.passengerId !== u.id && ride.driverId !== u.id) throw new HttpError(403, "Not your ride.");

  const b = await body<{ action?: string; method?: string; upiRef?: string }>(req);
  const action = b.action || (u.role === "DRIVER" ? "CONFIRM_RECEIVED" : "PAY");

  if (action === "MARK_REFUNDED") {
    if (ride.status !== "CANCELLED" || ride.paymentStatus !== "REFUND_DUE") {
      throw new HttpError(409, "No pending refund on this ride.");
    }
    await prisma.ride.update({ where: { id: ride.id }, data: { paymentStatus: "REFUNDED" } });
    await audit(ride.id, `${u.role}:${u.name}`, "PAYMENT_REFUNDED");
    return ok({ ok: true, paymentStatus: "REFUNDED" });
  }

  if (ride.status === "CANCELLED") throw new HttpError(409, "Cannot record payment for a cancelled ride.");
  if (ride.paymentTiming === "POSTPAID" && ride.status !== "COMPLETED") {
    throw new HttpError(409, "Pay-after-ride payment opens once the trip is completed.");
  }

  const estTotal = Number((ride.estimateJson as { total: number }).total);
  const targetTotal = ride.finalJson ? Number((ride.finalJson as { total: number }).total) : estTotal;
  const alreadyPaid = ride.paidAmount != null ? Number(ride.paidAmount) : 0;
  const balanceDue = Math.max(0, Math.round((targetTotal - alreadyPaid) * 100) / 100);

  if (balanceDue <= 0 && ride.paymentStatus === "PAID") {
    return ok({ ok: true, already: true, paymentStatus: "PAID", paidAmount: alreadyPaid });
  }

  const method = b.method ? b.method.toUpperCase() : ride.paymentMethod;
  if (method !== "UPI" && method !== "CASH") throw new HttpError(400, "Invalid payment method.");
  if (action !== "CONFIRM_RECEIVED" && method === "CASH" && u.role !== "DRIVER") {
    throw new HttpError(403, "Only the driver can confirm cash payment received.");
  }

  const upiRef = (b.upiRef ?? "").trim().slice(0, 64) || ride.upiRef || (method === "UPI" ? "UPI-PAID" : null);
  await prisma.ride.update({
    where: { id: ride.id },
    data: {
      paymentMethod: method,
      paymentStatus: "PAID",
      paidAmount: targetTotal,
      paidAt: new Date(),
      upiRef,
    },
  });
  await audit(ride.id, `${u.role}:${u.name}`, action === "CONFIRM_RECEIVED" ? "PAYMENT_CONFIRMED_BY_DRIVER" : "PAYMENT_PAID_UPI", {
    amount: balanceDue || targetTotal,
    totalPaid: targetTotal,
    method,
    upiRef,
  });
  return ok({ ok: true, paymentStatus: "PAID", paidAmount: targetTotal, paymentMethod: method, upiRef });
});
