import { test } from "node:test";
import assert from "node:assert/strict";
import { parseVisSm, parseMetars, wxState } from "../shared/weather.mjs";

test("10SM (served as '10+') and above mean no visibility limit", () => {
  for (const v of ["10+", "6+", 10, 15, "10"]) assert.equal(parseVisSm(v), null, `visib ${JSON.stringify(v)}`);
});

test("real reduced visibility is kept, including fractions", () => {
  assert.equal(parseVisSm(5), 5);
  assert.equal(parseVisSm("3"), 3);
  assert.equal(parseVisSm("1/2"), 0.5);
  assert.equal(parseVisSm("1 1/2"), 1.5);
});

test("a clear 10+ day limits nothing", () => {
  const now = Date.parse("2026-12-07T15:00:00Z");
  const st = parseMetars([{ icaoId: "KTST", obsTime: now / 1000 - 600, elev: 1800, visib: "10+", clouds: [{ cover: "FEW", base: 9000 }] }]);
  const w = wxState(st, now);
  assert.equal(w.visNm, Infinity, "no distance cap");
  assert.equal(w.ceilingMsl, Infinity, "no ceiling");
  assert.equal(w.label, null);
});

test("haze still caps distance", () => {
  const now = Date.parse("2026-12-07T15:00:00Z");
  const st = parseMetars([{ icaoId: "KTST", obsTime: now / 1000 - 600, elev: 1800, visib: 4, clouds: [] }]);
  const w = wxState(st, now);
  assert.ok(Math.abs(w.visNm - 4 * 0.868976) < 1e-9);
  assert.equal(w.label, "VISIBILITY 4 MI");
});

test("older recordings that stored '10+' as 10 are treated as unlimited", () => {
  const now = Date.parse("2026-12-07T15:00:00Z");
  const w = wxState([{ id: "KTST", obsMs: now - 600_000, elevFt: 6000, visSm: 10, ceilingFt: null, cover: null }], now);
  assert.equal(w.visNm, Infinity);
});
