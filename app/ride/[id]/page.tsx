"use client";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import TopBar from "@/components/TopBar";
import HoldButton from "@/components/HoldButton";
import QuickSosListener, { getQuickSosEnabled, setQuickSosEnabled } from "@/components/QuickSosListener";
import FareBreakdown, { FareT } from "@/components/FareBreakdown";
import MapAppLinks from "@/components/MapAppLinks";
import UpiPaymentBox from "@/components/UpiPaymentBox";
import { ApiError, ago, api, captureCurrentPosition, inr, isConnectionError, useOnline, usePinger, usePoll } from "@/lib/client";
import { buildAlertText, smsUrl, whatsappUrl } from "@/lib/message";
import type { AlertDispatchSummary } from "@/lib/notify";
import { PLATFORM_UPI_ID, paymentSummary } from "@/lib/upi";

const MapView = dynamic(() => import("@/components/MapView"), { ssr: false });
type P = { lat: number; lng: number; accuracy: number | null; at: string };
type Alert = { id: string; contactId?: string | null; type: string; channel: string; status: string; detail: string | null; createdAt: string; contact: { name: string; phone?: string | null } | null };
type View = {
  ride: {
    id: string; status: string; startOtp: string | null; sosState: string; sosReason?: string | null; deviationState: string; promptedAt: string | null; devScore: number | null; passengerId: string;
    pickupAddress: string; dropAddress: string; pickupLat: number; pickupLng: number; dropLat: number; dropLng: number;
    routeJson: [number, number][]; altRoutesJson: [number, number][][]; estimateJson: FareT; finalJson: FareT | null;
    paymentMethod?: string; paymentTiming?: string; paymentStatus?: string; paidAmount?: number | null; paidAt?: string | null; upiRef?: string | null;
    passenger: { name: string; phone: string | null };
    driver: { name: string; phone: string | null; vehicleModel: string | null; vehicleColor: string | null; vehiclePlate: string | null; upiId?: string | null } | null;
    links: { id: string; token: string; lastViewedAt: string | null; contact: { id: string; name: string; phone: string } }[];
    escalations: { id: string; service: string; status: string; message: string; createdAt: string }[];
  };
  driverPing: P | null; passengerPing: P | null; alerts: Alert[]; trail: { lat: number; lng: number }[]; promptTimeoutS: number;
};

const STATUS_TEXT: Record<string, string> = { REQUESTED: "Looking for a driver", ACCEPTED: "Driver is on the way", ARRIVED: "Driver has arrived", STARTED: "Trip in progress", COMPLETED: "Trip completed", CANCELLED: "Ride cancelled" };
const SOS_OPEN = ["ACTIVE", "ESCALATED_POLICE", "ESCALATED_AMBULANCE"];
const chipClass = (s: string) => (["SENT", "LINK_LIVE", "FORWARDED"].includes(s) ? "ok" : ["FAILED"].includes(s) ? "bad" : "mid");
const statusLabel: Record<string, string> = { LINK_LIVE: "Live link ready", SENT: "Sent", FAILED: "Failed", NOT_CONFIGURED: "Tap to send" };

type DispatchItem = {
  link: { id: string; contact: { name: string; phone: string } };
  waSent: boolean;
  smsSent: boolean;
  waHref: string;
  smsHref: string;
};

function QuickDispatchPanel({
  mode,
  shareLoc,
  contacts,
  contactItems,
  allWaSent,
  allSmsSent,
  allContactsText,
}: {
  mode: "SOS" | "SHARE";
  shareLoc: { lat: number; lng: number };
  contacts: { name: string; phone: string }[];
  contactItems: DispatchItem[];
  allWaSent: boolean;
  allSmsSent: boolean;
  allContactsText: string;
}) {
  if (contacts.length === 0) return null;
  const coords = `${shareLoc.lat.toFixed(5)}, ${shareLoc.lng.toFixed(5)}`;
  return (
    <div style={{ margin: ".6rem 0", padding: ".6rem", background: "rgba(255,255,255,.78)", borderRadius: 8 }}>
      {allWaSent && allSmsSent ? (
        <small style={{ color: "var(--ok)", fontWeight: 600 }}>
          {mode === "SOS"
            ? `SOS alert sent automatically via WhatsApp and SMS to every contact (${coords}).`
            : `Live location automatically sent via WhatsApp and SMS to every trusted contact (${coords}).`}
        </small>
      ) : (
        <>
          <small style={{ display: "block", marginBottom: ".45rem" }}>
            Current location ready ({coords}).{" "}
            {allWaSent
              ? "WhatsApp sent automatically. Tap SMS to send by text message:"
              : "Tap WhatsApp or SMS to send immediately to your contacts:"}
          </small>
          {!allSmsSent && (
            <div className="row" style={{ gap: ".4rem", marginBottom: ".45rem" }}>
              <a className={mode === "SOS" ? "btn danger sm" : "btn sm"} href={smsUrl(contacts.map((c) => c.phone), allContactsText)}>
                SMS all contacts now
              </a>
            </div>
          )}
          <div style={{ display: "flex", flexDirection: "column", gap: ".35rem" }}>
            {contactItems.map((item) => (
              <div key={item.link.id} className="row split" style={{ alignItems: "center", gap: ".4rem" }}>
                <small style={{ margin: 0 }}><strong>{item.link.contact.name}</strong> ({item.link.contact.phone})</small>
                <span className="row" style={{ gap: ".35rem" }}>
                  <a className="btn secondary sm" href={item.waHref} target="_blank" rel="noreferrer">
                    {item.waSent ? "WhatsApp (Sent)" : "WhatsApp"}
                  </a>
                  <a className="btn secondary sm" href={item.smsHref}>
                    {item.smsSent ? "SMS (Sent)" : "SMS"}
                  </a>
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function prepareContacts(
  kind: "SOS" | "SHARE",
  ride: View["ride"],
  alerts: Alert[],
  shareLoc: { lat: number; lng: number; at: Date },
  origin: string,
  sosDispatch: AlertDispatchSummary | null,
) {
  const kindAlerts = alerts.filter((a) => a.type === kind);
  const matchContact = (a: Alert, l: View["ride"]["links"][number]) =>
    a.contactId ? a.contactId === l.contact.id : a.contact?.name === l.contact.name;
  const contactItems = ride.links.map((l) => {
    const mineAll = alerts.filter((a) => matchContact(a, l));
    const mineKind = kindAlerts.filter((a) => matchContact(a, l));
    const lastWeb = mineKind.find((a) => a.channel === "WEB_LINK") ?? mineAll.find((a) => a.channel === "WEB_LINK");
    const lastWa = mineKind.find((a) => a.channel === "WHATSAPP") ?? mineAll.find((a) => a.channel === "WHATSAPP");
    const lastSms = mineKind.find((a) => a.channel === "SMS_GATEWAY") ?? mineAll.find((a) => a.channel === "SMS_GATEWAY");
    const trackUrl = origin ? `${origin}/track/${l.token}` : `/track/${l.token}`;
    const shareText = buildAlertText(kind, {
      passenger: ride.passenger.name,
      driverName: ride.driver?.name ?? "Pending driver assignment",
      driverPhone: ride.driver?.phone ?? "-",
      plate: ride.driver?.vehiclePlate ?? "-",
      rideId: ride.id,
      loc: shareLoc,
      link: trackUrl,
    });
    const dispatched = kind === "SOS" ? sosDispatch?.contacts.find((c) => c.contactId === l.contact.id) : undefined;
    return {
      link: l,
      lastWeb,
      lastWa,
      lastSms,
      waSent: mineKind.find((a) => a.channel === "WHATSAPP")?.status === "SENT" || dispatched?.waStatus === "SENT",
      smsSent: mineKind.find((a) => a.channel === "SMS_GATEWAY")?.status === "SENT" || dispatched?.smsStatus === "SENT",
      trackUrl,
      shareText,
      waHref: whatsappUrl(l.contact.phone, shareText),
      smsHref: smsUrl([l.contact.phone], shareText),
    };
  });
  const allWaSent = contactItems.length > 0 && contactItems.every((c) => c.waSent);
  const allSmsSent = contactItems.length > 0 && contactItems.every((c) => c.smsSent);
  const firstTrackUrl = contactItems[0]?.trackUrl ?? "";
  const allContactsText = buildAlertText(kind, {
    passenger: ride.passenger.name,
    driverName: ride.driver?.name ?? "Pending driver assignment",
    driverPhone: ride.driver?.phone ?? "-",
    plate: ride.driver?.vehiclePlate ?? "-",
    rideId: ride.id,
    loc: shareLoc,
    link: firstTrackUrl,
  });
  return { contactItems, allWaSent, allSmsSent, allContactsText };
}

export default function RidePage({ params }: { params: { id: string } }) {
  const [pollMs, setPollMs] = useState(3500);
  const { data, error, reload } = usePoll<View>(`/api/rides/${params.id}`, pollMs);
  const online = useOnline();
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState(""); const [msg, setMsg] = useState(""); const [shareNotice, setShareNotice] = useState(""); const [payBusy, setPayBusy] = useState(false);
  const [sosBusy, setSosBusy] = useState(false); const [sosNotice, setSosNotice] = useState(""); const [sosDispatch, setSosDispatch] = useState<AlertDispatchSummary | null>(null);
  const [quickSosOn, setQuickSosOn] = useState(true);
  const [localSosMode, setLocalSosMode] = useState<"MANUAL" | "QUIET_TAP" | null>(null);
  const [quietPanelOpen, setQuietPanelOpen] = useState(false);
  const prevStatusRef = useRef<string | null>(null);
  const autoSharedRideRef = useRef<string | null>(null);
  const shareSnapshotRef = useRef<{
    allWaSent: boolean;
    allSmsSent: boolean;
    firstWaHref: string;
    hasPassengerPing: boolean;
    sosOpen: boolean;
    last: ReturnType<typeof usePinger>["last"];
  }>({ allWaSent: false, allSmsSent: false, firstWaHref: "", hasPassengerPing: false, sosOpen: false, last: null });
  useEffect(() => { setQuickSosOn(getQuickSosEnabled()); }, []);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  const ride = data?.ride;
  const sosOpen = !!ride && SOS_OPEN.includes(ride.sosState);
  const isQuietSos = sosOpen && (localSosMode === "QUIET_TAP" || ride?.sosReason === "QUIET_TAP");
  const isLoudSos = sosOpen && !isQuietSos;
  const toggleQuickSos = (next: boolean) => { setQuickSosOn(next); setQuickSosEnabled(next); };
  const paySummary = ride ? paymentSummary(ride) : null;
  const settled = !!ride && !!paySummary && !sosOpen && (
    (ride.status === "COMPLETED" && paySummary.balanceDue === 0) ||
    (ride.status === "CANCELLED" && (paySummary.refundDue === 0 || paySummary.status === "REFUNDED"))
  );
  useEffect(() => {
    setPollMs(settled ? 0 : 3500);
  }, [settled]);
  const live = !!ride && ["ACCEPTED", "ARRIVED", "STARTED"].includes(ride.status);
  const connDown = !online || isConnectionError(error);
  const canPing = !!ride && (["REQUESTED", "ACCEPTED", "ARRIVED", "STARTED"].includes(ride.status) || sosOpen);
  const { last, geoError } = usePinger(params.id, canPing, sosOpen ? 3000 : 6000);

  useEffect(() => {
    const status = ride?.status ?? null;
    const rideId = ride?.id ?? null;
    const prev = prevStatusRef.current;
    prevStatusRef.current = status;
    if (!rideId || status !== "STARTED" || prev === null || prev === "STARTED" || autoSharedRideRef.current === rideId) {
      return;
    }
    autoSharedRideRef.current = rideId;
    const snap = shareSnapshotRef.current;
    if (!snap.hasPassengerPing) {
      captureCurrentPosition(snap.last, 2500).then((loc) => {
        if (loc) api(`/api/rides/${rideId}/ping`, "POST", loc, { timeoutMs: 8000 }).then(() => reload()).catch(() => {});
      });
    }
    if (snap.sosOpen) return;
    if (snap.allWaSent && snap.allSmsSent) {
      setShareNotice("Trip started — live location sent automatically via WhatsApp and SMS to every trusted contact.");
      return;
    }
    const launched = snap.firstWaHref && typeof window !== "undefined"
      ? window.open(snap.firstWaHref, "_blank", "noopener,noreferrer")
      : null;
    setShareNotice(
      launched
        ? "Trip started! Opened WhatsApp with your live location link. Tap SMS below as well to send by text message."
        : "Trip started! Tap WhatsApp or SMS below to send your live location to your trusted contacts now.",
    );
  }, [ride?.id, ride?.status, reload]);

  const handleSosDispatch = useCallback((d?: AlertDispatchSummary | null, mode: "MANUAL" | "QUIET_TAP" = "MANUAL") => {
    if (!d) return;
    setSosDispatch(d);
    if (mode === "QUIET_TAP") return;
    setSosNotice(
      d.allWaSent && d.allSmsSent
        ? "SOS sent automatically via WhatsApp and SMS with your current location."
        : "SOS active with your current location. Server SMS/WhatsApp gateways are not configured — tap WhatsApp or SMS below to send from your device.",
    );
  }, []);

  const sendSos = useCallback(async (mode: "MANUAL" | "QUIET_TAP" = "MANUAL") => {
    if (mode === "MANUAL") {
      setMsg("");
      setSosNotice("");
    }
    setLocalSosMode(mode);
    setSosBusy(true);
    try {
      const loc = await captureCurrentPosition(last, 4000);
      const res = await api<{ already?: boolean; dispatch?: AlertDispatchSummary | null }>(
        `/api/rides/${params.id}/sos`,
        "POST",
        { ...(loc ?? {}), reason: mode },
      );
      handleSosDispatch(res.dispatch, mode);
      reload();
    } catch (e) {
      if (mode === "QUIET_TAP") setLocalSosMode(null);
      else setMsg(e instanceof ApiError ? e.message : "Internet connection is required to send SOS alerts.");
    } finally {
      setSosBusy(false);
    }
  }, [params.id, last, reload, handleSosDispatch]);

  async function sendDeviationHelp() {
    if (!ride) return;
    setMsg("");
    setSosNotice("");
    setLocalSosMode("MANUAL");
    setSosBusy(true);
    try {
      const loc = await captureCurrentPosition(last, 3500);
      const res = await api<{ already?: boolean; dispatch?: AlertDispatchSummary | null }>(
        `/api/rides/${ride.id}/deviation`,
        "POST",
        { answer: "HELP", ...(loc ?? {}) },
      );
      handleSosDispatch(res.dispatch, "MANUAL");
      reload();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setSosBusy(false);
    }
  }

  async function shareLiveNow() {
    if (!ride) return;
    setShareNotice("");
    setMsg("");
    try {
      const loc = await captureCurrentPosition(last, 3500);
      const res = await api<{ ok: boolean; dispatch?: AlertDispatchSummary | null }>(
        `/api/rides/${ride.id}/share`,
        "POST",
        loc ?? {},
      );
      const d = res.dispatch;
      setShareNotice(
        d && d.allWaSent && d.allSmsSent
          ? "Live location sent via WhatsApp and SMS to all trusted contacts."
          : "Live location alerts ready for all trusted contacts.",
      );
      reload();
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  async function call(path: string, method: string, body?: unknown) {
    setMsg("");
    try { await api(path, method, body); reload(); } catch (e) { setMsg((e as Error).message); }
  }

  if (error && !data) {
    return (
      <>
        <TopBar home="/passenger" />
        <main className="page" style={{ maxWidth: 560 }}>
          <div className="card warn">
            <h2>{isConnectionError(error) ? "Network connection lost" : "Unable to load ride"}</h2>
            <p className="err">{error.message}</p>
            {isConnectionError(error) && <p className="muted">Trying to reconnect automatically when internet returns.</p>}
            <div className="row">
              <button type="button" className="btn" onClick={reload}>Retry now</button>
              <Link className="btn secondary" href="/passenger">Back to home</Link>
            </div>
          </div>
        </main>
      </>
    );
  }
  if (!data || !ride) return <><TopBar home="/passenger" /><main className="page"><p>Loading ride</p></main></>;

  const serverPing =
    data.passengerPing && data.driverPing
      ? new Date(data.passengerPing.at) >= new Date(data.driverPing.at)
        ? data.passengerPing
        : data.driverPing
      : (data.passengerPing ?? data.driverPing);
  const best = last
    ? { lat: last.lat, lng: last.lng, at: new Date(last.at), accuracy: last.accuracy }
    : serverPing
      ? { ...serverPing, at: new Date(serverPing.at) }
      : null;
  const shareLoc = best
    ? { lat: best.lat, lng: best.lng, at: best.at }
    : sosDispatch?.location
      ? { lat: sosDispatch.location.lat, lng: sosDispatch.location.lng, at: new Date(sosDispatch.location.at) }
      : { lat: ride.pickupLat, lng: ride.pickupLng, at: new Date() };
  const contacts = ride.links.map((l) => l.contact);
  const pay = paymentSummary(ride);
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const shareView = prepareContacts("SHARE", ride, data.alerts, shareLoc, origin, sosDispatch);
  const sosView = sosOpen ? prepareContacts("SOS", ride, data.alerts, shareLoc, origin, sosDispatch) : null;
  const mainView = isLoudSos && sosView ? sosView : shareView;
  const { contactItems, allWaSent, allSmsSent, allContactsText } = mainView;
  shareSnapshotRef.current = {
    allWaSent: shareView.allWaSent,
    allSmsSent: shareView.allSmsSent,
    firstWaHref: shareView.contactItems[0]?.waHref ?? "",
    hasPassengerPing: !!data.passengerPing,
    sosOpen,
    last,
  };

  const cancelSosAction = () => {
    if (!confirm("Cancel SOS? Your contacts will be told you cancelled.")) return;
    setLocalSosMode(null);
    setQuietPanelOpen(false);
    setSosDispatch(null);
    setSosNotice("");
    call(`/api/rides/${ride.id}/sos`, "DELETE");
  };

  const prompt = ride.deviationState === "PASSENGER_PROMPTED" && ride.promptedAt;
  const left = prompt ? Math.max(0, data.promptTimeoutS - Math.round((now - new Date(ride.promptedAt!).getTime()) / 1000)) : 0;

  const markers = [
    { pos: [ride.pickupLat, ride.pickupLng] as [number, number], color: "#0B7A75", label: "Pickup", radius: 6 },
    { pos: [ride.dropLat, ride.dropLng] as [number, number], color: "#C8102E", label: "Drop", radius: 6 },
    ...(data.driverPing ? [{ pos: [data.driverPing.lat, data.driverPing.lng] as [number, number], color: "#2457D6", label: `Cab (${ago(data.driverPing.at)})` }] : []),
    ...(best ? [{ pos: [best.lat, best.lng] as [number, number], color: "#FFB400", label: `You (${ago(best.at)})`, accuracy: best.accuracy ?? undefined }] : []),
  ];

  const banner = isQuietSos
    ? { c: "", t: STATUS_TEXT[ride.status] }
    : sosOpen
      ? { c: "red", t: ride.sosState === "ACTIVE" ? "SOS is active. Your trusted contacts have been alerted silently." : `SOS is active. A contact asked for ${ride.sosState === "ESCALATED_POLICE" ? "police" : "an ambulance"}.` }
      : ride.deviationState === "CONTACTS_ALERTED"
        ? { c: "amber", t: "Your contacts were told about a possible route deviation because you did not respond. Tap I'm OK if you are safe." }
        : ride.sosState === "CANCELLED"
          ? { c: "green", t: "SOS cancelled. Your contacts were informed." }
          : { c: "", t: STATUS_TEXT[ride.status] };

  return (
    <>
      <QuickSosListener
        enabled={quickSosOn}
        status={ride.status}
        sosActive={sosOpen}
        onTrigger={() => { void sendSos("QUIET_TAP"); }}
      />
      {isQuietSos && (
        <>
          <button
            type="button"
            className="quiet-sos-dot"
            aria-label="SOS active"
            aria-expanded={quietPanelOpen}
            onClick={() => setQuietPanelOpen((o) => !o)}
          />
          {quietPanelOpen && sosView && (
            <div className="quiet-sos-panel" role="dialog" aria-label="SOS active">
              <div className="row split" style={{ marginBottom: ".4rem" }}>
                <h2 style={{ margin: 0, fontSize: "1rem" }}>Contacts notified</h2>
                <button type="button" className="btn secondary sm" onClick={() => setQuietPanelOpen(false)}>Close</button>
              </div>
              {contacts.length > 0 && (
                <ul className="list" style={{ marginBottom: ".5rem" }}>
                  {sosView.contactItems.map((item) => (
                    <li key={item.link.id} className="row split" style={{ padding: ".35rem 0", fontSize: ".88rem" }}>
                      <span><strong>{item.link.contact.name}</strong><small>{item.link.contact.phone}</small></span>
                      <span>
                        <span className={`chip ${chipClass(item.lastWeb?.status ?? "LINK_LIVE")}`}>
                          {item.lastWeb ? (statusLabel[item.lastWeb.status] ?? item.lastWeb.status) : "Live link ready"}
                        </span>{" "}
                        {item.lastWa && <span className={`chip ${chipClass(item.lastWa.status)}`}>WA: {statusLabel[item.lastWa.status] ?? item.lastWa.status}</span>}{" "}
                        {item.lastSms && <span className={`chip ${chipClass(item.lastSms.status)}`}>SMS: {statusLabel[item.lastSms.status] ?? item.lastSms.status}</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <QuickDispatchPanel
                mode="SOS"
                shareLoc={shareLoc}
                contacts={contacts}
                contactItems={sosView.contactItems}
                allWaSent={sosView.allWaSent}
                allSmsSent={sosView.allSmsSent}
                allContactsText={sosView.allContactsText}
              />
              <button type="button" className="btn danger" style={{ width: "100%", marginTop: ".35rem" }} disabled={connDown} onClick={cancelSosAction}>
                Cancel SOS (I am safe)
              </button>
            </div>
          )}
        </>
      )}
      <TopBar name={ride.passenger.name} home="/passenger" />
      <main className="page">
        {connDown && (
          <div className="banner amber row split" role="status">
            <span>Internet connection is required. Live location tracking, ride status, and SOS alerts do not work offline.</span>
            <button type="button" className="btn secondary sm" onClick={reload}>Retry</button>
          </div>
        )}
        <div className={`banner ${banner.c} ${isLoudSos ? "pulse" : ""}`} role="status">{banner.t}</div>
        <div className="row split" style={{ marginBottom: ".8rem" }}>
          <Link className="btn secondary" href="/passenger">Back to home</Link>
          {["REQUESTED", "ACCEPTED", "ARRIVED", "STARTED"].includes(ride.status) && (
            <button type="button" className="btn secondary" disabled={connDown} onClick={() => { if (ride.status !== "STARTED" || confirm("Cancel this ride in progress?")) call(`/api/rides/${ride.id}/status`, "POST", { to: "CANCELLED" }); }}>Cancel ride</button>
          )}
        </div>
        {msg && <p className="err" role="alert">{msg}</p>}
        {geoError && canPing && <p className="err">Location is off: {geoError}. Safety features need your location.</p>}

        <div className="cols">
          <section>
            <div className="map"><MapView height={340} fitKey={`${ride.id}${ride.status}`} markers={markers}
              routes={[{ coords: ride.routeJson, color: "#2457D6" }, ...ride.altRoutesJson.map((c) => ({ coords: c, color: "#8FA3D9", dashed: true, weight: 3 })), { coords: data.trail.map((t) => [t.lat, t.lng] as [number, number]), color: "#FFB400", weight: 4 }]} /></div>
            {["ACCEPTED", "ARRIVED"].includes(ride.status) && ride.startOtp && (
              <div className="card warn">
                <h2>Your trip OTP</h2>
                <p className="big" style={{ letterSpacing: ".3em", margin: 0 }} aria-label={`OTP ${ride.startOtp.split("").join(" ")}`}>{ride.startOtp}</p>
                <small>Tell this code to the driver only after you have checked the cab number and driver name below. The trip starts when the driver enters it.</small>
              </div>
            )}
            <div className="card">
              <h2>Trip</h2>
              <p style={{ margin: 0 }}>{ride.pickupAddress}<br /><span className="muted">to</span><br />{ride.dropAddress}</p>
              <small>Ride ID {ride.id}</small>
              {ride.driver ? (
                <p style={{ marginBottom: 0 }}><strong>{ride.driver.name}</strong> {ride.driver.phone && <a href={`tel:${ride.driver.phone}`}>{ride.driver.phone}</a>}<br />
                  {ride.driver.vehicleColor} {ride.driver.vehicleModel}, <strong>{ride.driver.vehiclePlate}</strong></p>
              ) : <p className="muted">Waiting for a driver to accept.</p>}
              {["REQUESTED", "ACCEPTED", "ARRIVED", "STARTED"].includes(ride.status) && <button className="btn secondary" disabled={connDown} style={{ marginTop: ".6rem" }} onClick={() => { if (ride.status !== "STARTED" || confirm("Cancel this ride in progress?")) call(`/api/rides/${ride.id}/status`, "POST", { to: "CANCELLED" }); }}>Cancel ride</button>}
            </div>
            <div className="card">
              <h2>{ride.finalJson ? "Final fare" : "Fare estimate"}</h2>
              <FareBreakdown fare={ride.finalJson ?? ride.estimateJson} estimate={ride.estimateJson} />
            </div>
            <div className="card">
              <div className="row split">
                <h2 style={{ margin: 0 }}>Payment</h2>
                <span className={`chip ${pay.status === "PAID" || (pay.timing === "PREPAID" && pay.balanceDue === 0 && ride.status !== "CANCELLED") ? "ok" : pay.status === "REFUND_DUE" ? "mid" : ""}`}>{pay.label}</span>
              </div>
              {pay.timing === "PREPAID" && pay.paid > 0 && (
                <p style={{ margin: ".5rem 0 0" }}>
                  Previously paid upfront via UPI: <strong>{inr(pay.paid)}</strong>
                  {ride.upiRef ? <> (Ref <code>{ride.upiRef}</code>)</> : null}
                </p>
              )}
              {ride.status === "CANCELLED" && pay.refundDue > 0 && (
                <p className="err" style={{ margin: ".5rem 0 0" }}>Refund due: {inr(pay.refundDue)} (prepaid UPI ride cancelled).</p>
              )}
              {ride.status === "COMPLETED" && pay.refundDue > 0 && (
                <p className="muted" style={{ margin: ".5rem 0 0" }}>Final fare is {inr(pay.refundDue)} lower than your prepaid amount (refund due).</p>
              )}
              {ride.status === "COMPLETED" && pay.balanceDue > 0 && (
                <>
                  {pay.timing === "PREPAID" && (
                    <p style={{ margin: ".45rem 0 0" }}>Additional balance due after trip: <strong>{inr(pay.balanceDue)}</strong></p>
                  )}
                  <UpiPaymentBox
                    amount={pay.balanceDue}
                    upiId={ride.driver?.upiId || PLATFORM_UPI_ID}
                    payeeName={ride.driver?.name || "Smart Ride"}
                    note={`Smart Ride trip ${ride.id}`}
                    refId={ride.id}
                    confirmLabel={`Confirm UPI payment (${inr(pay.balanceDue)})`}
                    disabled={connDown}
                    busy={payBusy}
                    onConfirm={async (upiRef) => {
                      setPayBusy(true);
                      try { await call(`/api/rides/${ride.id}/payment`, "POST", { action: "PAY", method: "UPI", upiRef }); }
                      finally { setPayBusy(false); }
                    }}
                  />
                </>
              )}
              {ride.status === "COMPLETED" && pay.balanceDue === 0 && pay.paid > 0 && (
                <p style={{ margin: ".45rem 0 0", color: "var(--ok)" }}>
                  <strong>Paid in full ({inr(pay.paid)})</strong>{ride.upiRef ? <> · Ref <code>{ride.upiRef}</code></> : null}.
                </p>
              )}
              {ride.status !== "COMPLETED" && ride.status !== "CANCELLED" && pay.balanceDue > 0 && (
                <small style={{ marginTop: ".45rem" }}>
                  {pay.method === "UPI"
                    ? `Pay after ride via UPI: once the trip finishes, you can pay the final fare to ${ride.driver?.upiId || "the driver's UPI ID"}.`
                    : "Cash pay after ride: settle the final fare directly with the driver at drop-off."}
                </small>
              )}
            </div>
          </section>

          <section>
            {(live || sosOpen) && (
              <div className={`card ${isLoudSos ? "alert" : "warn"}`}>
                <h2>Safety</h2>
                {!isLoudSos ? (
                  <>
                    <HoldButton label={sosBusy ? "Sending SOS..." : "Hold for SOS"} hint="Hold for 1.5 seconds. Captures your current location and alerts all trusted contacts." holdMs={1500} onComplete={() => sendSos("MANUAL")} disabled={ride.status === "REQUESTED" || connDown || sosBusy} />
                    <label className="toggle-row">
                      <input
                        type="checkbox"
                        checked={quickSosOn}
                        onChange={(e) => toggleQuickSos(e.target.checked)}
                      />
                      <span>Quick SOS (5 taps)</span>
                    </label>
                    {quickSosOn && (ride.status === "ACCEPTED" || ride.status === "ARRIVED") && !isQuietSos && (
                      <small className="muted" style={{ marginTop: ".2rem" }}>
                        Tip: tap 5 times quickly anywhere to send SOS quietly
                      </small>
                    )}
                    {connDown && <small className="err" style={{ textAlign: "center", marginTop: ".35rem" }}>Internet connection is required to send SOS alerts.</small>}
                  </>
                ) : (
                  <>
                    <p>Contacts can see your live location and ask for police or an ambulance. Only you can cancel.</p>
                    {sosNotice && (
                      <p style={{ margin: ".45rem 0", fontWeight: 600, color: sosView && sosView.allWaSent && sosView.allSmsSent ? "var(--ok)" : "var(--danger)" }} role="status">
                        {sosNotice}
                      </p>
                    )}
                    {sosView && (
                      <QuickDispatchPanel
                        mode="SOS"
                        shareLoc={shareLoc}
                        contacts={contacts}
                        contactItems={sosView.contactItems}
                        allWaSent={sosView.allWaSent}
                        allSmsSent={sosView.allSmsSent}
                        allContactsText={sosView.allContactsText}
                      />
                    )}
                    <button className="btn danger" disabled={connDown} onClick={cancelSosAction}>
                      Cancel SOS (I am safe)
                    </button>
                  </>
                )}
                {ride.deviationState === "CONTACTS_ALERTED" && !sosOpen && <button className="btn" disabled={connDown} style={{ marginTop: ".6rem" }} onClick={() => call(`/api/rides/${ride.id}/deviation`, "POST", { answer: "OK" })}>I am OK, clear the alert</button>}
                {best && !connDown && (
                  <div style={{ marginTop: ".6rem" }}>
                    <small>Your last location: {best.lat.toFixed(5)}, {best.lng.toFixed(5)} ({ago(best.at)}{best.accuracy ? `, within ${Math.round(best.accuracy)} m` : ""})</small>
                    <MapAppLinks lat={best.lat} lng={best.lng} label="My Smart Ride location" timeIso={best.at.toISOString()} compact />
                  </div>
                )}
              </div>
            )}

            {ride.status === "STARTED" && !sosOpen && contacts.length > 0 && (
              <div className="card warn">
                <h2>Live location sharing</h2>
                <QuickDispatchPanel
                  mode="SHARE"
                  shareLoc={shareLoc}
                  contacts={contacts}
                  contactItems={shareView.contactItems}
                  allWaSent={shareView.allWaSent}
                  allSmsSent={shareView.allSmsSent}
                  allContactsText={shareView.allContactsText}
                />
              </div>
            )}

            <div className="card">
              <div className="row split" style={{ marginBottom: ".4rem" }}>
                <h2 style={{ margin: 0 }}>Trusted contacts</h2>
                <span className="row">
                  {canPing && contacts.length > 0 && (
                    <a className="btn secondary sm" href={smsUrl(contacts.map((c) => c.phone), allContactsText)}>SMS all</a>
                  )}
                  {canPing && ride.links.length > 0 && (
                    <button type="button" className="btn secondary sm" onClick={shareLiveNow}>
                      Share live now
                    </button>
                  )}
                </span>
              </div>
              {(ride.status === "STARTED" || isLoudSos) && contacts.length > 0 && (
                <small style={{ color: allWaSent && allSmsSent ? "var(--ok)" : "var(--ink)", marginBottom: ".45rem" }}>
                  {allWaSent && allSmsSent
                    ? "Live location and tracking links were automatically sent via WhatsApp and SMS to every contact's mobile number."
                    : "Trip live tracking is active. Tap WhatsApp or SMS next to any contact's mobile number to open a pre-filled message right away (or add Twilio / Meta WhatsApp API keys for silent server delivery)."}
                </small>
              )}
              {shareNotice && !isQuietSos && <small style={{ color: "var(--ok)", marginBottom: ".4rem" }}>{shareNotice}</small>}
              <table className="tbl"><tbody>
                {contactItems.map((item) => {
                  const { link: l, lastWeb, lastWa, lastSms, trackUrl, shareText, waHref, smsHref } = item;
                  return (
                    <tr key={l.id}><td><strong>{l.contact.name}</strong> <small>{l.contact.phone} · {l.lastViewedAt ? `Opened tracking ${ago(l.lastViewedAt)}` : "Not opened yet"}</small>
                        <div className="row" style={{ gap: ".4rem", marginTop: ".35rem" }}>
                          <a className="btn secondary sm" href={`/track/${l.token}`} target="_blank" rel="noreferrer">Open live view</a>
                          <a className="btn secondary sm" href={waHref} target="_blank" rel="noreferrer">WhatsApp</a>
                          <a className="btn secondary sm" href={smsHref}>SMS</a>
                          <button type="button" className="btn secondary sm" onClick={async () => {
                            if (navigator.share) { try { await navigator.share({ title: `${ride.passenger.name}'s Smart Ride`, text: shareText, url: trackUrl }); return; } catch {} }
                            await navigator.clipboard?.writeText(shareText);
                            setCopied(l.id);
                            setTimeout(() => setCopied((c) => (c === l.id ? "" : c)), 2000);
                          }}>{copied === l.id ? "Copied" : "Share / Copy"}</button>
                        </div></td>
                      <td>
                        <span className={`chip ${chipClass(lastWeb?.status ?? (canPing ? "LINK_LIVE" : ""))}`}>
                          {lastWeb ? (statusLabel[lastWeb.status] ?? lastWeb.status) : (canPing ? "Live link ready" : "Ended")}
                        </span>
                        {lastWa && (
                          <><br /><span className={`chip ${chipClass(lastWa.status)}`} style={{ marginTop: ".2rem" }}>
                            WhatsApp: {statusLabel[lastWa.status] ?? lastWa.status}
                          </span></>
                        )}
                        {lastSms && (
                          <><br /><span className={`chip ${chipClass(lastSms.status)}`} style={{ marginTop: ".2rem" }}>
                            SMS: {statusLabel[lastSms.status] ?? lastSms.status}
                          </span></>
                        )}
                      </td></tr>
                  );
                })}
              </tbody></table>
            </div>

            {!isQuietSos && ride.escalations.length > 0 && (
              <div className="card alert"><h2>Emergency requests</h2><ul className="list">{ride.escalations.map((e) => <li key={e.id}><strong>{e.service}</strong> <span className={`chip ${chipClass(e.status)}`}>{e.status}</span><small>{e.message} ({ago(e.createdAt)})</small></li>)}</ul></div>
            )}

            <Link className="btn secondary" href="/passenger">Back to home</Link>
          </section>
        </div>
      </main>

      {prompt && (
        <div className="overlay" role="alertdialog" aria-labelledby="dv">
          <div className="modal">
            <h2 id="dv">Are you safe?</h2>
            <p>Your cab has left the planned route and we could not match it to a normal alternative. This may be harmless, such as a diversion.</p>
            <p className="big">{left}s</p>
            <p className="muted">If you do not answer, your trusted contacts will be notified.</p>
            <div className="row">
              <button className="btn" onClick={() => call(`/api/rides/${ride.id}/deviation`, "POST", { answer: "OK" })}>I am OK</button>
              <button className="btn danger" disabled={sosBusy || connDown} onClick={sendDeviationHelp}>{sosBusy ? "Sending SOS..." : "I need help"}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
