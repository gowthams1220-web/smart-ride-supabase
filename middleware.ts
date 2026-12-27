import { jwtVerify } from "jose";
import { NextRequest, NextResponse } from "next/server";
import { buildCspHeader, consumeRateLimit, isAutomatedScraperUa, isSameOriginRequest } from "./lib/security";

const SESSION_COOKIE = "sr_session";

const PROTECTED_PAGE_PREFIXES = ["/passenger", "/driver", "/ride", "/admin"];
const PUBLIC_API_PREFIXES = ["/api/auth/", "/api/health", "/api/track/", "/api/cron/"];
const NO_CACHE_PREFIXES = ["/api/", "/passenger", "/driver", "/ride", "/admin", "/track"];

function startsWithAny(path: string, prefixes: string[]): boolean {
  return prefixes.some((p) => path === p || path.startsWith(p));
}

function clientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const real = req.headers.get("x-real-ip")?.trim();
  return fwd || real || "unknown";
}

async function hasValidSessionJwt(req: NextRequest): Promise<boolean> {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return false;
  const envSecret = (process.env.AUTH_SECRET ?? "").trim();
  if (!envSecret && process.env.NODE_ENV === "production") return false;
  const secretBytes = new TextEncoder().encode(envSecret || "dev-secret-change-me");
  try {
    const { payload } = await jwtVerify(token, secretBytes);
    return typeof payload.uid === "string" && payload.uid.length > 0;
  } catch {
    return false;
  }
}

function applySecurityHeaders(res: NextResponse, path: string, isProd: boolean): NextResponse {
  res.headers.set("Content-Security-Policy", buildCspHeader(isProd));
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("Cross-Origin-Resource-Policy", "same-origin");
  res.headers.set("Cross-Origin-Opener-Policy", "same-origin");
  res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(self)");
  if (isProd) {
    res.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  }
  if (startsWithAny(path, NO_CACHE_PREFIXES)) {
    res.headers.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
    res.headers.set("Pragma", "no-cache");
    res.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  }
  return res;
}

export async function middleware(req: NextRequest) {
  const isProd = process.env.NODE_ENV === "production";
  const path = req.nextUrl.pathname;

  if (isAutomatedScraperUa(req.headers.get("user-agent"))) {
    return applySecurityHeaders(
      NextResponse.json({ error: "Automated website copying is not permitted." }, { status: 403 }),
      path,
      isProd,
    );
  }

  const isApi = path.startsWith("/api/");
  const ip = clientIp(req);

  if (isApi) {
    const isCron = path === "/api/cron/cleanup" && req.headers.has("authorization");
    if (!isCron && !isSameOriginRequest(req.headers, req.url)) {
      return applySecurityHeaders(
        NextResponse.json({ error: "Cross-origin API access is blocked." }, { status: 403 }),
        path,
        isProd,
      );
    }

    if (path === "/api/auth/login" && req.method === "POST") {
      const rl = consumeRateLimit(`auth:${ip}`, 15, 60_000);
      if (!rl.allowed) {
        const res = NextResponse.json(
          { error: `Too many login requests. Try again in ${rl.retryAfterS}s.` },
          { status: 429 },
        );
        res.headers.set("Retry-After", String(rl.retryAfterS));
        return applySecurityHeaders(res, path, isProd);
      }
    } else if (path.startsWith("/api/track/")) {
      const rl = consumeRateLimit(`track:${ip}`, 60, 60_000);
      if (!rl.allowed) {
        const res = NextResponse.json(
          { error: `Too many tracking requests. Retry in ${rl.retryAfterS}s.` },
          { status: 429 },
        );
        res.headers.set("Retry-After", String(rl.retryAfterS));
        return applySecurityHeaders(res, path, isProd);
      }
    } else {
      const rl = consumeRateLimit(`api:${ip}`, 180, 60_000);
      if (!rl.allowed) {
        const res = NextResponse.json(
          { error: `Rate limit exceeded. Retry in ${rl.retryAfterS}s.` },
          { status: 429 },
        );
        res.headers.set("Retry-After", String(rl.retryAfterS));
        return applySecurityHeaders(res, path, isProd);
      }
    }

    if (!startsWithAny(path, PUBLIC_API_PREFIXES)) {
      const authed = await hasValidSessionJwt(req);
      if (!authed) {
        return applySecurityHeaders(
          NextResponse.json({ error: "Please log in." }, { status: 401 }),
          path,
          isProd,
        );
      }
    }
  } else if (startsWithAny(path, PROTECTED_PAGE_PREFIXES)) {
    const authed = await hasValidSessionJwt(req);
    if (!authed) {
      return applySecurityHeaders(NextResponse.redirect(new URL("/", req.url)), path, isProd);
    }
  }

  return applySecurityHeaders(NextResponse.next(), path, isProd);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|manifest.webmanifest).*)"],
};
