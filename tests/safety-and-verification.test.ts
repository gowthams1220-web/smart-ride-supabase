import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sanitizeForDriver } from "../lib/driverView";
import { clearGpsQueue, enqueueGpsFix, readGpsQueue, readLastGpsFix, saveLastGpsFix } from "../lib/gpsQueue";
import { buildOfflineLocationSmsText, smsUrl } from "../lib/message";
import { evaluateCheckInDue, evaluateLongStopStep, getLongStopMinutes, isWrongDestinationEnd } from "../lib/safetyChecks";
import {
  MAX_PHOTO_BYTES,
  isValidIndianPlate,
  normalizeVehiclePlate,
  parseCheckInMinutes,
  validateDriverPhotoDataUrl,
} from "../lib/validation";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test("sanitizeForDriver strips SOS, deviation, check-in, long-stop, COMPLETION_CHECK and all Feature 2 field names", () => {
  const dirtyView = {
    ride: {
      id: "ride_feat2",
      status: "COMPLETION_CHECK",
      pickupAddress: "Pickup",
      dropAddress: "Drop",
      startOtp: "7788",
      otpAttempts: 1,
      sosState: "ESCALATED_AMBULANCE",
      sosReason: "QUIET_TAP",
      sosStartedAt: "2026-12-26T10:00:00.000Z",
      sosCancelledAt: null,
      deviationState: "CONTACTS_ALERTED",
      safetyReason: "LONG_STOP",
      devScore: 95,
      devSince: "2026-12-26T10:02:00.000Z",
      devStartDestM: 5200,
      candidateJson: { state: "PASSENGER_PROMPTED", safetyReason: "CHECK_IN" },
      promptedAt: "2026-12-26T10:03:00.000Z",
      contactsAlertedAt: "2026-12-26T10:04:00.000Z",
      snoozeUntil: "2026-12-26T10:09:00.000Z",
      checkInAt: "2026-12-26T10:15:00.000Z",
      stopSince: "2026-12-26T10:00:30.000Z",
      stopLat: 12.9716,
      stopLng: 77.5946,
      links: [{ token: "secret-tok", contact: { name: "Dad", phone: "+919876543210" } }],
      escalations: [{ service: "POLICE", status: "ESCALATED_POLICE" }],
      passenger: { id: "p1", name: "Priya", phone: "+919999999999", contacts: [{ id: "c1" }] },
    },
    driverPing: { lat: 12.97, lng: 77.59, at: "2026-12-26T10:05:00.000Z" },
    passengerPing: { lat: 12.98, lng: 77.6, at: "2026-12-26T10:05:05.000Z" },
    alerts: [{ id: "a1", type: "DEVIATION", detail: "CHECK_IN ACTIVE" }],
    escalations: [{ id: "e1", status: "ESCALATED" }],
    trail: [{ lat: 12.97, lng: 77.59 }],
    promptTimeoutS: 60,
    channels: { smsConfigured: true },
  };

  const clean = sanitizeForDriver(dirtyView);
  assert.equal(clean.ride.status, "COMPLETED");
  assert.equal(clean.ride.sosState, "NONE");
  assert.equal(clean.ride.deviationState, "ON_ROUTE");
  assert.deepEqual(clean.alerts, []);
  assert.deepEqual(clean.escalations, []);
  assert.deepEqual(clean.ride.links, []);
  assert.equal(clean.ride.startOtp, null);
  assert.equal(clean.passengerPing, null);

  const json = JSON.stringify(clean);
  for (const forbidden of [
    "ACTIVE",
    "ESCALATED",
    "CONTACTS_ALERTED",
    "PASSENGER_PROMPTED",
    "CHECK_IN",
    "LONG_STOP",
    "COMPLETION_CHECK",
    "COMPLETION",
    "safetyReason",
    "checkInAt",
    "stopSince",
    "stopLat",
    "stopLng",
    "snoozeUntil",
    "promptedAt",
    "contactsAlertedAt",
    "candidateJson",
    "devScore",
    "devSince",
    "devStartDestM",
    "sosReason",
    "sosStartedAt",
    "sosCancelledAt",
    "promptTimeoutS",
    "channels",
  ]) {
    assert.equal(json.includes(forbidden), false, `Driver view leaked forbidden token or Feature 2 field: ${forbidden}`);
  }
});

test("long-stop logic with fake clock respects pickup/drop buffer, 90s traffic light grace, motion reset, and > 3 min threshold", () => {
  const geo = { pickupLat: 12.90, pickupLng: 77.50, dropLat: 12.98, dropLng: 77.58, onCorridor: true };
  const midSpot = { lat: 12.94, lng: 77.54, accuracy: 15, speed: 0 };
  const t0 = 1_700_000_000_000;

  // Near pickup (<= 150m) must stay CLEAR even after 5 minutes
  const nearPickup = evaluateLongStopStep(
    { status: "STARTED", sosState: "NONE", deviationState: "ON_ROUTE", stopSince: t0 - 300_000, stopLat: 12.9001, stopLng: 77.5001 },
    { lat: 12.9002, lng: 77.5002, accuracy: 10, speed: 0 },
    geo,
    t0,
  );
  assert.equal(nearPickup.action, "CLEAR");

  // First stop outside pickup/drop sets anchor
  const step1 = evaluateLongStopStep(
    { status: "STARTED", sosState: "NONE", deviationState: "ON_ROUTE" },
    midSpot,
    geo,
    t0,
  );
  assert.equal(step1.action, "SET_ANCHOR");

  // Traffic light stop inside known corridor shorter than 90s (e.g. 75s) never prompts even with LONG_STOP_MINUTES=1
  const trafficLight = evaluateLongStopStep(
    {
      status: "STARTED",
      sosState: "NONE",
      deviationState: "ON_ROUTE",
      stopSince: step1.nextStopSince,
      stopLat: step1.nextStopLat,
      stopLng: step1.nextStopLng,
    },
    { lat: 12.94004, lng: 77.54004, accuracy: 10, speed: 0.2 },
    geo,
    t0 + 75_000,
    { longStopMinutes: 1 },
  );
  assert.equal(trafficLight.action, "KEEP");

  // Default 3 min threshold: 180s exact does not trigger (> 3 min required)
  const at3Min = evaluateLongStopStep(
    {
      status: "STARTED",
      sosState: "NONE",
      deviationState: "ON_ROUTE",
      stopSince: step1.nextStopSince,
      stopLat: step1.nextStopLat,
      stopLng: step1.nextStopLng,
    },
    midSpot,
    geo,
    t0 + 180_000,
  );
  assert.equal(at3Min.action, "KEEP");

  // Moved < 30m for 185s (> 3 min) triggers PROMPT
  const over3Min = evaluateLongStopStep(
    {
      status: "STARTED",
      sosState: "NONE",
      deviationState: "ON_ROUTE",
      stopSince: step1.nextStopSince,
      stopLat: step1.nextStopLat,
      stopLng: step1.nextStopLng,
    },
    { lat: 12.94008, lng: 77.54008, accuracy: 12, speed: 0 },
    geo,
    t0 + 185_000,
  );
  assert.equal(over3Min.action, "PROMPT");

  // Cab moving > 30m at >= 1 m/s resets anchor instead of prompting
  const movedAway = evaluateLongStopStep(
    {
      status: "STARTED",
      sosState: "NONE",
      deviationState: "ON_ROUTE",
      stopSince: step1.nextStopSince,
      stopLat: step1.nextStopLat,
      stopLng: step1.nextStopLng,
    },
    { lat: 12.9415, lng: 77.5415, accuracy: 10, speed: 8 },
    geo,
    t0 + 200_000,
  );
  assert.equal(movedAway.action, "RESET_ANCHOR");

  assert.equal(getLongStopMinutes("5"), 5);
  assert.equal(getLongStopMinutes(undefined), 3);
});

test("completion-distance check detects > 500 m wrong-destination ends", () => {
  const drop: [number, number] = [12.9716, 77.5946];
  assert.deepEqual(isWrongDestinationEnd(null, drop), { wrongEnd: false, distanceM: null });

  const within500 = isWrongDestinationEnd({ lat: 12.974, lng: 77.5946 }, drop);
  assert.equal(within500.wrongEnd, false);
  assert.ok(within500.distanceM !== null && within500.distanceM < 500);

  const farFromDrop = isWrongDestinationEnd({ lat: 12.98, lng: 77.5946 }, drop);
  assert.equal(farFromDrop.wrongEnd, true);
  assert.ok(farFromDrop.distanceM !== null && farFromDrop.distanceM > 500);
});

test("check-in timer logic and duration bounds (10 min to 3 h)", () => {
  assert.equal(parseCheckInMinutes(null), null);
  assert.equal(parseCheckInMinutes(10), 10);
  assert.equal(parseCheckInMinutes(180), 180);
  assert.throws(() => parseCheckInMinutes(9));
  assert.throws(() => parseCheckInMinutes(181));

  const deadline = 1_700_000_600_000;
  assert.equal(
    evaluateCheckInDue({ status: "STARTED", sosState: "NONE", deviationState: "ON_ROUTE", checkInAt: deadline, nowMs: deadline - 1000 }),
    false,
  );
  assert.equal(
    evaluateCheckInDue({ status: "STARTED", sosState: "NONE", deviationState: "ON_ROUTE", checkInAt: deadline, nowMs: deadline }),
    true,
  );
  assert.equal(
    evaluateCheckInDue({ status: "ACCEPTED", sosState: "NONE", deviationState: "ON_ROUTE", checkInAt: deadline, nowMs: deadline + 5000 }),
    true,
  );
  assert.equal(
    evaluateCheckInDue({ status: "COMPLETED", sosState: "NONE", deviationState: "ON_ROUTE", checkInAt: deadline, nowMs: deadline + 5000 }),
    false,
  );
  assert.equal(
    evaluateCheckInDue({ status: "STARTED", sosState: "ACTIVE", deviationState: "ON_ROUTE", checkInAt: deadline, nowMs: deadline + 5000 }),
    false,
  );
});

test("vehicle registration normalisation and loose Indian format validation", () => {
  assert.equal(normalizeVehiclePlate(" tn63 ab-1234 "), "TN63AB1234");
  for (const valid of ["TN63 AB 1234", "ka-01-mj-2025", "DL8CAA1234", "MH12 9999", "22 BH 1234 AA"]) {
    assert.equal(isValidIndianPlate(valid), true, `Expected valid plate: ${valid}`);
  }
  for (const invalid of ["", "ABC", "123456", "TN63", "TN63ABCD123456"]) {
    assert.equal(isValidIndianPlate(invalid), false, `Expected invalid plate: ${invalid}`);
  }
});

test("driver photo data URL validator enforces JPEG format and 200 KB max limit", () => {
  const pngResult = validateDriverPhotoDataUrl("data:image/png;base64," + Buffer.alloc(64).toString("base64"));
  assert.equal(pngResult.ok, false);

  const exactOk = "data:image/jpeg;base64," + Buffer.alloc(MAX_PHOTO_BYTES).toString("base64");
  const okCheck = validateDriverPhotoDataUrl(exactOk);
  assert.equal(okCheck.ok, true);
  if (okCheck.ok) assert.equal(okCheck.bytes, MAX_PHOTO_BYTES);

  const overLimit = "data:image/jpeg;base64," + Buffer.alloc(MAX_PHOTO_BYTES + 1).toString("base64");
  const badCheck = validateDriverPhotoDataUrl(overLimit);
  assert.equal(badCheck.ok, false);
});

test("static scan: driver-facing files and endpoints never reference emergency fields and enforce driver verification", () => {
  const root = process.cwd();
  const driverFiles = [
    "app/driver/page.tsx",
    "app/driver/ride/[id]/page.tsx",
    "app/api/driver/rides/route.ts",
    "app/api/driver/rides/[id]/accept/route.ts",
  ];
  const forbiddenTokens = [
    "sosState",
    "sosReason",
    "sosStartedAt",
    "sosCancelledAt",
    "deviationState",
    "safetyReason",
    "devScore",
    "devSince",
    "devStartDestM",
    "promptedAt",
    "contactsAlertedAt",
    "candidateJson",
    "snoozeUntil",
    "checkInAt",
    "stopSince",
    "stopLat",
    "stopLng",
    "ESCALATED_POLICE",
    "ESCALATED_AMBULANCE",
    "PASSENGER_PROMPTED",
    "CONTACTS_ALERTED",
    "LONG_STOP",
    "CHECK_IN",
  ];

  for (const rel of driverFiles) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    for (const token of forbiddenTokens) {
      assert.equal(src.includes(token), false, `Driver-facing file ${rel} references emergency token ${token}`);
    }
  }

  const rideGet = fs.readFileSync(path.join(root, "app/api/rides/[id]/route.ts"), "utf8");
  assert.ok(rideGet.includes("sanitizeForDriver"), "GET /api/rides/[id] must use sanitizeForDriver for DRIVER role");
  assert.ok(rideGet.includes('driverStatus === "APPROVED"'), "GET /api/rides/[id] must gate unassigned requests by driverStatus APPROVED");

  const acceptRoute = fs.readFileSync(path.join(root, "app/api/driver/rides/[id]/accept/route.ts"), "utf8");
  assert.ok(acceptRoute.includes('driverStatus !== "APPROVED"'), "Driver accept endpoint must enforce APPROVED status on server");

  const listRoute = fs.readFileSync(path.join(root, "app/api/driver/rides/route.ts"), "utf8");
  assert.ok(listRoute.includes('driverStatus === "APPROVED"'), "Driver rides endpoint must enforce APPROVED status on server");
});

test("offline GPS queue deduplicates, caps at 50 fixes, handles localStorage errors, and offline SMS carries live GPS coords", () => {
  const store = new Map<string, string>();
  const origWindow = (globalThis as { window?: unknown }).window;
  try {
    (globalThis as { window: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
      },
    };

    const t0 = 1_700_000_000_000;
    enqueueGpsFix("r_offline", { lat: 12.9716, lng: 77.5946, accuracy: 15, at: t0 });
    // Nearby fix within 15m and 10s should deduplicate
    const afterDup = enqueueGpsFix("r_offline", { lat: 12.97162, lng: 77.59462, accuracy: 14, at: t0 + 4000 });
    assert.equal(afterDup.length, 1);

    // Enqueue 60 distinct points -> cap must stay at 50
    for (let i = 1; i <= 60; i++) {
      enqueueGpsFix("r_offline", { lat: 12.9716 + i * 0.001, lng: 77.5946 + i * 0.001, at: t0 + i * 15_000 });
    }
    const q = readGpsQueue("r_offline");
    assert.equal(q.length, 50);

    saveLastGpsFix("r_offline", { lat: 12.98888, lng: 77.61111, accuracy: 12, speed: 5.5, at: t0 + 999_000 });
    const latest = readLastGpsFix("r_offline");
    assert.equal(latest?.lat, 12.98888);

    clearGpsQueue("r_offline");
    assert.equal(readGpsQueue("r_offline").length, 0);

    // Broken localStorage must never throw
    (globalThis as { window: unknown }).window = {
      localStorage: {
        getItem: () => { throw new Error("Quota"); },
        setItem: () => { throw new Error("Quota"); },
        removeItem: () => { throw new Error("Quota"); },
      },
    };
    assert.doesNotThrow(() => enqueueGpsFix("r_offline", { lat: 12.9, lng: 77.5, at: t0 }));
    assert.equal(readGpsQueue("r_offline").length, 0);
  } finally {
    if (origWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWindow;
  }

  const smsText = buildOfflineLocationSmsText({
    passenger: "Asha",
    driverName: "Ravi",
    driverPhone: "+919876543210",
    plate: "TN63AB1234",
    rideId: "r_offline",
    loc: { lat: 12.98888, lng: 77.61111, accuracy: 12, at: new Date("2026-12-26T11:00:00.000Z") },
    link: "https://smart-ride-supabase.vercel.app/track/tok123",
    urgent: true,
  });
  assert.ok(smsText.includes("SMART RIDE SOS (OFFLINE SMS)"));
  assert.ok(smsText.includes("12.98888,77.61111"));
  assert.ok(smsText.includes("12m"));
  assert.ok(smsText.includes("https://www.google.com/maps/search/?api=1&query=12.98888,77.61111"));
  assert.ok(smsText.includes("TN63AB1234"));
  const uri = smsUrl(["+919999999999"], smsText);
  assert.ok(uri.startsWith("sms:+919999999999?body="));
});

console.log(`ALL_SAFETY_VERIFICATION_TESTS_PASSED: ${passed}`);
