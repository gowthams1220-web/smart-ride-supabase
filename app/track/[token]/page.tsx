"use client";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useState } from "react";
import HoldButton from "@/components/HoldButton";
import MapAppLinks from "@/components/MapAppLinks";
import { ago, api, isConnectionError, useOnline, usePoll } from "@/lib/client";
import { safetyReasonText } from "@/lib/safetyChecks";

const MapView = dynamic(() => import("@/components/MapView"), { ssr: false });
type LocP = { lat: number; lng: number; accuracy: number | null; speed?: number | null; at: string; source?: string };
type Esc = { service: string; status: string; provider: string; message: string; at: string; reference?: string | null };
type T = {
  contactName: string;
  ride: {
    id: string; status: string; sosState: string; deviationState: string; safetyReason?: string | null;
    passenger: { name: string; phone: string | null };
    driver: { name: string; phone: string | null; vehicleModel: string | null; vehicleColor: string | null; vehiclePlate: string | null; vehicleType?: string | null; photo?: string | null } | null;
    pickup: string; drop: string; pickupLat: number; pickupLng: number; dropLat: number; dropLng: number; route: [number, number][];
  };
  location: LocP | null;
  driverLocation?: LocP | null;
  passengerLocation?: LocP | null;
  distanceToDropKm?: number | null;
  estimatedMinLeft?: number | null;
  trail: { lat: number; lng: number }[]; canEscalate: boolean; escalations: Esc[];
};
type Result = { service: string; status: string; message: string; provider: string; reference?: string; dial: { number: string; label: string } };
const chip = (s: string) => (s === "FORWARDED" ? "ok" : s === "FAILED" ? "bad" : "mid");
const trackCacheKey = (token: string) => `sr_track_cache_${token}`;

function readTrackCache(token: string): T | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(trackCacheKey(token));
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeTrackCache(token: string, data: T) {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(trackCacheKey(token), JSON.stringify(data));
  } catch {
    // Ignore storage quota errors.
  }
}

export default function Track({ params }: { params: { token: string } }) {
  const { data: liveData, error, slowNetwork, reload } = usePoll<T>(`/api/track/${params.token}`, 3000);
  const online = useOnline();
  const [cachedData, setCachedData] = useState<T | null>(null);
  const [followLive, setFollowLive] = useState(true);
  const [fitNonce, setFitNonce] = useState(0);
  const [choose, setChoose] = useState(false);
  const [pending, setPending] = useState<"POLICE" | "AMBULANCE" | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);

  useEffect(() => {
    setCachedData(readTrackCache(params.token));
  }, [params.token]);

  useEffect(() => {
    if (liveData) {
      setCachedData(liveData);
      writeTrackCache(params.token, liveData);
    }
  }, [liveData, params.token]);

  const data = liveData ?? cachedData;

  if (error && !data) {
    return (
      <main className="page" style={{ maxWidth: 560 }}>
        <h1>{isConnectionError(error) ? "Network connection lost" : "Tracking unavailable"}</h1>
        <p className="err">{error.message}</p>
        <div className="row">
          <button type="button" className="btn" onClick={reload}>Retry now</button>
          <Link href="/" className="btn secondary">Back to Smart Ride</Link>
        </div>
      </main>
    );
  }
  if (!data) return <main className="page"><p>Loading</p></main>;
  const connDown = !online || isConnectionError(error);
  const { ride, location: loc } = data;
  const sos = ["ACTIVE", "ESCALATED_POLICE", "ESCALATED_AMBULANCE"].includes(ride.sosState);
  const dev = ride.deviationState === "CONTACTS_ALERTED";

  const ageS = loc ? Math.max(0, Math.round((Date.now() - new Date(loc.at).getTime()) / 1000)) : null;
  const speedKmh = loc?.speed != null && Number.isFinite(loc.speed) && loc.speed > 0.2 ? Math.round(loc.speed * 3.6) : null;
  const freshness =
    ageS === null
      ? { cls: "mid", label: "Waiting for GPS" }
      : ageS <= 20
        ? { cls: "ok", label: `Live · ${ago(loc!.at)}` }
        : ageS <= 60
          ? { cls: "mid", label: `Delayed · ${ago(loc!.at)}` }
          : { cls: "bad", label: `No update > 1 min (${ago(loc!.at)})` };

  async function confirm() {
    if (!pending) return;
    setBusy(true); setErr("");
    try { setResult(await api<Result>(`/api/track/${params.token}/escalate`, "POST", { service: pending, confirmed: true })); setPending(null); setChoose(false); reload(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  const banner = sos
    ? { c: "red pulse", t: `SOS: ${ride.passenger.name} may need help right now.` }
    : dev
      ? { c: "amber", t: `Possible risk (${safetyReasonText(ride.safetyReason)}): ${ride.passenger.name} did not confirm they are safe. Not a confirmed emergency. Try calling them first.` }
      : ride.status === "COMPLETION_CHECK"
        ? { c: "amber", t: `Driver ended the trip — waiting for ${ride.passenger.name} to confirm safety.` }
        : ride.sosState === "CANCELLED"
          ? { c: "green", t: `${ride.passenger.name} cancelled the SOS and says they are safe.` }
          : ["COMPLETED", "CANCELLED"].includes(ride.status)
            ? { c: "", t: "This trip has ended." }
            : { c: "green", t: `${ride.passenger.name} is on a trip. Live tracking active.` };

  const followPos: [number, number] | null = loc ? [loc.lat, loc.lng] : null;
  const markers = [
    { pos: [ride.pickupLat, ride.pickupLng] as [number, number], color: "#0B7A75", label: "Pickup", radius: 6 },
    { pos: [ride.dropLat, ride.dropLng] as [number, number], color: "#C8102E", label: "Drop", radius: 6 },
    ...(data.driverLocation
      ? [{ pos: [data.driverLocation.lat, data.driverLocation.lng] as [number, number], color: "#2457D6", label: `Cab (${ago(data.driverLocation.at)})`, accuracy: data.driverLocation.accuracy ?? undefined }]
      : []),
    ...(data.passengerLocation
      ? [{ pos: [data.passengerLocation.lat, data.passengerLocation.lng] as [number, number], color: sos ? "#C8102E" : "#FFB400", label: `${ride.passenger.name} (${ago(data.passengerLocation.at)})`, accuracy: data.passengerLocation.accuracy ?? undefined }]
      : []),
    ...(!data.driverLocation && !data.passengerLocation && loc
      ? [{ pos: [loc.lat, loc.lng] as [number, number], color: sos ? "#C8102E" : "#FFB400", label: `${loc.source === "DRIVER" ? "Cab" : ride.passenger.name} (${ago(loc.at)})`, accuracy: loc.accuracy ?? undefined }]
      : []),
  ];

  return (
    <>
      <header className="top">
        <Link href="/" className="brand">Smart Ride</Link>
        <Link href="/" className="link">Leave tracking page</Link>
      </header>
      <main className="page" style={{ maxWidth: 760 }}>
        <div className="row split" style={{ marginBottom: ".6rem" }}>
          <p className="muted" style={{ margin: 0 }}>Smart Ride tracking for {data.contactName}</p>
          <Link href="/" className="btn secondary">Back to Smart Ride</Link>
        </div>
        <h1>{ride.passenger.name}&apos;s trip</h1>
        {connDown && (
          <div className="banner amber row split" role="status">
            <span>Low / lost internet connection — showing last received coordinates. Reconnecting automatically.</span>
            <button type="button" className="btn secondary sm" onClick={reload}>Retry</button>
          </div>
        )}
        {!connDown && slowNetwork && (
          <small className="muted" style={{ marginBottom: ".4rem" }}>Slow internet detected — tracking interval adapted automatically.</small>
        )}
        <div className={`banner ${banner.c}`} role="status">{banner.t}</div>

        <div className="row split" style={{ marginBottom: ".45rem" }}>
          <span className="row" style={{ gap: ".4rem" }}>
            <span className={`chip ${freshness.cls}`}>{freshness.label}</span>
            {speedKmh !== null && <span className="chip">{speedKmh} km/h</span>}
            {data.distanceToDropKm != null && <span className="chip">{data.distanceToDropKm} km to drop</span>}
            {data.estimatedMinLeft != null && <span className="chip">~{data.estimatedMinLeft} min left</span>}
          </span>
          <span className="row" style={{ gap: ".35rem" }}>
            <button type="button" className="btn secondary sm" onClick={() => setFollowLive((f) => !f)}>
              {followLive ? "Auto-follow: ON" : "Auto-follow: OFF"}
            </button>
            <button type="button" className="btn secondary sm" onClick={() => { setFollowLive(true); setFitNonce((n) => n + 1); }}>
              Fit route
            </button>
          </span>
        </div>

        <div className="map">
          <MapView
            height={340}
            fitKey={`${ride.id}-${ride.status}-${loc ? "L" : "N"}-${fitNonce}`}
            followPos={followPos}
            follow={followLive}
            routes={[{ coords: ride.route, color: "#2457D6", weight: 4 }, { coords: data.trail.map((t) => [t.lat, t.lng] as [number, number]), color: "#FFB400" }]}
            markers={markers}
          />
        </div>
        <div className="card">
          <h2>Live location</h2>
          {loc ? (
            <>
              <p style={{ margin: 0 }}>
                {loc.lat.toFixed(5)}, {loc.lng.toFixed(5)}
                <br />
                Updated <strong>{ago(loc.at)}</strong>
                {loc.source ? ` (${loc.source === "DRIVER" ? "cab GPS" : "passenger GPS"})` : ""}
                {loc.accuracy ? `, ±${Math.round(loc.accuracy)} m` : ""}
                {speedKmh !== null ? ` · ${speedKmh} km/h` : ""}
                {data.distanceToDropKm != null ? ` · ${data.distanceToDropKm} km to drop` : ""}
              </p>
              <MapAppLinks lat={loc.lat} lng={loc.lng} label={`${ride.passenger.name} — Smart Ride`} timeIso={loc.at} />
            </>
          ) : (
            <>
              <p className="muted" style={{ margin: 0 }}>Waiting for live GPS signal (auto-refreshes every 3 seconds).</p>
              <small style={{ marginTop: ".4rem" }}>Pickup pin while waiting:</small>
              <MapAppLinks lat={ride.pickupLat} lng={ride.pickupLng} label={`Pickup: ${ride.pickup}`} compact />
            </>
          )}
          {ageS !== null && ageS > 60 && (
            <p className="err" style={{ marginBottom: 0 }}>
              No GPS update for over a minute (passenger may be in a no-internet area — check SMS or try calling them).
            </p>
          )}
        </div>
        <div className="card">
          <h2>Ride &amp; verified cab details</h2>
          {ride.driver && (
            <div className="verify-box" style={{ marginBottom: ".65rem" }}>
              {ride.driver.photo && (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img className="driver-photo" src={ride.driver.photo} alt={`Driver ${ride.driver.name}`} />
              )}
              <div>
                <strong>{ride.driver.name}</strong> {ride.driver.phone && <a href={`tel:${ride.driver.phone}`}>{ride.driver.phone}</a>}
                <div>{ride.driver.vehicleColor ?? ""} {ride.driver.vehicleModel ?? ""} {ride.driver.vehicleType ? `(${ride.driver.vehicleType})` : ""}</div>
                {ride.driver.vehiclePlate && <span className="plate-large">{ride.driver.vehiclePlate}</span>}
              </div>
            </div>
          )}
          <table className="tbl"><tbody>
            <tr><th>Passenger</th><td>{ride.passenger.name} {ride.passenger.phone && <a href={`tel:${ride.passenger.phone}`}>{ride.passenger.phone}</a>}</td></tr>
            <tr><th>Driver</th><td>{ride.driver ? <>{ride.driver.name} {ride.driver.phone && <a href={`tel:${ride.driver.phone}`}>{ride.driver.phone}</a>}</> : "Not assigned"}</td></tr>
            <tr><th>Vehicle</th><td>{ride.driver ? `${ride.driver.vehicleColor ?? ""} ${ride.driver.vehicleModel ?? ""} ${ride.driver.vehiclePlate ?? ""}` : "-"}</td></tr>
            <tr><th>Route</th><td>{ride.pickup}<br />to {ride.drop}</td></tr>
            <tr><th>Ride ID</th><td>{ride.id}</td></tr>
          </tbody></table>
        </div>

        {(sos || dev) && (
          <div className="card alert" style={{ textAlign: "center" }}>
            <h2>Need emergency services?</h2>
            <HoldButton tone="danger" label="Hold to escalate" hint="Hold for 2 seconds, then choose Police or Ambulance." holdMs={2000} onComplete={() => { setErr(""); setResult(null); setChoose(true); }} disabled={!data.canEscalate} />
          </div>
        )}

        {result && (
          <div className="card alert" role="status">
            <h2>{result.service === "POLICE" ? "Police" : "Ambulance"} request: <span className={`chip ${chip(result.status)}`}>{result.status.replace("_", " ")}</span></h2>
            <p>{result.message}</p>
            {result.reference && <small>Reference {result.reference}</small>}
            {result.status !== "FORWARDED" && <a className="btn danger" href={`tel:${result.dial.number}`}>{result.dial.label}</a>}
          </div>
        )}
        {data.escalations.length > 0 && (
          <div className="card"><h2>Emergency requests so far</h2><ul className="list">{data.escalations.map((e, i) => <li key={i}><strong>{e.service}</strong> <span className={`chip ${chip(e.status)}`}>{e.status.replace("_", " ")}</span><small>{e.provider}, {ago(e.at)}</small></li>)}</ul></div>
        )}

        {choose && (
          <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="ch">
            <div className="modal red">
              {!pending ? (<>
                <h2 id="ch">Who should be contacted?</h2>
                <p className="muted">We will send {ride.passenger.name}&apos;s details, vehicle number and latest location.</p>
                <div className="row"><button className="btn danger" onClick={() => setPending("POLICE")}>Police</button><button className="btn danger" onClick={() => setPending("AMBULANCE")}>Ambulance</button><button className="btn secondary" onClick={() => setChoose(false)}>Cancel</button></div>
              </>) : (<>
                <h2 id="ch">Send {pending === "POLICE" ? "police" : "ambulance"} request?</h2>
                <p>Includes passenger and driver names and phone numbers, vehicle registration, ride ID, and the latest location with its time.</p>
                {err && <p className="err" role="alert">{err}</p>}
                <div className="row"><button className="btn danger" disabled={busy} onClick={confirm}>Yes, send now</button><button className="btn secondary" onClick={() => setPending(null)}>Back</button></div>
              </>)}
            </div>
          </div>
        )}
      </main>
    </>
  );
}
