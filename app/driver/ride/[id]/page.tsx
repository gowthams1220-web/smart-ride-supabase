"use client";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useState } from "react";
import TopBar from "@/components/TopBar";
import { api, ago, captureCurrentPosition, inr, isConnectionError, useOnline, usePinger, usePoll } from "@/lib/client";
import { LatLng } from "@/lib/geo";
import { paymentSummary } from "@/lib/upi";

const MapView = dynamic(() => import("@/components/MapView"), { ssr: false });
type V = {
  ride: { id: string; status: string; pickupLat: number; pickupLng: number; dropLat: number; dropLng: number; routeJson: LatLng[]; altRoutesJson: LatLng[][]; estimateJson?: { total: number }; finalJson?: { total: number } | null; paymentMethod?: string; paymentTiming?: string; paymentStatus?: string; paidAmount?: number | null; upiRef?: string | null; passenger: { name: string; phone: string | null }; driver?: { name: string } | null };
  driverPing: { lat: number; lng: number; at: string } | null;
};
const NEXT: Record<string, { to: string; label: string }> = { ACCEPTED: { to: "ARRIVED", label: "I have arrived at pickup" }, ARRIVED: { to: "STARTED", label: "Start trip" }, STARTED: { to: "COMPLETED", label: "Complete trip" } };

export default function DriverRide({ params }: { params: { id: string } }) {
  const [pollMs, setPollMs] = useState(3000);
  const { data, error, reload } = usePoll<V>(`/api/rides/${params.id}`, pollMs);
  const online = useOnline();
  const [err, setErr] = useState("");
  const [moving, setMoving] = useState(false);
  const [payBusy, setPayBusy] = useState(false);
  const [otp, setOtp] = useState("");

  const ride = data?.ride;
  const paySummary = ride ? paymentSummary(ride) : null;
  const settled = !!ride && !!paySummary && (
    (ride.status === "COMPLETED" && paySummary.balanceDue === 0) ||
    (ride.status === "CANCELLED" && (paySummary.refundDue === 0 || paySummary.status === "REFUNDED"))
  );
  useEffect(() => {
    setPollMs(settled ? 0 : 3000);
  }, [settled]);
  const active = !!ride && ["ACCEPTED", "ARRIVED", "STARTED"].includes(ride.status);
  const routes = ride ? [ride.routeJson, ...ride.altRoutesJson] : [];
  const { last, geoError, queuedCount, flushingQueue, slowNetwork } = usePinger(params.id, active, 3000);

  async function move(to: string) {
    if (moving) return;
    setErr("");
    setMoving(true);
    try {
      const loc = to === "STARTED" ? await captureCurrentPosition(last, 2500) : null;
      await api(`/api/rides/${params.id}/status`, "POST", { to, otp: to === "STARTED" ? otp : undefined, ...(loc ?? {}) });
      if (to === "STARTED") setOtp("");
      reload();
    } catch (e) { setErr((e as Error).message); }
    finally { setMoving(false); }
  }
  if (error && !ride) {
    return (
      <>
        <TopBar home="/driver" />
        <main className="page" style={{ maxWidth: 560 }}>
          <div className="card warn">
            <h2>{isConnectionError(error) ? "Internet connection required" : "Unable to load trip"}</h2>
            <p className="err">{error.message}</p>
            <div className="row">
              <button type="button" className="btn" onClick={reload}>Retry</button>
              <Link href="/driver" className="btn secondary">Back to requests</Link>
            </div>
          </div>
        </main>
      </>
    );
  }
  if (!ride) return <><TopBar home="/driver" /><main className="page"><p>Loading</p></main></>;
  const pos: LatLng | null = last ? [last.lat, last.lng] : data?.driverPing ? [data.driverPing.lat, data.driverPing.lng] : null;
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
            <span>Internet connection is required for live GPS tracking and trip updates.</span>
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
              routes={routes.map((c, i) => ({ coords: c, color: i === 0 ? "#2457D6" : "#8FA3D9", dashed: i !== 0, weight: i === 0 ? 5 : 3 }))}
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
                {next && <button className="btn" disabled={moving || connDown || (ride.status === "ARRIVED" && otp.length !== 4)} onClick={() => move(next.to)}>{moving ? "Updating..." : next.label}</button>}
                {["ACCEPTED", "ARRIVED", "STARTED"].includes(ride.status) && <button className="btn secondary" disabled={moving || connDown} onClick={() => { if (ride.status !== "STARTED" || confirm("Cancel this trip in progress?")) move("CANCELLED"); }}>Cancel trip</button>}
                <Link href="/driver" className="btn secondary">Back to requests</Link>
              </div>
              <small>Waiting time starts when you press arrived and stops when you start the trip. The first 3 minutes are free.</small>
            </div>
            {active && (
              <div className="card warn">
                <h2>Live GPS</h2>
                <p style={{ margin: 0 }}>{online ? "Streaming live device GPS automatically every 3 seconds." : "Offline / weak signal — saving GPS fixes locally and uploading automatically when signal returns."}</p>
                {slowNetwork && online && <small style={{ marginTop: ".25rem" }}>Low internet detected — batching GPS points cleanly.</small>}
                {queuedCount > 0 && <small style={{ marginTop: ".25rem" }}>{flushingQueue ? `Uploading ${queuedCount} saved GPS points...` : `${queuedCount} GPS point(s) queued offline for sync.`}</small>}
                {geoError && <p className="err" style={{ marginBottom: 0 }}>Location error: {geoError}</p>}
                <small style={{ marginTop: ".4rem" }}>Last GPS update: {ago(last?.at ?? data?.driverPing?.at)}. Keep this page open and screen awake.</small>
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
                  <button type="button" className="btn" disabled={payBusy || connDown} onClick={() => settlePayment("CONFIRM_RECEIVED")}>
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
                  <button type="button" className="btn secondary sm" disabled={payBusy || connDown} onClick={() => settlePayment("MARK_REFUNDED")}>
                    Mark refund settled
                  </button>
                </>
              )}
            </div>
          </section>
        </div>
      </main>
    </>
  );
}
