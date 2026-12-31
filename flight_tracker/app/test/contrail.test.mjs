import { test } from "node:test";
import assert from "node:assert/strict";
import { contrailFloorFt, floorAt, levelsFromOpenMeteo, UPPER_FRESH_MS } from "../shared/contrail.mjs";
import { SnapshotStream, buildSnapshots } from "../shared/snapshots.mjs";
import { decide } from "../shared/ranker.mjs";
import { sunEffect } from "../shared/geo.mjs";
import { sunPosition } from "../shared/sun.mjs";

// This morning's sounding, roughly: -51 C at 30,000 ft, -40 C at 26,000 ft.
const LEVELS = [
  { hPa: 400, tC: -33, zM: 7200 }, { hPa: 350, tC: -41, zM: 8150 },
  { hPa: 300, tC: -51, zM: 9200 }, { hPa: 250, tC: -56, zM: 10400 },
];

test("contrail floor: where the air first gets cold enough, interpolated", () => {
  const f = contrailFloorFt(LEVELS, -45);
  // -41 C at 8150 m, -51 C at 9200 m: -45 C at 8570 m = 28,120 ft.
  assert.ok(Math.abs(f - 28120) < 20, `floor ${f}`);
  assert.equal(contrailFloorFt(LEVELS.map((l) => ({ ...l, tC: l.tC + 20 })), -45), Infinity, "too warm everywhere");
  assert.equal(contrailFloorFt([{ hPa: 450, tC: -50, zM: 6300 }], -45), Math.round(6300 * 3.28084), "cold all the way down");
  assert.equal(contrailFloorFt([], -45), null);
});

test("a stale or missing forecast gives no floor (the default applies)", () => {
  const t = Date.parse("2026-12-09T16:00:00Z");
  assert.equal(floorAt(null, t), null);
  assert.equal(floorAt({ ts: t - UPPER_FRESH_MS - 1, levels: LEVELS }, t), null);
  assert.ok(floorAt({ ts: t - 3600_000, levels: LEVELS }, t) > 28000);
});

test("Open-Meteo hourly data: the hour at or before now", () => {
  const json = { hourly: { time: ["2026-12-09T15:00", "2026-12-09T16:00", "2026-12-09T17:00"],
    temperature_300hPa: [-50, -51, -52], geopotential_height_300hPa: [9190, 9200, 9210] } };
  const l = levelsFromOpenMeteo(json, Date.parse("2026-12-09T16:40:00Z"));
  assert.deepEqual(l, [{ hPa: 300, tC: -51, zM: 9200 }]);
});

test("a trail near the sun counts only above the floor", () => {
  const home = { lat: 38.9, lon: -104.8 };
  const ts = Date.parse("2026-12-09T17:19:00Z");
  const s = sunPosition(home.lat, home.lon, ts);
  const view = { home, sunDeg: 25, contrailSunDeg: 50, contrailFloorFt: 28100 };
  const look = { az: s.az - 40, el: 6, nm: 30 }; // 40 deg from the sun
  assert.equal(sunEffect(view, look, 34000, ts), "lit", "FL340: trail");
  assert.equal(sunEffect(view, look, 26000, ts), null, "FL260: no trail, and outside the glare");
  assert.equal(sunEffect({ ...view, contrailFloorFt: 24000 }, look, 26000, ts), "lit", "colder day: FL260 trails");
  const close = { az: s.az - 5, el: s.el - 5, nm: 30 };
  assert.equal(sunEffect(view, close, 26000, ts), "glare", "no trail near the sun: lost in the glare");
});

test("upper-air records travel through the stream; decisions use the forecast floor", () => {
  const t0 = Date.parse("2026-12-09T17:00:00Z");
  const recs = [
    { ts: t0, kind: "point", ac: [] },
    { ts: t0 + 5_000, kind: "upper", levels: LEVELS },
    { ts: t0 + 10_000, kind: "point", ac: [] },
  ];
  const batch = buildSnapshots(recs), s = new SnapshotStream(), live = recs.flatMap((r) => s.push([r]));
  assert.equal(batch[0].upper, undefined);
  assert.equal(batch[1].upper.levels.length, 4);
  assert.deepEqual(live.map((x) => !!x.upper), batch.map((x) => !!x.upper));
  const view = { home: { lat: 38.9, lon: -104.8 }, main: [95, 119], minEl: 1, maxEl: 35, maxNm: 25, contrailFloorFt: 30000 };
  assert.equal(decide(batch[0], view).contrailFloorSource, "default");
  assert.equal(decide(batch[0], view).contrailFloorFt, 30000);
  const d = decide(batch[1], view);
  assert.equal(d.contrailFloorSource, "forecast");
  assert.ok(Math.abs(d.contrailFloorFt - 28120) < 20);
});

test("humidity is kept with each level when the forecast has it", async () => {
  const { levelsFromOpenMeteo } = await import("../shared/contrail.mjs");
  const hourly = { time: ["2026-11-28T00:00"], temperature_250hPa: [-55], geopotential_height_250hPa: [10500], relative_humidity_250hPa: [70],
    temperature_300hPa: [-45], geopotential_height_300hPa: [9300] };
  const levels = levelsFromOpenMeteo({ hourly }, Date.parse("2026-11-28T00:30:00Z"));
  assert.deepEqual(levels.map((l) => l.rh), [undefined, 70]);
});
