// Geometry shared by the server and the browser preview. No Node imports.
import { sightRangeNm } from "./sizes.mjs";
import { isDark, sunSeparationDeg } from "./sun.mjs";

export const HIGH_FT = 20000; // above this, an in-view aircraft is a contrail, not a close pass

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

/**
 * Parse a horizon line: "lat,lon,elevM; lat,lon,elevM; ..." (two or more
 * points tracing the visible skyline, e.g. a ridge or road you can see to).
 */
export function parseHorizon(spec) {
  if (!spec || typeof spec !== "string") return [];
  return spec.split(/[;\n]/).map((part) => part.trim()).filter(Boolean).map((part) => {
    const [lat, lon, elevM] = part.split(",").map((x) => Number(x.trim()));
    return { lat, lon, elevM };
  }).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && Number.isFinite(p.elevM));
}

/**
 * Per-degree horizon: for each whole-degree bearing the line covers, the
 * angle above the horizon at which the ground along the line appears.
 * Bearings the line doesn't cover are null (the minimum angle applies).
 */
export function buildHorizon(view, points) {
  const horizon = new Array(360).fill(null);
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1];
    const steps = Math.max(1, Math.ceil((distanceNm(a.lat, a.lon, b.lat, b.lon) * 1852) / 40));
    for (let k = 0; k <= steps; k++) {
      const f = k / steps;
      const lat = a.lat + (b.lat - a.lat) * f, lon = a.lon + (b.lon - a.lon) * f;
      const elevM = a.elevM + (b.elevM - a.elevM) * f;
      const look = lookAngles(view, lat, lon, elevM / 0.3048);
      const deg = Math.round(look.az) % 360;
      horizon[deg] = horizon[deg] === null ? look.el : Math.max(horizon[deg], look.el);
    }
  }
  return horizon;
}

/**
 * Skyline from HeyWhatsThat "up in the air" rings. Each ring is the outline
 * where an aircraft at one altitude drops behind terrain; the angle up to
 * any point on it is the skyline angle at that bearing. The API doesn't say
 * whether ring altitudes are above sea level or above the site, so try both
 * and keep whichever makes the rings agree (the skyline angle at a bearing
 * shouldn't depend on which altitude ring it came from).
 */
export function horizonFromRings(view, rings, siteElevM) {
  const usable = (rings || []).filter((r) => Array.isArray(r.points) && r.points.length && Number.isFinite(Number(r.alt)));
  if (!usable.length) return null;
  const build = (altToFt) => usable.map((ring) => {
    const deg = new Array(360).fill(null);
    for (const pt of ring.points) {
      const [lat, lon] = Array.isArray(pt) ? pt : [pt.lat, pt.lon];
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const look = lookAngles(view, lat, lon, altToFt(Number(ring.alt)));
      const d = Math.round(look.az) % 360;
      deg[d] = deg[d] === null ? look.el : Math.max(deg[d], look.el);
    }
    return deg;
  });
  const spread = (perRing) => {
    let sum = 0, n = 0;
    for (let d = 0; d < 360; d++) {
      const v = perRing.map((r) => r[d]).filter((x) => x !== null);
      if (v.length > 1) { sum += Math.max(...v) - Math.min(...v); n++; }
    }
    return n ? sum / n : Infinity;
  };
  const msl = build((m) => m / 0.3048);
  const agl = build((m) => (siteElevM + m) / 0.3048);
  const [perRing, ref] = spread(msl) <= spread(agl) ? [msl, "sea level"] : [agl, "site"];
  const horizon = new Array(360).fill(null);
  for (let d = 0; d < 360; d++) {
    const v = perRing.map((r) => r[d]).filter((x) => x !== null).sort((a, b) => a - b);
    if (v.length) horizon[d] = v[Math.floor(v.length / 2)];
  }
  // Fill single-degree holes from neighbours.
  for (let d = 0; d < 360; d++) {
    if (horizon[d] === null) {
      const a = horizon[(d + 359) % 360], b = horizon[(d + 1) % 360];
      if (a !== null && b !== null) horizon[d] = (a + b) / 2;
    }
  }
  return { horizon, ref, spread: Math.min(spread(msl), spread(agl)) };
}

/** Which window, if any, shows this look angle: "main", "rare" or null. */
/** How side-on the aircraft is to the observer: 1 when crossing the line of
 *  sight, 0 when flying straight toward or away. Null without a track. */
export function profileFactor(ac, look) {
  if (typeof ac?.track !== "number" || !look) return null;
  return Math.abs(Math.sin(((ac.track - look.az) * Math.PI) / 180));
}

/** How far (nm) this aircraft can be seen at this moment: by its lights after
 *  dark; by its size in daylight, shrinking to 60% when seen nose- or tail-on. */
export function seeRangeNm(view, ac, ts, look = null) {
  if (ts && isDark(view?.home, ts)) return view.nightSightNm ?? 20;
  const p = profileFactor(ac, look);
  return sightRangeNm(ac, view?.sightFtPerMile) * (p === null ? 0.8 : 0.6 + 0.4 * p);
}

/** Near the sun, by day: what the glare does to an aircraft at this spot.
 *  "glare": an aircraft body is lost in it. "lit": a high aircraft's contrail
 *  lights up (ice scatters sunlight forward), so it shows from much farther;
 *  that zone (view.contrailSunDeg) is wider than the glare (view.sunDeg).
 *  null: not near the sun, or the sun is down. */
export function sunEffect(view, look, altFt, ts) {
  if (!ts || !view) return null;
  const sep = sunSeparationDeg(view.home, ts, look.az, look.el);
  if (sep === null) return null;
  // A trail forms only high enough (and above 20,000 ft in any case): see contrail.mjs.
  const trail = typeof altFt === "number" && altFt >= Math.max(HIGH_FT, view.contrailFloorFt ?? 28000);
  const lit = view.contrailSunDeg ?? 50, glare = view.sunDeg ?? 25;
  if (trail && lit && sep < lit) return "lit";
  if (glare && sep < glare) return "glare";
  return null;
}

export function windowFor(view, look, ac = null, altFt = null, ts = null) {
  if (!view || look.el > view.maxEl || !canSee(view, look, ac, altFt, ts)) return null;
  if (inWedge(look.az, view.main)) return "main";
  if (inWedge(look.az, view.rare)) return "rare";
  return null;
}

/** Above this, cloud hides an aircraft. Live: any broken or overcast layer.
 *  Proposed (view.newScores): only overcast. */
export function skyCeiling(view) {
  if (!view.newScores || !view.wx.layers) return view.wx.ceilingMsl;
  return view.wx.layers.overcast?.msl ?? Infinity;
}

/** Whether an aircraft could be seen in this direction with nothing but the
 *  skyline in the way (no window): range, weather, sun, size and terrain. */
export function canSee(view, look, ac = null, altFt = null, ts = null) {
  const sun = ac ? sunEffect(view, look, altFt, ts) : null;
  // A lit contrail shows out to its own range; everything else to view.maxNm.
  if (look.nm > (sun === "lit" ? Math.max(view.maxNm, view.contrailNm ?? 35) : view.maxNm)) return false;
  if (ac) {
    // Weather: nothing above the cloud deck, nothing beyond the visibility.
    if (view.wx) {
      if (typeof altFt === "number" && altFt >= skyCeiling(view)) return false;
      if (look.nm > view.wx.visNm) return false;
    }
    if (sun === "glare") return false;
    if (sun !== "lit") {
      // Too small (or, at night, too dim) to pick out at this distance. High
      // traffic away from the sun gets no pass for contrails: by day it must
      // also be high in the sky.
      const dark = ts && isDark(view.home, ts);
      if (!dark && altFt >= HIGH_FT && look.el < (view.highMinEl ?? 20)) return false;
      if (look.nm > seeRangeNm(view, ac, ts, look)) return false;
    }
  }
  // A measured skyline wins where it exists; elsewhere use the minimum angle.
  const sky = view.horizon?.[Math.round(look.az) % 360];
  const floor = typeof sky === "number" ? sky + (view.horizonMargin ?? 0.3) : view.minEl;
  return look.el >= floor;
}

export function compassWord(az) {
  const n = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  return n[Math.round(az / 22.5) % 16];
}

export const PLACES = {
  usafa: { name: "USAFA", lat: 38.995, lon: -104.86 },
  cos: { name: "COS", lat: 38.8058, lon: -104.7008, elevFt: 6187 },
  kaff: { name: "KAFF", lat: 38.9694, lon: -104.8128, elevFt: 6572 }, // Academy airfield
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
