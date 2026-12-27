import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  LOGIN_OTP_MAX_ATTEMPTS,
  LOGIN_OTP_TTL_MS,
  generateChallengeId,
  generateLoginOtp,
  hashLoginOtp,
  maskEmail,
  maskPhone,
  publicEmailChannelInfo,
  sendLoginApprovalEmail,
  verifyLoginOtpHash,
} from "../lib/loginApproval";

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

async function main() {
  await test("OTP generation and HMAC verification bind tightly to userId, challengeId, and 6-digit code", () => {
    for (let i = 0; i < 20; i++) {
      const otp = generateLoginOtp();
      assert.match(otp, /^\d{6}$/, "OTP must always be 6 numeric digits");
    }

    const cid = generateChallengeId();
    const secret = "test-secret-key-0123456789";
    const h = hashLoginOtp("user_1", cid, "482910", secret);

    assert.equal(verifyLoginOtpHash("user_1", cid, "482910", h, secret), true);
    assert.equal(verifyLoginOtpHash("user_1", cid, "482911", h, secret), false);
    assert.equal(verifyLoginOtpHash("user_2", cid, "482910", h, secret), false);
    assert.equal(verifyLoginOtpHash("user_1", generateChallengeId(), "482910", h, secret), false);
    assert.equal(verifyLoginOtpHash("user_1", cid, "4829", h, secret), false);
    assert.equal(verifyLoginOtpHash("user_1", cid, "abcdef", h, secret), false);
    assert.equal(verifyLoginOtpHash("user_1", cid, "482910", "not-hex", secret), false);
    assert.equal(LOGIN_OTP_MAX_ATTEMPTS, 5);
    assert.equal(LOGIN_OTP_TTL_MS, 600_000);
  });

  await test("maskEmail and maskPhone hide sensitive characters and publicEmailChannelInfo never exposes secrets", () => {
    assert.equal(maskEmail("gowtham.driver@gmail.com"), "go***@gmail.com");
    assert.equal(maskEmail("a@gmail.com"), "a***@gmail.com");
    assert.equal(maskPhone("+919876543210"), "+91******3210");
    assert.equal(maskPhone(null), null);

    const info = publicEmailChannelInfo({
      EMAIL_WEBHOOK_URL: "https://script.google.com/macros/s/SECRET_TOKEN/exec",
      EMAIL_WEBHOOK_SECRET: "super-secret-hook",
      RESEND_API_KEY: "re_secret_key",
      EMAIL_FROM: "Smart Ride <alerts@example.com>",
    });
    assert.equal(info.emailConfigured, true);
    assert.equal(info.provider, "gmail-webhook");
    const serialized = JSON.stringify(info);
    assert.equal(serialized.includes("SECRET_TOKEN"), false);
    assert.equal(serialized.includes("super-secret-hook"), false);
    assert.equal(serialized.includes("re_secret_key"), false);
  });

  await test("sendLoginApprovalEmail reports NOT_CONFIGURED, sends via Gmail webhook, catches Apps Script auth page, and falls back to Resend", async () => {
    const unconf = await sendLoginApprovalEmail({
      to: "user@gmail.com",
      name: "Gowtham",
      otp: "123456",
      env: {},
    });
    assert.equal(unconf.status, "NOT_CONFIGURED");
    assert.equal(unconf.provider, null);

    const origFetch = globalThis.fetch;
    try {
      const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        calls.push({
          url,
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: String(init?.body ?? ""),
        });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch;

      const sentWebhook = await sendLoginApprovalEmail({
        to: "user@gmail.com",
        name: "Gowtham",
        otp: "654321",
        env: {
          EMAIL_WEBHOOK_URL: "https://script.google.com/macros/s/abc/exec",
          EMAIL_WEBHOOK_SECRET: "hook-sec-99",
        },
      });
      assert.equal(sentWebhook.status, "SENT");
      assert.equal(sentWebhook.provider, "gmail-webhook");
      assert.equal(calls.length, 1);
      const parsedBody = JSON.parse(calls[0].body);
      assert.equal(parsedBody.to, "user@gmail.com");
      assert.equal(parsedBody.otp, "654321");
      assert.equal(parsedBody.purpose, "LOGIN_APPROVAL");
      assert.equal(parsedBody.secret, "hook-sec-99");

      // Google Apps Script deployed as private returns HTML Sign-In page with 200 OK
      globalThis.fetch = (async () =>
        new Response("<html><title>Sign in - Google Accounts</title></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        })) as unknown as typeof fetch;

      const blockedWebhook = await sendLoginApprovalEmail({
        to: "user@gmail.com",
        name: "Gowtham",
        otp: "654321",
        env: { EMAIL_WEBHOOK_URL: "https://script.google.com/macros/s/abc/exec" },
      });
      assert.equal(blockedWebhook.status, "FAILED");
      assert.ok(blockedWebhook.detail.includes("Anyone"));

      // Fallback from failing webhook to Resend API
      const fallbackCalls: Array<{ url: string; auth?: string }> = [];
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        fallbackCalls.push({ url, auth: hdrs.Authorization });
        if (url.includes("script.google.com")) {
          return new Response("error", { status: 500 });
        }
        return new Response(JSON.stringify({ id: "email_123" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch;

      const resendFallback = await sendLoginApprovalEmail({
        to: "user@gmail.com",
        name: "Gowtham",
        otp: "777888",
        env: {
          EMAIL_WEBHOOK_URL: "https://script.google.com/macros/s/fail/exec",
          RESEND_API_KEY: "re_test_123",
          EMAIL_FROM: "Smart Ride <noreply@smartride.test>",
        },
      });
      assert.equal(resendFallback.status, "SENT");
      assert.equal(resendFallback.provider, "resend");
      assert.equal(fallbackCalls.length, 2);
      assert.equal(fallbackCalls[1].url, "https://api.resend.com/emails");
      assert.equal(fallbackCalls[1].auth, "Bearer re_test_123");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  await test("login page has accessible password visibility toggle and 2-step approval UI; API gates session on OTP", () => {
    const root = process.cwd();
    const loginPage = fs.readFileSync(path.join(root, "app", "page.tsx"), "utf8");
    const loginRoute = fs.readFileSync(path.join(root, "app", "api", "auth", "login", "route.ts"), "utf8");

    assert.ok(loginPage.includes('type={showPassword ? "text" : "password"}'));
    assert.ok(loginPage.includes("aria-pressed={showPassword}"));
    assert.ok(loginPage.includes('mode: "verify_login"'));
    assert.ok(loginPage.includes('mode: "resend_login_otp"'));
    assert.ok(loginPage.includes("Verify login approval"));

    assert.ok(loginRoute.includes('b.mode === "verify_login"'));
    assert.ok(loginRoute.includes('b.mode === "resend_login_otp"'));
    assert.ok(loginRoute.includes("verifyLoginOtpHash"));
    assert.ok(loginRoute.includes("LOGIN_OTP_MAX_ATTEMPTS"));
    assert.ok(loginRoute.includes("sendChallengeAndRespond(user)"));
  });

  console.log(`ALL_LOGIN_SECURITY_TESTS_PASSED: ${passed}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
