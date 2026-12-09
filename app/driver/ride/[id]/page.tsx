"use client";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import TopBar from "@/components/TopBar";
import { api, ago, inr, isConnectionError, useOnline, usePinger, usePoll } from "@/lib/client";
import { detourDirection, distToPolyline, haversine, moveMeters, moveToward, LatLng } from "@/lib/geo";
import { paymentSummary } from "@/lib/upi";

const MapView = dynamic(() => import("@/components/MapView"), { ssr: false });
type V = {
  ride: { id: string; status: string; deviationState: string; devScore: number | null; pickupLat: number; pickupLng: number; dropLat: number; dropLng: number; routeJson: LatLng[]; altRoutesJson: LatLng[][]; estimateJson?: { total: number }; finalJson?: { total: number } | null; paymentMethod?: string; paymentTiming?: string; paymentStatus?: string; paidAmount?: number | null; upiRef?: string | null; passenger: { name: string; phone: string | null }; driver?: { name: string } | null };
  driverPing: { lat: number; lng: number; at: string } | null;
};
const NEXT: Record<string, { to: string; label: string }> = { ACCEPTED: { to: "ARRIVED", label: "I have arrived at pickup" }, ARRIVED: { to: "STARTED", label: "Start trip" }, STARTED: { to: "COMPLETED", label: "Complete trip" } };

export default function DriverRide({ params }: { params: { id: string } }) {
  const { data, error, reload } = usePoll<V>(`/api/rides/${params.id}`, 2500);
  const online = useOnline();
  const [err, setErr] = useState("");
  const [payBusy, setPayBusy] = useState(false);
  const [otp, setOtp] = useState("");
  const [source, setSource] = useState<"SIM" | "GPS">("SIM");
  const [running, setRunning] = useState(false);
  const [mode, setMode] = useState<"FOLLOW" | "DETOUR">("FOLLOW");
  const [routeChoice, setRouteChoice] = useState(0);
  const [speed, setSpeed] = useState(30);
  const [simPos, setSimPos] = useState<LatLng | null>(null);
  const st = useRef({ pos: null as LatLng | null, dir: null as [number, number] | null, i: 0, mode: "FOLLOW" as "FOLLOW" | "DETOUR", route: 0, speed: 30 });
  st.current.mode = mode; st.current.speed = speed;

  const ride = data?.ride;
  const active = !!ride && ["ACCEPTED", "ARRIVED", "STARTED"].includes(ride.status);
  const routes = ride ? [ride.routeJson, ...ride.altRoutesJson] : [];
  usePinger(params.id, source === "GPS" && active, 3000);

  function pickRoute(k: number) {
    setRouteChoice(k); st.current.route = k;
    if (st.current.pos && routes[k]) st.current.i = distToPolyline(st.current.pos, routes[k]).index + 1;
  }
  function backToRoute() {
    setMode("FOLLOW"); st.current.mode = "FOLLOW"; st.current.dir = null;
    if (st.current.pos) st.current.i = distToPolyline(st.current.pos, routes[st.current.route]).index + 1;
  }

  useEffect(() => { if (!active) setRunning(false); }, [active]);

  useEffect(() => {
    if (!running || !ride || !active || source !== "SIM") return;
    const s = st.current;
    if (!s.pos) { s.pos = [ride.pickupLat, ride.pickupLng]; s.i = 0; }
    const dest: LatLng = [ride.dropLat, ride.dropLng];
    let busy = false;
    const t = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const r = [ride.routeJson, ...ride.altRoutesJson][s.route] ?? ride.routeJson;
        if (!s.pos) return;
        if (s.mode === "FOLLOW") {
          if (s.i >= r.length) { setRunning(false); return; }
          let left = s.speed; // metres to travel this second
          while (left > 0 && s.i < r.length) {
            const d = haversine(s.pos, r[s.i]);
            if (d <= left) { s.pos = r[s.i]; left -= d; s.i++; }
            else { s.pos = moveToward(s.pos, r[s.i], left); left = 0; }
          }
        } else {
          if (!s.dir) s.dir = detourDirection(s.pos, r[Math.min(s.i, r.length - 1)], dest); // pick a wrong road once, then keep going
          s.pos = moveMeters(s.pos, s.dir, 40);
        }
        setSimPos([s.pos[0], s.pos[1]]);
        await api(`/api/rides/${params.id}/ping`, "POST", { lat: s.pos[0], lng: s.pos[1], accuracy: 10, speed: s.mode === "DETOUR" ? 11 : s.speed }, { timeoutMs: 6000 });
        reload();
      } catch (e) {
        if (!isConnectionError(e)) setErr((e as Error).message);
      }
      finally { busy = false; }
    }, 1000);
    return () => clearInterval(t);
  }, [running, ride?.id, source, params.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function move(to: string) {
    setErr("");
    try { await api(`/api/rides/${params.id}/status`, "POST", { to, otp: to === "STARTED" ? otp : undefined }); if (to === "STARTED") setOtp(""); if (to === "COMPLETED" || to === "CANCELLED") setRunning(false); reload(); } catch (e) { setErr((e as Error).message); }
  }
  if (error && !ride) {
    return (
      <>
        <TopBar home="/driver" />
        <main className="page" style={{ maxWidth: 560 }}>
          <div className="card warn">
            <h2>{isConnectionError(error) ? "Network connection lost" : "Unable to load trip"}</h2>
            <p className="err">{error.message}</p>
            <div className="row">
              <button type="button" className="btn" onClick={reload}>Retry now</button>
              <Link href="/driver" className="btn secondary">Back to requests</Link>
            </div>
          </div>
        </main>
      </>
    );
  }
  if (!ride) return <><TopBar home="/driver" /><main className="page"><p>Loading</p></main></>;
  const pos: LatLng | null = simPos ?? (data?.driverPing ? [data.driverPing.lat, data.driverPing.lng] : null);
  const next = NEXT[ride.status];
  const pay = paymentSummary(ride);
  const connDown = !online || isConnectionError(error);

  async function settlePayment(action: "CONFIRM_RECEIVED" | "MARK_REFUNDED") {
    setErr(""); setPayBusy(true);
    try { await api(`/api/rides/${params.id}/payment`, "POST", { action, method: pay.method }); reload(); }
    catch (e) { setErr((e as Error).message); }
    finally { setPayBusy(false); }
  }

  return (
    <>
      <TopBar name={ride.driver?.name ?? "Driver"} home="/driver" />
      <main className="page">
        {connDown && (
          <div className="banner amber row split" role="status">
            <span>Network connection lost. GPS uploads pause or queue until connectivity returns.</span>
            <button type="button" className="btn secondary sm" onClick={reload}>Retry</button>
          </div>
        )}
        <h1>Trip with {ride.passenger.name}</h1>
        <div className="row split" style={{ marginBottom: ".8rem" }}>
          <p style={{ margin: 0 }}><span className="chip">{ride.status}</span></p>
          <Link href="/driver" className="btn secondary">Back to requests</Link>
        </div>
        {err && <p className="err" role="alert">{err}</p>}
        <div className="cols">
          <section>
            <div className="map"><MapView height={360} fitKey={ride.id + ride.status}
              routes={routes.map((c, i) => ({ coords: c, color: i === routeChoice ? "#2457D6" : "#8FA3D9", dashed: i !== 0, weight: i === routeChoice ? 5 : 3 }))}
              markers={[{ pos: [ride.pickupLat, ride.pickupLng], color: "#0B7A75", label: "Pickup", radius: 6 }, { pos: [ride.dropLat, ride.dropLng], color: "#C8102E", label: "Drop", radius: 6 }, ...(pos ? [{ pos, color: "#FFB400", label: "Your cab" }] : [])]} /></div>
          </section>
          <section>
            <div className="card">
              <h2>Trip controls</h2>
              <div className="row">
                {ride.status === "ARRIVED" && (
                  <div style={{ width: "100%" }}>
                    <label htmlFor="otp">Passenger&apos;s 4-digit OTP</label>
                    <input id="otp" inputMode="numeric" maxLength={4} value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))} placeholder="Ask the passenger" />
                  </div>
                )}
                {next && <button className="btn" disabled={ride.status === "ARRIVED" && otp.length !== 4} onClick={() => move(next.to)}>{next.label}</button>}
                {["ACCEPTED", "ARRIVED", "STARTED"].includes(ride.status) && <button className="btn secondary" onClick={() => { if (ride.status !== "STARTED" || confirm("Cancel this trip in progress?")) move("CANCELLED"); }}>Cancel trip</button>}
                <Link href="/driver" className="btn secondary">Back to requests</Link>
              </div>
              <small>Waiting time starts when you press arrived and stops when you start the trip. The first 3 minutes are free.</small>
            </div>
            {active && (
              <div className="card warn">
                <h2>Location source</h2>
                <select value={source} onChange={(e) => { setRunning(false); setSource(e.target.value as "SIM" | "GPS"); }} aria-label="Location source">
                  <option value="SIM">Simulator (demo)</option><option value="GPS">This device&apos;s GPS</option>
                </select>
                {source === "SIM" ? (
                  <>
                    <div className="row" style={{ margin: ".6rem 0" }}>
                      <button className="btn" onClick={() => setRunning(!running)}>{running ? "Pause" : "Start driving"}</button>
                      <select value={speed} onChange={(e) => setSpeed(+e.target.value)} aria-label="Simulated speed" style={{ width: "auto" }}><option value={15}>Slow (54 km/h)</option><option value={30}>Normal (108 km/h)</option><option value={60}>Fast (216 km/h)</option></select>
                    </div>
                    <label>Route to follow</label>
                    <select value={routeChoice} onChange={(e) => pickRoute(+e.target.value)}>{routes.map((_, i) => <option key={i} value={i}>{i === 0 ? "Planned route" : `Alternative route ${i}`}</option>)}</select>
                    <small>Alternatives stay inside the safe corridor, so no alert should fire.</small>
                    <div className="row" style={{ marginTop: ".8rem" }}>
                      <button className="btn danger" disabled={!running} onClick={() => { st.current.dir = null; setMode("DETOUR"); }}>Take a wrong turn</button>
                      <button className="btn secondary" onClick={backToRoute}>Return to route</button>
                    </div>
                    <small>Starts moving away from the destination, which should trigger the passenger safety check after about 45 seconds.</small>
                  </>
                ) : <small style={{ marginTop: ".6rem" }}>Keep this page open and the screen on. Your phone&apos;s GPS is sent every 3 seconds.</small>}
              </div>
            )}
            <div className="card">
              <div className="row split">
                <h2 style={{ margin: 0 }}>Payment</h2>
                <span className={`chip ${pay.status === "PAID" || (pay.timing === "PREPAID" && pay.balanceDue === 0 && ride.status !== "CANCELLED") ? "ok" : pay.status === "REFUND_DUE" ? "mid" : ""}`}>{pay.label}</span>
              </div>
              {pay.timing === "PREPAID" && pay.paid > 0 && (
                <p style={{ margin: ".45rem 0 0" }}>Previously paid upfront via UPI: <strong>{inr(pay.paid)}</strong>{ride.upiRef ? <> (Ref <code>{ride.upiRef}</code>)</> : null}</p>
              )}
              {ride.status === "COMPLETED" && pay.balanceDue > 0 && (
                <>
                  <p style={{ margin: ".45rem 0" }}>Balance to collect ({pay.method}): <strong>{inr(pay.balanceDue)}</strong></p>
                  <button type="button" className="btn" disabled={payBusy} onClick={() => settlePayment("CONFIRM_RECEIVED")}>
                    {payBusy ? "Saving..." : `Confirm ${pay.method} payment received`}
                  </button>
                </>
              )}
              {ride.status === "COMPLETED" && pay.balanceDue === 0 && pay.paid > 0 && (
                <small style={{ color: "var(--ok)", marginTop: ".35rem" }}>Settled ({inr(pay.paid)}).</small>
              )}
              {ride.status === "CANCELLED" && pay.refundDue > 0 && (
                <>
                  <p className="err" style={{ margin: ".45rem 0" }}>Prepaid ride cancelled — refund due: {inr(pay.refundDue)}</p>
                  <button type="button" className="btn secondary sm" disabled={payBusy} onClick={() => settlePayment("MARK_REFUNDED")}>
                    Mark refund settled
                  </button>
                </>
              )}
            </div>
            <div className="card">
              <h2>Route monitor</h2>
              <p style={{ margin: 0 }}>State: <strong>{ride.deviationState.replace("_", " ")}</strong>{ride.devScore != null && <> (risk score {ride.devScore})</>}</p>
              <small>Last location sent {ago(data?.driverPing?.at)}</small>
            </div>
          </section>
        </div>
      </main>
    </>
  );
}
