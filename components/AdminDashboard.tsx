"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import TopBar from "@/components/TopBar";
import { ApiError, ago, api, useOnline } from "@/lib/client";

type DriverRow = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  photo: string | null;
  licenceNumber: string | null;
  vehicleType: string | null;
  vehicleModel: string | null;
  vehicleColor: string | null;
  vehiclePlate: string | null;
  driverStatus: string;
  reviewNote: string | null;
  reviewedAt: string | null;
  createdAt: string;
  hasActiveRide: boolean;
};

type AdminAuditRow = {
  id: number;
  targetUserId: string | null;
  actor: string;
  action: string;
  meta: { driverName?: string; vehiclePlate?: string; note?: string; hadActiveRide?: boolean } | null;
  createdAt: string;
};

type DriversResponse = {
  pending: DriverRow[];
  approved: DriverRow[];
  rejected: DriverRow[];
  suspended: DriverRow[];
  audits: AdminAuditRow[];
};

export default function AdminDashboard({ adminName }: { adminName: string }) {
  const router = useRouter();
  const online = useOnline();
  const [data, setData] = useState<DriversResponse | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [warning, setWarning] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await api<DriversResponse>("/api/admin/drivers");
      setData(res);
      setErr("");
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) return router.replace("/");
      setErr(e instanceof Error ? e.message : "Could not load driver list.");
    }
  }, [router]);

  useEffect(() => {
    load();
  }, [load]);

  async function decide(driver: DriverRow, decision: "APPROVE" | "REJECT" | "SUSPEND") {
    if (decision === "SUSPEND" && driver.hasActiveRide) {
      const okConfirm = confirm(
        `${driver.name} currently has an active ride in progress. Suspending blocks new accepts immediately while allowing that ongoing ride to finish. Continue?`,
      );
      if (!okConfirm) return;
    }
    setErr("");
    setWarning("");
    setBusyId(driver.id);
    try {
      const res = await api<{ ok: boolean; warning?: string | null }>(
        `/api/admin/drivers/${driver.id}/review`,
        "POST",
        { decision, note: notes[driver.id] ?? "" },
      );
      if (res.warning) setWarning(res.warning);
      setNotes((prev) => ({ ...prev, [driver.id]: "" }));
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save decision.");
    } finally {
      setBusyId(null);
    }
  }

  function DriverCard({ d, showApprove, showReject, showSuspend }: { d: DriverRow; showApprove?: boolean; showReject?: boolean; showSuspend?: boolean }) {
    return (
      <div className="card" style={{ marginBottom: ".75rem" }}>
        <div className="row split" style={{ alignItems: "flex-start" }}>
          <div className="verify-box">
            {d.photo && (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img className="driver-photo" src={d.photo} alt={d.name} />
            )}
            <div>
              <strong>{d.name}</strong> <span className="chip">{d.driverStatus}</span>{" "}
              {d.hasActiveRide && <span className="chip mid">Active ride in progress</span>}
              <small>{d.phone ?? "No phone"} · {d.email}</small>
              <small>Licence: <strong>{d.licenceNumber ?? "—"}</strong></small>
              <small>{d.vehicleColor ?? ""} {d.vehicleModel ?? ""} ({d.vehicleType ?? "MINI"})</small>
              {d.vehiclePlate && <span className="plate-large">{d.vehiclePlate}</span>}
              {d.reviewNote && <small style={{ marginTop: ".25rem" }}>Last note: {d.reviewNote}</small>}
            </div>
          </div>
        </div>
        <div style={{ marginTop: ".55rem" }}>
          <input
            placeholder="Review note (required for rejection, optional otherwise)"
            value={notes[d.id] ?? ""}
            onChange={(e) => setNotes((prev) => ({ ...prev, [d.id]: e.target.value }))}
            aria-label={`Review note for ${d.name}`}
          />
          <div className="row" style={{ marginTop: ".45rem" }}>
            {showApprove && (
              <button type="button" className="btn sm" disabled={!online || busyId === d.id} onClick={() => decide(d, "APPROVE")}>
                Approve
              </button>
            )}
            {showReject && (
              <button type="button" className="btn secondary sm" disabled={!online || busyId === d.id} onClick={() => decide(d, "REJECT")}>
                Reject
              </button>
            )}
            {showSuspend && (
              <button type="button" className="btn danger sm" disabled={!online || busyId === d.id} onClick={() => decide(d, "SUSPEND")}>
                Suspend
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <TopBar name={adminName} home="/admin" />
      <main className="page">
        <div className="row split" style={{ marginBottom: ".6rem" }}>
          <h1>Driver verification</h1>
          <button type="button" className="btn secondary sm" onClick={load}>Refresh</button>
        </div>
        {err && <p className="err" role="alert">{err}</p>}
        {warning && <div className="banner amber" role="status">{warning}</div>}

        {!data ? (
          <p className="muted">Loading drivers...</p>
        ) : (
          <>
            <h2>Pending approval ({data.pending.length})</h2>
            {data.pending.length === 0 ? (
              <div className="card"><p className="muted" style={{ margin: 0 }}>No drivers waiting for approval.</p></div>
            ) : (
              data.pending.map((d) => <DriverCard key={d.id} d={d} showApprove showReject showSuspend />)
            )}

            <h2 style={{ marginTop: "1.4rem" }}>Approved drivers ({data.approved.length})</h2>
            {data.approved.length === 0 ? (
              <div className="card"><p className="muted" style={{ margin: 0 }}>No approved drivers yet.</p></div>
            ) : (
              data.approved.map((d) => <DriverCard key={d.id} d={d} showSuspend />)
            )}

            {(data.suspended.length > 0 || data.rejected.length > 0) && (
              <>
                <h2 style={{ marginTop: "1.4rem" }}>Suspended &amp; rejected ({data.suspended.length + data.rejected.length})</h2>
                {[...data.suspended, ...data.rejected].map((d) => <DriverCard key={d.id} d={d} showApprove />)}
              </>
            )}

            <div className="card" style={{ marginTop: "1.4rem" }}>
              <h2>Recent admin decisions</h2>
              {data.audits.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>No review actions logged yet.</p>
              ) : (
                <ul className="list">
                  {data.audits.map((a) => (
                    <li key={a.id}>
                      <strong>{a.action}</strong> — {a.meta?.driverName ?? a.targetUserId} ({a.meta?.vehiclePlate ?? "—"}) by {a.actor}
                      {a.meta?.hadActiveRide ? <span className="chip mid" style={{ marginLeft: ".4rem" }}>Had active ride</span> : null}
                      <small>{ago(a.createdAt)}{a.meta?.note ? ` · ${a.meta.note}` : ""}</small>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </main>
    </>
  );
}
