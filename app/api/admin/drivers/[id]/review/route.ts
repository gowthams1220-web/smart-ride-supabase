import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { HttpError, body, handle, ok, requireUser } from "@/lib/http";

export const dynamic = "force-dynamic";

const DECISION_TO_STATUS = {
  APPROVE: "APPROVED",
  REJECT: "REJECTED",
  SUSPEND: "SUSPENDED",
} as const;

export const POST = handle(async (req: Request, { params }: { params: { id: string } }) => {
  const admin = await requireUser("ADMIN");
  const b = await body<{ decision?: string; note?: string }>(req);
  const decision = (b.decision ?? "").trim().toUpperCase();
  if (decision !== "APPROVE" && decision !== "REJECT" && decision !== "SUSPEND") {
    throw new HttpError(400, "Decision must be APPROVE, REJECT, or SUSPEND.");
  }

  const note = (b.note ?? "").trim();
  if (decision === "REJECT" && note.length < 3) {
    throw new HttpError(400, "Enter a short note explaining why the driver was rejected.");
  }

  const target = await prisma.user.findUnique({
    where: { id: params.id },
    select: { id: true, role: true, name: true, driverStatus: true, vehiclePlate: true },
  });
  if (!target || target.role !== "DRIVER") {
    throw new HttpError(404, "Driver account not found.");
  }

  const nextStatus = DECISION_TO_STATUS[decision];
  const activeRideCount = await prisma.ride.count({
    where: { driverId: target.id, status: { in: ["ACCEPTED", "ARRIVED", "STARTED"] } },
  });

  await prisma.user.update({
    where: { id: target.id },
    data: {
      driverStatus: nextStatus,
      reviewedBy: admin.id,
      reviewedAt: new Date(),
      reviewNote: note || null,
    },
  });

  await audit(
    null,
    `ADMIN:${admin.name}`,
    `DRIVER_${nextStatus}`,
    {
      driverName: target.name,
      vehiclePlate: target.vehiclePlate,
      previousStatus: target.driverStatus ?? "PENDING",
      nextStatus,
      note: note || null,
      hadActiveRide: activeRideCount > 0,
    },
    target.id,
  );

  const warning =
    nextStatus === "SUSPENDED" && activeRideCount > 0
      ? "Warning: this driver currently has a ride in progress. That ride will continue, and new ride accepts are blocked immediately."
      : null;

  return ok({ ok: true, driverStatus: nextStatus, warning });
});
