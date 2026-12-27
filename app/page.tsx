"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, useOnline } from "@/lib/client";
import { compressPhotoToJpegDataUrl } from "@/lib/photoClient";
import { VEHICLE_TYPES } from "@/lib/validation";

const routeForRole = (role: string) =>
  role === "ADMIN" ? "/admin" : role === "DRIVER" ? "/driver" : "/passenger";

type LoginChallenge = {
  identifier: string;
  challengeId: string;
  maskedEmail: string;
  maskedPhone: string | null;
  emailSent: boolean;
  smsSent: boolean;
  provider: string | null;
};

type AuthLoginResponse = {
  id?: string;
  role?: string;
  name?: string;
  driverStatus?: string | null;
  requiresVerification?: boolean;
  challengeId?: string;
  maskedEmail?: string;
  maskedPhone?: string | null;
  resendAfterS?: number;
  delivery?: {
    email?: { status?: string; provider?: string | null };
    sms?: { status?: string };
  };
};

export default function Home() {
  const router = useRouter();
  const online = useOnline();
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [f, setF] = useState({
    identifier: "",
    email: "",
    phone: "",
    password: "",
    name: "",
    role: "PASSENGER",
    vehicleType: "MINI",
    vehicleModel: "",
    vehicleColor: "",
    vehiclePlate: "",
    licenceNumber: "",
    upiId: "",
  });
  const [showPassword, setShowPassword] = useState(false);
  const [pendingOtp, setPendingOtp] = useState<LoginChallenge | null>(null);
  const [otp, setOtp] = useState("");
  const [resendWait, setResendWait] = useState(0);
  const [photoDataUrl, setPhotoDataUrl] = useState("");
  const [photoInfo, setPhotoInfo] = useState("");
  const [photoBusy, setPhotoBusy] = useState(false);
  const [err, setErr] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: string) => setF((s) => ({ ...s, [k]: v }));

  useEffect(() => {
    api("/api/me").then((m) => router.replace(routeForRole(m.user.role))).catch(() => {});
  }, [router]);

  useEffect(() => {
    if (resendWait <= 0) return;
    const t = window.setTimeout(() => setResendWait((w) => Math.max(0, w - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [resendWait]);

  async function onPhotoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setErr("");
    if (!file) {
      setPhotoDataUrl("");
      setPhotoInfo("");
      return;
    }
    setPhotoBusy(true);
    try {
      const res = await compressPhotoToJpegDataUrl(file);
      setPhotoDataUrl(res.dataUrl);
      setPhotoInfo(`Ready (${Math.max(1, Math.round(res.bytes / 1024))} KB JPEG)`);
    } catch (ex) {
      setPhotoDataUrl("");
      setPhotoInfo("");
      setErr(ex instanceof Error ? ex.message : "Could not process photo.");
    } finally {
      setPhotoBusy(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    setInfo("");
    if (mode === "signup" && f.role === "DRIVER" && !photoDataUrl) {
      setErr("Drivers must upload a profile photo (auto-compressed to <= 200 KB).");
      return;
    }
    setBusy(true);
    try {
      const payload =
        mode === "signup"
          ? {
              mode,
              email: f.email,
              phone: f.phone,
              password: f.password,
              name: f.name,
              role: f.role,
              ...(f.role === "DRIVER"
                ? {
                    vehicleType: f.vehicleType,
                    vehicleModel: f.vehicleModel,
                    vehicleColor: f.vehicleColor,
                    vehiclePlate: f.vehiclePlate.toUpperCase(),
                    licenceNumber: f.licenceNumber.toUpperCase(),
                    photo: photoDataUrl,
                    upiId: f.upiId,
                  }
                : {}),
            }
          : { mode, identifier: f.identifier, password: f.password };
      const res = await api<AuthLoginResponse>("/api/auth/login", "POST", payload);
      if (res.requiresVerification && res.challengeId) {
        setPendingOtp({
          identifier: f.identifier,
          challengeId: res.challengeId,
          maskedEmail: res.maskedEmail ?? "your email",
          maskedPhone: res.maskedPhone ?? null,
          emailSent: res.delivery?.email?.status === "SENT",
          smsSent: res.delivery?.sms?.status === "SENT" || res.delivery?.sms?.status === "DELIVERED",
          provider: res.delivery?.email?.provider ?? null,
        });
        setOtp("");
        setResendWait(res.resendAfterS ?? 30);
        return;
      }
      if (res.role) {
        router.push(routeForRole(res.role));
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function verifyLogin(e: React.FormEvent) {
    e.preventDefault();
    if (!pendingOtp) return;
    setErr("");
    setInfo("");
    setBusy(true);
    try {
      const u = await api<AuthLoginResponse>("/api/auth/login", "POST", {
        mode: "verify_login",
        identifier: pendingOtp.identifier,
        challengeId: pendingOtp.challengeId,
        otp,
      });
      if (u.role) router.push(routeForRole(u.role));
    } catch (ex) {
      setErr((ex as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function resendCode() {
    if (!pendingOtp || resendWait > 0) return;
    setErr("");
    setInfo("");
    setBusy(true);
    try {
      const res = await api<AuthLoginResponse>("/api/auth/login", "POST", {
        mode: "resend_login_otp",
        identifier: pendingOtp.identifier,
        challengeId: pendingOtp.challengeId,
      });
      setPendingOtp((prev) =>
        prev
          ? {
              ...prev,
              challengeId: res.challengeId ?? prev.challengeId,
              maskedEmail: res.maskedEmail ?? prev.maskedEmail,
              maskedPhone: res.maskedPhone ?? prev.maskedPhone,
              emailSent: res.delivery?.email?.status === "SENT",
              smsSent: res.delivery?.sms?.status === "SENT" || res.delivery?.sms?.status === "DELIVERED",
            }
          : prev,
      );
      setOtp("");
      setResendWait(res.resendAfterS ?? 30);
      setInfo("A new verification code was sent.");
    } catch (ex) {
      setErr((ex as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function backToLogin() {
    setPendingOtp(null);
    setOtp("");
    setErr("");
    setInfo("");
    setResendWait(0);
  }

  return (
    <main className="page" style={{ maxWidth: 520 }}>
      <h1 style={{ fontSize: "2.2rem", marginTop: "2rem" }}>Know what you pay. Get help fast.</h1>
      <p className="muted">Smart Ride shows every fare charge, shares your trip with people you trust, and verifies drivers.</p>
      {!online && <div className="banner amber" role="status">Internet connection is required to log in or create an account.</div>}

      {pendingOtp ? (
        <form className="card" onSubmit={verifyLogin}>
          <h2>Verify login approval</h2>
          <p style={{ marginTop: 0 }}>
            {pendingOtp.emailSent ? (
              <>
                A 6-digit approval code was sent to your Gmail/email (<strong>{pendingOtp.maskedEmail}</strong>).
              </>
            ) : (
              <>Email gateway was unavailable for {pendingOtp.maskedEmail}.</>
            )}
            {pendingOtp.smsSent && pendingOtp.maskedPhone && (
              <>
                {" "}
                Also sent by SMS to <strong>{pendingOtp.maskedPhone}</strong>.
              </>
            )}
          </p>
          <small className="muted">
            Valid for 10 minutes. Check your Gmail Inbox and Spam/Promotions folder if it does not appear immediately.
          </small>
          <label htmlFor="login-otp">6-digit approval code</label>
          <input
            id="login-otp"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="123456"
            value={otp}
            onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
            required
          />
          {info && <div className="banner green" style={{ marginTop: ".6rem", marginBottom: 0 }}>{info}</div>}
          {err && <p className="err" role="alert">{err}</p>}
          <div className="row" style={{ marginTop: "1rem" }}>
            <button className="btn" disabled={busy || !online || otp.length !== 6}>
              Verify &amp; log in
            </button>
            <button
              type="button"
              className="btn secondary"
              disabled={busy || !online || resendWait > 0}
              onClick={resendCode}
            >
              {resendWait > 0 ? `Resend (${resendWait}s)` : "Resend code"}
            </button>
            <button type="button" className="btn secondary" disabled={busy} onClick={backToLogin}>
              Back to login
            </button>
          </div>
        </form>
      ) : (
        <form className="card" onSubmit={submit}>
          <h2>{mode === "login" ? "Log in" : "Create your account"}</h2>
          {mode === "login" ? (
            <>
              <label htmlFor="identifier">Email or mobile phone</label>
              <input
                id="identifier"
                autoComplete="username"
                placeholder="you@gmail.com or +919876543210"
                value={f.identifier}
                onChange={(e) => set("identifier", e.target.value)}
                required
              />
            </>
          ) : (
            <>
              <label htmlFor="role">I am a</label>
              <select id="role" value={f.role} onChange={(e) => set("role", e.target.value)}>
                <option value="PASSENGER">Passenger</option>
                <option value="DRIVER">Driver</option>
              </select>
              <label htmlFor="name">Your full name</label>
              <input id="name" value={f.name} onChange={(e) => set("name", e.target.value)} required />
              <label htmlFor="email">Email (used for login approval codes)</label>
              <input id="email" type="email" autoComplete="email" placeholder="you@gmail.com" value={f.email} onChange={(e) => set("email", e.target.value)} required />
              <label htmlFor="phone">Mobile phone {f.role === "DRIVER" ? "(required)" : "(optional)"}</label>
              <input
                id="phone"
                inputMode="tel"
                placeholder="+919876543210"
                value={f.phone}
                onChange={(e) => set("phone", e.target.value)}
                required={f.role === "DRIVER"}
              />
            </>
          )}
          <label htmlFor="password">Password</label>
          <div className="password-wrap">
            <input
              id="password"
              type={showPassword ? "text" : "password"}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              minLength={6}
              value={f.password}
              onChange={(e) => set("password", e.target.value)}
              required
            />
            <button
              type="button"
              className="btn secondary sm password-toggle"
              aria-label={showPassword ? "Hide password" : "Show password"}
              aria-pressed={showPassword}
              onClick={() => setShowPassword((v) => !v)}
            >
              {showPassword ? "Hide" : "Show"}
            </button>
          </div>
          <small className="muted">
            Tap Show to check whether you typed your password right or wrong.
            {mode === "login" && " Logging in requires a 6-digit approval code sent to your Gmail/email."}
          </small>

          {mode === "signup" && f.role === "DRIVER" && (
            <>
              <small className="muted" style={{ marginTop: ".5rem" }}>
                Driver accounts require admin verification before accepting rides.
              </small>
              <label htmlFor="vtype">Vehicle category</label>
              <select id="vtype" value={f.vehicleType} onChange={(e) => set("vehicleType", e.target.value)}>
                {VEHICLE_TYPES.map((vt) => (
                  <option key={vt} value={vt}>{vt[0] + vt.slice(1).toLowerCase()}</option>
                ))}
              </select>
              <label htmlFor="plate">Vehicle registration number</label>
              <input
                id="plate"
                placeholder="TN63 AB 1234"
                value={f.vehiclePlate}
                onChange={(e) => set("vehiclePlate", e.target.value.toUpperCase())}
                required
              />
              <label htmlFor="vm">Vehicle model</label>
              <input id="vm" placeholder="e.g. Swift Dzire" value={f.vehicleModel} onChange={(e) => set("vehicleModel", e.target.value)} required />
              <label htmlFor="vc">Vehicle colour</label>
              <input id="vc" placeholder="e.g. White" value={f.vehicleColor} onChange={(e) => set("vehicleColor", e.target.value)} required />
              <label htmlFor="lic">Driving licence number</label>
              <input
                id="lic"
                placeholder="e.g. TN63 20200012345"
                value={f.licenceNumber}
                onChange={(e) => set("licenceNumber", e.target.value.toUpperCase())}
                required
              />
              <label htmlFor="photo">Profile photo (auto-compressed &le; 200 KB JPEG)</label>
              <input id="photo" type="file" accept="image/*" onChange={onPhotoChange} required />
              {photoBusy && <small>Compressing photo...</small>}
              {photoInfo && <small style={{ color: "var(--ok)" }}>{photoInfo}</small>}
              {photoDataUrl && (
                <div style={{ marginTop: ".45rem" }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img className="driver-photo" src={photoDataUrl} alt="Driver preview" />
                </div>
              )}
              <label htmlFor="upi">UPI ID (optional, for postpaid payments)</label>
              <input id="upi" placeholder="driver@okaxis" value={f.upiId} onChange={(e) => set("upiId", e.target.value)} />
            </>
          )}

          {err && <p className="err" role="alert">{err}</p>}
          <div className="row" style={{ marginTop: "1rem" }}>
            <button className="btn" disabled={busy || photoBusy || !online}>{mode === "login" ? "Log in" : "Create account"}</button>
            <button
              type="button"
              className="btn secondary"
              onClick={() => {
                setErr("");
                setInfo("");
                setPendingOtp(null);
                setOtp("");
                setMode(mode === "login" ? "signup" : "login");
              }}
            >
              {mode === "login" ? "New here? Sign up" : "I have an account"}
            </button>
          </div>
        </form>
      )}
    </main>
  );
}
