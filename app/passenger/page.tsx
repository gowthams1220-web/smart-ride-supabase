"use client";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import TopBar from "@/components/TopBar";
import FareBreakdown, { FareT } from "@/components/FareBreakdown";
import UpiPaymentBox from "@/components/UpiPaymentBox";
import { ApiError, api, inr, isConnectionError, useOnline } from "@/lib/client";
import { PLATFORM_UPI_ID, paymentSummary } from "@/lib/upi";

const MapView = dynamic(() => import("@/components/MapView"), { ssr: false });

type Pt = { lat: number; lng: number; address: string };
type Est = { distanceKm: number; durationMin: number; routes: [number, number][][]; fallback: boolean; fares: Record<string, FareT> };
type Contact = { id: string; name: string; phone: string };
type RideRow = { id: string; status: string; pickupAddress: string; dropAddress: string; createdAt: string; estimateJson?: { total: number }; finalJson?: { total: number } | null; paymentMethod?: string; paymentTiming?: string; paymentStatus?: string; paidAmount?: number | null };
type PayOption = "UPI_POSTPAID" | "UPI_PREPAID" | "CASH_POSTPAID";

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
  const [rides, setRides] = useState<RideRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [pickup, setPickup] = useState<Pt>(); const [drop, setDrop] = useState<Pt>();
  const [active, setActive] = useState<"pickup" | "drop">("pickup");
  const [est, setEst] = useState<Est | null>(null); const [estLoading, setEstLoading] = useState(false); const [estErr, setEstErr] = useState(""); const [estNonce, setEstNonce] = useState(0);
  const [vehicle, setVehicle] = useState("MINI");
  const [payOption, setPayOption] = useState<PayOption>("UPI_POSTPAID");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const [cn, setCn] = useState(""); const [cp, setCp] = useState("");

  const refresh = useCallback(async () => {
    try {
      const [m, r] = await Promise.all([api("/api/me"), api<RideRow[]>("/api/rides")]);
      if (m.user.role !== "PASSENGER") return router.replace("/driver");
      setMe(m.user); setContacts(m.contacts); setRides(r); setLoaded(true); setErr("");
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

  function pin(lat: number, lng: number) {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setErr("Internet connection is required to pick locations and estimate fares.");
      return;
    }
    const slot = active;
    const fallbackAddr = `Pinned location (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
    const p = { lat, lng, address: fallbackAddr };
    if (slot === "pickup") { setPickup(p); setActive("drop"); } else setDrop(p);

    fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}`, { signal: AbortSignal.timeout(3000) })
      .then((res) => (res.ok ? res.json() : null))
      .then((r) => {
        if (!r?.display_name) return;
        const enriched = { lat, lng, address: String(r.display_name) };
        if (slot === "pickup") setPickup((cur) => (cur && cur.lat === lat && cur.lng === lng ? enriched : cur));
        else setDrop((cur) => (cur && cur.lat === lat && cur.lng === lng ? enriched : cur));
      })
      .catch(() => {});
  }
  function useMyLocation() {
    if (!online || (typeof navigator !== "undefined" && !navigator.onLine)) {
      setErr("Internet connection is required to detect your location.");
      return;
    }
    if (!("geolocation" in navigator)) { setErr("Location unavailable in this browser. Search or tap the map instead."); return; }
    navigator.geolocation.getCurrentPosition(
      (p) => { setErr(""); setActive("pickup"); pin(p.coords.latitude, p.coords.longitude); },
      () => setErr("Location permission denied. Search or tap the map instead."),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 },
    );
  }
  async function addContact(e: React.FormEvent) {
    e.preventDefault(); setErr("");
    try { await api("/api/contacts", "POST", { name: cn, phone: cp }); setCn(""); setCp(""); refresh(); } catch (e) { setErr((e as Error).message); }
  }
  async function book(pay?: { paymentMethod: "UPI" | "CASH"; paymentTiming: "PREPAID" | "POSTPAID"; prepaidConfirmed?: boolean; upiRef?: string }) {
    setErr(""); setBusy(true);
    try {
      const r = await api("/api/rides", "POST", {
        pickup, drop, vehicleType: vehicle,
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

  const liveRide = rides.find((r) => ["REQUESTED", "ACCEPTED", "ARRIVED", "STARTED"].includes(r.status));
  const mapMarkers = [pickup && { pos: [pickup.lat, pickup.lng] as [number, number], color: "#0B7A75", label: "Pickup" }, drop && { pos: [drop.lat, drop.lng] as [number, number], color: "#C8102E", label: "Drop" }].filter(Boolean) as { pos: [number, number]; color: string; label: string }[];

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
              <PlaceField label="Pickup" value={pickup} onPick={(p) => { setPickup(p); setActive("drop"); }} onActive={() => setActive("pickup")} active={active === "pickup"} />
              <button type="button" className="btn secondary" style={{ marginTop: ".4rem" }} disabled={!online} onClick={useMyLocation}>Use my location</button>
              <PlaceField label="Drop" value={drop} onPick={setDrop} onActive={() => setActive("drop")} active={active === "drop"} />
            </div>
            <div className="map"><MapView height={300} onPick={pin} markers={mapMarkers} routes={est ? est.routes.map((c, i) => ({ coords: c, color: i === 0 ? "#2457D6" : "#8FA3D9", dashed: i > 0 })) : []} fitKey={`${pickup?.lat}${drop?.lat}${est ? 1 : 0}`} /></div>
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
              <p className="muted">They get your live trip link, SOS alerts, and can ask for police or an ambulance.</p>
              <ul className="list">{contacts.map((c) => (
                <li key={c.id} className="row split"><span>{c.name}<small>{c.phone}</small></span>
                  <button className="btn secondary" disabled={!online} onClick={async () => { await api(`/api/contacts?id=${c.id}`, "DELETE"); refresh(); }}>Remove</button></li>
              ))}</ul>
              <form onSubmit={addContact}>
                <label htmlFor="cn">Name</label><input id="cn" value={cn} onChange={(e) => setCn(e.target.value)} required />
                <label htmlFor="cp">Phone</label><input id="cp" inputMode="tel" placeholder="+919876543210" value={cp} onChange={(e) => setCp(e.target.value)} required />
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
