// Geometry shared by the server and the browser preview. No Node imports.

const R_NM = 3440.065;
const EARTH_EFFECTIVE_M = 6371000 * (7 / 6); // standard atmospheric refraction
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

export function distanceNm(lat1, lon1, lat2, lon2) {
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 2 * R_NM * Math.asin(Math.sqrt(a));
}

export function bearingDeg(lat1, lon1, lat2, lon2) {
  const y = Math.sin(rad(lon2 - lon1)) * Math.cos(rad(lat2));
  const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lon2 - lon1));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Move a point `nm` along `brg` degrees. */
export function travel(lat, lon, brg, nm) {
  const d = nm / R_NM, b = rad(brg), la = rad(lat), lo = rad(lon);
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
  const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
  return [deg(la2), ((deg(lo2) + 540) % 360) - 180];
}

/** "45-90" -> [45, 90]; wraps through north when the first number is larger. */
export function parseWedge(spec) {
  const m = /^\s*(\d{1,3}(?:\.\d+)?)\s*-\s*(\d{1,3}(?:\.\d+)?)\s*$/.exec(spec || "");
  return m ? [Number(m[1]) % 360, Number(m[2]) % 360] : null;
}

export function inWedge(az, wedge) {
  if (!wedge) return false;
  const [a, b] = wedge;
  return a <= b ? az >= a && az <= b : az >= a || az <= b;
}

/** Bearing, angle above the horizon and distance of a point as seen from the observer. */
export function lookAngles(view, lat, lon, altFtMsl) {
  const nm = distanceNm(view.home.lat, view.home.lon, lat, lon);
  const d = nm * 1852;
  const h = altFtMsl * 0.3048 - (view.home.elevM + view.heightM);
  const el = deg(Math.atan2(h - (d * d) / (2 * EARTH_EFFECTIVE_M), d));
  return { az: bearingDeg(view.home.lat, view.home.lon, lat, lon), el, nm };
}

/** Which window, if any, shows this look angle: "main", "rare" or null. */
export function windowFor(view, look) {
  if (!view || look.el < view.minEl || look.el > view.maxEl || look.nm > view.maxNm) return null;
  if (inWedge(look.az, view.main)) return "main";
  if (inWedge(look.az, view.rare)) return "rare";
  return null;
}

export function compassWord(az) {
  const n = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  return n[Math.round(az / 22.5) % 16];
}

export const PLACES = {
  usafa: { name: "USAFA", lat: 38.995, lon: -104.86 },
  cos: { name: "COS", lat: 38.8058, lon: -104.7008, elevFt: 6187 },
};

/** COS runway an aircraft is lined up with, from its track. */
export function cosRunway(trackDeg) {
  if (typeof trackDeg !== "number") return null;
  let best = null, bestDiff = 25;
  for (const [hdg, name] of [[350, "35"], [170, "17"], [130, "13"], [310, "31"]]) {
    const diff = Math.abs(((trackDeg - hdg + 540) % 360) - 180);
    if (diff < bestDiff) { bestDiff = diff; best = name; }
  }
  return best;
}
