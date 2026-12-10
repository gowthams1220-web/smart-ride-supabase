import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { prisma } from "./db";

const COOKIE = "sr_session";
const key = () => {
  const secret = process.env.AUTH_SECRET;
  if (!secret && process.env.NODE_ENV === "production") throw new Error("AUTH_SECRET is not set. Add it in Vercel > Settings > Environment Variables.");
  return new TextEncoder().encode(secret || "dev-secret-change-me");
};

export async function createSession(userId: string) {
  const token = await new SignJWT({ uid: userId }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("7d").sign(key());
  cookies().set(COOKIE, token, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 7,
  });
}

export function destroySession() { cookies().delete(COOKIE); }

export async function getUser(includeContacts = false) {
  const token = cookies().get(COOKIE)?.value;
  if (!token) return null;
  let uid: string;
  try {
    const { payload } = await jwtVerify(token, key());
    if (typeof payload.uid !== "string" || !payload.uid) return null;
    uid = payload.uid;
  } catch { return null; }
  return await prisma.user.findUnique({
    where: { id: uid },
    ...(includeContacts ? { include: { contacts: { orderBy: { name: "asc" as const } } } } : {}),
  });
}
