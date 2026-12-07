"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import TopBar from "@/components/TopBar";
import { ApiError, api, inr, usePoll } from "@/lib/client";

type R = { id: string; status: string; vehicleType: string; pickupAddress: string; dropAddress: string; estimateJson: { total: number }; estDistanceM: number; passenger: { name: string } };

export default function Driver() {
  const router = useRouter();
  const [me, setMe] = useState<{ name: string; vehiclePlate: string } | null>(null);
  const [err, setErr] = useState("");
  const { data, reload } = usePoll<{ open: R[]; mine: R[] }>("/api/driver/rides", 4000);
  useEffect(() => {
    api("/api/me")
      .then((m) => (m.user.role !== "DRIVER" ? router.replace("/passenger") : setMe(m.user)))
      .catch((e) => {
        if (e instanceof ApiError && (e.status === 401 || e.status === 403)) router.replace("/");
        else setErr(e instanceof Error ? e.message : "Could not load driver profile.");
      });
  }, [router]);

  async function accept(id: string) {
    setErr("");
    try { await api(`/api/driver/rides/${id}/accept`, "POST"); router.push(`/driver/ride/${id}`); } catch (e) { setErr((e as Error).message); reload(); }
  }
  return (
    <>
      <TopBar name={me?.name} home="/driver" />
      <main className="page" style={{ maxWidth: 720 }}>
        <h1>Ride requests</h1>
        <p className="muted">Vehicle {me?.vehiclePlate}. New requests appear here automatically.</p>
        {err && <p className="err" role="alert">{err}</p>}
        {data?.open.length === 0 && <div className="card"><p className="muted">No open requests. Book a ride from a passenger account in another browser to test.</p></div>}
        {data?.open.map((r) => (
          <div className="card" key={r.id}>
            <div className="row split"><strong>{r.passenger.name}</strong><span className="chip">{r.vehicleType}</span></div>
            <p style={{ margin: ".4rem 0" }}>{r.pickupAddress}<br /><span className="muted">to</span> {r.dropAddress}</p>
            <div className="row split"><span>{(r.estDistanceM / 1000).toFixed(1)} km, est. {inr(r.estimateJson.total)}</span><button className="btn" onClick={() => accept(r.id)}>Accept</button></div>
          </div>
        ))}
        <h2 style={{ marginTop: "1.5rem" }}>Your rides</h2>
        <ul className="list">{data?.mine.map((r) => <li key={r.id}><Link href={`/driver/ride/${r.id}`}>{r.pickupAddress.split(",")[0]} to {r.dropAddress.split(",")[0]}</Link> <span className="chip">{r.status}</span></li>)}</ul>
      </main>
    </>
  );
}
