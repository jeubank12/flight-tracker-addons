// The outside card: the best aircraft visible in any direction, only when
// nothing qualifies for the window.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, scoreOutside, KIND } from "../shared/ranker.mjs";
import { render, COLORS, W } from "../shared/board.mjs";
import { rng, makeWorld, midMain, plane, timeWhere, genRecords, SEED } from "./helpers.mjs";
import { buildSnapshots } from "../shared/snapshots.mjs";

const { home, view: base } = makeWorld(rng(SEED + 77));
const view = { ...base, outside: true, outsideMinEl: 5 };
const mid = midMain(view), behind = (mid + 180) % 360;
const ground = home.elevM * 3.28;
const day = timeWhere(home, (el) => el > 20);
const still = { gs: 100, track: behind };
const at = (brg, nm, o = {}) => plane(home, brg, nm, { hex: `h${Math.round(brg)}${nm}`, t: "B738", alt_baro: Math.round(ground + 5000), ...still, ...o });
const run = (frames, v = view) => { let d = null; return frames.map((ac, i) => (d = decide({ ts: day + i * 10_000, ac }, v, d))); };

test("with nothing in the window, a plane on the far side takes the board after two polls", () => {
  const ds = run([[at(behind, 4)], [at(behind, 4)]]);
  assert.equal(ds[0].chosen, null);
  assert.equal(ds[1].chosen?.kind, KIND.OUTSIDE);
  assert.equal(run([[at(behind, 4)], [at(behind, 4)]], base)[1].chosen, null, "off without the setting");
});

test("anything for the window replaces an outside card at once, whatever the scores", () => {
  const out = at(behind, 2, { dbFlags: 1, r: "00-0000" }), win = at(mid, 9);
  const ds = run([[out], [out], [out, win], [out, win]]);
  assert.equal(ds[1].chosen?.kind, KIND.OUTSIDE);
  assert.equal(ds[3].chosen?.hex, win.hex);
  assert.notEqual(ds[3].chosen?.kind, KIND.OUTSIDE);
});

test("low, distant or overcast aircraft don't count as visible outside", () => {
  assert.equal(scoreOutside(at(behind, 12, { alt_baro: Math.round(ground + 1000) }), view, day), null, "too low");
  assert.equal(scoreOutside(at(behind, 24), view, day), null, "too far");
  assert.equal(scoreOutside(at(behind, 4), { ...view, wx: { ceilingMsl: ground + 3000, visNm: 99 } }, day), null, "above the clouds");
  assert.ok(scoreOutside(at(behind, 1, { alt_baro: Math.round(ground + 9000) }), view, day), "overhead counts, unlike the window");
});

test("with outside cards on, every window decision is unchanged", () => {
  const snaps = buildSnapshots(genRecords(rng(SEED + 5), home));
  const pass = (v) => { let d = null; return snaps.map((s) => (d = decide(s, v, d))); };
  const a = pass(base), b = pass(view);
  // The one exception: a countdown may wait for an outside card's minimum
  // time. That can shift later timing until the window next has nothing.
  let shifted = false, compared = 0;
  a.forEach((d, i) => {
    const outside = b[i].chosen?.kind === KIND.OUTSIDE;
    if (d.chosen && outside) {
      assert.ok(shifted || (d.chosen.countdownTo && b[i].ts - b[i].since < 45_000));
      shifted = true;
    } else if (!d.chosen && (!b[i].chosen || outside)) shifted = false;
    else if (!shifted) {
      assert.deepEqual([b[i].chosen?.hex, b[i].chosen?.kind, b[i].why, b[i].held], [d.chosen?.hex, d.chosen?.kind, d.why, d.held]);
      compared++;
    }
  });
});

test("radar: the plane sits at the top when it is in the direction the board faces", () => {
  const find = (upDeg) => {
    const v = { ...view, upDeg };
    const d = run([[at(behind, 4)], [at(behind, 4)]], v)[1];
    const px = render(d, v, "UTC"), c = COLORS.blue;
    const ys = [];
    for (let i = 0; i < px.length; i += 3) if (i / 3 % W < 30 && px[i] === c[0] && px[i + 1] === c[1] && px[i + 2] === c[2]) ys.push(Math.floor(i / 3 / W));
    return ys.reduce((s, y) => s + y, 0) / ys.length;
  };
  assert.ok(find(behind) < 37, "ahead is up");
  assert.ok(find(mid) > 41, "behind is down");
});

test("a plane visible now takes the OVH card even if it will soon be out of sight", () => {
  const leaving = at(behind, 8, { gs: 480, track: behind, alt_baro: Math.round(ground + 5000) });
  assert.ok(scoreOutside(leaving, view, day), "control: visible now");
  assert.equal(run([[leaving], [leaving]]).at(-1).chosen?.hex, leaving.hex);
});

test("a countdown to the window waits for a new outside card; a visible aircraft doesn't", () => {
  const out = at(behind, 3), soon = at((view.main[0] - 12 + 360) % 360, 6, { hex: "soon", track: mid, gs: 200 });
  const start = decide({ ts: day, ac: [soon] }, view, null).candidates.find((c) => c.hex === "soon");
  if (!start?.countdownTo) return; // this random window doesn't give a countdown here
  const ds = run([[out], [out], ...Array(8).fill([out, soon])]);
  const shown = ds.map((d) => d.chosen?.hex ?? null);
  assert.equal(shown[3], out.hex, "not yet");
  assert.equal(shown.at(-1), "soon", "once the outside card has had its time");
});

test("a sunlit contrail in the second window is worth the board", async () => {
  const { sunPosition } = await import("../shared/sun.mjs");
  const ts = timeWhere(home, (el) => el > 12 && el < 40);
  const sun = sunPosition(home.lat, home.lon, ts);
  const v = { ...view, main: [(sun.az + 100) % 360, (sun.az + 120) % 360], rare: [(sun.az + 345) % 360, (sun.az + 15) % 360], contrailFloorFt: 26000, contrailSunDeg: 50, contrailNm: 35, sunDeg: 25 };
  const trail = plane(home, sun.az, 20, { hex: "trail", t: "C680", alt_baro: 34000, gs: 450, track: (sun.az + 90) % 360 });
  const over = plane(home, (sun.az + 180) % 360, 3, { hex: "over", t: "A321", alt_baro: 34000, gs: 60, track: sun.az });
  let d = null;
  for (let i = 0; i < 3; i++) d = decide({ ts: ts + i * 10_000, ac: [trail, over] }, v, d);
  assert.equal(d.chosen?.hex, "trail");
  assert.equal(d.chosen.kind, KIND.SECOND);
});

test("a trail on the board stays past the edge of the sunlit zone; a new one there doesn't start", async () => {
  const { sunPosition } = await import("../shared/sun.mjs");
  const ts = timeWhere(home, (el) => el > 12 && el < 25);
  const az0 = sunPosition(home.lat, home.lon, ts).az;
  const v = { ...base, main: [(az0 + 30) % 360, (az0 + 75) % 360], rare: null, horizon: undefined, wx: null, contrailFloorFt: 26000, contrailSunDeg: 50, contrailNm: 55, sunDeg: 25 };
  const trail = (deg) => plane(home, (az0 + deg) % 360, 20, { hex: "trail", t: "A319", alt_baro: 38000, gs: 0, track: 0 });
  let d = null, i = 0;
  const step = (deg) => (d = decide({ ts: ts + i++ * 10_000, ac: [trail(deg)] }, v, d));
  step(40); step(40);
  assert.equal(d.chosen?.trail, true, "control: lit and on the board");
  step(62);
  assert.equal(d.chosen?.hex, "trail"); assert.equal(d.held, false, "still in the window");
  step(85);
  assert.equal(d.held, true, "left the window");
  for (let k = 0; k < 7; k++) step(85);
  assert.equal(d.chosen?.hex, "trail", "the trail is still there after a minute");
  assert.equal(d.chosen.trail, true);
  for (let k = 0; k < 4; k++) step(85);
  assert.equal(d.chosen, null, "but not forever");
  d = null; step(62); step(62);
  assert.equal(d.chosen, null, "not lit enough to start");
});
