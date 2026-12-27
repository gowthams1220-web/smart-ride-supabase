import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { getUser } from "./auth";

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function ok(data: unknown, status = 200) { return NextResponse.json(data, { status }); }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function handle<A extends any[]>(fn: (...a: A) => Promise<Response>) {
  return async (...a: A): Promise<Response> => {
    try { return await fn(...a); }
    catch (e: unknown) {
      if (e instanceof HttpError) return NextResponse.json({ error: e.message }, { status: e.status });
      console.error(e);
      const status = isTransientConnectionError(e) ? 503 : 500;
      return NextResponse.json({ error: explain(e) }, { status });
    }
  };
}

export async function requireUser(role?: "PASSENGER" | "DRIVER" | "ADMIN") {
  const user = await getUser();
  if (!user) throw new HttpError(401, "Please log in.");
  if (role && user.role !== role) {
    throw new HttpError(403, role === "ADMIN" ? "Admin access only." : `This action is only for ${role.toLowerCase()}s.`);
  }
  return user;
}

export async function body<T = Record<string, unknown>>(req: Request): Promise<T> {
  try { return (await req.json()) as T; } catch { throw new HttpError(400, "Invalid JSON body."); }
}

export function num(v: unknown, name: string): number {
  const n = typeof v === "string" ? parseFloat(v) : (v as number);
  if (typeof n !== "number" || !isFinite(n)) throw new HttpError(400, `${name} must be a number.`);
  return n;
}

function isTransientConnectionError(e: unknown): boolean {
  if (e instanceof Prisma.PrismaClientInitializationError) return true;
  if (e instanceof Prisma.PrismaClientKnownRequestError && ["P1001", "P1002", "P1008", "P1017", "P2024"].includes(e.code)) return true;
  return false;
}

/** Turn common setup or transient connection problems into actionable messages instead of a bare "server error". */
function explain(e: unknown): string {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2024")
    return "Temporary database connection timeout. Retrying automatically.";
  if (isTransientConnectionError(e))
    return "Cannot connect to the database. Check DATABASE_URL in your environment or wake a paused Supabase project, then try again.";
  if (e instanceof Prisma.PrismaClientKnownRequestError && ["P2021", "P2022"].includes(e.code))
    return "The database tables are out of date. Run supabase/schema.sql or npm run setup.";
  if (e instanceof Prisma.PrismaClientValidationError)
    return "The database client is out of date. Stop the server and run: npx prisma generate.";
  return "Something went wrong on the server. Open /api/health to check the setup.";
}
