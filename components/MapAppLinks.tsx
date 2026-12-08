"use client";
import { useState } from "react";
import { buildGpx, buildMapLinks, formatCoords } from "@/lib/mapLinks";

export default function MapAppLinks({
  lat,
  lng,
  label = "Smart Ride Live Location",
  timeIso,
  compact = false,
}: {
  lat: number;
  lng: number;
  label?: string;
  timeIso?: string;
  compact?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const links = buildMapLinks(lat, lng, label);
  const coords = formatCoords(lat, lng);

  async function copyCoords() {
    try {
      await navigator.clipboard?.writeText(coords);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  }

  function downloadGpx() {
    const gpx = buildGpx(lat, lng, label, timeIso);
    const blob = new Blob([gpx], { type: "application/gpx+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "smart-ride-location.gpx";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div style={{ marginTop: ".6rem" }}>
      {!compact && <small style={{ marginBottom: ".35rem" }}>Open live coordinates (<code>{coords}</code>) in any map application:</small>}
      <div className="row" style={{ gap: ".45rem" }}>
        <a className="btn secondary sm" href={links.geo}>Phone map app</a>
        <a className="btn secondary sm" href={links.google} target="_blank" rel="noreferrer">Google Maps</a>
        <a className="btn secondary sm" href={links.apple} target="_blank" rel="noreferrer">Apple Maps</a>
        <a className="btn secondary sm" href={links.waze} target="_blank" rel="noreferrer">Waze</a>
        <a className="btn secondary sm" href={links.osm} target="_blank" rel="noreferrer">OpenStreetMap</a>
        {!compact && <a className="btn secondary sm" href={links.here} target="_blank" rel="noreferrer">HERE WeGo</a>}
        <button type="button" className="btn secondary sm" onClick={copyCoords}>{copied ? "Copied coords" : "Copy coordinates"}</button>
        {!compact && <button type="button" className="btn secondary sm" onClick={downloadGpx}>Download .gpx pin</button>}
      </div>
    </div>
  );
}
