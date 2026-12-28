// The ranking rules agreed so far, each pinned by a test, run against a
// fuzzed observer and window.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, scoreAircraft, KIND, DEFAULT_TUNING } from "../shared/ranker.mjs";
import { PLACES, travel, lookAngles, seeRangeNm } from "../shared/geo.mjs";
import { buildSnapshots } from "../shared/snapshots.mjs";
import { rng, makeWorld, midMain, plane, timeWhere, SEED } from "./helpers.mjs";

const r = rng(SEED + 11);
const { home, view } = makeWorld(r);
const mid = midMain(view);
const ground = home.elevM * 3.28;
const day = timeWhere(home, (el) => el > 20);
const night = timeWhere(home, (el) => el < -12);
const run = (frames, v = view) => { let d = null; return frames.map((f) => (d = decide(f, v, d))); };

test("a plane that qualifies only every other poll never takes the board", () => {
  const ds = run(Array.from({ length: 12 }, (_, i) => ({
    ts: day + i * 10_000, ac: i % 2 ? [] : [plane(home, mid, 5, { alt_baro: Math.round(ground + 3000) })],
  })));
  assert.ok(ds.every((d) => !d.chosen), "never shown");
});

test("a new card needs two qualifying polls in a row", () => {
  const ac = [plane(home, mid, 5, { alt_baro: Math.round(ground + 3000) })];
  const ds = run([{ ts: day, ac }, { ts: day + 10_000, ac }]);
  assert.equal(ds[0].chosen, null);
  assert.equal(ds[1].chosen?.kind, KIND.IN_VIEW);
});

test("eyesight: a Cessna counts by day only within about 5 nm, a 737 much farther", () => {
  const alt = Math.round(ground + 3000);
  const at = (t, nm, ts = day) => scoreAircraft(plane(home, mid, nm, { t, alt_baro: alt }), view, ts)?.kind;
  assert.equal(at("C172", 3), KIND.IN_VIEW);
  assert.notEqual(at("C172", 9), KIND.IN_VIEW);
  assert.equal(at("B738", 15), KIND.IN_VIEW);
});

test("after dark, lights count out to the night range whatever the size", () => {
  const alt = Math.round(ground + 3000);
  const k = scoreAircraft(plane(home, mid, 15, { t: "C172", alt_baro: alt }), view, night)?.kind;
  assert.equal(k, KIND.IN_VIEW);
});

test("gliders get no 'coming into view' prediction", () => {
  const outside = (view.main[0] - 3 + 360) % 360;
  const base = { alt_baro: Math.round(ground + 2000), gs: 120, track: (outside + 90) % 360 };
  const glider = scoreAircraft(plane(home, outside, 2, { ...base, t: "GLIM", category: "B1" }), view, day);
  const cessna = scoreAircraft(plane(home, outside, 2, { ...base, t: "C172", category: "A1" }), view, day);
  assert.equal(cessna?.kind, KIND.SOON, "control: a Cessna on the same path is predicted");
  assert.notEqual(glider?.kind, KIND.SOON);
});

test("Academy airfield traffic gets no prediction after being seen at KAFF", () => {
  const outside = (view.main[0] - 4 + 360) % 360;
  const p = (ts) => ({ ts, ac: [plane(home, outside, 3, { hex: "kaff01", t: "PA18", alt_baro: Math.round(ground + 2500), gs: 90, track: (outside + 90) % 360 })] });
  const fresh = run([p(day), p(day + 10_000)]).at(-1);
  const seenAtKaff = { ts: day - 600_000, ac: [{ hex: "kaff01", t: "PA18", alt_baro: PLACES.kaff.elevFt + 500, lat: PLACES.kaff.lat, lon: PLACES.kaff.lon, gs: 60, track: 0 }] };
  const local = run([seenAtKaff, p(day), p(day + 10_000)]).at(-1);
  const kind = (d) => d.candidates.find((c) => c.hex === "kaff01")?.kind;
  assert.equal(kind(fresh), KIND.SOON, "control: never seen at KAFF, so it is predicted");
  assert.notEqual(kind(local), KIND.SOON, "seen at KAFF: no prediction");
});

test("a held card gives way to a plane in view after the short wait, not before", () => {
  const near = (ts) => plane(home, mid, 3, { hex: "near01", alt_baro: Math.round(ground + 3000) });
  const far = (ts) => plane(home, (mid + 10) % 360, 12, { hex: "far001", alt_baro: Math.round(ground + 5000) });
  const frames = Array.from({ length: 12 }, (_, i) => ({ ts: day + i * 10_000, ac: i < 6 ? [near(), far()] : [far()] }));
  const ds = run(frames);
  assert.equal(ds[5].chosen?.hex, "near01");
  const switchAt = ds.findIndex((d, i) => i > 5 && d.chosen?.hex === "far001");
  const waited = (frames[switchAt].ts - frames[5].ts);
  assert.ok(waited >= DEFAULT_TUNING.heldYieldMs && waited < DEFAULT_TUNING.graceMs, `took over after ${waited / 1000}s`);
});

test("a predicted arrival never replaces a plane that is actually visible", () => {
  // Visible but modest: low in the second window, so a predicted arrival into
  // the main window would win on points.
  const seen = plane(home, (view.rare[0] + 25) % 360, 5, { hex: "seen01", alt_baro: Math.round(ground + 2500) });
  const outside = (view.main[1] + 2) % 360;
  const coming = (i) => plane(home, outside, 4, { hex: "soon01", alt_baro: Math.round(ground + 3000), gs: 200, track: (outside - 90 + 360) % 360, dbFlags: 0 });
  const ds = run(Array.from({ length: 6 }, (_, i) => ({ ts: day + i * 10_000, ac: i < 3 ? [seen] : [seen, coming(i)] })));
  const pred = ds.at(-1).candidates.find((c) => c.hex === "soon01");
  assert.equal(pred?.kind, KIND.SOON, "control: the other plane is a predicted arrival");
  assert.ok(pred.score > ds.at(-1).candidates.find((c) => c.hex === "seen01").score, "control: and it outscores the visible one");
  assert.ok(ds.slice(2).every((d) => d.chosen?.hex === "seen01"), "yet the visible plane keeps the board");
});

test("weather: nothing above the cloud deck or beyond the visibility counts", () => {
  const t = day;
  const wx = (ceilingFt, visSm) => ({ ts: t - 60_000, kind: "wx", stations: [{ id: "KTST", obsMs: t - 600_000, elevFt: Math.round(ground), visSm, ceilingFt, cover: "OVC", raw: "" }] });
  const pt = (ac) => ({ ts: t, kind: "point", ac });
  // 7 nm out: inside 10 mi visibility, so only the ceiling can exclude it.
  const high = plane(home, mid, 7, { hex: "high01", alt_baro: Math.round(ground + 9000) });
  const low = plane(home, mid, 6, { hex: "low001", alt_baro: Math.round(ground + 2500) });
  const kinds = (recs) => { const [s] = buildSnapshots(recs); const d = decide(s, view, null); return Object.fromEntries(d.candidates.map((c) => [c.hex, c.kind])); };
  const clear = kinds([pt([high, low])]);
  assert.equal(clear.high01, KIND.IN_VIEW);
  const overcast = kinds([wx(5000, null), pt([high, low])]);
  assert.equal(overcast.high01, undefined, "above a 5000 ft deck");
  assert.equal(overcast.low001, KIND.IN_VIEW, "below the deck");
  const hazy = kinds([wx(null, 3), pt([high, low])]);
  assert.equal(hazy.high01, undefined, "7 nm is beyond 3 mi visibility");
  // Stale reports (over 2 hours) are ignored.
  const stale = { ...wx(1000, 1), stations: [{ ...wx(1000, 1).stations[0], obsMs: t - 3 * 3600_000 }] };
  // A clear day ("10+" miles) caps nothing: a plane 15 nm out still counts.
  const far = plane(home, mid, 15, { hex: "far001", alt_baro: Math.round(ground + 9000) });
  assert.equal(kinds([wx(null, null), pt([far])]).far001, KIND.IN_VIEW, "15 nm on a clear day");
  assert.equal(kinds([wx(null, 10), pt([far])]).far001, KIND.IN_VIEW, "older records that stored 10+ as 10");
  assert.equal(kinds([stale, pt([high, low])]).high01, KIND.IN_VIEW);
});

test("USAFA flyover: close in and passing over counts; a far track pointed at campus does not", () => {
  const U = PLACES.usafa;
  const mil = (brg, nm, track, t = "C17") => {
    const [lat, lon] = travel(U.lat, U.lon, brg, nm);
    return { hex: "ae0001", flight: "RCH01", t, dbFlags: 1, alt_baro: 9000, gs: 250, track, lat, lon };
  };
  assert.equal(scoreAircraft(mil(180, 6, 0), null)?.kind, KIND.FLYOVER, "inbound from 6 nm");
  assert.notEqual(scoreAircraft(mil(180, 45, 0), null)?.kind, KIND.FLYOVER, "45 nm out on a line through campus");
  const fast = { ...mil(180, 12, 0), gs: 420 }; // could reach campus inside the look-ahead
  assert.notEqual(scoreAircraft(fast, null)?.kind, KIND.FLYOVER, "12 nm out (beyond downtown) even when fast");
  assert.notEqual(scoreAircraft(mil(180, 2, 0, "SR20"), null)?.kind, KIND.FLYOVER, "Academy trainer");
  assert.notEqual(scoreAircraft(mil(180, 2, 0, "DHC6"), null)?.kind, KIND.FLYOVER, "Twin Otter jump plane");
});

test("seen nose- or tail-on, a plane has to be closer to count than seen side-on", () => {
  const alt = Math.round(ground + 4000);
  // An E175 (32 ft): about 16 nm side-on, about 10 nm tail-on.
  const at13 = (track) => scoreAircraft(plane(home, mid, 13, { t: "E75L", alt_baro: alt, track }), view, day)?.kind;
  assert.equal(at13((mid + 90) % 360), KIND.IN_VIEW, "side-on at 13 nm");
  assert.notEqual(at13(mid), KIND.IN_VIEW, "flying straight away at 13 nm");
  assert.notEqual(at13((mid + 180) % 360), KIND.IN_VIEW, "flying straight toward at 13 nm");
  assert.equal(scoreAircraft(plane(home, mid, 8, { t: "E75L", alt_baro: alt, track: mid }), view, day)?.kind, KIND.IN_VIEW, "tail-on but close");
});

test("between two otherwise equal planes, the side-on one ranks higher", () => {
  const alt = Math.round(ground + 4000);
  const side = scoreAircraft(plane(home, mid, 6, { alt_baro: alt, track: (mid + 90) % 360 }), view, day);
  const tail = scoreAircraft(plane(home, mid, 6, { alt_baro: alt, track: mid }), view, day);
  assert.ok(side.score > tail.score, `${side.score} > ${tail.score}`);
});

test("by day, high traffic counts only high in the sky", () => {
  // An A321 at FL340, 16 nm out: close enough to see by size, but low in the sky.
  const p = plane(home, mid, 16, { t: "A21N", alt_baro: 34000 });
  const look = lookAngles(view, p.lat, p.lon, p.alt_baro);
  assert.ok(look.el < 20, `control: low in the sky (${look.el.toFixed(1)}°)`);
  assert.ok(look.nm < seeRangeNm(view, p, day, look), "control: within its eyesight range");
  assert.ok(![KIND.CONTRAIL, KIND.IN_VIEW].includes(scoreAircraft(p, view, day)?.kind));
  // The same jet 8 nm out is high overhead and counts.
  const q = plane(home, mid, 8, { t: "A21N", alt_baro: 34000 });
  const ql = lookAngles(view, q.lat, q.lon, q.alt_baro);
  assert.ok(ql.el >= 20 && ql.el <= view.maxEl, `control: ${ql.el.toFixed(1)}° up`);
  assert.equal(scoreAircraft(q, view, day)?.kind, KIND.CONTRAIL);
});

test("no contrail pass: high in the sky but too small for the distance does not count", () => {
  // A business jet at FL340, 10 nm out: well up in the sky, beyond its ~8 nm eyesight range.
  const p = plane(home, mid, 10, { t: "C25B", category: "A2", alt_baro: 34000 });
  const look = lookAngles(view, p.lat, p.lon, p.alt_baro);
  assert.ok(look.el >= 20 && look.el <= view.maxEl, `control: ${look.el.toFixed(1)}° up`);
  assert.ok(look.nm > seeRangeNm(view, p, day, look), "control: beyond its eyesight range");
  assert.ok(![KIND.CONTRAIL, KIND.IN_VIEW].includes(scoreAircraft(p, view, day)?.kind));
});

test("after dark, high traffic is seen by its lights at any height in the window", () => {
  const p = plane(home, mid, 18, { t: "A21N", alt_baro: 34000 });
  assert.ok(lookAngles(view, p.lat, p.lon, p.alt_baro).el < 20, "control: low in the sky");
  assert.equal(scoreAircraft(p, view, night)?.kind, KIND.IN_VIEW);
});

test("after dark, a high plane about to enter the window counts down as a plane, not a contrail", () => {
  const outside = (view.main[0] - 3 + 360) % 360;
  const p = plane(home, outside, 9, { t: "B738", alt_baro: Math.round(ground + 25000), gs: 450, track: (outside + 90) % 360 });
  const atNight = scoreAircraft(p, view, night);
  assert.equal(atNight?.kind, KIND.SOON);
  assert.match(atNight.status, /^IN VIEW IN /);
  const byDay = scoreAircraft(p, view, day);
  assert.equal(byDay?.kind, KIND.CONTRAIL, "control: by day it's a contrail countdown");
  assert.match(byDay.status, /^CONTRAIL \d/);
});

test("military aircraft rank like others, with a small bonus and the MIL tag", () => {
  const { home, view } = makeWorld(rng(SEED));
  const ts = timeWhere(home, (el) => el > 20);
  const fields = { t: "A139", category: "A7", alt_baro: Math.round(home.elevM / 0.3048 + 2000), gs: 100 };
  const civil = scoreAircraft(plane(home, midMain(view), 4, fields), view, ts);
  const mil = scoreAircraft(plane(home, midMain(view), 4, { ...fields, dbFlags: 1 }), view, ts);
  assert.equal(mil.kind, civil.kind, "no priority of its own");
  assert.ok(mil.score > civil.score && mil.score - civil.score <= 60, `${civil.score} -> ${mil.score}`);
});
