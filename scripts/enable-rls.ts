// Supabase exposes the "public" schema through its REST API. Row level security with no policies
// blocks that API completely, while this app (connected as the database owner) keeps working.
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();
const tables = ["User", "TrustedContact", "Ride", "ShareLink", "LocationPing", "Alert", "Escalation", "AuditLog"];
async function main() {
  for (const t of tables) await prisma.$executeRawUnsafe(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY`);
  console.log("Row level security enabled on", tables.length, "tables.");
}
main().catch((e) => console.log("Skipped RLS step:", e.message.split("\n").pop())).finally(() => prisma.$disconnect());
