import { test } from "node:test";
import assert from "node:assert/strict";
import { rng, makeWorld, midMain, plane, timeWhere } from "./helpers.mjs";
import { decide } from "../shared/ranker.mjs";
import { statusText } from "../shared/board.mjs";

const r = rng();
const { home, view } = makeWorld(r);
const flat = { ...view, horizon: null };
const noon = timeWhere(home, (el) => el > 15);
const high = (nm, brg = midMain(view)) => plane(home, brg, nm, { alt_baro: Math.round(home.elevM / 0.3048) + 32000 });

/** Feed one position per 10 s; returns the last decision. */
function fly(positions, d = null, from = 0) {
  positions.forEach((ac, i) => (d = decide({ ts: noon + (from + i * 10) * 1000, ac: [ac] }, flat, d)));
  return d;
}
const times = (n, ac) => Array(n).fill(ac);

test("a high plane already showing stays in view down to about 10 degrees", () => {
  let d = fly(times(3, high(10)));
  assert.ok(d.chosen?.win, "on the board");
  d = fly(times(20, high(23)), d, 30); // about 12 degrees up, long past any grace
  assert.ok(d.chosen && !d.held);
  assert.equal(statusText(d.chosen, d.held, d.ts, flat), "IN VIEW");
  assert.equal(fly(times(20, high(34)), d, 230).chosen, null, "too low");
  assert.equal(fly(times(20, high(20, midMain(view) + 180)), d, 230).chosen, null, "out of the window");
});

test("how a high plane first earns a window card is unchanged", () => {
  assert.equal(fly(times(5, high(23))).chosen, null);
});
