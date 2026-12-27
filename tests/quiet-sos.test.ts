import assert from "node:assert/strict";
import { createTapDetector } from "../lib/tapPattern";
import { sanitizeForDriver } from "../lib/driverView";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test("5 fast taps fires", () => {
  const d = createTapDetector({ taps: 5, windowMs: 3000, maxGapMs: 900 });
  const results = [0, 200, 400, 600, 800].map((t) => d.register(t));
  assert.deepEqual(results, [false, false, false, false, true]);
});

test("4 taps does not fire", () => {
  const d = createTapDetector({ taps: 5, windowMs: 3000, maxGapMs: 900 });
  const results = [100, 300, 500, 700].map((t) => d.register(t));
  assert.deepEqual(results, [false, false, false, false]);
});

test("5 taps spread over 5 seconds does not fire", () => {
  const d1 = createTapDetector({ taps: 5, windowMs: 3000, maxGapMs: 900 });
  assert.deepEqual([0, 850, 1700, 2550, 3400].map((t) => d1.register(t)), [false, false, false, false, false]);

  const d2 = createTapDetector({ taps: 5, windowMs: 3000, maxGapMs: 900 });
  assert.deepEqual([0, 1250, 2500, 3750, 5000].map((t) => d2.register(t)), [false, false, false, false, false]);
});

test("long gap between taps does not fire on 5th overall tap", () => {
  const d = createTapDetector({ taps: 5, windowMs: 3000, maxGapMs: 900 });
  const results = [0, 200, 400, 1400, 1600, 1800, 2000].map((t) => d.register(t));
  assert.deepEqual(results, [false, false, false, false, false, false, false]);
  assert.equal(d.register(2200), true);
});

test("lockout stops a second fire for 5 seconds", () => {
  const d = createTapDetector({ taps: 5, windowMs: 3000, maxGapMs: 900 });
  assert.equal([0, 200, 400, 600, 800].map((t) => d.register(t)).at(-1), true);
  const locked = [1000, 1200, 1400, 1600, 1800, 5000, 5200, 5400, 5600, 5799].map((t) => d.register(t));
  assert.equal(locked.some(Boolean), false);
  const recovered = [5800, 6000, 6200, 6400, 6600].map((t) => d.register(t));
  assert.deepEqual(recovered, [false, false, false, false, true]);
});

test("resets after the 3 second window", () => {
  const d = createTapDetector({ taps: 5, windowMs: 3000, maxGapMs: 900 });
  assert.deepEqual([0, 200, 400].map((t) => d.register(t)), [false, false, false]);
  assert.deepEqual([3600, 3800].map((t) => d.register(t)), [false, false]);
  assert.deepEqual([4000, 4200, 4400].map((t) => d.register(t)), [false, false, true]);
});

test("sanitizeForDriver strips all SOS and deviation emergency state without mutating input", () => {
  const samples = [
    {
      ride: {
        id: "ride_1",
        status: "STARTED",
        pickupAddress: "A",
        dropAddress: "B",
        startOtp: "4821",
        otpAttempts: 2,
        sosState: "ACTIVE",
        sosReason: "QUIET_TAP",
        sosStartedAt: "2026-12-24T10:00:00.000Z",
        sosCancelledAt: "2026-12-24T10:05:00.000Z",
        deviationState: "CONTACTS_ALERTED",
        devScore: 88,
        devSince: "2026-12-24T09:58:00.000Z",
        devStartDestM: 4200,
        promptedAt: "2026-12-24T09:59:00.000Z",
        contactsAlertedAt: "2026-12-24T10:00:00.000Z",
        candidateJson: { state: "CONTACTS_ALERTED", plausible: false },
        snoozeUntil: "2026-12-24T10:10:00.000Z",
        links: [{ id: "l1", token: "tok", contact: { name: "Mom", phone: "+919876543210" } }],
        escalations: [{ id: "e1", service: "POLICE", status: "ESCALATED_POLICE" }],
        passenger: { id: "u1", name: "Asha", phone: "+919999999999", contacts: [{ id: "c1" }] },
      },
      driverPing: { lat: 10.0, lng: 78.0, at: "2026-12-24T10:01:00.000Z" },
      passengerPing: { lat: 10.1, lng: 78.1, at: "2026-12-24T10:01:05.000Z" },
      alerts: [{ id: "a1", type: "SOS", status: "SENT", detail: "ACTIVE" }],
      escalations: [{ id: "e1", status: "ESCALATED" }],
      trail: [{ lat: 10.0, lng: 78.0 }],
      viewer: { id: "drv1", role: "DRIVER" },
    },
  ];

  for (const sample of samples) {
    const out = sanitizeForDriver(sample);
    assert.equal(out.ride.sosState, "NONE");
    assert.equal(out.ride.deviationState, "ON_ROUTE");
    assert.deepEqual(out.alerts, []);
    assert.deepEqual(out.ride.escalations, []);
    assert.deepEqual(out.ride.links, []);
    assert.equal(out.ride.startOtp, null);
    assert.equal(out.passengerPing, null);
    assert.equal(out.ride.status, "STARTED");
    assert.deepEqual(out.driverPing, sample.driverPing);

    const serialized = JSON.stringify(out);
    for (const forbidden of [
      "ACTIVE",
      "ESCALATED",
      "CONTACTS_ALERTED",
      "PASSENGER_PROMPTED",
      "sosReason",
      "sosStartedAt",
      "sosCancelledAt",
      "devScore",
      "devSince",
      "promptedAt",
      "contactsAlertedAt",
      "candidateJson",
      "snoozeUntil",
    ]) {
      assert.equal(serialized.includes(forbidden), false, `Forbidden string leaked in driver view: ${forbidden}`);
    }
  }
  assert.equal(samples[0].ride.sosState, "ACTIVE");
});

console.log(`ALL_TESTS_PASSED: ${passed}`);
