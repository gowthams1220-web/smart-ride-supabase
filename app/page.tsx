"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, useOnline } from "@/lib/client";

export default function Home() {
  const router = useRouter();
  const online = useOnline();
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [f, setF] = useState({ email: "", password: "", name: "", role: "PASSENGER", vehicleModel: "", vehicleColor: "", vehiclePlate: "", upiId: "" });
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const set = (k: string, v: string) => setF((s) => ({ ...s, [k]: v }));

  useEffect(() => { api("/api/me").then((m) => router.replace(m.user.role === "DRIVER" ? "/driver" : "/passenger")).catch(() => {}); }, [router]);

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setErr(""); setBusy(true);
    try {
      const u = await api("/api/auth/login", "POST", mode === "signup" ? { ...f, mode } : { mode, email: f.email, password: f.password });
      router.push(u.role === "DRIVER" ? "/driver" : "/passenger");
    } catch (e) {
      setErr((e as Error).message);
    } finally { setBusy(false); }
  }

  return (
    <main className="page" style={{ maxWidth: 520 }}>
      <h1 style={{ fontSize: "2.2rem", marginTop: "2rem" }}>Know what you pay. Get help fast.</h1>
      <p className="muted">Smart Ride shows every fare charge, shares your trip with people you trust, and watches your route.</p>
      {!online && <div className="banner amber" role="status">Internet connection is required to log in or create an account.</div>}
      <form className="card" onSubmit={submit}>
        <h2>{mode === "login" ? "Log in" : "Create your account"}</h2>
        <label htmlFor="email">Email</label>
        <input id="email" type="email" autoComplete="email" placeholder="you@example.com" value={f.email} onChange={(e) => set("email", e.target.value)} required />
        <label htmlFor="password">Password</label>
        <input id="password" type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={6} value={f.password} onChange={(e) => set("password", e.target.value)} required />
        {mode === "signup" && (<>
          <label htmlFor="name">Your name</label>
          <input id="name" value={f.name} onChange={(e) => set("name", e.target.value)} required />
          <label htmlFor="role">I am a</label>
          <select id="role" value={f.role} onChange={(e) => set("role", e.target.value)}><option value="PASSENGER">Passenger</option><option value="DRIVER">Driver</option></select>
          {f.role === "DRIVER" && (<>
            <label htmlFor="plate">Vehicle registration number</label>
            <input id="plate" placeholder="TN63 AB 1234" value={f.vehiclePlate} onChange={(e) => set("vehiclePlate", e.target.value)} required />
            <label htmlFor="vm">Vehicle model</label><input id="vm" value={f.vehicleModel} onChange={(e) => set("vehicleModel", e.target.value)} />
            <label htmlFor="vc">Vehicle colour</label><input id="vc" value={f.vehicleColor} onChange={(e) => set("vehicleColor", e.target.value)} />
            <label htmlFor="upi">UPI ID (optional, for payments)</label><input id="upi" placeholder="driver@okaxis" value={f.upiId} onChange={(e) => set("upiId", e.target.value)} />
          </>)}
        </>)}
        {err && <p className="err" role="alert">{err}</p>}
        <div className="row" style={{ marginTop: "1rem" }}>
          <button className="btn" disabled={busy || !online}>{mode === "login" ? "Log in" : "Create account"}</button>
          <button type="button" className="btn secondary" onClick={() => setMode(mode === "login" ? "signup" : "login")}>{mode === "login" ? "New here? Sign up" : "I have an account"}</button>
        </div>
      </form>
    </main>
  );
}
