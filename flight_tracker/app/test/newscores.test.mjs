import { test } from "node:test";
import assert from "node:assert/strict";
import { rng, makeWorld, midMain, plane, timeWhere } from "./helpers.mjs";
import { decide, scoreAircraft, trailMinEl, trailShow } from "../shared/ranker.mjs";
import { sunPosition } from "../shared/sun.mjs";

test("with the proposed scores a sunlit contrail beats a low plane at its size limit, not a close one", () => {
  const r = rng();
  const { home, view } = makeWorld(r);
  const ts = timeWhere(home, (el) => el > 10 && el < 25);
  const az = sunPosition(home.lat, home.lon, ts).az;
  const v = { ...view, horizon: null, main: [(az + 340) % 360, (az + 20) % 360], contrailSunDeg: 60, contrailNm: 55 };
  const up = (ft) => Math.round(home.elevM / 0.3048 + ft);
  const trail = plane(home, midMain(v), 30, { alt_baro: up(30000), track: (midMain(v) + 90) % 360, gs: 400 });
  const far = plane(home, midMain(v), 20, { alt_baro: up(5000) }), near = plane(home, midMain(v), 4, { alt_baro: up(3000) });
  const score = (ac, w) => scoreAircraft(ac, w, ts).score;
  assert.ok(score(far, v) > score(trail, v), "live: any low plane wins");
  const p = { ...v, newScores: true };
  assert.ok(score(trail, p) > score(far, p));
  assert.ok(score(near, p) > score(trail, p));
});

test("proposed: only overcast hides a plane; a lower broken layer costs points, a high one none", async () => {
  const { wxState } = await import("../shared/weather.mjs");
  const r = rng();
  const { home, view } = makeWorld(r);
  const ts = timeWhere(home, (el) => el > 10);
  const elevFt = Math.round(home.elevM / 0.3048);
  const sky = (raw, cover, ceilingFt) => wxState([{ id: "K1", obsMs: ts, elevFt, visSm: null, ceilingFt, cover, raw }], ts);
  const v = { ...view, horizon: null };
  const ac = plane(home, midMain(v), 4, { alt_baro: elevFt + 6000 });
  const score = (wx, newScores) => scoreAircraft(ac, { ...v, wx, newScores }, ts);
  const broken = sky("METAR K1 SCT020 BKN040", "BKN", 4000), high = sky("METAR K1 BKN250", "BKN", 25000);
  const overcast = sky("METAR K1 BKN030 OVC040", "BKN", 3000), clear = sky("METAR K1 CLR", null, null);
  const hidden = (c) => !c || c.score <= 100;
  assert.ok(hidden(score(broken, false)), "live: a broken layer hides it");
  assert.equal(score(broken, true).score, score(clear, true).score - 150);
  assert.ok(hidden(score(overcast, true)), "overcast still hides it");
  const jet = plane(home, midMain(v), 10, { alt_baro: elevFt + 27000 }); // above the high layer
  const under = (wx) => scoreAircraft(jet, { ...v, wx, newScores: true }, ts)?.score;
  assert.equal(under(high), under(clear));
});

test("proposed: a trail must be higher when it isn't crossing the view", () => {
  const { home, view } = makeWorld(rng());
  const ac = (track) => plane(home, 90, 30, { track });
  const look = { az: 90, el: 7, nm: 30 };
  assert.equal(trailMinEl(view, ac(180), look), 5);
  assert.equal(Math.round(trailMinEl(view, ac(270), look)), 9);
  assert.equal(trailMinEl({ ...view, trailMinSide: 3, trailMinEnd: 3 }, ac(270), look), 3);
});

test("proposed tiers: a trail high overhead beats a low window trail, which otherwise shows", () => {
  const r = rng();
  const { home, view } = makeWorld(r);
  const ts = timeWhere(home, (el) => el > 10 && el < 25);
  const az = sunPosition(home.lat, home.lon, ts).az;
  const v = { ...view, horizon: null, main: [(az + 340) % 360, (az + 20) % 360], rare: [(az + 60) % 360, (az + 80) % 360],
    contrailSunDeg: 60, contrailNm: 55, outside: true, newScores: true };
  const up = (ft) => Math.round(home.elevM / 0.3048 + ft);
  const low = plane(home, midMain(v), 40, { alt_baro: up(31000) }); // about 7 degrees up
  const high = { ...plane(home, (az + 180) % 360, 4, { alt_baro: up(34000) }), hex: "bbbbbb", flight: "HIGH1" };
  const run = (ac) => {
    let d = null;
    for (let i = 0; i < 3; i++) d = decide({ ts: ts + i * 5000, ac }, v, d);
    return d.chosen?.hex;
  };
  assert.equal(run([low]), low.hex);
  assert.equal(run([low, high]), high.hex);
});

test("proposed: a trail about to leave the window, or barely moving, isn't enough", () => {
  const { home, view } = makeWorld(rng());
  const v = { ...view, main: [60, 120], maxEl: 35, contrailNm: 55 };
  const up = Math.round(home.elevM / 0.3048 + 33000);
  const at = (az, track, gs = 420) => trailShow(v, plane(home, az, 25, { track, gs, alt_baro: up }), up, v.main);
  const crossing = at(75, 180), leaving = at(118, 180), headOn = at(90, 270, 150);
  assert.ok(crossing.secs >= 60 && crossing.deg >= 8, JSON.stringify(crossing));
  assert.ok(leaving.secs < 60, JSON.stringify(leaving));
  assert.ok(headOn.deg < crossing.deg);
});
