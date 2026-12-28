// The value slot: how a Home Assistant state reads, and where it is drawn.
import { test } from "node:test";
import assert from "node:assert/strict";
import { render, W, H, SLOT_Y, SLOT_COLOR, FOOTER_Y } from "../shared/board.mjs";
import { KIND } from "../shared/ranker.mjs";
import { lookAngles } from "../shared/geo.mjs";
import { slotText, createEntitySlot } from "../entity.mjs";
import { createBoardLive } from "../boardlive.mjs";
import { decodeFrame } from "../shared/boardfeed.mjs";
import { rng, makeWorld, at, midMain, genRecords, SEED } from "./helpers.mjs";

const { home, view } = makeWorld(rng(SEED + 11));
const ts = Date.parse("2026-11-28T18:00:00Z");

/** Rows of the screen holding pixels of the slot's color, optionally right of x. */
function rows(buf, color = SLOT_COLOR, fromX = 0) {
  const out = [];
  for (let y = 0; y < H; y++) {
    for (let x = fromX; x < W; x++) if (color.every((v, k) => buf[(y * W + x) * 3 + k] === v)) { out.push(y); break; }
  }
  return out;
}
const lit = (buf) => Array.from({ length: H }, (_, y) => y).filter((y) => buf.slice(y * W * 3, (y + 1) * W * 3).some((v) => v > 0));

function card(fields = {}, slot = null) {
  const [lat, lon] = at(home, midMain(view), 6), alt = Math.round(home.elevM * 3.28 + 4000);
  const ac = { hex: "abc123", flight: "TST42", t: "B738", alt_baro: alt, gs: 250, track: 90, lat, lon };
  const chosen = { hex: ac.hex, ac, kind: KIND.IN_VIEW, alt, dCos: 10, look: lookAngles(view, lat, lon, alt), win: "main", ...fields };
  return render({ ts, chosen, slot }, view, "UTC");
}

test("states read as short slot text", () => {
  const s = (state, unit) => slotText({ state, attributes: { unit_of_measurement: unit } });
  assert.equal(s("71.6", "°F"), "72°");
  assert.equal(s("-3.4", "°C"), "-3°");
  assert.equal(s("45", "%"), "45%");
  assert.equal(s("4.25", "kW"), "4.3kW");
  assert.equal(s("123456", "ppm"), "123456");
  assert.equal(s("partly cloudy"), "PARTLY C");
  for (const none of ["unavailable", "unknown", "", undefined]) assert.equal(s(none, "°F"), null);
});

test("a flight card shows the value above the clock, right-aligned", () => {
  const found = rows(card({}, "72°"));
  assert.ok(found.length && found.every((y) => y >= SLOT_Y && y < FOOTER_Y - 1), `rows ${found}`);
  assert.deepEqual(rows(card()), [], "nothing without a value");
});

test("a card with two tags leaves the value out", () => {
  const two = { kind: KIND.AERO_CLUB }; // CLUB plus the side tag
  assert.deepEqual(Buffer.from(card(two, "72°")), Buffer.from(card(two)));
});

test("the quiet screen spaces value, clock and note evenly, inside the border", () => {
  for (const d of [{ wx: { label: "CLOUDS 3000FT" } }, { starting: true }]) {
    const found = lit(render({ ts, chosen: null, slot: "72°", ...d }, view, "UTC"));
    const gaps = found.slice(1).map((y, i) => y - found[i] - 1).filter((g) => g > 0);
    assert.deepEqual(gaps, [7, 7]);
    assert.ok(found[0] >= 7 && found.at(-1) <= H - 8, `rows ${found[0]}..${found.at(-1)}`);
  }
  assert.equal(rows(render({ ts, chosen: null, slot: "72°" }, view, "UTC"))[0], 10);
});

test("the live board draws the current value into its frame", () => {
  let value = "72°";
  const seen = [];
  const board = createBoardLive({ getView: () => view, tz: "UTC", recent: () => seen, getSlot: () => value });
  const [first, ...rest] = genRecords(rng(SEED + 12), home, { minutes: 3, flights: 0 });
  seen.push(first);
  board.push(first);
  assert.ok(rows(decodeFrame(board.frame()).rgb).length, "value in the frame");
  value = null;
  for (const rec of rest) board.push(rec);
  assert.deepEqual(rows(decodeFrame(board.frame()).rgb), [], "gone once the entity is");
});

test("the reader keeps the last value through short failures, then drops it", async () => {
  let clock = 1_000_000, reply = { ok: true, status: 200, json: async () => ({ state: "20.4", attributes: { unit_of_measurement: "°C" } }) };
  const logged = [];
  const slot = createEntitySlot({ entityId: "sensor.example", token: "t", log: (m) => logged.push(m), now: () => clock,
    fetchFn: async () => { if (!reply) throw new Error("offline"); return reply; } });
  await slot.read();
  assert.equal(slot.get(), "20°");
  reply = null;
  clock += 60_000; await slot.read(); await slot.read();
  assert.equal(slot.get(), "20°");
  assert.equal(logged.length, 1, "a repeated failure is logged once");
  clock += 5 * 60_000;
  assert.equal(slot.get(), null);
  reply = { ok: false, status: 404 };
  await slot.read();
  assert.equal(slot.get(), null);
});
