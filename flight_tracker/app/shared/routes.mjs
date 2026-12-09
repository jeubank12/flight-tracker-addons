// Flight routes (origin -> destination) for the board's third line.
//
// ADS-B carries no route, so the recorder looks up airline callsigns in a
// public callsign -> route database and records what it finds as "route"
// records, which travel through the same record stream as everything else
// (live and replay stay identical). Those databases go by flight number and
// are sometimes stale or list several legs, so a route is only shown when the
// aircraft is actually near the leg it claims to be flying.

import { distanceNm, bearingDeg } from "./geo.mjs";

/** Airline-style callsigns (three letters, then a digit) are worth a lookup;
 *  registrations (N123AB) and military callsigns mostly aren't in the data. */
export const routeCallsign = (flight) => {
  const cs = String(flight || "").trim().toUpperCase();
  return /^[A-Z]{3}\d[A-Z0-9]{0,4}$/.test(cs) ? cs : null;
};

/** How far off a leg's great circle an aircraft may be and still be flying it. */
export const ROUTE_MAX_OFF_NM = 120;

/** Distance (nm) from a point to the great-circle segment a -> b, roughly:
 *  cross-track within the segment, or the distance to the nearer end. */
function offLegNm(lat, lon, a, b) {
  const R = 3440.065;
  const d13 = distanceNm(a.lat, a.lon, lat, lon) / R;
  const t13 = (bearingDeg(a.lat, a.lon, lat, lon) * Math.PI) / 180;
  const t12 = (bearingDeg(a.lat, a.lon, b.lat, b.lon) * Math.PI) / 180;
  const xt = Math.asin(Math.sin(d13) * Math.sin(t13 - t12));
  const at = Math.acos(Math.max(-1, Math.min(1, Math.cos(d13) / Math.cos(xt))));
  const len = distanceNm(a.lat, a.lon, b.lat, b.lon) / R;
  if (Math.cos(t13 - t12) < 0) return distanceNm(a.lat, a.lon, lat, lon);
  if (at > len) return distanceNm(b.lat, b.lon, lat, lon);
  return Math.abs(xt) * R;
}

/** The leg [from, to] the aircraft is on, or null when none fits its position. */
export function currentLeg(route, ac) {
  const stops = route?.stops;
  if (!stops || stops.length < 2 || typeof ac?.lat !== "number") return null;
  let best = null, bestOff = ROUTE_MAX_OFF_NM;
  for (let i = 0; i + 1 < stops.length; i++) {
    const off = offLegNm(ac.lat, ac.lon, stops[i], stops[i + 1]);
    if (off <= bestOff) { bestOff = off; best = [stops[i], stops[i + 1]]; }
  }
  return best;
}

/** The text for the board: city names when they fit, airport codes otherwise.
 *  fits(text) says whether a string fits the line. */
export function routeText(route, ac, fits) {
  const leg = currentLeg(route, ac);
  if (!leg) return null;
  const [a, b] = leg;
  const name = (s) => String(s.city || "").toUpperCase().replace(/[^A-Z .'-]/g, "").trim();
  const long = name(a) && name(b) ? `${name(a)} → ${name(b)}` : null;
  if (long && fits(long)) return long;
  return `${a.iata || a.icao} → ${b.iata || b.icao}`;
}

/** Turn an adsbdb /callsign response into the stops kept in a route record. */
export function stopsFromAdsbdb(json) {
  const fr = json?.response?.flightroute;
  if (!fr) return [];
  const stop = (p) => p && typeof p.latitude === "number" && {
    iata: p.iata_code || null, icao: p.icao_code || null, city: p.municipality || p.name || null,
    lat: p.latitude, lon: p.longitude,
  };
  return [stop(fr.origin), stop(fr.midpoint), stop(fr.destination)].filter(Boolean);
}
