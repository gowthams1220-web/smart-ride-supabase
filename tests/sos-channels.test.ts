import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  checkRateLimit,
  evaluateReachWithTwilioRefresh,
  publicChannelInfo,
  reachState,
  sendSmsGateway,
  sendWhatsappGateway,
} from "../lib/channels";
import { sanitizeForDriver } from "../lib/driverView";

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

function collectFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "api" || entry.name === "node_modules" || entry.name === ".next") continue;
      collectFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

async function main() {
  const root = process.cwd();

  await test("static scan: client code has no window.open, location.href redirects, or auto-clicked wa.me/sms links on SOS", () => {
    const clientFiles = [
      ...collectFiles(path.join(root, "app")),
      ...collectFiles(path.join(root, "components")),
      path.join(root, "lib", "client.ts"),
    ];
    assert.ok(clientFiles.length >= 10, "Expected client source files to scan");

    for (const file of clientFiles) {
      const src = fs.readFileSync(file, "utf8");
      const rel = path.relative(root, file).replace(/\\/g, "/");

      assert.equal(
        /\bwindow\.open\s*\(/.test(src),
        false,
        `${rel} must not call window.open() on SOS or ride flow`,
      );
      assert.equal(
        /(?:window\.)?location\.href\s*=/.test(src) || /location\.(?:assign|replace)\s*\(/.test(src),
        false,
        `${rel} must not assign location.href or redirect programmatically`,
      );

      // Disallow any .click() in client files except MapAppLinks .gpx file download button
      if (/\.click\s*\(/.test(src)) {
        assert.equal(rel, "components/MapAppLinks.tsx", `Unexpected .click() in ${rel}`);
        assert.equal(
          src.includes('a.download = "smart-ride-location.gpx"'),
          true,
          "MapAppLinks .click() must only trigger local GPX download",
        );
        assert.equal(
          /wa\.me|whatsapp:\/\/|sms:|tel:/.test(src.slice(Math.max(0, src.indexOf(".click(") - 200), src.indexOf(".click(") + 80)),
          false,
          "MapAppLinks .click() must never open messaging apps",
        );
      }
    }

    const ridePage = fs.readFileSync(path.join(root, "app", "ride", "[id]", "page.tsx"), "utf8");
    assert.ok(ridePage.includes("/api/rides/${params.id}/sos"), "Passenger ride page must POST /api/rides/[id]/sos");
    assert.equal(/window\.open|location\.href|\.click\s*\(/.test(ridePage), false, "Passenger ride page must have no auto-open calls");
  });

  await test("checkRateLimit enforces 1-per-minute test alert cooldown per user", () => {
    const t0 = 1_700_000_000_000;
    assert.deepEqual(checkRateLimit(null, t0), { allowed: true, retryAfterS: 0, nextAllowedAt: null });

    const atZero = checkRateLimit(new Date(t0), t0);
    assert.equal(atZero.allowed, false);
    assert.equal(atZero.retryAfterS, 60);

    const atHalf = checkRateLimit(new Date(t0), t0 + 30_000);
    assert.equal(atHalf.allowed, false);
    assert.equal(atHalf.retryAfterS, 30);

    const at59s = checkRateLimit(new Date(t0), t0 + 59_500);
    assert.equal(at59s.allowed, false);
    assert.equal(at59s.retryAfterS, 1);

    const at60s = checkRateLimit(new Date(t0), t0 + 60_000);
    assert.equal(at60s.allowed, true);
    assert.equal(at60s.retryAfterS, 0);

    // Independent timestamps simulate user A limited while user B is allowed
    assert.equal(checkRateLimit(new Date(t0), t0 + 10_000).allowed, false);
    assert.equal(checkRateLimit(null, t0 + 10_000).allowed, true);
  });

  await test("publicChannelInfo exposes only public numbers and never secret keys", () => {
    const env = {
      TWILIO_ACCOUNT_SID: "AC_SECRET_ACCOUNT_SID_123456",
      TWILIO_AUTH_TOKEN: "SUPER_SECRET_TOKEN_XYZ",
      TWILIO_FROM: "+14155550100",
      TWILIO_MESSAGING_SERVICE_SID: "MG_SECRET_SERVICE_ID",
      TWILIO_WHATSAPP_FROM: "whatsapp:+14155238886",
      TWILIO_WHATSAPP_JOIN_CODE: "join safe-ride",
      WHATSAPP_TOKEN: "META_SECRET_TOKEN_999",
      WHATSAPP_PHONE_NUMBER_ID: "1234567890",
      ALERT_WEBHOOK_URL: "https://hooks.example.com/secret-path",
    };
    const info = publicChannelInfo(env);
    assert.equal(info.smsConfigured, true);
    assert.equal(info.whatsappConfigured, true);
    assert.equal(info.anyConfigured, true);
    assert.equal(info.smsFrom, "+14155550100");
    assert.equal(info.whatsappFrom, "+14155238886");
    assert.equal(info.whatsappJoinCode, "join safe-ride");
    assert.equal(info.isSandboxWhatsapp, true);

    const json = JSON.stringify(info);
    for (const secret of [
      "AC_SECRET_ACCOUNT_SID_123456",
      "SUPER_SECRET_TOKEN_XYZ",
      "MG_SECRET_SERVICE_ID",
      "META_SECRET_TOKEN_999",
      "hooks.example.com",
    ]) {
      assert.equal(json.includes(secret), false, `publicChannelInfo leaked secret fragment: ${secret}`);
    }
  });

  await test("gateway retries & reachState decisions with mocked fetch (SENT, DELIVERED, PARTIAL, UNREACHED, UNCONFIGURED)", async () => {
    const origFetch = globalThis.fetch;
    const prevEnv = {
      TWILIO_ACCOUNT_SID: process.env.TWILIO_ACCOUNT_SID,
      TWILIO_AUTH_TOKEN: process.env.TWILIO_AUTH_TOKEN,
      TWILIO_FROM: process.env.TWILIO_FROM,
      TWILIO_MESSAGING_SERVICE_SID: process.env.TWILIO_MESSAGING_SERVICE_SID,
      TWILIO_WHATSAPP_FROM: process.env.TWILIO_WHATSAPP_FROM,
      WHATSAPP_TOKEN: process.env.WHATSAPP_TOKEN,
      WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
      ALERT_WEBHOOK_URL: process.env.ALERT_WEBHOOK_URL,
    };

    try {
      // Unconfigured environment -> NOT_CONFIGURED and UNCONFIGURED reachState
      delete process.env.TWILIO_ACCOUNT_SID;
      delete process.env.TWILIO_AUTH_TOKEN;
      delete process.env.TWILIO_FROM;
      delete process.env.TWILIO_MESSAGING_SERVICE_SID;
      delete process.env.TWILIO_WHATSAPP_FROM;
      delete process.env.WHATSAPP_TOKEN;
      delete process.env.WHATSAPP_PHONE_NUMBER_ID;
      delete process.env.ALERT_WEBHOOK_URL;

      const unconfSms = await sendSmsGateway("+919876543210", "TEST", { retryDelayMs: 0 });
      const unconfWa = await sendWhatsappGateway("+919876543210", "TEST", { retryDelayMs: 0 });
      assert.equal(unconfSms.status, "NOT_CONFIGURED");
      assert.equal(unconfWa.status, "NOT_CONFIGURED");
      assert.equal(
        reachState({ smsStatus: unconfSms.status, waStatus: unconfWa.status, anyConfigured: false }),
        "UNCONFIGURED",
      );

      // Enable Twilio env vars
      process.env.TWILIO_ACCOUNT_SID = "AC00000000000000000000000000000001";
      process.env.TWILIO_AUTH_TOKEN = "token_secret_do_not_expose";
      process.env.TWILIO_FROM = "+14155550101";
      process.env.TWILIO_WHATSAPP_FROM = "+14155238886";

      // 1) Transient 500s followed by 201 queued -> SENT after 3 attempts (and normalises formatted TWILIO_FROM)
      process.env.TWILIO_FROM = "1 (415) 555-0101";
      let capturedSmsFrom = "";
      let postCalls = 0;
      globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        postCalls += 1;
        if (init?.body instanceof URLSearchParams) capturedSmsFrom = init.body.get("From") ?? "";
        if (postCalls < 3) {
          return new Response(JSON.stringify({ message: "Temporary gateway error" }), { status: 500 });
        }
        return new Response(JSON.stringify({ sid: "SM11111111111111111111111111111111", status: "queued" }), { status: 201 });
      }) as typeof fetch;

      const smsRecovered = await sendSmsGateway("+919876543210", "SOS", { maxAttempts: 3, retryDelayMs: 0 });
      assert.equal(capturedSmsFrom, "+14155550101");
      assert.equal(smsRecovered.status, "SENT");
      assert.equal(smsRecovered.attempts, 3);
      assert.equal(smsRecovered.providerSid, "SM11111111111111111111111111111111");
      assert.equal(reachState({ smsStatus: smsRecovered.status, waStatus: "SENT", anyConfigured: true }), "REACHED");

      // 2) Persistent 502 across all retries -> FAILED & UNREACHED
      let failCalls = 0;
      globalThis.fetch = (async () => {
        failCalls += 1;
        return new Response(JSON.stringify({ message: "Upstream unavailable" }), { status: 502 });
      }) as typeof fetch;

      const smsFailed = await sendSmsGateway("+919876543210", "SOS", { maxAttempts: 3, retryDelayMs: 0 });
      const waFailed = await sendWhatsappGateway("+919876543210", "SOS", { maxAttempts: 3, retryDelayMs: 0 });
      assert.equal(failCalls, 6);
      assert.equal(smsFailed.status, "FAILED");
      assert.equal(waFailed.status, "FAILED");
      assert.equal(smsFailed.detail.includes("token_secret_do_not_expose"), false);
      assert.equal(reachState({ smsStatus: smsFailed.status, waStatus: waFailed.status, anyConfigured: true }), "UNREACHED");

      // 3) Non-retryable 400 -> 1 attempt only
      let badCalls = 0;
      globalThis.fetch = (async () => {
        badCalls += 1;
        return new Response(JSON.stringify({ message: "Unverified number" }), { status: 400 });
      }) as typeof fetch;
      const badSms = await sendSmsGateway("+919876543210", "SOS", { maxAttempts: 3, retryDelayMs: 0 });
      assert.equal(badCalls, 1);
      assert.equal(badSms.status, "FAILED");

      // 4) Polling Twilio status via fetch upgrades SENT -> DELIVERED or downgrades to FAILED -> UNREACHED/PARTIAL
      globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("SM_DELIVERED")) {
          return new Response(JSON.stringify({ status: "delivered" }), { status: 200 });
        }
        if (url.includes("SM_UNDELIVERED")) {
          return new Response(JSON.stringify({ status: "undelivered" }), { status: 200 });
        }
        return new Response(JSON.stringify({ status: "sent" }), { status: 200 });
      }) as typeof fetch;

      const bothDelivered = await evaluateReachWithTwilioRefresh({
        smsStatus: "SENT",
        waStatus: "SENT",
        smsSid: "SM_DELIVERED_1",
        waSid: "SM_DELIVERED_2",
        anyConfigured: true,
      });
      assert.equal(bothDelivered.smsStatus, "DELIVERED");
      assert.equal(bothDelivered.waStatus, "DELIVERED");
      assert.equal(bothDelivered.state, "REACHED");

      const bothUndelivered = await evaluateReachWithTwilioRefresh({
        smsStatus: "SENT",
        waStatus: "SENT",
        smsSid: "SM_UNDELIVERED_1",
        waSid: "SM_UNDELIVERED_2",
        anyConfigured: true,
      });
      assert.equal(bothUndelivered.smsStatus, "FAILED");
      assert.equal(bothUndelivered.waStatus, "FAILED");
      assert.equal(bothUndelivered.state, "UNREACHED");

      const partialDelivery = await evaluateReachWithTwilioRefresh({
        smsStatus: "SENT",
        waStatus: "SENT",
        smsSid: "SM_DELIVERED_3",
        waSid: "SM_UNDELIVERED_3",
        anyConfigured: true,
      });
      assert.equal(partialDelivery.state, "PARTIAL");

      assert.equal(reachState({ smsStatus: "PENDING", waStatus: "PENDING", pending: true, anyConfigured: true }), "ALERTING");
      assert.equal(
        reachState({ smsStatus: "FAILED", waStatus: "FAILED", lastViewedAt: new Date().toISOString(), anyConfigured: true }),
        "REACHED",
      );
    } finally {
      globalThis.fetch = origFetch;
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  await test("sanitizeForDriver also strips public channels metadata alongside emergency fields", () => {
    const out = sanitizeForDriver({
      ride: {
        id: "r1",
        status: "STARTED",
        sosState: "ACTIVE",
        deviationState: "CONTACTS_ALERTED",
        startOtp: "9988",
        links: [{ token: "t1" }],
      },
      alerts: [{ id: "a1", detail: "ACTIVE" }],
      escalations: [{ id: "e1", status: "ESCALATED_POLICE" }],
      passengerPing: { lat: 12.9, lng: 77.5 },
      channels: { smsConfigured: true, smsFrom: "+14155550101" },
    });
    assert.equal("channels" in out, false);
    assert.equal(out.ride.sosState, "NONE");
    assert.equal(out.ride.deviationState, "ON_ROUTE");
    assert.equal(out.passengerPing, null);
  });

  console.log(`ALL_SOS_CHANNEL_TESTS_PASSED: ${passed}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
