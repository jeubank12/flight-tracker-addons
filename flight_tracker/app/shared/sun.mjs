// Sun elevation (degrees) for a place and time. NOAA's low-precision formulas,
// good to a few tenths of a degree, which is plenty for "is it dark".

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

export function sunElevationDeg(lat, lon, ts) {
  const d = ts / 86400000 + 2440587.5 - 2451545.0; // days since J2000
  const g = rad((357.529 + 0.98560028 * d) % 360);  // mean anomaly
  const q = (280.459 + 0.98564736 * d) % 360;       // mean longitude
  const L = rad(q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g));
  const e = rad(23.439 - 0.00000036 * d);
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = (18.697374558 + 24.06570982441908 * d) % 24;
  const ha = rad(((gmst * 15 + lon) % 360)) - ra;
  const el = Math.asin(Math.sin(rad(lat)) * Math.sin(dec) + Math.cos(rad(lat)) * Math.cos(dec) * Math.cos(ha));
  return deg(el);
}

/** True once the sun is far enough down that aircraft lights stand out. */
export function isDark(home, ts, sunBelowDeg = -6) {
  if (!home || !ts) return false;
  return sunElevationDeg(home.lat, home.lon, ts) < sunBelowDeg;
}
