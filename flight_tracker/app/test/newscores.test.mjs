import { test } from "node:test";
import assert from "node:assert/strict";
import { rng, makeWorld, midMain, plane, timeWhere } from "./helpers.mjs";
import { scoreAircraft } from "../shared/ranker.mjs";
import { sunPosition } from "../shared/sun.mjs";

test("with the proposed scores a sunlit contrail beats a low plane at its size limit, not a close one", () => {
  const r = rng();
  const { home, view } = makeWorld(r);
  const ts = timeWhere(home, (el) => el > 10 && el < 25);
  const az = sunPosition(home.lat, home.lon, ts).az;
  const v = { ...view, horizon: null, main: [(az + 340) % 360, (az + 20) % 360], contrailSunDeg: 60, contrailNm: 55 };
  const up = (ft) => Math.round(home.elevM / 0.3048 + ft);
  const trail = plane(home, midMain(v), 30, { alt_baro: up(30000) });
  const far = plane(home, midMain(v), 20, { alt_baro: up(5000) }), near = plane(home, midMain(v), 4, { alt_baro: up(3000) });
  const score = (ac, w) => scoreAircraft(ac, w, ts).score;
  assert.ok(score(far, v) > score(trail, v), "live: any low plane wins");
  const p = { ...v, newScores: true };
  assert.ok(score(trail, p) > score(far, p));
  assert.ok(score(near, p) > score(trail, p));
});
