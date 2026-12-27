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
import {
  ContactReachState,
  PublicChannelInfo,
  isChannelDelivered,
  reachState,
} from "@/lib/channels";
import { ApiError, ago, api, captureCurrentPosition, inr, isConnectionError, useOnline, usePinger, usePoll } from "@/lib/client";
import { QueuedGpsFix, readLastGpsFix } from "@/lib/gpsQueue";
import { buildAlertText, buildOfflineLocationSmsText, smsUrl, whatsappUrl } from "@/lib/message";
import type { AlertDispatchSummary } from "@/lib/notify";
import { safetyReasonText } from "@/lib/safetyChecks";
import { PLATFORM_UPI_ID, paymentSummary } from "@/lib/upi";

const MapView = dynamic(() => import("@/components/MapView"), { ssr: false });
type P = { lat: number; lng: number; accuracy: number | null; at: string };
type Alert = { id: string; contactId?: string | null; type: string; channel: string; status: string; detail: string | null; createdAt: string; contact: { name: string; phone?: string | null } | null };
type View = {
  ride: {
    id: string; status: string; startOtp: string | null; sosState: string; sosReason?: string | null;
    deviationState: string; safetyReason?: string | null; promptedAt: string | null; devScore: number | null; checkInAt?: string | null; passengerId: string;
    pickupAddress: string; dropAddress: string; pickupLat: number; pickupLng: number; dropLat: number; dropLng: number;
    routeJson: [number, number][]; altRoutesJson: [number, number][][]; estimateJson: FareT; finalJson: FareT | null;
    paymentMethod?: string; paymentTiming?: string; paymentStatus?: string; paidAmount?: number | null; paidAt?: string | null; upiRef?: string | null;
    passenger: { name: string; phone: string | null };
    driver: { name: string; phone: string | null; vehicleModel: string | null; vehicleColor: string | null; vehiclePlate: string | null; vehicleType?: string | null; photo?: string | null; upiId?: string | null } | null;
    links: { id: string; token: string; lastViewedAt: string | null; contact: { id: string; name: string; phone: string } }[];
    escalations: { id: string; service: string; status: string; message: string; createdAt: string }[];
  };
  driverPing: P | null;
  passengerPing: P | null;
  alerts: Alert[];
  trail: { lat: number; lng: number }[];
  promptTimeoutS: number;
  channels?: PublicChannelInfo;
};

type PendingSos = {
  rideId: string;
  reason: "MANUAL" | "QUIET_TAP" | "DEVIATION_HELP";
  loc: { lat: number; lng: number; accuracy?: number } | null;
  queuedAt: string;
};

const STATUS_TEXT: Record<string, string> = { REQUESTED: "Looking for a driver", ACCEPTED: "Driver is on the way", ARRIVED: "Driver has arrived", STARTED: "Trip in progress", COMPLETION_CHECK: "Confirming trip ended safely", COMPLETED: "Trip completed", CANCELLED: "Ride cancelled" };
const SOS_OPEN = ["ACTIVE", "ESCALATED_POLICE", "ESCALATED_AMBULANCE"];
const chipClass = (s: string) => (["SENT", "DELIVERED", "LINK_LIVE", "FORWARDED"].includes(s) ? "ok" : ["FAILED"].includes(s) ? "bad" : "mid");
const statusLabel: Record<string, string> = { LINK_LIVE: "Live link ready", SENT: "Sent", DELIVERED: "Delivered", FAILED: "Failed", NOT_CONFIGURED: "Not set up" };
const EMPTY_CHANNELS: PublicChannelInfo = { smsConfigured: false, whatsappConfigured: false, anyConfigured: false, smsFrom: null, smsViaMessagingService: false, whatsappFrom: null, whatsappJoinCode: null, isSandboxWhatsapp: false };

const pendingSosKey = (id: string) => `sr_pending_sos_${id}`;
const rideCacheKey = (id: string) => `sr_ride_cache_${id}`;

function readPendingSos(id: string): PendingSos | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(pendingSosKey(id));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingSos;
    return parsed?.rideId === id ? parsed : null;
  } catch {
    return null;
  }
}

function writePendingSos(id: string, next: PendingSos | null) {
  try {
    if (typeof window === "undefined") return;
    if (next) window.localStorage.setItem(pendingSosKey(id), JSON.stringify(next));
    else window.localStorage.removeItem(pendingSosKey(id));
  } catch {
    // Ignore storage quota or restricted context errors.
  }
}

function readCachedView(id: string): View | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(rideCacheKey(id));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as View;
    return parsed?.ride?.id === id ? parsed : null;
  } catch {
    return null;
  }
}

function writeCachedView(id: string, view: View) {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(rideCacheKey(id), JSON.stringify(view));
  } catch {
    // Ignore storage quota errors.
  }
}

type ContactItem = {
  link: View["ride"]["links"][number];
  lastWeb?: Alert;
  lastWa?: Alert;
  lastSms?: Alert;
  smsStatus: string;
  waStatus: string;
  reach: ContactReachState;
  progressText: string;
  trackUrl: string;
  shareText: string;
  waHref: string;
  smsHref: string;
};

function describeContactProgress(
  name: string,
  smsStatus: string,
  waStatus: string,
  reach: ContactReachState,
  lastViewedAt: string | null,
  offlineQueued: boolean,
): string {
  if (offlineQueued) return `Offline SOS queued for ${name} — tap SMS below to send now`;
  if (reach === "ALERTING") return `Alerting ${name}...`;
  const smsOk = isChannelDelivered(smsStatus);
  const waOk = isChannelDelivered(waStatus);
  if (smsOk && waOk) return "Sent by SMS and WhatsApp";
  if (smsOk && waStatus === "FAILED") return "Sent by SMS · WhatsApp failed";
  if (waOk && smsStatus === "FAILED") return "Sent by WhatsApp · SMS failed";
  if (smsOk) return "Sent by SMS";
  if (waOk) return "Sent by WhatsApp";
  if (lastViewedAt) return `${name} opened your live tracking link`;
  if (reach === "UNCONFIGURED") return `Server SMS/WhatsApp not set up — use manual buttons for ${name}`;
  return `Automatic alerts failed after retries for ${name}`;
}

function SosProgressPanel({
  offlineQueued,
  channels,
  contacts,
  contactItems,
  allContactsText,
}: {
  offlineQueued: boolean;
  channels: PublicChannelInfo;
  contacts: { name: string; phone: string }[];
  contactItems: ContactItem[];
  allContactsText: string;
}) {
  if (contacts.length === 0) return null;
  const anyUnreached = contactItems.some((c) => c.reach === "UNREACHED");

  return (
    <div style={{ margin: ".6rem 0", padding: ".65rem", background: "rgba(255,255,255,.86)", border: "1px solid var(--line)", borderRadius: 6 }}>
      {offlineQueued && (
        <div style={{ marginBottom: ".55rem" }}>
          <p className="err" style={{ margin: "0 0 .35rem" }}>
            You appear offline or unreachable. A website cannot send SMS silently without internet. Your SOS is queued and will auto-send when back online.
          </p>
          <a className="btn danger sm" href={smsUrl(contacts.map((c) => c.phone), allContactsText)}>
            SMS all contacts now
          </a>
        </div>
      )}

      {!offlineQueued && !channels.anyConfigured && (
        <div style={{ marginBottom: ".55rem" }}>
          <div className="banner amber" role="alert" style={{ marginBottom: ".45rem", padding: ".55rem .7rem", fontSize: ".9rem" }}>
            Automatic SMS and WhatsApp are not set up on this site yet. Site owner: add Twilio in <code>DEPLOY.md</code> Step 6. Use the manual buttons below:
          </div>
          <a className="btn danger sm" href={smsUrl(contacts.map((c) => c.phone), allContactsText)}>
            SMS all contacts now
          </a>
        </div>
      )}

      {!offlineQueued && channels.anyConfigured && (
        <small style={{ marginBottom: ".45rem" }}>
          Sent by Smart Ride&apos;s server numbers
          {channels.smsFrom ? ` (SMS: ${channels.smsFrom})` : ""}
          {channels.whatsappFrom ? ` (WhatsApp: ${channels.whatsappFrom})` : ""}, not from your personal WhatsApp.
        </small>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: ".45rem" }}>
        {contactItems.map((item) => {
          const smsOk = isChannelDelivered(item.smsStatus);
          const waOk = isChannelDelivered(item.waStatus);
          const showUnreachedManual = !offlineQueued && (item.reach === "UNREACHED" || item.reach === "UNCONFIGURED");
          const showPartialSms = !offlineQueued && item.reach === "PARTIAL" && !smsOk;
          const showPartialWa = !offlineQueued && item.reach === "PARTIAL" && !waOk;
          return (
            <div key={item.link.id} style={{ padding: ".4rem .5rem", background: "#fff", border: "1px solid var(--line)", borderRadius: 4 }}>
              <div className="row split" style={{ gap: ".35rem" }}>
                <strong style={{ fontSize: ".92rem" }}>{item.link.contact.name}</strong>
                <span className="row" style={{ gap: ".25rem" }}>
                  <span className={`chip ${chipClass(item.smsStatus)}`}>SMS: {statusLabel[item.smsStatus] ?? item.smsStatus}</span>
                  <span className={`chip ${chipClass(item.waStatus)}`}>WA: {statusLabel[item.waStatus] ?? item.waStatus}</span>
                </span>
              </div>
              <small style={{ marginTop: ".2rem", color: smsOk && waOk ? "var(--ok)" : item.reach === "UNREACHED" ? "var(--danger)" : "var(--muted)", fontWeight: 600 }}>
                {item.progressText}
              </small>
              {(offlineQueued || showUnreachedManual || showPartialSms || showPartialWa) && (
                <div className="row" style={{ gap: ".35rem", marginTop: ".35rem" }}>
                  {(offlineQueued || showUnreachedManual || showPartialSms) && (
                    <a className="btn secondary sm" href={item.smsHref}>SMS</a>
                  )}
                  {!offlineQueued && (showUnreachedManual || showPartialWa) && (
                    <a className="btn secondary sm" href={item.waHref} target="_blank" rel="noreferrer">WhatsApp</a>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {!offlineQueued && channels.anyConfigured && !anyUnreached && (
        <details className="send-yourself">
          <summary>Send it yourself too</summary>
          <small style={{ margin: ".35rem 0" }}>Opens your own SMS or WhatsApp app with pre-filled messages (uses your own number):</small>
          <div className="row" style={{ gap: ".35rem", marginBottom: ".4rem" }}>
            <a className="btn secondary sm" href={smsUrl(contacts.map((c) => c.phone), allContactsText)}>SMS all</a>
          </div>
          {contactItems.map((item) => (
            <div key={item.link.id} className="row split" style={{ marginTop: ".25rem" }}>
              <small style={{ margin: 0 }}>{item.link.contact.name}</small>
              <span className="row" style={{ gap: ".3rem" }}>
                <a className="btn secondary sm" href={item.waHref} target="_blank" rel="noreferrer">WhatsApp</a>
                <a className="btn secondary sm" href={item.smsHref}>SMS</a>
              </span>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

function prepareContacts(
  kind: "SOS" | "SHARE",
  ride: View["ride"],
  alerts: Alert[],
  shareLoc: { lat: number; lng: number; at: Date; accuracy?: number | null },
  origin: string,
  sosDispatch: AlertDispatchSummary | null,
  channels: PublicChannelInfo,
  sosInFlight: boolean,
  offlineQueued: boolean,
  offlineSmsMode = offlineQueued,
): { contactItems: ContactItem[]; allContactsText: string } {
  const kindAlerts = alerts.filter((a) => a.type === kind);
  const matchContact = (a: Alert, l: View["ride"]["links"][number]) =>
    a.contactId ? a.contactId === l.contact.id : a.contact?.name === l.contact.name;

  const contactItems: ContactItem[] = ride.links.map((l) => {
    const mineAll = alerts.filter((a) => matchContact(a, l));
    const mineKind = kindAlerts.filter((a) => matchContact(a, l));
    const lastWeb = mineKind.find((a) => a.channel === "WEB_LINK") ?? mineAll.find((a) => a.channel === "WEB_LINK");
    const lastWa = mineKind.find((a) => a.channel === "WHATSAPP") ?? mineAll.find((a) => a.channel === "WHATSAPP");
    const lastSms = mineKind.find((a) => a.channel === "SMS_GATEWAY") ?? mineAll.find((a) => a.channel === "SMS_GATEWAY");
    const dispatched = kind === "SOS" ? sosDispatch?.contacts.find((c) => c.contactId === l.contact.id) : undefined;

    const rawWaStatus = sosInFlight && kind === "SOS" ? "PENDING" : (lastWa?.status ?? dispatched?.waStatus ?? (channels.whatsappConfigured ? "PENDING" : "NOT_CONFIGURED"));
    const rawSmsStatus = sosInFlight && kind === "SOS" ? "PENDING" : (lastSms?.status ?? dispatched?.smsStatus ?? (channels.smsConfigured ? "PENDING" : "NOT_CONFIGURED"));
    const reach = reachState({
      smsStatus: rawSmsStatus,
      waStatus: rawWaStatus,
      lastViewedAt: l.lastViewedAt,
      anyConfigured: channels.anyConfigured,
      pending: sosInFlight && kind === "SOS",
    });

    const trackUrl = origin ? `${origin}/track/${l.token}` : `/track/${l.token}`;
    const msgCtx = {
      passenger: ride.passenger.name,
      driverName: ride.driver?.name ?? "Pending driver assignment",
      driverPhone: ride.driver?.phone ?? "-",
      plate: ride.driver?.vehiclePlate ?? "-",
      rideId: ride.id,
      loc: shareLoc,
      link: trackUrl,
    };
    const shareText = buildAlertText(kind, msgCtx);
    const offlineText = offlineSmsMode ? buildOfflineLocationSmsText({ ...msgCtx, urgent: kind === "SOS" }) : shareText;

    return {
      link: l,
      lastWeb,
      lastWa,
      lastSms,
      smsStatus: rawSmsStatus,
      waStatus: rawWaStatus,
      reach,
      progressText: describeContactProgress(l.contact.name, rawSmsStatus, rawWaStatus, reach, l.lastViewedAt, offlineQueued),
      trackUrl,
      shareText,
      waHref: whatsappUrl(l.contact.phone, shareText),
      smsHref: smsUrl([l.contact.phone], offlineText),
    };
  });

  const firstTrackUrl = contactItems[0]?.trackUrl ?? "";
  const baseAllCtx = {
    passenger: ride.passenger.name,
    driverName: ride.driver?.name ?? "Pending driver assignment",
    driverPhone: ride.driver?.phone ?? "-",
    plate: ride.driver?.vehiclePlate ?? "-",
    rideId: ride.id,
    loc: shareLoc,
    link: firstTrackUrl,
  };
  const allContactsText = offlineSmsMode
    ? buildOfflineLocationSmsText({ ...baseAllCtx, urgent: kind === "SOS" })
    : buildAlertText(kind, baseAllCtx);
  return { contactItems, allContactsText };
}

export default function RidePage({ params }: { params: { id: string } }) {
  const [pollMs, setPollMs] = useState(3500);
  const { data: liveData, error, slowNetwork: pollSlow, reload } = usePoll<View>(`/api/rides/${params.id}`, pollMs);
  const online = useOnline();
  const [cachedData, setCachedData] = useState<View | null>(null);
  const [savedGps, setSavedGps] = useState<QueuedGpsFix | null>(null);
  const [followLive, setFollowLive] = useState(true);
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState("");
  const [msg, setMsg] = useState("");
  const [payBusy, setPayBusy] = useState(false);
  const [sosBusy, setSosBusy] = useState(false);
  const [sosDispatch, setSosDispatch] = useState<AlertDispatchSummary | null>(null);
  const [pendingSos, setPendingSos] = useState<PendingSos | null>(null);
  const [checkInPick, setCheckInPick] = useState("30");
  const [checkInBusy, setCheckInBusy] = useState(false);
  const [quickSosOn, setQuickSosOn] = useState(true);
  const [localSosMode, setLocalSosMode] = useState<"MANUAL" | "QUIET_TAP" | "DEVIATION_HELP" | null>(null);
  const [quietPanelOpen, setQuietPanelOpen] = useState(false);
  const flushingQueueRef = useRef(false);
  const prevStatusRef = useRef<string | null>(null);
  const autoPingedRideRef = useRef<string | null>(null);

  useEffect(() => {
    setQuickSosOn(getQuickSosEnabled());
    setCachedData(readCachedView(params.id));
    setPendingSos(readPendingSos(params.id));
    setSavedGps(readLastGpsFix(params.id));
  }, [params.id]);

  useEffect(() => {
    if (liveData) {
      setCachedData(liveData);
      writeCachedView(params.id, liveData);
    }
  }, [liveData, params.id]);

  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  const data = liveData ?? cachedData;
  const ride = data?.ride;
  const channels = data?.channels ?? EMPTY_CHANNELS;
  const serverSosOpen = !!ride && SOS_OPEN.includes(ride.sosState);
  const hasQueuedSos = !!pendingSos && !serverSosOpen;
  const sosOpen = serverSosOpen || hasQueuedSos || sosBusy;
  const isQuietSos = sosOpen && (
    localSosMode === "QUIET_TAP" ||
    pendingSos?.reason === "QUIET_TAP" ||
    ride?.sosReason === "QUIET_TAP"
  );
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

  const live = !!ride && ["ACCEPTED", "ARRIVED", "STARTED", "COMPLETION_CHECK"].includes(ride.status);
  const connDown = !online || isConnectionError(error);
  const canPing = !!ride && (["REQUESTED", "ACCEPTED", "ARRIVED", "STARTED", "COMPLETION_CHECK"].includes(ride.status) || serverSosOpen);
  const { last, geoError, queuedCount, flushingQueue, slowNetwork: pingSlow } = usePinger(params.id, canPing, serverSosOpen ? 3000 : 6000);
  const lowInternet = !connDown && (pollSlow || pingSlow);

  // Record an immediate passenger ping when a trip first transitions to STARTED (no external app open).
  useEffect(() => {
    const status = ride?.status ?? null;
    const rideId = ride?.id ?? null;
    const prev = prevStatusRef.current;
    prevStatusRef.current = status;
    if (!rideId || status !== "STARTED" || prev === null || prev === "STARTED" || autoPingedRideRef.current === rideId) {
      return;
    }
    autoPingedRideRef.current = rideId;
    if (!data?.passengerPing && online) {
      captureCurrentPosition(last, 2500).then((loc) => {
        if (loc) api(`/api/rides/${rideId}/ping`, "POST", loc, { timeoutMs: 8000 }).then(() => reload()).catch(() => {});
      });
    }
  }, [ride?.id, ride?.status, data?.passengerPing, online, last, reload]);

  // Offline SOS auto-flush when connection returns.
  useEffect(() => {
    if (!pendingSos || !online || flushingQueueRef.current) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    flushingQueueRef.current = true;
    setSosBusy(true);
    const endpoint = pendingSos.reason === "DEVIATION_HELP" ? `/api/rides/${params.id}/deviation` : `/api/rides/${params.id}/sos`;
    const bodyPayload =
      pendingSos.reason === "DEVIATION_HELP"
        ? { answer: "HELP", ...(pendingSos.loc ?? {}) }
        : { ...(pendingSos.loc ?? {}), reason: pendingSos.reason };

    api<{ already?: boolean; dispatch?: AlertDispatchSummary | null }>(endpoint, "POST", bodyPayload)
      .then((res) => {
        if (res.dispatch) setSosDispatch(res.dispatch);
        writePendingSos(params.id, null);
        setPendingSos(null);
        reload();
      })
      .catch((e) => {
        if (!isConnectionError(e)) {
          writePendingSos(params.id, null);
          setPendingSos(null);
          setMsg(e instanceof Error ? e.message : "Could not deliver queued SOS.");
        }
      })
      .finally(() => {
        flushingQueueRef.current = false;
        setSosBusy(false);
      });
  }, [pendingSos, online, params.id, reload]);

  const queueOfflineSos = useCallback((reason: "MANUAL" | "QUIET_TAP" | "DEVIATION_HELP", loc: { lat: number; lng: number; accuracy?: number } | null) => {
    const queued: PendingSos = { rideId: params.id, reason, loc, queuedAt: new Date().toISOString() };
    writePendingSos(params.id, queued);
    setPendingSos(queued);
    setLocalSosMode(reason);
  }, [params.id]);

  // Strictly calls POST /api/rides/[id]/sos when online; queues into localStorage SMS composer only when offline/unreachable.
  const sendSos = useCallback(async (mode: "MANUAL" | "QUIET_TAP" = "MANUAL") => {
    if (mode === "MANUAL") setMsg("");
    setLocalSosMode(mode);

    const browserOffline = typeof navigator !== "undefined" && navigator.onLine === false;
    const loc = browserOffline
      ? (last ? { lat: last.lat, lng: last.lng, accuracy: last.accuracy } : null)
      : await captureCurrentPosition(last, 4000);

    if (browserOffline || !online) {
      queueOfflineSos(mode, loc);
      return;
    }

    setSosBusy(true);
    try {
      const res = await api<{ already?: boolean; dispatch?: AlertDispatchSummary | null }>(
        `/api/rides/${params.id}/sos`,
        "POST",
        { ...(loc ?? {}), reason: mode },
      );
      if (res.dispatch) setSosDispatch(res.dispatch);
      writePendingSos(params.id, null);
      setPendingSos(null);
      reload();
    } catch (e) {
      if (isConnectionError(e)) {
        queueOfflineSos(mode, loc);
      } else if (mode === "QUIET_TAP") {
        setLocalSosMode(null);
      } else {
        setMsg(e instanceof ApiError ? e.message : "Could not trigger SOS.");
      }
    } finally {
      setSosBusy(false);
    }
  }, [params.id, last, online, reload, queueOfflineSos]);

  async function sendDeviationHelp() {
    if (!ride) return;
    setMsg("");
    setLocalSosMode("DEVIATION_HELP");
    const browserOffline = typeof navigator !== "undefined" && navigator.onLine === false;
    const loc = browserOffline
      ? (last ? { lat: last.lat, lng: last.lng, accuracy: last.accuracy } : null)
      : await captureCurrentPosition(last, 3500);

    if (browserOffline || !online) {
      queueOfflineSos("DEVIATION_HELP", loc);
      return;
    }

    setSosBusy(true);
    try {
      const res = await api<{ already?: boolean; dispatch?: AlertDispatchSummary | null }>(
        `/api/rides/${ride.id}/deviation`,
        "POST",
        { answer: "HELP", ...(loc ?? {}) },
      );
      if (res.dispatch) setSosDispatch(res.dispatch);
      writePendingSos(params.id, null);
      setPendingSos(null);
      reload();
    } catch (e) {
      if (isConnectionError(e)) {
        queueOfflineSos("DEVIATION_HELP", loc);
      } else {
        setMsg((e as Error).message);
      }
    } finally {
      setSosBusy(false);
    }
  }

  async function updateCheckIn(minutes: number | null) {
    if (!ride) return;
    setMsg("");
    setCheckInBusy(true);
    try {
      await api(`/api/rides/${ride.id}/checkin`, "POST", { minutes });
      reload();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setCheckInBusy(false);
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
  const localFix = last ?? savedGps;
  const best = localFix
    ? (!serverPing || localFix.at >= new Date(serverPing.at).getTime()
        ? { lat: localFix.lat, lng: localFix.lng, at: new Date(localFix.at), accuracy: localFix.accuracy ?? null }
        : { ...serverPing, at: new Date(serverPing.at) })
    : serverPing
      ? { ...serverPing, at: new Date(serverPing.at) }
      : null;
  const shareLoc = best
    ? { lat: best.lat, lng: best.lng, at: best.at, accuracy: best.accuracy }
    : pendingSos?.loc
      ? { lat: pendingSos.loc.lat, lng: pendingSos.loc.lng, at: new Date(pendingSos.queuedAt), accuracy: pendingSos.loc.accuracy ?? null }
      : sosDispatch?.location
        ? { lat: sosDispatch.location.lat, lng: sosDispatch.location.lng, at: new Date(sosDispatch.location.at), accuracy: null }
        : { lat: ride.pickupLat, lng: ride.pickupLng, at: new Date(), accuracy: null };
  const contacts = ride.links.map((l) => l.contact);
  const pay = paymentSummary(ride);
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const activeChannels = sosDispatch?.channels ?? channels;
  const offlineQueued = hasQueuedSos;
  const shareView = prepareContacts("SHARE", ride, data.alerts, shareLoc, origin, sosDispatch, activeChannels, false, connDown, connDown);
  const sosView = sosOpen ? prepareContacts("SOS", ride, data.alerts, shareLoc, origin, sosDispatch, activeChannels, sosBusy && !offlineQueued, offlineQueued, offlineQueued || connDown) : null;

  const cancelSosAction = () => {
    if (hasQueuedSos && !serverSosOpen) {
      if (!confirm("Remove queued SOS from offline queue?")) return;
      writePendingSos(params.id, null);
      setPendingSos(null);
      setLocalSosMode(null);
      setQuietPanelOpen(false);
      return;
    }
    if (!confirm("Cancel SOS? Your contacts will be told you cancelled.")) return;
    setLocalSosMode(null);
    setQuietPanelOpen(false);
    setSosDispatch(null);
    writePendingSos(params.id, null);
    setPendingSos(null);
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
      ? {
          c: "red",
          t: hasQueuedSos
            ? "Offline SOS queued — will send automatically when internet returns. Use the SMS button below to text contacts right away."
            : ride.sosState === "ESCALATED_POLICE"
              ? "SOS is active. A contact asked for police."
              : ride.sosState === "ESCALATED_AMBULANCE"
                ? "SOS is active. A contact asked for an ambulance."
                : sosBusy
                  ? "Sending SOS automatically to your trusted contacts..."
                  : "SOS is active. Your trusted contacts are being alerted without notifying the driver.",
        }
      : ride.deviationState === "CONTACTS_ALERTED"
        ? { c: "amber", t: `Possible risk (${safetyReasonText(ride.safetyReason)}): your contacts were notified because you did not confirm safety (not a confirmed emergency). Tap I am OK if you are safe.` }
        : ride.sosState === "CANCELLED"
          ? { c: "green", t: "SOS cancelled. Your contacts were informed." }
          : { c: "", t: STATUS_TEXT[ride.status] };

  return (
    <>
      <QuickSosListener
        enabled={quickSosOn}
        status={ride.status}
        sosActive={serverSosOpen || hasQueuedSos}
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
              <SosProgressPanel
                offlineQueued={offlineQueued}
                channels={activeChannels}
                contacts={contacts}
                contactItems={sosView.contactItems}
                allContactsText={sosView.allContactsText}
              />
              <button
                type="button"
                className="btn danger"
                style={{ width: "100%", marginTop: ".35rem" }}
                disabled={!hasQueuedSos && connDown}
                onClick={cancelSosAction}
              >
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
            <span>
              No internet — GPS still updates locally{queuedCount > 0 ? ` (${queuedCount} saved points queued)` : ""}. Send live location by SMS below, or SOS will auto-send when online.
            </span>
            <button type="button" className="btn secondary sm" onClick={reload}>Retry</button>
          </div>
        )}
        {!connDown && (lowInternet || queuedCount > 0 || flushingQueue) && (
          <div className="banner row split" role="status" style={{ padding: ".55rem .8rem", fontSize: ".9rem" }}>
            <span>
              {flushingQueue
                ? `Signal recovered — syncing ${queuedCount} buffered GPS location point(s)...`
                : queuedCount > 0
                  ? `${queuedCount} offline GPS point(s) queued to upload.`
                  : "Low internet detected — polling & GPS batching tuned to save signal."}
            </span>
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
            <div className="row split" style={{ marginBottom: ".35rem" }}>
              <small style={{ margin: 0 }}>{best ? `Live GPS: ${best.lat.toFixed(5)}, ${best.lng.toFixed(5)} (${ago(best.at)})` : "Acquiring GPS..."}</small>
              <button type="button" className="btn secondary sm" onClick={() => setFollowLive((f) => !f)}>
                {followLive ? "Auto-follow: ON" : "Auto-follow: OFF"}
              </button>
            </div>
            <div className="map"><MapView height={340} fitKey={`${ride.id}${ride.status}`} followPos={best ? [best.lat, best.lng] : null} follow={followLive} markers={markers}
              routes={[{ coords: ride.routeJson, color: "#2457D6" }, ...ride.altRoutesJson.map((c) => ({ coords: c, color: "#8FA3D9", dashed: true, weight: 3 })), { coords: data.trail.map((t) => [t.lat, t.lng] as [number, number]), color: "#FFB400", weight: 4 }]} /></div>
            {ride.driver && (
              <div className="card warn">
                <h2>Check before you get in</h2>
                <div className="verify-box">
                  {ride.driver.photo && (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img className="driver-photo lg" src={ride.driver.photo} alt={`Driver ${ride.driver.name}`} />
                  )}
                  <div>
                    <strong style={{ fontSize: "1.1rem" }}>{ride.driver.name}</strong>{" "}
                    {ride.driver.phone && <a href={`tel:${ride.driver.phone}`}>{ride.driver.phone}</a>}
                    <div>{ride.driver.vehicleColor ?? ""} {ride.driver.vehicleModel ?? ""} {ride.driver.vehicleType ? `(${ride.driver.vehicleType})` : ""}</div>
                    {ride.driver.vehiclePlate && <div className="plate-large">{ride.driver.vehiclePlate}</div>}
                  </div>
                </div>
                {["ACCEPTED", "ARRIVED"].includes(ride.status) && ride.startOtp && (
                  <div style={{ marginTop: ".65rem", paddingTop: ".6rem", borderTop: "1px solid var(--line)" }}>
                    <small style={{ fontWeight: 700, color: "var(--ink)" }}>Your trip OTP</small>
                    <p className="big" style={{ letterSpacing: ".3em", margin: "0 0 .25rem" }} aria-label={`OTP ${ride.startOtp.split("").join(" ")}`}>{ride.startOtp}</p>
                    <small>Share the OTP only after the cab number and driver match.</small>
                  </div>
                )}
              </div>
            )}
            <div className="card">
              <h2>Trip</h2>
              <p style={{ margin: 0 }}>{ride.pickupAddress}<br /><span className="muted">to</span><br />{ride.dropAddress}</p>
              <small>Ride ID {ride.id}</small>
              {!ride.driver && <p className="muted">Waiting for a verified driver to accept.</p>}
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
                    <HoldButton
                      label={sosBusy ? "Sending SOS..." : "Hold for SOS"}
                      hint={connDown ? "Offline mode: hold to queue SOS and show one-tap SMS buttons." : "Hold for 1.5 seconds. Server sends SOS SMS & WhatsApp automatically to all trusted contacts."}
                      holdMs={1500}
                      onComplete={() => { void sendSos("MANUAL"); }}
                      disabled={ride.status === "REQUESTED" || sosBusy}
                    />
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
                  </>
                ) : (
                  <>
                    <p>Contacts receive your live link and location. Only you can cancel.</p>
                    {sosView && (
                      <SosProgressPanel
                        offlineQueued={offlineQueued}
                        channels={activeChannels}
                        contacts={contacts}
                        contactItems={sosView.contactItems}
                        allContactsText={sosView.allContactsText}
                      />
                    )}
                    <button
                      className="btn danger"
                      disabled={!hasQueuedSos && connDown}
                      onClick={cancelSosAction}
                    >
                      {hasQueuedSos && !serverSosOpen ? "Cancel queued SOS" : "Cancel SOS (I am safe)"}
                    </button>
                  </>
                )}
                {ride.deviationState === "CONTACTS_ALERTED" && !sosOpen && (
                  <button className="btn" disabled={connDown} style={{ marginTop: ".6rem" }} onClick={() => call(`/api/rides/${ride.id}/deviation`, "POST", { answer: "OK" })}>
                    I am OK, clear the alert
                  </button>
                )}
                {["REQUESTED", "ACCEPTED", "ARRIVED", "STARTED"].includes(ride.status) && !isQuietSos && (
                  <div style={{ marginTop: ".75rem", paddingTop: ".65rem", borderTop: "1px solid var(--line)" }}>
                    <strong style={{ fontSize: ".92rem" }}>Check-in safety timer</strong>
                    <small style={{ marginBottom: ".35rem" }}>
                      {ride.checkInAt
                        ? `Scheduled check-in: ${new Date(ride.checkInAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}`
                        : "Set a check-in time (10 min to 3 h) if you want an automatic safety check."}
                    </small>
                    <div className="row" style={{ gap: ".4rem" }}>
                      <select
                        aria-label="Check-in timer duration"
                        value={checkInPick}
                        onChange={(e) => setCheckInPick(e.target.value)}
                        style={{ width: "auto", padding: ".38rem .5rem" }}
                      >
                        <option value="10">10 min</option>
                        <option value="15">15 min</option>
                        <option value="30">30 min</option>
                        <option value="45">45 min</option>
                        <option value="60">1 hour</option>
                        <option value="120">2 hours</option>
                        <option value="180">3 hours</option>
                      </select>
                      <button type="button" className="btn secondary sm" disabled={connDown || checkInBusy} onClick={() => updateCheckIn(Number(checkInPick))}>
                        {ride.checkInAt ? "Update timer" : "Set check-in"}
                      </button>
                      {ride.checkInAt && (
                        <button type="button" className="btn secondary sm" disabled={connDown || checkInBusy} onClick={() => updateCheckIn(null)}>
                          Clear
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {best && (
                  <div style={{ marginTop: ".6rem" }}>
                    <small>Your last location: {best.lat.toFixed(5)}, {best.lng.toFixed(5)} ({ago(best.at)}{best.accuracy ? `, within ${Math.round(best.accuracy)} m` : ""})</small>
                    <MapAppLinks lat={best.lat} lng={best.lng} label="My Smart Ride location" timeIso={best.at.toISOString()} compact />
                  </div>
                )}
                {connDown && live && contacts.length > 0 && !isQuietSos && !hasQueuedSos && (
                  <div style={{ marginTop: ".65rem", padding: ".6rem", background: "#FFF8E1", border: "1px solid var(--signal)", borderRadius: 4 }}>
                    <strong style={{ fontSize: ".92rem" }}>No internet — send live location via SMS</strong>
                    <small style={{ margin: ".2rem 0 .45rem" }}>
                      Device GPS still reads coordinates offline ({shareLoc.lat.toFixed(5)}, {shareLoc.lng.toFixed(5)}). Tap below to text your live GPS location &amp; map pin via your phone&apos;s SMS app:
                    </small>
                    <a className="btn sm" href={smsUrl(contacts.map((c) => c.phone), shareView.allContactsText)}>
                      Send live location via SMS (All)
                    </a>
                  </div>
                )}
              </div>
            )}

            <div className="card">
              <div className="row split" style={{ marginBottom: ".4rem" }}>
                <h2 style={{ margin: 0 }}>Trusted contacts</h2>
              </div>
              {ride.status === "STARTED" && !sosOpen && contacts.length > 0 && (
                <small style={{ color: activeChannels.anyConfigured ? "var(--ok)" : "var(--ink)", marginBottom: ".45rem" }}>
                  {activeChannels.anyConfigured
                    ? "Trip started — automatic live location alerts are sent by Smart Ride's server numbers (not your personal WhatsApp)."
                    : "Automatic SMS/WhatsApp is not set up on this site yet. Site owner: add Twilio in DEPLOY.md Step 6."}
                </small>
              )}
              <table className="tbl"><tbody>
                {shareView.contactItems.map((item) => {
                  const { link: l, lastWeb, lastWa, lastSms, trackUrl, shareText } = item;
                  const showManualRow =
                    (connDown && !hasQueuedSos) ||
                    (!connDown && item.reach === "UNREACHED") ||
                    (!connDown && !activeChannels.anyConfigured);
                  return (
                    <tr key={l.id}>
                      <td>
                        <strong>{l.contact.name}</strong> <small>{l.contact.phone} · {l.lastViewedAt ? `Opened tracking ${ago(l.lastViewedAt)}` : "Not opened yet"}</small>
                        <div className="row" style={{ gap: ".4rem", marginTop: ".35rem" }}>
                          <a className="btn secondary sm" href={`/track/${l.token}`} target="_blank" rel="noreferrer">Open live view</a>
                          <button type="button" className="btn secondary sm" onClick={async () => {
                            if (navigator.share) { try { await navigator.share({ title: `${ride.passenger.name}'s Smart Ride`, text: shareText, url: trackUrl }); return; } catch {} }
                            await navigator.clipboard?.writeText(shareText);
                            setCopied(l.id);
                            setTimeout(() => setCopied((c) => (c === l.id ? "" : c)), 2000);
                          }}>{copied === l.id ? "Copied" : "Share / Copy"}</button>
                          {showManualRow && <a className="btn secondary sm" href={item.smsHref}>SMS</a>}
                          {showManualRow && !connDown && <a className="btn secondary sm" href={item.waHref} target="_blank" rel="noreferrer">WhatsApp</a>}
                        </div>
                      </td>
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
                      </td>
                    </tr>
                  );
                })}
              </tbody></table>
              {!isQuietSos && activeChannels.anyConfigured && !connDown && contacts.length > 0 && (
                <details className="send-yourself">
                  <summary>Send it yourself too</summary>
                  <small style={{ margin: ".35rem 0" }}>Send from your own phone instead of Smart Ride&apos;s Twilio numbers:</small>
                  <div className="row" style={{ gap: ".35rem", marginBottom: ".4rem" }}>
                    <a className="btn secondary sm" href={smsUrl(contacts.map((c) => c.phone), shareView.allContactsText)}>SMS all</a>
                  </div>
                  {shareView.contactItems.map((item) => (
                    <div key={item.link.id} className="row split" style={{ marginTop: ".25rem" }}>
                      <small style={{ margin: 0 }}>{item.link.contact.name}</small>
                      <span className="row" style={{ gap: ".3rem" }}>
                        <a className="btn secondary sm" href={item.waHref} target="_blank" rel="noreferrer">WhatsApp</a>
                        <a className="btn secondary sm" href={item.smsHref}>SMS</a>
                      </span>
                    </div>
                  ))}
                </details>
              )}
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
            <h2 id="dv">
              {ride.status === "COMPLETION_CHECK" || ride.safetyReason === "COMPLETION"
                ? "Did your trip end safely?"
                : "Are you safe?"}
            </h2>
            <p>
              {ride.safetyReason === "COMPLETION" || ride.status === "COMPLETION_CHECK"
                ? "The driver marked this trip complete more than 500 m from your drop-off location. Final fare is only confirmed once you say you are safe."
                : ride.safetyReason === "CHECK_IN"
                  ? "Your scheduled check-in time has arrived and your trip is still open."
                  : ride.safetyReason === "LONG_STOP"
                    ? "Your cab has remained stopped away from pickup and drop longer than expected."
                    : "Your cab has left the planned route and we could not match it to a normal alternative. This may be harmless, such as a diversion."}
            </p>
            <p className="big">{left}s</p>
            <p className="muted">If you do not answer, your trusted contacts will be notified of a possible risk.</p>
            <div className="row">
              <button className="btn" onClick={() => call(`/api/rides/${ride.id}/deviation`, "POST", { answer: "OK" })}>
                I am OK
              </button>
              {ride.safetyReason === "CHECK_IN" && ride.status !== "COMPLETION_CHECK" && (
                <button className="btn secondary" onClick={() => call(`/api/rides/${ride.id}/deviation`, "POST", { answer: "OK", extendMinutes: 30 })}>
                  Extend +30 min
                </button>
              )}
              <button className="btn danger" disabled={sosBusy} onClick={sendDeviationHelp}>
                {sosBusy ? "Sending SOS..." : "I need help"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
