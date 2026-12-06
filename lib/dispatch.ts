// Emergency dispatch. IMPORTANT: a third-party app cannot dispatch police or ambulances on its own.
// Real forwarding to ERSS 112 requires official authorisation / an integration agreement with the
// state 112 authority. Until you hold that, this module is honest about what happened:
//   FORWARDED        provider confirmed receipt (only possible with real ERSS credentials)
//   SIMULATED        demo mode, nothing real was contacted
//   MANUAL_REQUIRED  the contact must call 112 (or 108 / 100) themselves
import { LatLng } from "./geo";

export type Service = "POLICE" | "AMBULANCE";
export type EmergencyPayload = {
  service: Service; rideId: string; timestamp: string;
  passenger: { name: string; phone: string };
  driver: { name: string; phone: string };
  vehicle: { plate: string; model: string | null; color: string | null };
  location: { lat: number; lng: number; accuracy: number | null; timestamp: string; state?: string; district?: string; address?: string } | null;
  trail: { lat: number; lng: number; at: string }[];
  requestedBy: { name: string; phone: string };
};
export type DispatchResult = { provider: string; status: "FORWARDED" | "SIMULATED" | "MANUAL_REQUIRED" | "FAILED"; reference?: string; message: string; dial: { number: string; label: string } };

interface Provider { name: string; dispatch(p: EmergencyPayload): Promise<Omit<DispatchResult, "dial" | "provider">>; }

export const dialFor = (s: Service) => (s === "POLICE" ? { number: "112", label: "Call 112 (police via ERSS)" } : { number: "108", label: "Call 108 (ambulance) or 112" });

export async function reverseGeocode(p: LatLng): Promise<{ state?: string; district?: string; address?: string } | null> {
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${p[0]}&lon=${p[1]}`, {
      headers: { "User-Agent": "SmartRide/1.0 (student project)" }, signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const j = await res.json();
    return { state: j.address?.state, district: j.address?.state_district || j.address?.county || j.address?.city, address: j.display_name };
  } catch { return null; }
}

const erss: Provider & { enabled(): boolean } = {
  name: "ERSS_112",
  enabled: () => !!process.env.ERSS_API_URL && !!process.env.ERSS_API_KEY,
  async dispatch(p) {
    const res = await fetch(process.env.ERSS_API_URL!, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.ERSS_API_KEY}` },
      body: JSON.stringify(p), signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`ERSS responded ${res.status}`);
    const j = await res.json().catch(() => ({}));
    return { status: "FORWARDED", reference: j.reference ?? j.id, message: "Forwarded to the ERSS 112 control room." };
  },
};
const simulated: Provider = {
  name: "SIMULATED_112",
  async dispatch() { return { status: "SIMULATED", reference: `SIM-${Date.now()}`, message: "DEMO MODE: nothing was sent to real emergency services. Call 112 now if this is a real emergency." }; },
};
const manual: Provider = {
  name: "MANUAL_DIALER",
  async dispatch() { return { status: "MANUAL_REQUIRED", message: "Automatic forwarding is not available. Call the number below now and read out the ride details." }; },
};

export async function dispatchEmergency(p: EmergencyPayload): Promise<DispatchResult> {
  const dial = dialFor(p.service);
  if (erss.enabled()) {
    try { return { provider: erss.name, dial, ...(await erss.dispatch(p)) }; }
    catch (e) { console.error("ERSS failed", e); const m = await manual.dispatch(p); return { provider: manual.name, dial, ...m, status: "MANUAL_REQUIRED", message: `ERSS forwarding failed (${e instanceof Error ? e.message : "error"}). ${m.message}` }; }
  }
  const prov = (process.env.DISPATCH_MODE || "mock") === "manual" ? manual : simulated;
  return { provider: prov.name, dial, ...(await prov.dispatch(p)) };
}
