// Sun position for a place and time. NOAA's low-precision formulas,
// good to a few tenths of a degree, which is plenty for "is it dark".

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

/** Sun position (degrees): azimuth clockwise from true north, elevation. */
export function sunPosition(lat, lon, ts) {
  const d = ts / 86400000 + 2440587.5 - 2451545.0; // days since J2000
  const g = rad((357.529 + 0.98560028 * d) % 360);  // mean anomaly
  const q = (280.459 + 0.98564736 * d) % 360;       // mean longitude
  const L = rad(q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g));
  const e = rad(23.439 - 0.00000036 * d);
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = (18.697374558 + 24.06570982441908 * d) % 24;
  const ha = rad(((gmst * 15 + lon) % 360)) - ra;
  const la = rad(lat);
  const el = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(la) - Math.sin(la) * Math.cos(ha));
  return { az: (deg(az) + 360) % 360, el: deg(el) };
}

export function sunElevationDeg(lat, lon, ts) {
  return sunPosition(lat, lon, ts).el;
}

/** Angle (degrees) between a direction in the sky and the sun, or null when
 *  the sun is down. */
export function sunSeparationDeg(home, ts, az, el) {
  if (!home || !ts) return null;
  const sun = sunPosition(home.lat, home.lon, ts);
  if (sun.el <= 0) return null;
  const a1 = rad(az), e1 = rad(el), a2 = rad(sun.az), e2 = rad(sun.el);
  const c = Math.sin(e1) * Math.sin(e2) + Math.cos(e1) * Math.cos(e2) * Math.cos(a1 - a2);
  return deg(Math.acos(Math.max(-1, Math.min(1, c))));
}

/** True once the sun is far enough down that aircraft lights stand out. */
export function isDark(home, ts, sunBelowDeg = -6) {
  if (!home || !ts) return false;
  return sunElevationDeg(home.lat, home.lon, ts) < sunBelowDeg;
}
