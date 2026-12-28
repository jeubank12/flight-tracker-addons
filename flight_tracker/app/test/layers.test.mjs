import { test } from "node:test";
import assert from "node:assert/strict";
import { rng, makeWorld, midMain, plane, timeWhere } from "./helpers.mjs";
import { layerOf, decideLayered, minElFor } from "../shared/layers.mjs";
import { decide, DEFAULT_TUNING } from "../shared/ranker.mjs";

const r = rng();
const { home, view } = makeWorld(r);
const open = { ...view, horizon: null, outside: true, contrailSunDeg: 0 };
const noon = timeWhere(home, (el) => el > 15);
const away = midMain(view) + 180; // outside both windows
const up = (ft) => Math.round(home.elevM / 0.3048 + ft);

test("a small plane overhead is layer 2 or 3; a distant low one is not shown", () => {
  assert.ok(minElFor(2) < minElFor(30));
  assert.equal(layerOf(plane(home, away, 2, { alt_baro: up(30000) }), open, noon).layer, 2);
  assert.equal(layerOf(plane(home, away, 46, { alt_baro: up(30000) }), open, noon), null);
});

test("closest wins, and a card isn't dropped for a slightly closer one", () => {
  const at = (hex, nm) => plane(home, away, nm, { hex, alt_baro: up(8000) });
  let d = null;
  const step = (ac, s) => (d = decide({ ts: noon + s * 1000, ac }, open, d, DEFAULT_TUNING, decideLayered));
  step([at("aaaaaa", 4)], 0);
  step([at("aaaaaa", 4)], 10);
  assert.equal(d.chosen.hex, "aaaaaa");
  for (let s = 20; s <= 70; s += 10) step([at("aaaaaa", 4), at("bbbbbb", 3.8)], s);
  assert.equal(d.chosen.hex, "aaaaaa");
  for (let s = 80; s <= 100; s += 10) step([at("aaaaaa", 6), at("bbbbbb", 2)], s);
  assert.equal(d.chosen.hex, "bbbbbb");
});

test("a window plane still beats the layered OVH pick", () => {
  const ac = [plane(home, away, 2, { hex: "aaaaaa", alt_baro: up(8000) }), plane(home, midMain(view), 6, { hex: "bbbbbb", alt_baro: up(6000) })];
  let d = null;
  for (let s = 0; s <= 30; s += 10) d = decide({ ts: noon + s * 1000, ac }, open, d, DEFAULT_TUNING, decideLayered);
  assert.equal(d.chosen.hex, "bbbbbb");
});
