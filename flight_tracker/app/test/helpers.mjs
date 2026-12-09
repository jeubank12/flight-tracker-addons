// Shared test fixtures. Everything location-related is randomly generated
// ("fuzzed") from a seed so tests never depend on, or reveal, a real place.
// Reproduce a failing run with FT_TEST_SEED=<seed printed below> npm test.
import { travel } from "../shared/geo.mjs";
import { sunElevationDeg } from "../shared/sun.mjs";

export const SEED = Number(process.env.FT_TEST_SEED) || (Date.now() % 2_147_483_647);
console.log(`# test seed ${SEED} (rerun with FT_TEST_SEED=${SEED})`);

/** Deterministic random numbers in [0, 1) (mulberry32). */
export function rng(seed = SEED) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const pick = (r, list) => list[Math.floor(r() * list.length)];
export const between = (r, lo, hi) => lo + r() * (hi - lo);

/** A random observer somewhere in the continental US with a random window. */
export function makeWorld(r, { mainDeg = null } = {}) {
  const home = { lat: between(r, 30, 47), lon: between(r, -122, -75), elevM: Math.round(between(r, 0, 2500)) };
  const start = mainDeg ?? Math.floor(r() * 360);
  const phase = r() * 10, amp = between(r, 0.2, 1.5);
  const horizon = Array.from({ length: 360 }, (_, d) => -0.5 + amp * Math.sin(d / 7 + phase));
  const view = {
    home, horizon,
    main: [start, (start + 45) % 360],
    rare: [(start + 45) % 360, (start + 85) % 360],
    minEl: 0.3, maxEl: 35, maxNm: 25,
    heightM: between(r, 0, 10),
    windowTopDeg: between(r, 20, 35),
    sightFtPerMile: 1.7, nightSightNm: 20,
    upDeg: Math.floor(r() * 360),
    sunDeg: 0, contrailSunDeg: 0, // the sun rules have their own tests (sun.test.mjs)
  };
  return { home, view };
}

/** Bearing in the middle of the main window (wrap-safe). */
export const midMain = (view) => (view.main[0] + 22.5) % 360;
export const at = (home, brg, nm) => travel(home.lat, home.lon, brg, nm);

/** A time on 2026-11-28 when the sun at home is above / below the given elevation. */
export function timeWhere(home, test) {
  const base = Date.parse("2026-11-28T00:00:00Z");
  for (let m = 0; m < 48 * 60; m += 10) {
    const ts = base + m * 60_000;
    if (test(sunElevationDeg(home.lat, home.lon, ts))) return ts;
  }
  throw new Error("no matching time");
}

/** One aircraft at a bearing/distance from home, side-on unless a track is given. */
export function plane(home, brg, nm, fields = {}) {
  const [lat, lon] = at(home, brg, nm);
  return { hex: fields.hex ?? "a1b2c3", flight: "TST123", t: "B738", alt_baro: 9000, gs: 0, track: (brg + 90) % 360, lat, lon, ...fields };
}

const TYPES = [["B738", "A3"], ["A321", "A3"], ["CRJ7", "A2"], ["E75L", "A3"], ["C172", "A1"], ["PA18", "A1"],
  ["B763", "A5"], ["C17", "A5"], ["SR20", "A1"], ["GLIM", "B1"], ["AS50", "A7"], ["DHC6", "A1"]];

/**
 * A synthetic stretch of recordings around home: point polls every 10 s,
 * military polls every 60 s, weather every 30 min, all stamped in arrival order.
 */
export function genRecords(r, home, { minutes = 90, flights = 30, t0 = Date.parse("2026-11-28T15:00:00Z") } = {}) {
  const fl = Array.from({ length: flights }, (_, i) => {
    const [type, category] = pick(r, TYPES);
    const glider = category === "B1";
    const [lat, lon] = at(home, r() * 360, between(r, 1, 30));
    return {
      hex: `f${i.toString(16).padStart(5, "0")}`, flight: `${pick(r, ["SWA", "UAL", "SKW", "N", "RCH", "THNDR"])}${100 + i}`,
      // The first two flights are always military, so every world has some.
      t: type, category, dbFlags: i < 2 || r() < 0.2 ? 1 : 0, squawk: r() < 0.03 ? "7700" : "1200",
      lat, lon, alt: Math.round(home.elevM * 3.28 + between(r, 1000, glider ? 4000 : 35000)),
      gs: glider ? between(r, 40, 70) : between(r, 80, 480), track: r() * 360,
      rate: Math.round(between(r, -1500, 1500)), turn: glider || r() < 0.15 ? between(r, 3, 9) : 0,
      start: t0 + r() * minutes * (i < 2 ? 0.5 : 1) * 60_000, life: between(r, i < 2 ? 10 : 3, 25) * 60_000,
    };
  });
  const recs = [];
  const milOffset = r() * 60_000, wxOffset = r() * 1_800_000;
  for (let ts = t0; ts < t0 + minutes * 60_000; ts += 10_000) {
    const ac = [];
    for (const f of fl) {
      if (ts < f.start || ts > f.start + f.life) continue;
      [f.lat, f.lon] = travel(f.lat, f.lon, f.track, (f.gs * 10) / 3600);
      f.track = (f.track + f.turn) % 360;
      f.alt = Math.max(home.elevM * 3.28 + 300, f.alt + (f.rate * 10) / 60);
      ac.push({ hex: f.hex, flight: f.flight, t: f.t, category: f.category, dbFlags: f.dbFlags, squawk: f.squawk,
        alt_baro: Math.round(f.alt), alt_geom: Math.round(f.alt + 150), gs: Math.round(f.gs), track: Math.round(f.track),
        baro_rate: f.rate, lat: f.lat, lon: f.lon, type: "adsb_icao" });
    }
    recs.push({ ts: ts + Math.round(r() * 2000), kind: "point", src: "test", ac });
    if ((ts - t0) % 60_000 < 10_000) {
      recs.push({ ts: ts + Math.round(milOffset % 9000) + 2500, kind: "mil", src: "test", ac: ac.filter((a) => a.dbFlags === 1) });
    }
    if ((ts - t0 + wxOffset) % 1_800_000 < 10_000) {
      const ceil = pick(r, [null, null, 3000, 8000, 12000]);
      recs.push({ ts: ts + 4000, kind: "wx", stations: [{ id: "KTST", obsMs: ts - 600_000, elevFt: Math.round(home.elevM * 3.28),
        visSm: pick(r, [null, null, null, 4, 1.5]), ceilingFt: ceil, cover: ceil ? pick(r, ["BKN", "OVC"]) : null, raw: "" }] });
    }
  }
  return recs.sort((a, b) => a.ts - b.ts);
}
