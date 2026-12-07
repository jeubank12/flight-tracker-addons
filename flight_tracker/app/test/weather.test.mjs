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

test("the idle label names whatever is being filtered", () => {
  const now = Date.parse("2026-12-07T15:00:00Z");
  const st = (visSm, ceilingFt, cover = "BKN") => [{ id: "KTST", obsMs: now - 600_000, elevFt: 6000, visSm, ceilingFt, cover: ceilingFt ? cover : null }];
  assert.equal(wxState(st(null, null), now).label, null, "clear: QUIET SKIES stays");
  assert.equal(wxState(st(6, null), now).label, "VISIBILITY 6 MI", "any visibility under 10 mi");
  assert.equal(wxState(st(null, 15000, "OVC"), now).label, "OVERCAST 15000FT", "any ceiling, however high");
  assert.equal(wxState(st(3, 4500), now).label, "BKN 4500 VIS 3MI", "both");
});

test("the preview summary always says what is filtered", async () => {
  const { wxSummary } = await import("../shared/weather.mjs");
  const now = Date.parse("2026-12-07T15:00:00Z");
  assert.match(wxSummary(null), /nothing is filtered/);
  const clear = wxState([{ id: "KTST", obsMs: now - 600_000, elevFt: 6000, visSm: null, ceilingFt: null, cover: null }], now);
  assert.match(wxSummary(clear), /KTST \(10 min ago\): visibility 10\+ mi, no ceiling\. Filtering: nothing\./);
  const hazy = wxState([{ id: "KTST", obsMs: now - 600_000, elevFt: 6000, visSm: 3, ceilingFt: 4500, cover: "BKN" }], now);
  assert.match(wxSummary(hazy), /Filtering: anything above 10,500 ft \(broken 4,500 ft at KTST\); anything beyond 3 mi\./);
});

test("an hourly report stays in effect until the next fetch (up to ~95 minutes old)", () => {
  const now = Date.parse("2026-12-07T19:03:00Z");
  const st = [{ id: "KTST", obsMs: now - 95 * 60_000, elevFt: 6000, visSm: 3, ceilingFt: 4000, cover: "OVC" }];
  assert.ok(wxState(st, now), "a 95-minute-old report still applies");
  assert.equal(wxState([{ ...st[0], obsMs: now - 3 * 3_600_000 }], now), null, "a 3-hour-old one does not");
});
