import { existsSync, readFileSync, copyFileSync } from "node:fs";

if (!existsSync(".env")) {
  if (existsSync(".env.example")) copyFileSync(".env.example", ".env");
  console.log("\n  Created a .env file for you. Open it, paste your database connection string into DATABASE_URL,");
  console.log("  then run this command again.\n");
  process.exit(1);
}
const env = Object.fromEntries(readFileSync(".env", "utf8").split(/\r?\n/).filter((l) => l.includes("=") && !l.trim().startsWith("#")).map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, "")]; }));
const url = env.DATABASE_URL || "";
if (!url || url.includes("USER:PASSWORD@HOST") || url.includes("[YOUR-PASSWORD]")) {
  console.log("\n  DATABASE_URL in .env is still a placeholder.");
  console.log("  Paste your real connection string (see DEPLOY.md), replacing [YOUR-PASSWORD] with your database password.\n");
  process.exit(1);
}
if (!url.startsWith("postgres")) { console.log("\n  DATABASE_URL must start with postgresql://\n"); process.exit(1); }
if (url.includes(":6543") && process.argv.includes("--setup")) {
  console.log("\n  Note: port 6543 is the pooled connection meant for Vercel. For local setup use the Session pooler (port 5432).\n");
}
