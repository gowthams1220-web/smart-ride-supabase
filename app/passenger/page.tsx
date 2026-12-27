"use client";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import TopBar from "@/components/TopBar";
import FareBreakdown, { FareT } from "@/components/FareBreakdown";
import UpiPaymentBox from "@/components/UpiPaymentBox";
import type { PublicChannelInfo } from "@/lib/channels";
import { ApiError, api, inr, isConnectionError, useOnline } from "@/lib/client";
import { PLATFORM_UPI_ID, paymentSummary } from "@/lib/upi";

const MapView = dynamic(() => import("@/components/MapView"), { ssr: false });

type Pt = { lat: number; lng: number; address: string; accuracy?: number };
type Est = { distanceKm: number; durationMin: number; routes: [number, number][][]; fallback: boolean; fares: Record<string, FareT> };
type Contact = { id: string; name: string; phone: string };
type RideRow = { id: string; status: string; pickupAddress: string; dropAddress: string; createdAt: string; estimateJson?: { total: number }; finalJson?: { total: number } | null; paymentMethod?: string; paymentTiming?: string; paymentStatus?: string; paidAmount?: number | null };
type PayOption = "UPI_POSTPAID" | "UPI_PREPAID" | "CASH_POSTPAID";
type TestChannelResult = { status: string; detail: string; attempts?: number; url: string };
type TestAlertState = {
  contactId: string;
  phone: string;
  reach: string;
  sms: TestChannelResult;
  whatsapp: TestChannelResult;
};

const chipTone = (s: string) => (["SENT", "DELIVERED"].includes(s) ? "ok" : s === "FAILED" ? "bad" : "mid");
const channelLabel = (s: string) =>
  s === "DELIVERED" ? "Delivered" : s === "SENT" ? "Sent" : s === "FAILED" ? "Failed" : "Not configured";

function PlaceField({ label, value, onPick, onActive, active }: { label: string; value?: Pt; onPick: (p: Pt) => void; onActive: () => void; active: boolean }) {
  const [q, setQ] = useState(value?.address || "");
  const [res, setRes] = useState<{ display_name: string; lat: string; lon: string }[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchErr, setSearchErr] = useState("");
  useEffect(() => { setQ(value?.address || ""); }, [value?.address]);

  async function search() {
    if (q.trim().length < 3 || searching) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setRes([]);
      setSearchErr("Internet connection is required to search places.");
      return;
    }
    setSearchErr("");
    setSearching(true);
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=5&countrycodes=in&q=${encodeURIComponent(q.trim())}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) throw new Error(`Search unavailable (${r.status})`);
      const rows = await r.json();
      const list = Array.isArray(rows) ? rows : [];
      setRes(list);
      if (list.length === 0) setSearchErr("No places found. Try another search or tap the map.");
    } catch {
      setRes([]);
      setSearchErr("Place search unavailable (check internet or tap the map instead).");
    } finally {
      setSearching(false);
    }
  }
  return (
    <div>
      <label>{label}</label>
      <div className="row" style={{ flexWrap: "nowrap" }}>
        <input value={q} onFocus={onActive} onChange={(e) => { setQ(e.target.value); setSearchErr(""); }} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), search())} placeholder="Search a place or tap the map" aria-label={label} />
        <button type="button" className="btn secondary" disabled={searching || q.trim().length < 3} onClick={search}>{searching ? "..." : "Search"}</button>
      </div>
      {active && <small>Tap the map to drop a pin for this field.</small>}
      {searchErr && <small style={{ color: "var(--danger)" }}>{searchErr}</small>}
      {res.length > 0 && (
        <div className="results">
          {res.map((r, i) => <button key={i} type="button" onClick={() => { onPick({ lat: +r.lat, lng: +r.lon, address: r.display_name }); setQ(r.display_name); setRes([]); setSearchErr(""); }}>{r.display_name}</button>)}
        </div>
      )}
    </div>
  );
}

export default function Passenger() {
  const router = useRouter();
  const online = useOnline();
  const [me, setMe] = useState<{ name: string } | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [channels, setChannels] = useState<PublicChannelInfo | null>(null);
  const [rides, setRides] = useState<RideRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [pickup, setPickup] = useState<Pt>(); const [drop, setDrop] = useState<Pt>();
  const [active, setActive] = useState<"pickup" | "drop">("pickup");
  const [est, setEst] = useState<Est | null>(null); const [estLoading, setEstLoading] = useState(false); const [estErr, setEstErr] = useState(""); const [estNonce, setEstNonce] = useState(0);
  const [vehicle, setVehicle] = useState("MINI");
  const [checkInMinutes, setCheckInMinutes] = useState("");
  const [payOption, setPayOption] = useState<PayOption>("UPI_POSTPAID");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);
  const [locErr, setLocErr] = useState("");
  const [locNote, setLocNote] = useState<{ text: string; warn?: boolean } | null>(null);
  const geoWatchRef = useRef<number | null>(null);
  const geoRefineTimerRef = useRef<number | null>(null);
  const geoTimeoutRef = useRef<number | null>(null);
  const [cn, setCn] = useState(""); const [cp, setCp] = useState("");
  const [testBusyId, setTestBusyId] = useState<string | null>(null);
  const [testErr, setTestErr] = useState("");
  const [testResults, setTestResults] = useState<Record<string, TestAlertState>>({});
  const [nextTestAtMs, setNextTestAtMs] = useState<number | null>(null);
  const [cooldownLeft, setCooldownLeft] = useState(0);

  const stopLocating = useCallback(() => {
    if (geoWatchRef.current !== null && typeof navigator !== "undefined" && "geolocation" in navigator) {
      navigator.geolocation.clearWatch(geoWatchRef.current);
      geoWatchRef.current = null;
    }
    if (geoRefineTimerRef.current !== null) {
      window.clearTimeout(geoRefineTimerRef.current);
      geoRefineTimerRef.current = null;
    }
    if (geoTimeoutRef.current !== null) {
      window.clearTimeout(geoTimeoutRef.current);
      geoTimeoutRef.current = null;
    }
    setLocating(false);
  }, []);
  useEffect(() => () => stopLocating(), [stopLocating]);

  useEffect(() => {
    if (!nextTestAtMs) { setCooldownLeft(0); return; }
    const update = () => {
      const rem = Math.max(0, Math.ceil((nextTestAtMs - Date.now()) / 1000));
      setCooldownLeft(rem);
      if (rem === 0) setNextTestAtMs(null);
    };
    update();
    const id = window.setInterval(update, 500);
    return () => window.clearInterval(id);
  }, [nextTestAtMs]);

  const refresh = useCallback(async () => {
    try {
      const [m, r] = await Promise.all([api("/api/me"), api<RideRow[]>("/api/rides")]);
      if (m.user.role === "ADMIN") return router.replace("/admin");
      if (m.user.role !== "PASSENGER") return router.replace("/driver");
      setMe(m.user);
      setContacts(m.contacts);
      if (m.channels) setChannels(m.channels);
      if (m.testAlertRateLimit && !m.testAlertRateLimit.allowed && m.testAlertRateLimit.nextAllowedAt) {
        setNextTestAtMs(new Date(m.testAlertRateLimit.nextAllowedAt).getTime());
      }
      setRides(r);
      setLoaded(true);
      setErr("");
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) return router.replace("/");
      setErr(e instanceof Error ? e.message : "Could not load your dashboard.");
    }
  }, [router]);
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    const onOnline = () => { refresh(); if (pickup && drop && !est) setEstNonce((n) => n + 1); };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [refresh, pickup, drop, est]);

  useEffect(() => {
    setEst(null); setEstErr("");
    if (!pickup || !drop) { setEstLoading(false); return; }
    let cancelled = false;
    setEstLoading(true);
    api("/api/fare/estimate", "POST", { pickup, drop })
      .then((d) => { if (!cancelled) { setEst(d); setEstErr(""); } })
      .catch((e) => { if (!cancelled) setEstErr(e instanceof Error ? e.message : "Could not calculate fare estimate."); })
      .finally(() => { if (!cancelled) setEstLoading(false); });
    return () => { cancelled = true; };
  }, [pickup, drop, estNonce]);

  function pin(
    lat: number,
    lng: number,
    targetSlot?: "pickup" | "drop",
    opts?: { accuracy?: number; skipReverse?: boolean; labelPrefix?: string },
  ) {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setErr("Internet connection is required to pick locations and estimate fares.");
      return;
    }
    const slot = targetSlot ?? active;
    if (!targetSlot && slot === "pickup") {
      stopLocating();
      setLocErr("");
      setLocNote(null);
    }
    const prefix = opts?.labelPrefix ?? "Pinned location";
    const fallbackAddr = `${prefix} (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
    const p: Pt = { lat, lng, address: fallbackAddr, ...(opts?.accuracy !== undefined ? { accuracy: opts.accuracy } : {}) };
    if (slot === "pickup") { setPickup(p); setActive("drop"); } else setDrop(p);

    if (opts?.skipReverse) return;

    fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=18`, { signal: AbortSignal.timeout(5000) })
      .then((res) => (res.ok ? res.json() : null))
      .then((r) => {
        if (!r?.display_name) return;
        const addr = String(r.display_name);
        if (slot === "pickup") {
          setPickup((cur) => (cur && cur.lat === lat && cur.lng === lng ? { lat, lng, address: addr, ...(cur.accuracy !== undefined ? { accuracy: cur.accuracy } : {}) } : cur));
        } else {
          setDrop((cur) => (cur && cur.lat === lat && cur.lng === lng ? { lat, lng, address: addr } : cur));
        }
      })
      .catch(() => {});
  }
  function useMyLocation() {
    if (!online || (typeof navigator !== "undefined" && !navigator.onLine)) {
      const msg = "Internet connection is required to detect your location.";
      setLocErr(msg);
      setErr(msg);
      return;
    }
    if (typeof window !== "undefined" && !window.isSecureContext) {
      const msg = "Location access requires a secure HTTPS connection. Search or tap the map instead.";
      setLocErr(msg);
      setErr(msg);
      return;
    }
    if (!("geolocation" in navigator)) {
      const msg = "Location unavailable in this browser. Search or tap the map instead.";
      setLocErr(msg);
      setErr(msg);
      return;
    }

    stopLocating();
    setErr("");
    setLocErr("");
    setLocNote(null);
    setLocating(true);

    let best: GeolocationPosition | null = null;
    let finished = false;

    const finishWithBest = () => {
      if (finished) return;
      finished = true;
      stopLocating();
      if (!best) {
        const msg = "Could not detect your current location. Check device Location settings, or search/tap the map instead.";
        setLocErr(msg);
        setErr(msg);
        return;
      }
      const { latitude, longitude, accuracy } = best.coords;
      pin(latitude, longitude, "pickup", { accuracy, labelPrefix: "Current location" });
      if (Number.isFinite(accuracy) && accuracy > 1500) {
        const km = Math.max(1.5, Math.round(accuracy / 100) / 10);
        setLocNote({
          warn: true,
          text: `Approximate location (~${km} km accuracy, network/IP based). Search your street or tap your exact pickup spot on the map if needed.`,
        });
      } else {
        const m = Number.isFinite(accuracy) && accuracy > 0 ? Math.round(accuracy) : null;
        setLocNote({
          text: m ? `Current location set (~${m} m accuracy).` : "Current location set.",
        });
      }
    };

    const failWithCode = (code: number) => {
      const msg =
        code === 1
          ? "Location permission denied. Allow location access in your browser settings, or search/tap the map."
          : code === 2
            ? "Device location unavailable. Turn on GPS / device Location services, or search/tap the map."
            : "Location request timed out. Try again or search/tap the map instead.";
      setLocErr(msg);
      setErr(msg);
    };

    geoTimeoutRef.current = window.setTimeout(() => {
      if (finished) return;
      if (best) finishWithBest();
      else {
        finished = true;
        stopLocating();
        failWithCode(3);
      }
    }, 12500);

    try {
      const watchId = navigator.geolocation.watchPosition(
        (pos) => {
          if (finished) return;
          const acc = Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : Infinity;
          const bestAcc = best && Number.isFinite(best.coords.accuracy) ? best.coords.accuracy : Infinity;
          if (!best || acc < bestAcc) {
            best = pos;
            if (acc <= 60) {
              finishWithBest();
              return;
            }
            pin(pos.coords.latitude, pos.coords.longitude, "pickup", {
              accuracy: pos.coords.accuracy,
              skipReverse: true,
              labelPrefix: "Refining current location",
            });
            if (geoRefineTimerRef.current === null) {
              geoRefineTimerRef.current = window.setTimeout(finishWithBest, 3500);
            }
          }
        },
        (geoErr) => {
          if (finished) return;
          if (best) {
            finishWithBest();
            return;
          }
          finished = true;
          stopLocating();
          failWithCode(geoErr.code);
        },
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 },
      );
      if (finished) navigator.geolocation.clearWatch(watchId);
      else geoWatchRef.current = watchId;
    } catch {
      if (!finished) {
        finished = true;
        stopLocating();
        failWithCode(2);
      }
    }
  }
  async function addContact(e: React.FormEvent) {
    e.preventDefault(); setErr("");
    try { await api("/api/contacts", "POST", { name: cn, phone: cp }); setCn(""); setCp(""); refresh(); } catch (e) { setErr((e as Error).message); }
  }
  async function sendTestAlert(contactId: string) {
    setTestErr("");
    setTestBusyId(contactId);
    try {
      const res = await api<TestAlertState & { channels?: PublicChannelInfo; nextAllowedAt?: string }>(
        "/api/contacts/test",
        "POST",
        { contactId },
      );
      setTestResults((prev) => ({ ...prev, [contactId]: res }));
      if (res.channels) setChannels(res.channels);
      setNextTestAtMs(res.nextAllowedAt ? new Date(res.nextAllowedAt).getTime() : Date.now() + 60_000);
    } catch (e) {
      setTestErr(e instanceof Error ? e.message : "Could not send test alert.");
      if (e instanceof ApiError && e.status === 429) refresh();
    } finally {
      setTestBusyId(null);
    }
  }
  async function book(pay?: { paymentMethod: "UPI" | "CASH"; paymentTiming: "PREPAID" | "POSTPAID"; prepaidConfirmed?: boolean; upiRef?: string }) {
    setErr(""); setBusy(true);
    try {
      const r = await api("/api/rides", "POST", {
        pickup, drop, vehicleType: vehicle,
        checkInMinutes: checkInMinutes ? Number(checkInMinutes) : null,
        ...(pay ?? { paymentMethod: payOption === "CASH_POSTPAID" ? "CASH" : "UPI", paymentTiming: payOption === "UPI_PREPAID" ? "PREPAID" : "POSTPAID" }),
      });
      router.push(`/ride/${r.id}`);
    }
    catch (e) { setErr((e as Error).message); setBusy(false); }
  }
  async function cancelRide(id: string) {
    if (!confirm("Cancel this ride?")) return;
    setErr("");
    try { await api(`/api/rides/${id}/status`, "POST", { to: "CANCELLED" }); refresh(); }
    catch (e) { setErr((e as Error).message); }
  }

  const liveRide = rides.find((r) => ["REQUESTED", "ACCEPTED", "ARRIVED", "STARTED", "COMPLETION_CHECK"].includes(r.status));
  const mapMarkers = [
    pickup && { pos: [pickup.lat, pickup.lng] as [number, number], color: "#0B7A75", label: "Pickup", ...(pickup.accuracy ? { accuracy: pickup.accuracy } : {}) },
    drop && { pos: [drop.lat, drop.lng] as [number, number], color: "#C8102E", label: "Drop" },
  ].filter(Boolean) as { pos: [number, number]; color: string; label: string; accuracy?: number }[];

  return (
    <>
      <TopBar name={me?.name} home="/passenger" />
      <main className="page">
        {!online && (
          <div className="banner amber row split" role="status">
            <span>Internet connection is required to detect your location, calculate fares, and book a ride.</span>
            <button type="button" className="btn secondary sm" onClick={() => { refresh(); if (pickup && drop) setEstNonce((n) => n + 1); }}>Retry</button>
          </div>
        )}
        {liveRide && (
          <div className="banner amber row split">
            <span>You have a ride in progress ({liveRide.status}).</span>
            <span className="row">
              <Link className="btn secondary" href={`/ride/${liveRide.id}`}>Open ride</Link>
              <button type="button" className="btn danger" disabled={!online} onClick={() => cancelRide(liveRide.id)}>Cancel ride</button>
            </span>
          </div>
        )}
        <div className="cols">
          <section>
            <div className="card">
              <h2>Where to?</h2>
              <PlaceField label="Pickup" value={pickup} onPick={(p) => { stopLocating(); setLocErr(""); setLocNote(null); setPickup(p); setActive("drop"); }} onActive={() => setActive("pickup")} active={active === "pickup"} />
              <div className="row" style={{ marginTop: ".4rem" }}>
                <button type="button" className="btn secondary" disabled={!online || locating} onClick={useMyLocation}>
                  {locating ? "Locating..." : "Use my location"}
                </button>
                {locating && (
                  <button type="button" className="btn secondary sm" onClick={stopLocating}>
                    Cancel
                  </button>
                )}
              </div>
              {locErr && <small role="alert" style={{ display: "block", marginTop: ".35rem", color: "var(--danger)" }}>{locErr}</small>}
              {!locErr && locNote && (
                <small role="status" style={{ display: "block", marginTop: ".35rem", color: locNote.warn ? "#9A5B00" : "#0B7A75" }}>
                  {locNote.text}
                </small>
              )}
              <PlaceField label="Drop" value={drop} onPick={setDrop} onActive={() => setActive("drop")} active={active === "drop"} />
              <small className="muted" style={{ marginTop: ".6rem" }}>
                Tip: tap 5 times quickly anywhere to send SOS quietly
              </small>
            </div>
            <div className="map"><MapView height={300} onPick={pin} markers={mapMarkers} routes={est ? est.routes.map((c, i) => ({ coords: c, color: i === 0 ? "#2457D6" : "#8FA3D9", dashed: i > 0 })) : []} fitKey={`${pickup?.lat ?? ""},${pickup?.lng ?? ""}|${drop?.lat ?? ""},${drop?.lng ?? ""}|${est ? 1 : 0}`} /></div>
          </section>
          <section>
            {est ? (
              <div className="card">
                <h2>Choose a ride</h2>
                <p className="muted">{est.distanceKm} km, about {est.durationMin} min{est.fallback ? " (routing service unavailable, straight-line estimate)" : ""}</p>
                {Object.entries(est.fares).map(([k, f]) => (
                  <button key={k} className="vehicle" aria-pressed={vehicle === k} onClick={() => setVehicle(k)}>
                    <span><strong>{k[0] + k.slice(1).toLowerCase()}</strong></span><strong>{inr(f.total)}</strong>
                  </button>
                ))}
                <h2 style={{ marginTop: "1rem" }}>How this fare is calculated</h2>
                <FareBreakdown fare={est.fares[vehicle]} />
                <small>The final fare uses the distance actually driven and any waiting time. You will see both side by side after the ride.</small>
                <h2 style={{ marginTop: "1rem" }}>Payment method</h2>
                <button type="button" className="vehicle" aria-pressed={payOption === "UPI_PREPAID"} onClick={() => setPayOption("UPI_PREPAID")}>
                  <span><strong>UPI — Pay before ride</strong><small>Previously paid upfront before trip starts</small></span>
                  <strong>{inr(est.fares[vehicle].total)}</strong>
                </button>
                <button type="button" className="vehicle" aria-pressed={payOption === "UPI_POSTPAID"} onClick={() => setPayOption("UPI_POSTPAID")}>
                  <span><strong>UPI — Pay after ride</strong><small>Pay final fare via any UPI app once ride ends</small></span>
                  <span>After ride</span>
                </button>
                <button type="button" className="vehicle" aria-pressed={payOption === "CASH_POSTPAID"} onClick={() => setPayOption("CASH_POSTPAID")}>
                  <span><strong>Cash — Pay after ride</strong><small>Pay driver in cash when trip ends</small></span>
                  <span>Cash</span>
                </button>
                <label htmlFor="checkin-pre">Check-in safety timer (optional)</label>
                <select id="checkin-pre" value={checkInMinutes} onChange={(e) => setCheckInMinutes(e.target.value)}>
                  <option value="">Off</option>
                  <option value="10">Check in by +10 minutes</option>
                  <option value="15">Check in by +15 minutes</option>
                  <option value="30">Check in by +30 minutes</option>
                  <option value="45">Check in by +45 minutes</option>
                  <option value="60">Check in by +1 hour</option>
                  <option value="120">Check in by +2 hours</option>
                  <option value="180">Check in by +3 hours</option>
                </select>
                <small>If your trip has not finished by this time, Smart Ride checks that you are safe.</small>
                {err && <p className="err" role="alert">{err}</p>}
                {payOption === "UPI_PREPAID" ? (
                  <UpiPaymentBox
                    amount={est.fares[vehicle].total}
                    upiId={PLATFORM_UPI_ID}
                    payeeName="Smart Ride"
                    note="Smart Ride upfront cab fare"
                    confirmLabel={`I paid ${inr(est.fares[vehicle].total)} via UPI — Book ride`}
                    disabled={!online || !!liveRide || contacts.length === 0}
                    busy={busy}
                    onConfirm={(upiRef) => book({ paymentMethod: "UPI", paymentTiming: "PREPAID", prepaidConfirmed: true, upiRef })}
                  />
                ) : (
                  <button className="btn" style={{ marginTop: ".8rem" }} disabled={!online || busy || !!liveRide || contacts.length === 0} onClick={() => book()}>Book {vehicle[0] + vehicle.slice(1).toLowerCase()}</button>
                )}
                {contacts.length === 0 && <p className="err">Add a trusted contact below before booking.</p>}
              </div>
            ) : (
              <div className="card">
                <p className="muted">{estLoading ? "Calculating route and fare estimate..." : "Choose pickup and drop to see an itemised fare before you book."}</p>
                {estErr && (
                  <div className="row">
                    <p className="err" style={{ margin: 0 }}>{estErr}</p>
                    {pickup && drop && <button type="button" className="btn secondary sm" onClick={() => setEstNonce((n) => n + 1)}>Retry</button>}
                  </div>
                )}
                {err && !estErr && (
                  <div className="row">
                    <p className="err" style={{ margin: 0 }}>{err}</p>
                    {isConnectionError({ message: err }) || !loaded ? <button type="button" className="btn secondary sm" onClick={refresh}>Retry</button> : null}
                  </div>
                )}
              </div>
            )}

            <div className="card warn">
              <h2>Trusted contacts ({contacts.length}/5)</h2>
              <p className="muted" style={{ marginBottom: ".4rem" }}>
                Alerts are sent automatically <strong>by Smart Ride&apos;s server</strong> using the site&apos;s SMS and WhatsApp numbers (never from your personal WhatsApp or SIM). Ask each contact to save these numbers so alerts are recognised:
              </p>
              {channels && (
                <div style={{ marginBottom: ".65rem", padding: ".55rem .65rem", background: "#F8FAFB", border: "1px solid var(--line)", borderRadius: 4, fontSize: ".88rem" }}>
                  <div>
                    <strong>Site SMS number:</strong>{" "}
                    {channels.smsFrom ? <code>{channels.smsFrom}</code> : channels.smsViaMessagingService ? "Configured via Twilio Messaging Service" : "Not configured yet (site owner: DEPLOY.md Step 6)"}
                  </div>
                  <div>
                    <strong>Site WhatsApp number:</strong>{" "}
                    {channels.whatsappFrom ? <code>{channels.whatsappFrom}</code> : channels.whatsappConfigured ? "Configured via Meta WhatsApp Cloud API" : "Not configured yet (site owner: DEPLOY.md Step 6)"}
                  </div>
                  <small style={{ marginTop: ".3rem" }}>
                    {channels.isSandboxWhatsapp || channels.whatsappJoinCode
                      ? `Twilio WhatsApp Sandbox: each contact must first send "${channels.whatsappJoinCode ?? "join <sandbox-code>"}" to ${channels.whatsappFrom ?? "the site WhatsApp number"} before WhatsApp alerts arrive.`
                      : "If using the Twilio WhatsApp Sandbox, each contact must first send the sandbox join code to the site WhatsApp number."}
                  </small>
                </div>
              )}
              {testErr && <p className="err" role="alert">{testErr}</p>}
              <ul className="list">{contacts.map((c) => {
                const t = testResults[c.id];
                const testingThis = testBusyId === c.id;
                return (
                  <li key={c.id}>
                    <div className="row split">
                      <span>{c.name}<small>{c.phone}</small></span>
                      <span className="row" style={{ gap: ".4rem" }}>
                        <button
                          type="button"
                          className="btn secondary sm"
                          disabled={!online || !!testBusyId || cooldownLeft > 0}
                          onClick={() => sendTestAlert(c.id)}
                        >
                          {testingThis ? "Sending test..." : cooldownLeft > 0 ? `Wait ${cooldownLeft}s` : "Send test alert"}
                        </button>
                        <button className="btn secondary sm" disabled={!online} onClick={async () => { await api(`/api/contacts?id=${c.id}`, "DELETE"); refresh(); }}>Remove</button>
                      </span>
                    </div>
                    {t && (
                      <div style={{ marginTop: ".4rem", padding: ".45rem .55rem", background: "#F8FAFB", borderRadius: 4, fontSize: ".85rem" }}>
                        <div className="row" style={{ gap: ".4rem", marginBottom: ".2rem" }}>
                          <span className={`chip ${chipTone(t.sms.status)}`}>SMS: {channelLabel(t.sms.status)}</span>
                          <span className={`chip ${chipTone(t.whatsapp.status)}`}>WhatsApp: {channelLabel(t.whatsapp.status)}</span>
                        </div>
                        <small>{t.sms.detail} · {t.whatsapp.detail}</small>
                      </div>
                    )}
                  </li>
                );
              })}</ul>
              <form onSubmit={addContact}>
                <label htmlFor="cn">Name</label><input id="cn" value={cn} onChange={(e) => setCn(e.target.value)} required />
                <label htmlFor="cp">Phone</label><input id="cp" inputMode="tel" placeholder="+919876543210" value={cp} onChange={(e) => setCp(e.target.value)} required />
                <small style={{ marginTop: ".35rem" }}>Save the site SMS &amp; WhatsApp numbers above with your contact, then press Send test alert before riding.</small>
                <button className="btn" style={{ marginTop: ".6rem" }} disabled={!online}>Add contact</button>
              </form>
            </div>

            <div className="card">
              <h2>Your rides</h2>
              {!loaded ? <p className="muted">Loading rides...</p> : rides.length === 0 ? <p className="muted">No rides yet.</p> : (
                <ul className="list">{rides.map((r) => {
                  const pay = paymentSummary(r);
                  return (
                    <li key={r.id}>
                      <Link href={`/ride/${r.id}`}>{r.pickupAddress.split(",")[0]} to {r.dropAddress.split(",")[0]}</Link>{" "}
                      <span className="chip">{r.status}</span>{" "}
                      <span className={`chip ${pay.status === "PAID" ? "ok" : pay.status === "REFUND_DUE" ? "mid" : ""}`}>{pay.label}</span>
                    </li>
                  );
                })}</ul>
              )}
            </div>
          </section>
        </div>
      </main>
    </>
  );
}
