/** Helpers for opening coordinates in external map applications or exporting a GPX waypoint. */

export function formatCoords(lat: number, lng: number): string {
  return `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
}

export function buildMapLinks(lat: number, lng: number, label = "Smart Ride Live Location") {
  const q = encodeURIComponent(label);
  const coords = `${lat},${lng}`;
  return {
    geo: `geo:${coords}?q=${coords}(${q})`,
    google: `https://www.google.com/maps/search/?api=1&query=${coords}`,
    apple: `https://maps.apple.com/?ll=${coords}&q=${q}`,
    waze: `https://waze.com/ul?ll=${coords}&navigate=yes`,
    osm: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=16/${lat}/${lng}`,
    here: `https://share.here.com/l/${coords},${q}`,
  };
}

export function buildGpx(lat: number, lng: number, name = "Smart Ride Live Location", timeIso?: string): string {
  const safeName = name.replace(/[<>&"']/g, "");
  const timeTag = timeIso ? `\n    <time>${timeIso}</time>` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Smart Ride">
  <wpt lat="${lat}" lon="${lng}">
    <name>${safeName}</name>${timeTag}
  </wpt>
</gpx>
`;
}
