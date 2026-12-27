"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import TopBar from "@/components/TopBar";
import { ApiError, api, inr, isConnectionError, useOnline, usePoll } from "@/lib/client";
import { paymentSummary } from "@/lib/upi";

type R = { id: string; status: string; vehicleType: string; pickupAddress: string; dropAddress: string; estimateJson: { total: number }; finalJson?: { total: number } | null; estDistanceM: number; paymentMethod?: string; paymentTiming?: string; paymentStatus?: string; paidAmount?: number | null; passenger: { name: string } };
type DriverRidesResp = { driverStatus: string; reviewNote: string | null; open: R[]; mine: R[] };

export default function Driver() {
  const router = useRouter();
  const online = useOnline();
  const [me, setMe] = useState<{ name: string; vehiclePlate: string; upiId?: string | null; driverStatus?: string | null; reviewNote?: string | null } | null>(null);
  const [upi, setUpi] = useState("");
  const [upiMsg, setUpiMsg] = useState("");
  const [err, setErr] = useState("");
  const { data, error, reload } = usePoll<DriverRidesResp>("/api/driver/rides", 4000);

  useEffect(() => {
    const loadMe = () =>
      api("/api/me")
        .then((m) => {
          if (m.user.role === "ADMIN") return router.replace("/admin");
          if (m.user.role !== "DRIVER") return router.replace("/passenger");
          setMe(m.user);
          setUpi(m.user.upiId || "");
          setErr("");
        })
        .catch((e) => {
          if (e instanceof ApiError && (e.status === 401 || e.status === 403)) router.replace("/");
          else setErr(e instanceof Error ? e.message : "Could not load driver profile.");
        });
    loadMe();
    window.addEventListener("online", loadMe);
    return () => window.removeEventListener("online", loadMe);
  }, [router]);

  async function saveUpi(e: React.FormEvent) {
    e.preventDefault(); setErr(""); setUpiMsg("");
    try { const res = await api<{ upiId: string | null }>("/api/me", "PATCH", { upiId: upi }); setUpi(res.upiId || ""); setUpiMsg("UPI ID saved."); }
    catch (ex) { setErr((ex as Error).message); }
  }

  async function accept(id: string) {
    setErr("");
    try { await api(`/api/driver/rides/${id}/accept`, "POST"); router.push(`/driver/ride/${id}`); } catch (e) { setErr((e as Error).message); reload(); }
  }

  const driverStatus = data?.driverStatus ?? me?.driverStatus ?? "PENDING";
  const reviewNote = data?.reviewNote ?? me?.reviewNote ?? null;
  const approved = driverStatus === "APPROVED";

  return (
    <>
      <TopBar name={me?.name} home="/driver" />
      <main className="page" style={{ maxWidth: 720 }}>
        {(!online || isConnectionError(error)) && (
          <div className="banner amber row split" role="status">
            <span>Internet connection is required to view and accept rides.</span>
            <button type="button" className="btn secondary sm" onClick={reload}>Retry</button>
          </div>
        )}
        <h1>Driver dashboard</h1>
        <p className="muted">Vehicle {me?.vehiclePlate || "—"}.</p>
        {err && <p className="err" role="alert">{err}</p>}

        {driverStatus === "PENDING" && (
          <div className="card warn" role="status">
            <h2>Your account is waiting for approval</h2>
            <p style={{ margin: 0 }}>
              An admin must verify your licence, vehicle details, and photo before you can view or accept ride requests.
            </p>
          </div>
        )}

        {driverStatus === "REJECTED" && (
          <div className="card alert" role="status">
            <h2>Verification rejected</h2>
            <p style={{ margin: 0 }}>Your driver application was not approved and cannot accept rides.</p>
            {reviewNote && <small style={{ marginTop: ".35rem" }}>Reason: {reviewNote}</small>}
          </div>
        )}

        {driverStatus === "SUSPENDED" && (
          <div className="card alert" role="status">
            <h2>Your account is suspended</h2>
            <p style={{ margin: 0 }}>You cannot accept new rides while suspended. Any ride already in progress may continue.</p>
            {reviewNote && <small style={{ marginTop: ".35rem" }}>Reason: {reviewNote}</small>}
          </div>
        )}

        {approved && (
          <>
            <h2>Open ride requests</h2>
            {data?.open.length === 0 && <div className="card"><p className="muted">No open ride requests right now.</p></div>}
            {data?.open.map((r) => {
              const pay = paymentSummary(r);
              return (
                <div className="card" key={r.id}>
                  <div className="row split">
                    <strong>{r.passenger.name}</strong>
                    <span className="row">
                      <span className={`chip ${pay.timing === "PREPAID" && pay.paid > 0 ? "ok" : ""}`}>{pay.label}</span>
                      <span className="chip">{r.vehicleType}</span>
                    </span>
                  </div>
                  <p style={{ margin: ".4rem 0" }}>{r.pickupAddress}<br /><span className="muted">to</span> {r.dropAddress}</p>
                  <div className="row split"><span>{(r.estDistanceM / 1000).toFixed(1)} km, est. {inr(r.estimateJson.total)}</span><button className="btn" disabled={!online} onClick={() => accept(r.id)}>Accept</button></div>
                </div>
              );
            })}
          </>
        )}

        <h2 style={{ marginTop: "1.5rem" }}>Your rides</h2>
        {data?.mine.length === 0 ? <p className="muted">No rides yet.</p> : (
          <ul className="list">{data?.mine.map((r) => {
            const pay = paymentSummary(r);
            return (
              <li key={r.id}>
                <Link href={`/driver/ride/${r.id}`}>{r.pickupAddress.split(",")[0]} to {r.dropAddress.split(",")[0]}</Link>{" "}
                <span className="chip">{r.status}</span>{" "}
                <span className={`chip ${pay.status === "PAID" ? "ok" : pay.status === "REFUND_DUE" ? "mid" : ""}`}>{pay.label}</span>
              </li>
            );
          })}</ul>
        )}

        <form className="card" style={{ marginTop: "1.5rem" }} onSubmit={saveUpi}>
          <h2>Your UPI ID</h2>
          <p className="muted" style={{ marginTop: 0 }}>Passengers paying after the ride via UPI see this ID.</p>
          <div className="row" style={{ flexWrap: "nowrap" }}>
            <input value={upi} onChange={(e) => setUpi(e.target.value)} placeholder="yourname@okaxis" aria-label="Driver UPI ID" />
            <button className="btn secondary" disabled={!online}>Save UPI ID</button>
          </div>
          {upiMsg && <small style={{ color: "var(--ok)", marginTop: ".35rem" }}>{upiMsg}</small>}
        </form>
      </main>
    </>
  );
}
