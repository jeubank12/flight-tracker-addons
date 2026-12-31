import { test } from "node:test";
import assert from "node:assert/strict";
import { createDimSchedule, parseTime } from "../dimming.mjs";
import { createBoardLive } from "../boardlive.mjs";
import { decodeFrame } from "../shared/boardfeed.mjs";

const tz = "UTC";
const at = (hhmm) => Date.parse(`2026-06-01T${hhmm}:00Z`);
const schedule = (start, end, clock, fetchFn) =>
  createDimSchedule({ start, end, tz, token: "t", fetchFn, now: () => at(clock.t), everyMs: 1e9 }).start();

test("times are read as clock times, date-times and timestamps", () => {
  assert.equal(parseTime("7:05", tz), 425);
  assert.equal(parseTime("2026-06-01 19:30:00", tz), 1170);
  assert.equal(parseTime("2026-06-01T19:30:00+00:00", "America/Denver"), 13 * 60 + 30);
  for (const bad of ["", "25:00", "unavailable", undefined]) assert.equal(parseTime(bad, tz), null);
});

test("a window that wraps past midnight dims overnight only", () => {
  const clock = { t: "00:00" };
  const s = schedule("19:30", "06:30", clock);
  for (const [t, dim] of [["19:29", false], ["19:30", true], ["00:00", true], ["06:29", true], ["06:30", false], ["12:00", false]]) {
    clock.t = t;
    assert.equal(s.isDim(), dim, t);
  }
});

test("empty, half-set or unreadable settings never dim", () => {
  const clock = { t: "23:00" };
  for (const [a, b] of [["", ""], ["19:30", ""], ["", "06:30"], ["dusk", "06:30"]]) assert.equal(schedule(a, b, clock).isDim(), false, `${a}-${b}`);
});

test("sun.sun gives sunset to sunrise, kept through a failed read", async () => {
  const clock = { t: "23:00" };
  let ok = true;
  const s = schedule("sun.sun", "sun.sun", clock, async () => ({
    ok, status: ok ? 200 : 500,
    json: async () => ({ state: "below_horizon", attributes: { next_setting: "2026-06-02T20:00:00+00:00", next_rising: "2026-06-02T05:00:00+00:00" } }),
  }));
  await s.read();
  assert.equal(s.isDim(), true);
  clock.t = "12:00";
  assert.equal(s.isDim(), false);
  ok = false;
  await s.read();
  clock.t = "04:00";
  assert.equal(s.isDim(), true);
});

test("minutes added or taken off shift each end", async () => {
  const clock = { t: "04:49" };
  const s = schedule("sun.sun", "sun.sun-10", clock, async () => ({
    ok: true, json: async () => ({ attributes: { next_setting: "2026-06-02T20:00:00+00:00", next_rising: "2026-06-02T05:00:00+00:00" } }),
  }));
  await s.read();
  assert.equal(s.isDim(), true);
  clock.t = "04:50";
  assert.equal(s.isDim(), false);
  const wrapped = schedule("23:50+20", "06:00", clock);
  clock.t = "00:09";
  assert.equal(wrapped.isDim(), false);
  clock.t = "00:10";
  assert.equal(wrapped.isDim(), true);
});

test("the live feed carries the night flag", () => {
  for (const dim of [false, true]) {
    const board = createBoardLive({ getView: () => null, tz, isDim: () => dim });
    assert.equal(decodeFrame(board.frame()).dim, dim);
  }
});
