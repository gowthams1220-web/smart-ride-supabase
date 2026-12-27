import { existsSync, readFileSync } from "node:fs";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { PrismaClient } from "@prisma/client";
import { toE164 } from "../lib/message";
import { hashPassword } from "../lib/password";

function loadDotEnv() {
  if (!existsSync(".env")) return;
  const lines = readFileSync(".env", "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!process.env[k]) process.env[k] = v;
  }
}

async function promptMissing(existingPhone: string, existingPassword: string) {
  if (existingPhone && existingPassword) {
    return { phoneRaw: existingPhone, password: existingPassword };
  }
  const rl = readline.createInterface({ input, output });
  try {
    const phoneRaw = existingPhone || (await rl.question("Admin phone (e.g. +919876543210): "));
    const password = existingPassword || (await rl.question("Admin password (min 6 characters): "));
    return { phoneRaw, password };
  } finally {
    rl.close();
  }
}

async function main() {
  loadDotEnv();
  const prisma = new PrismaClient();
  try {
    const { phoneRaw, password } = await promptMissing(
      (process.env.ADMIN_PHONE ?? "").trim(),
      process.env.ADMIN_PASSWORD ?? "",
    );
    const cleaned = phoneRaw.replace(/[\s-]/g, "");
    if (!/^\+?\d{10,13}$/.test(cleaned)) {
      throw new Error("ADMIN_PHONE must be a valid 10 to 13 digit mobile number (e.g. +919876543210).");
    }
    if (password.length < 6) {
      throw new Error("ADMIN_PASSWORD must be at least 6 characters.");
    }

    const phone = toE164(cleaned);
    const digits = phone.replace(/\D/g, "");
    const email = (process.env.ADMIN_EMAIL ?? `${digits}@admin.smartride.local`).trim().toLowerCase();
    const name = (process.env.ADMIN_NAME ?? "Smart Ride Admin").trim() || "Smart Ride Admin";
    const passwordHash = hashPassword(password);

    const existing = await prisma.user.findFirst({
      where: { OR: [{ phone }, { email }] },
      select: { id: true, email: true },
    });

    if (existing) {
      await prisma.user.update({
        where: { id: existing.id },
        data: { phone, name, role: "ADMIN", passwordHash, driverStatus: null },
      });
      console.log(`Updated existing admin user (${existing.email} / ${phone}).`);
    } else {
      await prisma.user.create({
        data: { email, phone, name, role: "ADMIN", passwordHash, driverStatus: null },
      });
      console.log(`Created admin user (${email} / ${phone}).`);
    }
    console.log("You can now log in at / with this phone number (or email) to open /admin.");
    if (!process.env.ADMIN_EMAIL && email.endsWith("@admin.smartride.local")) {
      console.log(
        "Tip: set ADMIN_EMAIL to a real Gmail/email address so admin login approval codes can be delivered by email (or set Twilio SMS for ADMIN_PHONE).",
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("Failed to create admin:", err instanceof Error ? err.message : err);
  process.exit(1);
});
