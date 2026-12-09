"use client";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import TopBar from "@/components/TopBar";
import HoldButton from "@/components/HoldButton";
import FareBreakdown, { FareT } from "@/components/FareBreakdown";
import MapAppLinks from "@/components/MapAppLinks";
import UpiPaymentBox from "@/components/UpiPaymentBox";
import { ApiError, ago, api, inr, isConnectionError, useOnline, usePinger, usePoll } from "@/lib/client";
import { buildAlertText, buildOfflineSms, smsUrl, whatsappUrl } from "@/lib/message";
import { PLATFORM_UPI_ID, paymentSummary } from "@/lib/upi";

const MapView = dynamic(() => import("@/components/MapView"), { ssr: false });
type P = { lat: number; lng: number; accuracy: number | null; at: string };
type Alert = { id: string; contactId?: string | null; type: string; channel: string; status: string; detail: string | null; createdAt: string; contact: { name: string; phone?: string | null } | null };
type View = {
  ride: {
    id: string; status: string; startOtp: string | null; sosState: string; deviationState: string; promptedAt: string | null; devScore: number | null; passengerId: string;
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

export default function RidePage({ params }: { params: { id: string } }) {
  const { data, error, reload } = usePoll<View>(`/api/rides/${params.id}`, 3000);
  const online = useOnline();
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState(""); const [msg, setMsg] = useState(""); const [shareNotice, setShareNotice] = useState(""); const [pendingSos, setPendingSos] = useState(false); const [payBusy, setPayBusy] = useState(false);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  const ride = data?.ride;
  const sosOpen = !!ride && SOS_OPEN.includes(ride.sosState);
  const live = !!ride && ["ACCEPTED", "ARRIVED", "STARTED"].includes(ride.status);
  const canPing = !!ride && (["REQUESTED", "ACCEPTED", "ARRIVED", "STARTED"].includes(ride.status) || sosOpen);
  const { last, queued, geoError } = usePinger(params.id, canPing, sosOpen ? 3000 : 6000);
  const connDown = !online || isConnectionError(error);

  const sendSos = useCallback(async () => {
    setMsg("");
    try { await api(`/api/rides/${params.id}/sos`, "POST"); setPendingSos(false); reload(); }
    catch (e) {
      if (e instanceof ApiError && e.status < 500) { setMsg(e.message); setPendingSos(false); }
      else { setPendingSos(true); setMsg("Network connection issue. Use WhatsApp or SMS below right now — online SOS will retry automatically."); }
    }
  }, [params.id, reload]);
  useEffect(() => { if (pendingSos && online) sendSos(); }, [online, pendingSos, sendSos]);
  useEffect(() => { if (!pendingSos) return; const t = setInterval(sendSos, 10000); return () => clearInterval(t); }, [pendingSos, sendSos]);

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

  const best = last ? { lat: last.lat, lng: last.lng, at: new Date(last.at), accuracy: last.accuracy } : data.passengerPing ? { ...data.passengerPing, at: new Date(data.passengerPing.at) } : data.driverPing ? { ...data.driverPing, at: new Date(data.driverPing.at) } : null;
  const shareLoc = best ? { lat: best.lat, lng: best.lng, at: best.at } : { lat: ride.pickupLat, lng: ride.pickupLng, at: new Date() };
  const smsBody = buildOfflineSms({ passenger: ride.passenger.name, driverName: ride.driver?.name ?? "unknown", driverPhone: ride.driver?.phone ?? "-", plate: ride.driver?.vehiclePlate ?? "-", rideId: ride.id, lat: shareLoc.lat, lng: shareLoc.lng, at: shareLoc.at });
  const smsHref = (nums: string[]) => smsUrl(nums, smsBody);
  const contacts = ride.links.map((l) => l.contact);
  const pay = paymentSummary(ride);
  const alertKind = sosOpen ? "SOS" : "SHARE";
  const allWaSent = ride.links.length > 0 && ride.links.every((l) => data.alerts.find((a) => a.contact?.name === l.contact.name && a.channel === "WHATSAPP")?.status === "SENT");
  const allSmsSent = ride.links.length > 0 && ride.links.every((l) => data.alerts.find((a) => a.contact?.name === l.contact.name && a.channel === "SMS_GATEWAY")?.status === "SENT");
  const firstTrackUrl = typeof window !== "undefined" && ride.links[0] ? `${window.location.origin}/track/${ride.links[0].token}` : ride.links[0] ? `/track/${ride.links[0].token}` : "";
  const allContactsText = buildAlertText(alertKind, {
    passenger: ride.passenger.name,
    driverName: ride.driver?.name ?? "Pending driver assignment",
    driverPhone: ride.driver?.phone ?? "-",
    plate: ride.driver?.vehiclePlate ?? "-",
    rideId: ride.id,
    loc: shareLoc,
    link: firstTrackUrl,
  });

  const prompt = ride.deviationState === "PASSENGER_PROMPTED" && ride.promptedAt;
  const left = prompt ? Math.max(0, data.promptTimeoutS - Math.round((now - new Date(ride.promptedAt!).getTime()) / 1000)) : 0;

  const markers = [
    { pos: [ride.pickupLat, ride.pickupLng] as [number, number], color: "#0B7A75", label: "Pickup", radius: 6 },
    { pos: [ride.dropLat, ride.dropLng] as [number, number], color: "#C8102E", label: "Drop", radius: 6 },
    ...(data.driverPing ? [{ pos: [data.driverPing.lat, data.driverPing.lng] as [number, number], color: "#2457D6", label: `Cab (${ago(data.driverPing.at)})` }] : []),
    ...(best ? [{ pos: [best.lat, best.lng] as [number, number], color: "#FFB400", label: `You (${ago(best.at)})`, accuracy: best.accuracy ?? undefined }] : []),
  ];

  const banner = sosOpen ? { c: "red", t: ride.sosState === "ACTIVE" ? "SOS is active. Your trusted contacts have been alerted silently." : `SOS is active. A contact asked for ${ride.sosState === "ESCALATED_POLICE" ? "police" : "an ambulance"}.` }
    : ride.deviationState === "CONTACTS_ALERTED" ? { c: "amber", t: "Your contacts were told about a possible route deviation because you did not respond. Tap I'm OK if you are safe." }
    : ride.sosState === "CANCELLED" ? { c: "green", t: "SOS cancelled. Your contacts were informed." } : { c: "", t: STATUS_TEXT[ride.status] };

  return (
    <>
      <TopBar name={ride.passenger.name} home="/passenger" />
      <main className="page">
        {connDown && (
          <div className="banner amber row split" role="status">
            <span>Network connection lost. Location is being saved and will upload when you reconnect{queued ? ` (${queued} waiting)` : ""}. If you need help, use the SMS buttons below.</span>
            <button type="button" className="btn secondary sm" onClick={reload}>Retry</button>
          </div>
        )}
        <div className={`banner ${banner.c} ${sosOpen ? "pulse" : ""}`} role="status">{banner.t}</div>
        <div className="row split" style={{ marginBottom: ".8rem" }}>
          <Link className="btn secondary" href="/passenger">Back to home</Link>
          {["REQUESTED", "ACCEPTED", "ARRIVED", "STARTED"].includes(ride.status) && (
            <button type="button" className="btn secondary" onClick={() => { if (ride.status !== "STARTED" || confirm("Cancel this ride in progress?")) call(`/api/rides/${ride.id}/status`, "POST", { to: "CANCELLED" }); }}>Cancel ride</button>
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
              {["REQUESTED", "ACCEPTED", "ARRIVED", "STARTED"].includes(ride.status) && <button className="btn secondary" style={{ marginTop: ".6rem" }} onClick={() => { if (ride.status !== "STARTED" || confirm("Cancel this ride in progress?")) call(`/api/rides/${ride.id}/status`, "POST", { to: "CANCELLED" }); }}>Cancel ride</button>}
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
              <div className={`card ${sosOpen ? "alert" : "warn"}`}>
                <h2>Safety</h2>
                {!sosOpen ? (
                  <HoldButton label="Hold for SOS" hint="Hold for 1.5 seconds. Alerts all trusted contacts with your live location." holdMs={1500} onComplete={sendSos} disabled={ride.status === "REQUESTED"} />
                ) : (
                  <>
                    <p>Contacts can see your live location and ask for police or an ambulance. Only you can cancel.</p>
                    <button className="btn danger" onClick={() => { if (confirm("Cancel SOS? Your contacts will be told you cancelled.")) call(`/api/rides/${ride.id}/sos`, "DELETE"); }}>Cancel SOS (I am safe)</button>
                  </>
                )}
                {ride.deviationState === "CONTACTS_ALERTED" && !sosOpen && <button className="btn" style={{ marginTop: ".6rem" }} onClick={() => call(`/api/rides/${ride.id}/deviation`, "POST", { answer: "OK" })}>I am OK, clear the alert</button>}
                {best && (
                  <div style={{ marginTop: ".6rem" }}>
                    <small>Your last location: {best.lat.toFixed(5)}, {best.lng.toFixed(5)} ({ago(best.at)}{best.accuracy ? `, within ${Math.round(best.accuracy)} m` : ""})</small>
                    <MapAppLinks lat={best.lat} lng={best.lng} label="My Smart Ride location" timeIso={best.at.toISOString()} compact />
                  </div>
                )}
              </div>
            )}

            {(connDown || pendingSos || sosOpen) && contacts.length > 0 && (
              <div className="card alert">
                <h2>No data? Send an SMS</h2>
                <p className="muted">Works with mobile signal even without internet. Your phone opens a message addressed to each contact&apos;s number with your GPS location.</p>
                <a className="btn danger" href={smsHref(contacts.map((c) => c.phone))}>Text all trusted contacts</a>
                <ul className="list" style={{ marginTop: ".6rem" }}>{contacts.map((c) => <li key={c.id} className="row split"><span>{c.name} <small>{c.phone}</small></span><a className="btn secondary" href={smsHref([c.phone])}>Text {c.name}</a></li>)}</ul>
                <small>{smsBody}</small>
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
                    <button
                      type="button"
                      className="btn secondary sm"
                      onClick={async () => {
                        setShareNotice("");
                        await call(`/api/rides/${ride.id}/share`, "POST");
                        setShareNotice("Live location alerts sent for all trusted contacts.");
                      }}
                    >
                      Share live now
                    </button>
                  )}
                </span>
              </div>
              {(ride.status === "STARTED" || sosOpen) && contacts.length > 0 && (
                <small style={{ color: allWaSent && allSmsSent ? "var(--ok)" : "var(--ink)", marginBottom: ".45rem" }}>
                  {allWaSent && allSmsSent
                    ? "Live location and tracking links were automatically sent via WhatsApp and SMS to every contact's mobile number."
                    : "Trip live tracking is active. Tap WhatsApp or SMS next to any contact's mobile number to open a pre-filled message right away (or add Twilio / Meta WhatsApp API keys for silent server delivery)."}
                </small>
              )}
              {shareNotice && <small style={{ color: "var(--ok)", marginBottom: ".4rem" }}>{shareNotice}</small>}
              <table className="tbl"><tbody>
                {ride.links.map((l) => {
                  const mine = data.alerts.filter((a) => (a.contactId ? a.contactId === l.contact.id : a.contact?.name === l.contact.name));
                  const lastWeb = mine.find((a) => a.channel === "WEB_LINK");
                  const lastWa = mine.find((a) => a.channel === "WHATSAPP");
                  const lastSms = mine.find((a) => a.channel === "SMS_GATEWAY");
                  const trackUrl = typeof window !== "undefined" ? `${window.location.origin}/track/${l.token}` : `/track/${l.token}`;
                  const shareText = buildAlertText(alertKind, {
                    passenger: ride.passenger.name,
                    driverName: ride.driver?.name ?? "Pending driver assignment",
                    driverPhone: ride.driver?.phone ?? "-",
                    plate: ride.driver?.vehiclePlate ?? "-",
                    rideId: ride.id,
                    loc: shareLoc,
                    link: trackUrl,
                  });
                  return (
                    <tr key={l.id}><td><strong>{l.contact.name}</strong> <small>{l.contact.phone} · {l.lastViewedAt ? `Opened tracking ${ago(l.lastViewedAt)}` : "Not opened yet"}</small>
                        <div className="row" style={{ gap: ".4rem", marginTop: ".35rem" }}>
                          <a className="btn secondary sm" href={`/track/${l.token}`} target="_blank" rel="noreferrer">Open live view</a>
                          <a className="btn secondary sm" href={whatsappUrl(l.contact.phone, shareText)} target="_blank" rel="noreferrer">WhatsApp</a>
                          <a className="btn secondary sm" href={smsUrl([l.contact.phone], shareText)}>SMS</a>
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

            {ride.escalations.length > 0 && (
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
              <button className="btn danger" onClick={() => call(`/api/rides/${ride.id}/deviation`, "POST", { answer: "HELP" })}>I need help</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
