import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../lib/password";
const prisma = new PrismaClient();
const PW = process.env.SEED_PASSWORD || "smartride123";

async function main() {
  const drivers = [
    { phone: "+919000000001", name: "Ravi Kumar", vehicleModel: "Maruti Swift Dzire", vehicleColor: "White", vehiclePlate: "TN63 AB 1234" },
    { phone: "+919000000002", name: "Meena Devi", vehicleModel: "Toyota Etios", vehicleColor: "Silver", vehiclePlate: "TN63 CD 5678" },
  ];
  for (const d of drivers) await prisma.user.upsert({ where: { phone: d.phone }, update: { passwordHash: hashPassword(PW) }, create: { ...d, role: "DRIVER", passwordHash: hashPassword(PW) } });

  const p = await prisma.user.upsert({ where: { phone: "+919000000010" }, update: { passwordHash: hashPassword(PW) }, create: { phone: "+919000000010", name: "Demo Passenger", role: "PASSENGER", passwordHash: hashPassword(PW) } });
  for (const c of [{ name: "Mother", phone: "+919000000020" }, { name: "Best Friend", phone: "+919000000021" }]) {
    const exists = await prisma.trustedContact.findFirst({ where: { userId: p.id, phone: c.phone } });
    if (!exists) await prisma.trustedContact.create({ data: { userId: p.id, ...c } });
  }
  console.log("Seeded. Demo password is set (default smartride123):\n  Passenger +919000000010\n  Driver    +919000000001\n  Driver    +919000000002");
}
main()
  .catch((e) => { console.error("Seed failed:", e.message); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
