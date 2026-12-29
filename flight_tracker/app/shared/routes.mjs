// Flight routes (origin -> destination) for the board's third line.
//
// ADS-B carries no route, so the recorder looks up airline callsigns in a
// public callsign -> route database and records what it finds as "route"
// records, which travel through the same record stream as everything else
// (live and replay stay identical). Those databases go by flight number and
// are sometimes stale or list several legs (often out and back), so a route is
// only shown when the aircraft is near the leg it claims to be flying and
// heading, climbing or descending the right way for it.

import { distanceNm, bearingDeg } from "./geo.mjs";

// Major airlines whose callsign number is the ticket number, so it can be shown
// with the two-letter code. Regionals (SkyWest) stay as sent: the callsign
// doesn't say which airline they are flying for.
const TICKET_CODES = { AAL: "AA", ASA: "AS", DAL: "DL", SWA: "WN", UAL: "UA" };

/** The flight number to show for a callsign. Anything but digits after the
 *  airline code (ASA12K) may not match a ticket, so it is left alone. */
export const flightLabel = (callsign) => {
  const m = /^([A-Z]{3})0*([1-9]\d*)$/.exec(callsign);
  return m && TICKET_CODES[m[1]] ? TICKET_CODES[m[1]] + m[2] : callsign;
};

/** The callsign to show a flight under: a SkyWest number goes under the airline
 *  it is flying for, when that is known (airlinelookup.mjs). */
export const carrierCallsign = (callsign, airlines) => {
  const airline = airlines?.get(callsign)?.airline;
  return airline && /^SKW\d+$/.test(callsign) ? airline + callsign.slice(3) : callsign;
};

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

/** Within this distance of an airport, climbing or descending says whether the
 *  aircraft is leaving or arriving; its heading there says little. */
export const ROUTE_NEAR_NM = 60;
const ROUTE_MAX_TURN = 75, ROUTE_MIN_FPM = 500;

/** How badly the aircraft fits the leg a -> b (lower is better), or null when
 *  it isn't flying it. Unknown track or vertical rate counts as fitting. */
function legMisfit(ac, a, b) {
  const off = offLegNm(ac.lat, ac.lon, a, b);
  if (off > ROUTE_MAX_OFF_NM) return null;
  const from = distanceNm(ac.lat, ac.lon, a.lat, a.lon), to = distanceNm(ac.lat, ac.lon, b.lat, b.lon);
  const turn = typeof ac.track === "number"
    ? Math.abs(((ac.track - bearingDeg(ac.lat, ac.lon, b.lat, b.lon) + 540) % 360) - 180) : 0;
  const rate = ac.baro_rate ?? ac.geom_rate ?? 0;
  if (Math.min(from, to) > ROUTE_NEAR_NM) return turn > ROUTE_MAX_TURN ? null : off + turn;
  if (to < from ? rate > ROUTE_MIN_FPM : rate < -ROUTE_MIN_FPM) return null;
  return off + turn / 2;
}

/** The leg [from, to] the aircraft is on, or null when none fits it. */
export function currentLeg(route, ac) {
  if (typeof ac?.lat !== "number") return null;
  // The second source only counts when the first has no leg that fits.
  for (const stops of [route?.stops, route?.alt]) {
    let best = null, least = Infinity;
    for (let i = 0; i + 1 < (stops?.length ?? 0); i++) {
      const m = legMisfit(ac, stops[i], stops[i + 1]);
      if (m !== null && m < least) { least = m; best = [stops[i], stops[i + 1]]; }
    }
    if (best) return best;
  }
  return null;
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
