import { test } from "node:test";
import assert from "node:assert/strict";
import { rng, SEED, makeWorld, plane, between } from "./helpers.mjs";
import { scoreAircraft, KIND } from "../shared/ranker.mjs";
import { sunPosition, sunSeparationDeg } from "../shared/sun.mjs";

// A world where the main window is centered on a low morning/evening sun.
function sunWorld(r) {
  const { home, view } = makeWorld(r);
  const base = Date.parse("2026-12-09T00:00:00Z") + Math.floor(r() * 24) * 3600_000;
  let ts = null;
  for (let m = 0; m < 48 * 60 && ts === null; m += 5) {
    const t = base + m * 60_000;
    const s = sunPosition(home.lat, home.lon, t);
    if (s.el > 6 && s.el < 14) ts = t;
  }
  const sun = sunPosition(home.lat, home.lon, ts);
  view.horizon = view.horizon.map(() => -0.5);
  view.main = [(sun.az + 290) % 360, (sun.az + 70) % 360];
  view.rare = null;
  view.sunDeg = 25;
  view.contrailSunDeg = 50;
  view.contrailNm = 35;
  return { home, view, ts, sun };
}

const off = (view) => ({ ...view, sunDeg: 0, contrailSunDeg: 0 });
const winOf = (ac, view, ts) => scoreAircraft(ac, view, ts)?.win ?? null;

for (let i = 0; i < 12; i++) {
  const seed = SEED + i;
  test(`sun rules, world ${seed}`, () => {
    const r = rng(seed);
    const { home, view, ts, sun } = sunWorld(r);

    // A low airliner just below the sun: lost in the glare, visible without the rule.
    // (Squawking 7700, so it is scored even when hidden and the reasons can be read.)
    const low = plane(home, sun.az + between(r, -5, 5), between(r, 4, 6), { alt_baro: (home.elevM / 0.3048) + 4000, squawk: "7700" });
    const lowOn = scoreAircraft(low, view, ts);
    assert.ok(sunSeparationDeg(home, ts, lowOn.look.az, lowOn.look.el) < 25, "test plane is near the sun");
    assert.equal(winOf(low, off(view), ts), "main", "control: visible with the rule off");
    assert.equal(lowOn.win, null, "hidden by glare");
    assert.ok(lowOn.reasons.some((x) => x.includes("glare")), "reason says glare");

    // A high jet 30 nm out toward the sun: a lit contrail, beyond the usual range.
    const high = plane(home, sun.az + between(r, -5, 5), between(r, 27, 33), { alt_baro: 34000 });
    const highOn = scoreAircraft(high, view, ts);
    assert.equal(winOf(high, off(view), ts), null, "control: too far and low without the rule");
    assert.equal(highOn.win, "main", "lit contrail counts");
    assert.equal(highOn.kind, KIND.CONTRAIL);
    assert.equal(highOn.status, "CONTRAIL");
    assert.ok(highOn.score >= 140, `worth the board (${highOn.score})`);

    // Contrails light up farther from the sun than the glare reaches.
    const wide = plane(home, sun.az + 38, between(r, 27, 33), { alt_baro: 34000 });
    assert.equal(scoreAircraft(wide, view, ts)?.status, "CONTRAIL", "38° from the sun still lit");

    // The same jet well away from the sun (still in the window): the usual rules.
    const away = plane(home, sun.az + 58, between(r, 27, 33), { alt_baro: 34000 });
    assert.equal(winOf(away, view, ts), null, "no contrail pass away from the sun");

    // Beyond the contrail range, even toward the sun.
    const far = plane(home, sun.az, 40, { alt_baro: 38000 });
    assert.equal(winOf(far, view, ts), null, "beyond view_contrail_nm");
  });
}

test("no sun effect once the sun is down", () => {
  const home = { lat: 38.9, lon: -104.8 };
  const night = Date.parse("2026-12-09T06:00:00Z");
  assert.ok(sunPosition(home.lat, home.lon, night).el < 0);
  assert.equal(sunSeparationDeg(home, night, 120, 5), null);
});

test("sun position matches a known morning", () => {
  // 2026-12-09 08:12 MST at 38.9N 104.8W: low in the southeast.
  const s = sunPosition(38.9, -104.8, Date.parse("2026-12-09T15:12:00Z"));
  assert.ok(Math.abs(s.az - 130) < 1.5, `azimuth ${s.az}`);
  assert.ok(Math.abs(s.el - 9.7) < 1, `elevation ${s.el}`);
});
