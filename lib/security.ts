export function buildCspHeader(isProd: boolean): string {
  const scriptSrc = isProd ? "script-src 'self' 'unsafe-inline'" : "script-src 'self' 'unsafe-inline' 'unsafe-eval'";
  const directives = [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://*.tile.openstreetmap.org",
    "font-src 'self' data:",
    "connect-src 'self' https://nominatim.openstreetmap.org",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(isProd ? ["upgrade-insecure-requests"] : []),
  ];
  return directives.join("; ");
}

function normalizeOrigin(raw: string | null): string | null {
  if (!raw) return null;
  try {
    return new URL(raw).origin.toLowerCase();
  } catch {
    return null;
  }
}

export function expectedRequestOrigins(headers: Headers, requestUrl?: string): Set<string> {
  const out = new Set<string>();
  const urlOrigin = normalizeOrigin(requestUrl ?? null);
  if (urlOrigin) out.add(urlOrigin);

  const host = (headers.get("x-forwarded-host") ?? headers.get("host") ?? "").split(",")[0].trim().toLowerCase();
  const protoRaw = (headers.get("x-forwarded-proto") ?? "https").split(",")[0].trim().toLowerCase();
  const proto = protoRaw === "http" || protoRaw === "https" ? protoRaw : "https";
  if (host) {
    out.add(`${proto}://${host}`);
    out.add(`https://${host}`);
    if (host.startsWith("localhost") || host.startsWith("127.0.0.1")) {
      out.add(`http://${host}`);
    }
  }

  const appOrigin = normalizeOrigin(process.env.NEXT_PUBLIC_APP_URL ?? null);
  if (appOrigin) out.add(appOrigin);

  const vercelUrl = (process.env.VERCEL_URL ?? "").trim().toLowerCase();
  if (vercelUrl) out.add(`https://${vercelUrl}`);

  return out;
}

/**
 * Blocks cross-site/cross-origin API requests from cloned frontends or malicious sites.
 */
export function isSameOriginRequest(headers: Headers, requestUrl?: string): boolean {
  const secFetchSite = (headers.get("sec-fetch-site") ?? "").trim().toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return false;
  }

  const allowed = expectedRequestOrigins(headers, requestUrl);
  const origin = headers.get("origin");
  if (origin !== null) {
    const parsed = normalizeOrigin(origin);
    if (!parsed || !allowed.has(parsed)) return false;
  }

  const referer = headers.get("referer");
  if (referer && !origin) {
    const parsedRef = normalizeOrigin(referer);
    if (!parsedRef || !allowed.has(parsedRef)) return false;
  }

  return true;
}

const MIRROR_SCRAPER_RE = /\b(httrack|webcopier|sitesucker|cyotekwebcopy|offline explorer|teleport pro|teleport|blackwidow|webzip|websnake|pavuk|harvest)\b/i;

export function isAutomatedScraperUa(ua: string | null): boolean {
  if (!ua) return false;
  return MIRROR_SCRAPER_RE.test(ua);
}

type RateBucket = { count: number; resetAt: number };
const globalRateStore = new Map<string, RateBucket>();
const MAX_RATE_BUCKETS = 5000;

export function consumeRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  nowMs = Date.now(),
  store: Map<string, RateBucket> = globalRateStore,
): { allowed: boolean; remaining: number; retryAfterS: number } {
  if (store.size >= MAX_RATE_BUCKETS) {
    for (const [k, v] of store) {
      if (v.resetAt <= nowMs) store.delete(k);
    }
    if (store.size >= MAX_RATE_BUCKETS) {
      const oldestKey = store.keys().next().value;
      if (oldestKey !== undefined) store.delete(oldestKey);
    }
  }

  const existing = store.get(key);
  if (!existing || existing.resetAt <= nowMs) {
    store.set(key, { count: 1, resetAt: nowMs + windowMs });
    return { allowed: true, remaining: Math.max(0, limit - 1), retryAfterS: 0 };
  }

  if (existing.count >= limit) {
    const retryAfterS = Math.max(1, Math.ceil((existing.resetAt - nowMs) / 1000));
    return { allowed: false, remaining: 0, retryAfterS };
  }

  existing.count += 1;
  return { allowed: true, remaining: Math.max(0, limit - existing.count), retryAfterS: 0 };
}
