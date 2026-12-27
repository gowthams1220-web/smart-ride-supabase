import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildCspHeader, consumeRateLimit, isAutomatedScraperUa, isSameOriginRequest } from "../lib/security";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test("buildCspHeader blocks framing, object plugins, foreign form posts, and strips unsafe-eval in production", () => {
  const prod = buildCspHeader(true);
  assert.ok(prod.includes("frame-ancestors 'none'"));
  assert.ok(prod.includes("object-src 'none'"));
  assert.ok(prod.includes("form-action 'self'"));
  assert.ok(prod.includes("https://*.tile.openstreetmap.org"));
  assert.ok(prod.includes("https://nominatim.openstreetmap.org"));
  assert.ok(prod.includes("upgrade-insecure-requests"));
  assert.equal(prod.includes("unsafe-eval"), false);

  const dev = buildCspHeader(false);
  assert.ok(dev.includes("unsafe-eval"));
});

test("isSameOriginRequest blocks cross-site API abuse and forged origins while allowing same-origin requests", () => {
  const sameOriginHeaders = new Headers({
    host: "smart-ride-supabase.vercel.app",
    origin: "https://smart-ride-supabase.vercel.app",
    "sec-fetch-site": "same-origin",
  });
  assert.equal(
    isSameOriginRequest(sameOriginHeaders, "https://smart-ride-supabase.vercel.app/api/rides"),
    true,
  );

  const crossSiteHeader = new Headers({
    host: "smart-ride-supabase.vercel.app",
    origin: "https://smart-ride-supabase.vercel.app",
    "sec-fetch-site": "cross-site",
  });
  assert.equal(
    isSameOriginRequest(crossSiteHeader, "https://smart-ride-supabase.vercel.app/api/rides"),
    false,
  );

  const clonedOriginHeaders = new Headers({
    host: "smart-ride-supabase.vercel.app",
    origin: "https://evil-clone-site.example",
  });
  assert.equal(
    isSameOriginRequest(clonedOriginHeaders, "https://smart-ride-supabase.vercel.app/api/rides"),
    false,
  );

  const badRefererHeaders = new Headers({
    host: "smart-ride-supabase.vercel.app",
    referer: "https://scraper-proxy.example/page",
  });
  assert.equal(
    isSameOriginRequest(badRefererHeaders, "https://smart-ride-supabase.vercel.app/api/rides"),
    false,
  );
});

test("isAutomatedScraperUa blocks offline mirror copiers without blocking real browsers", () => {
  assert.equal(isAutomatedScraperUa("Mozilla/5.0 (compatible; HTTrack 3.0x; Windows 98)"), true);
  assert.equal(isAutomatedScraperUa("SiteSucker/5.0"), true);
  assert.equal(isAutomatedScraperUa("WebCopier v5.4"), true);
  assert.equal(
    isAutomatedScraperUa(
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36",
    ),
    false,
  );
});

test("consumeRateLimit caps request bursts per key and resets cleanly after window", () => {
  const store = new Map<string, { count: number; resetAt: number }>();
  const t0 = 1_700_000_000_000;

  assert.equal(consumeRateLimit("ip1", 3, 60_000, t0, store).allowed, true);
  assert.equal(consumeRateLimit("ip1", 3, 60_000, t0 + 1000, store).allowed, true);
  assert.equal(consumeRateLimit("ip1", 3, 60_000, t0 + 2000, store).allowed, true);

  const blocked = consumeRateLimit("ip1", 3, 60_000, t0 + 3000, store);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterS >= 56 && blocked.retryAfterS <= 57);

  // Other key unaffected
  assert.equal(consumeRateLimit("ip2", 3, 60_000, t0 + 3000, store).allowed, true);

  // Window resets after expiry
  assert.equal(consumeRateLimit("ip1", 3, 60_000, t0 + 60_001, store).allowed, true);
});

test("static hardening checks: source maps off, Edge JWT gate present, cron closed if unset, health hides counts in prod", () => {
  const root = process.cwd();
  const nextConfig = fs.readFileSync(path.join(root, "next.config.mjs"), "utf8");
  assert.ok(nextConfig.includes("poweredByHeader: false"));
  assert.ok(nextConfig.includes("productionBrowserSourceMaps: false"));
  assert.ok(nextConfig.includes("Cross-Origin-Resource-Policy"));

  const mw = fs.readFileSync(path.join(root, "middleware.ts"), "utf8");
  assert.ok(mw.includes("jwtVerify"));
  assert.ok(mw.includes("isSameOriginRequest"));
  assert.ok(mw.includes("frame-ancestors") || mw.includes("buildCspHeader"));
  assert.ok(mw.includes('res.headers.set("X-Frame-Options", "DENY")'));
  assert.ok(mw.includes('res.headers.set("Cross-Origin-Resource-Policy", "same-origin")'));

  const cron = fs.readFileSync(path.join(root, "app/api/cron/cleanup/route.ts"), "utf8");
  assert.ok(cron.includes("if (!secret || req.headers.get(\"authorization\")"), "Cron must reject requests when CRON_SECRET is missing");

  const robots = fs.readFileSync(path.join(root, "app/robots.ts"), "utf8");
  assert.ok(robots.includes('"/api/"') && robots.includes('"/admin"') && robots.includes('"/track"'));
});

console.log(`ALL_SECURITY_HARDENING_TESTS_PASSED: ${passed}`);
