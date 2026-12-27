"use client";
import "leaflet/dist/leaflet.css";
import { Fragment, useEffect, useRef } from "react";
import { CircleMarker, MapContainer, Polyline, TileLayer, Tooltip, useMap, useMapEvents } from "react-leaflet";
import type { LatLngBoundsExpression, LatLngExpression } from "leaflet";

export type MapRoute = { coords: [number, number][]; color: string; dashed?: boolean; weight?: number };
export type MapMarker = { pos: [number, number]; color: string; label: string; radius?: number; accuracy?: number };

function Fit({ points, fitKey }: { points: [number, number][]; fitKey: string }) {
  const map = useMap();
  useEffect(() => {
    if (points.length === 0) return;
    if (points.length === 1) map.setView(points[0] as LatLngExpression, 15);
    else map.fitBounds(points as LatLngBoundsExpression, { padding: [30, 30] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);
  return null;
}

function Follow({ followPos, enabled }: { followPos?: [number, number] | null; enabled?: boolean }) {
  const map = useMap();
  const prevRef = useRef<string>("");
  useEffect(() => {
    if (!enabled || !followPos) return;
    const key = `${followPos[0].toFixed(5)},${followPos[1].toFixed(5)}`;
    if (key === prevRef.current) return;
    prevRef.current = key;
    map.panTo(followPos as LatLngExpression, { animate: true });
  }, [followPos, enabled, map]);
  return null;
}

function Picker({ onPick }: { onPick: (lat: number, lng: number) => void }) {
  useMapEvents({ click: (e) => onPick(e.latlng.lat, e.latlng.lng) });
  return null;
}

export default function MapView({
  routes = [],
  markers = [],
  onPick,
  height = 320,
  fitKey = "static",
  fitPoints,
  followPos = null,
  follow = false,
}: {
  routes?: MapRoute[];
  markers?: MapMarker[];
  onPick?: (lat: number, lng: number) => void;
  height?: number;
  fitKey?: string;
  fitPoints?: [number, number][];
  followPos?: [number, number] | null;
  follow?: boolean;
}) {
  const pts = fitPoints ?? [...routes.flatMap((r) => r.coords), ...markers.map((m) => m.pos)];
  return (
    <MapContainer center={[10.0746, 78.7803]} zoom={13} style={{ height, width: "100%", background: "#DCE5EA" }} scrollWheelZoom>
      <TileLayer attribution='&copy; OpenStreetMap contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
      {routes.map((r, i) => <Polyline key={i} positions={r.coords} pathOptions={{ color: r.color, weight: r.weight ?? 5, opacity: 0.85, dashArray: r.dashed ? "8 8" : undefined }} />)}
      {markers.map((m, i) => (
        <Fragment key={i}>
          {m.accuracy ? <CircleMarker center={m.pos} radius={Math.min(60, Math.max(8, m.accuracy / 4))} pathOptions={{ color: m.color, weight: 1, fillOpacity: 0.1 }} /> : null}
          <CircleMarker center={m.pos} radius={m.radius ?? 9} pathOptions={{ color: "#fff", weight: 3, fillColor: m.color, fillOpacity: 1 }}>
            <Tooltip direction="top" offset={[0, -6]}>{m.label}</Tooltip>
          </CircleMarker>
        </Fragment>
      ))}
      <Fit points={pts} fitKey={fitKey} />
      <Follow followPos={followPos} enabled={follow} />
      {onPick && <Picker onPick={onPick} />}
    </MapContainer>
  );
}
