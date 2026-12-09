"use client";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useState } from "react";
import HoldButton from "@/components/HoldButton";
import MapAppLinks from "@/components/MapAppLinks";
import { ago, api, isConnectionError, useOnline, usePoll } from "@/lib/client";

const MapView = dynamic(() => import("@/components/MapView"), { ssr: false });
type Esc = { service: string; status: string; provider: string; message: string; at: string; reference?: string | null };
type T = {
  contactName: string;
  ride: { id: string; status: string; sosState: string; deviationState: string; passenger: { name: string; phone: string | null }; driver: { name: string; phone: string | null; vehicleModel: string | null; vehicleColor: string | null; vehiclePlate: string | null } | null; pickup: string; drop: string; pickupLat: number; pickupLng: number; dropLat: number; dropLng: number; route: [number, number][] };
  location: { lat: number; lng: number; accuracy: number | null; at: string; source?: string } | null;
  trail: { lat: number; lng: number }[]; canEscalate: boolean; escalations: Esc[];
};
type Result = { service: string; status: string; message: string; provider: string; reference?: string; dial: { number: string; label: string } };
const chip = (s: string) => (s === "FORWARDED" ? "ok" : s === "FAILED" ? "bad" : "mid");

export default function Track({ params }: { params: { token: string } }) {
  const { data, error, reload } = usePoll<T>(`/api/track/${params.token}`, 3000);
  const online = useOnline();
  const [choose, setChoose] = useState(false);
  const [pending, setPending] = useState<"POLICE" | "AMBULANCE" | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);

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

  async function confirm() {
    if (!pending) return;
    setBusy(true); setErr("");
    try { setResult(await api<Result>(`/api/track/${params.token}/escalate`, "POST", { service: pending, confirmed: true })); setPending(null); setChoose(false); reload(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  const banner = sos ? { c: "red pulse", t: `SOS: ${ride.passenger.name} may need help right now.` }
    : dev ? { c: "amber", t: `Possible route deviation. ${ride.passenger.name} did not confirm they are safe. This is not a confirmed emergency. Try calling them first.` }
    : ride.sosState === "CANCELLED" ? { c: "green", t: `${ride.passenger.name} cancelled the SOS and says they are safe.` }
    : ["COMPLETED", "CANCELLED"].includes(ride.status) ? { c: "", t: "This trip has ended." } : { c: "green", t: `${ride.passenger.name} is on a trip. No alerts.` };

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
            <span>Network connection interrupted — showing last known location, reconnecting...</span>
            <button type="button" className="btn secondary sm" onClick={reload}>Retry</button>
          </div>
        )}
      <div className={`banner ${banner.c}`} role="status">{banner.t}</div>

      <div className="map">
        <MapView height={340} fitKey={`${ride.id}-${ride.status}-${loc ? "L" : "N"}`}
          routes={[{ coords: ride.route, color: "#2457D6", weight: 4 }, { coords: data.trail.map((t) => [t.lat, t.lng] as [number, number]), color: "#FFB400" }]}
          markers={[
            { pos: [ride.pickupLat, ride.pickupLng], color: "#0B7A75", label: "Pickup", radius: 6 },
            { pos: [ride.dropLat, ride.dropLng], color: "#C8102E", label: "Drop", radius: 6 },
            ...(loc ? [{ pos: [loc.lat, loc.lng] as [number, number], color: sos ? "#C8102E" : "#FFB400", label: `${loc.source === "DRIVER" ? "Cab" : ride.passenger.name} (${ago(loc.at)})`, accuracy: loc.accuracy ?? undefined }] : []),
          ]} />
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
              {loc.accuracy ? `, accurate to about ${Math.round(loc.accuracy)} m` : ""} · auto-refreshes every 3s.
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
        {loc && Date.now() - new Date(loc.at).getTime() > 60000 && <p className="err">This location is more than a minute old. The phone may be offline.</p>}
      </div>
      <div className="card">
        <h2>Ride details</h2>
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
            {!pending && err && <p className="err">{err}</p>}
          </div>
        </div>
      )}
    </main>
    </>
  );
}
