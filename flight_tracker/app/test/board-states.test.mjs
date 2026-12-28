// Every card type in every state draws the right picture. Cards are rendered
// through the same render() the board uses, with a fuzzed observer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { render, COLORS, KIND_COLOR, W, H, MARGIN, countdownText, textWidth, statusText } from "../shared/board.mjs";
import { KIND } from "../shared/ranker.mjs";
import { lookAngles } from "../shared/geo.mjs";
import { rng, makeWorld, at, SEED } from "./helpers.mjs";

// Layout of the picture area (see drawWindowView in board.mjs).
const FRAME = { x0: MARGIN + 1, y0: 28, S: 21 };
const px = (buf, x, y) => [buf[(y * W + x) * 3], buf[(y * W + x) * 3 + 1], buf[(y * W + x) * 3 + 2]];
const same = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
function countInFrame(buf, color, F = FRAME) {
  let n = 0;
  for (let y = F.y0; y < F.y0 + F.S; y++) for (let x = F.x0; x < F.x0 + F.S; x++) if (same(px(buf, x, y), color)) n++;
  return n;
}
function countInColumns(buf, color, xa, xb) {
  let n = 0;
  for (let y = FRAME.y0; y < FRAME.y0 + FRAME.S; y++) for (let x = xa; x <= xb; x++) if (same(px(buf, x, y), color)) n++;
  return n;
}
const hasWindowFrame = (buf, F = FRAME) => [F.y0 + 1, F.y0 + 10, F.y0 + 19].every((y) => same(px(buf, F.x0 - 1, y), COLORS.faint));
const textRowLit = (buf, y) => { for (let x = 26; x < W; x++) if (px(buf, x, y).some((v) => v > 0)) return true; return false; };

const r = rng(SEED + 3);
const { home, view } = makeWorld(r);
const ts = Date.parse("2026-11-28T18:00:00Z");
const mid = (view.main[0] + 22.5) % 360;

function card(kind, state, clockTs = null) {
  const nm = 6, alt = Math.round(home.elevM * 3.28 + 4000);
  const inside = at(home, mid, nm), outside = at(home, (view.main[0] - 25 + 360) % 360, nm);
  const [lat, lon] = state === "leaving" || state === "entering" ? outside : inside;
  const ac = { hex: "abc123", flight: "TST42", t: "B738", r: "N1TST", alt_baro: alt, gs: 250, track: 90, baro_rate: 0, lat, lon, dbFlags: 1, squawk: "7700" };
  const look = lookAngles(view, lat, lon, alt);
  const c = { hex: ac.hex, ac, kind, score: 700, alt, dCos: 10, look, reasons: [], status: "TEST",
    win: state === "visible" ? "main" : null,
    entersLook: state === "entering" ? lookAngles(view, inside[0], inside[1], alt) : null };
  // Trail: a short path ending where the aircraft is now.
  const trail = [0.6, 0.4, 0.2, 0].map((k) => {
    const [la, lo] = at(home, (look.az - 8 * k + 360) % 360, nm);
    return { lat: state === "leaving" && k === 0 ? lat : la, lon: state === "leaving" && k === 0 ? lon : lo, alt };
  });
  const decision = { ts, chosen: c, held: state === "held" || state === "leaving" };
  return render(decision, view, "UTC", trail, clockTs);
}

const KINDS = Object.values(KIND).filter((k) => k !== KIND.IDLE);
const STATES = ["visible", "entering", "held", "leaving"];

for (const kind of KINDS) {
  for (const state of STATES) {
    test(`${kind} card, ${state}`, () => {
      const buf = card(kind, state);
      assert.ok(KIND_COLOR[kind], `${kind} has a color`);
      const color = COLORS.red; // the test aircraft is military, squawking 7700
      assert.ok(textRowLit(buf, FRAME.y0), "direction/distance line drawn");
      assert.ok(hasWindowFrame(buf), "window picture drawn, on the left");
      // A second-window card whose aircraft isn't in the main window shows the
      // second window; the test aircraft is placed for the main one.
      if (kind === KIND.SECOND && state !== "visible") return;
      const full = countInFrame(buf, color);
      if (state === "visible") assert.ok(full >= 9, `bright marker in the window (${full} px)`);
      if (state === "entering") {
        assert.ok(full >= 3 && full <= 8, `arrow (${full} px)`);
        assert.equal(countInColumns(buf, color, FRAME.x0 + 3, FRAME.x0 + FRAME.S - 4), 0, "arrow on the edge, not inside the window");
      }
      if (state === "held" || state === "leaving") assert.equal(full, 0, "no full-brightness marker once the aircraft has left");
    });
  }
}

test("a second-window card keeps its picture on the left and names the side in its tag", () => {
  const right = { ...view, rare: [(view.main[1] + 10) % 360, (view.main[1] + 50) % 360] };
  const left = { ...view, rare: [(view.main[0] + 310) % 360, (view.main[0] + 350) % 360] };
  const draw = (v) => {
    const brg = ((v.rare[0] + 20) % 360);
    const [lat, lon] = at(home, brg, 6);
    const alt = Math.round(home.elevM * 3.28 + 4000);
    const ac = { hex: "abc123", flight: "TST42", t: "B738", alt_baro: alt, gs: 250, track: 90, lat, lon };
    const c = { hex: ac.hex, ac, kind: KIND.SECOND, score: 300, alt, dCos: 10, look: lookAngles(v, lat, lon, alt), win: "rare", reasons: [], status: "SECOND WINDOW" };
    return render({ ts, chosen: c, held: false }, v, "UTC");
  };
  const frameAt = (buf, x) => [29, 38, 47].every((y) => same(px(buf, x, y), COLORS.faint));
  const r1 = draw(right), l1 = draw(left);
  assert.ok(frameAt(r1, MARGIN) && frameAt(l1, MARGIN), "picture on the left either way");
  // "RIGHT" is a wider tag than "LEFT".
  const tagLeftEdge = (buf) => { for (let x = 60; x < W; x++) if (same(px(buf, x, MARGIN), COLORS.amber)) return x; };
  assert.equal(tagLeftEdge(r1), W - MARGIN - textWidth("RIGHT") - 6);
  assert.equal(tagLeftEdge(l1), W - MARGIN - textWidth("LEFT") - 6);
});

test("nothing is drawn in the 2-pixel margin, whatever the card", () => {
  for (const kind of KINDS) for (const state of STATES) {
    const buf = card(kind, state);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (x >= MARGIN && x < W - MARGIN && y >= MARGIN && y < H - MARGIN) continue;
      assert.ok(!px(buf, x, y).some((v) => v > 0), `${kind}/${state}: pixel lit at ${x},${y}`);
    }
  }
});

test("the idle screen is just the clock, plus a weather limit or STARTING UP", () => {
  const below = (d) => { const buf = render({ ts, chosen: null, nearby: 3, ...d }, view, "UTC"); return Buffer.from(buf.subarray(43 * W * 3)); };
  const clear = below({ wx: null });
  assert.ok(clear.every((v) => v === 0), "no aircraft count, no QUIET SKIES");
  assert.ok(below({ wx: { label: "OVERCAST 4000FT" } }).some((v) => v > 0), "the weather limit shows");
  assert.ok(below({ starting: true }).some((v) => v > 0), "starting up shows");
});

test("the clock shows the time it is given, not the time of the data", () => {
  const decision = { ts, chosen: null, nearby: 0, wx: null };
  const atData = render(decision, view, "UTC");
  const later = render(decision, view, "UTC", null, ts + 3 * 60_000);
  assert.ok(!Buffer.from(atData).equals(Buffer.from(later)), "idle clock moves with real time");
  const a = card("in-view", "visible"), b = card("in-view", "visible", ts + 3 * 60_000);
  assert.ok(!Buffer.from(a).equals(Buffer.from(b)), "card footer clock moves with real time");
});

test("the arrival countdown ticks with the clock, not with the polls", async () => {
  const { countdownText } = await import("../shared/board.mjs");
  assert.equal(countdownText(45_000), "IN VIEW IN 0:45");
  assert.equal(countdownText(44_200), "IN VIEW IN 0:45", "rounds up: never shows 0:00 early");
  assert.equal(countdownText(61_000), "IN VIEW IN 1:01");
  assert.equal(countdownText(0), "ARRIVING NOW");
  assert.equal(countdownText(45_000, "CONTRAIL"), "CONTRAIL 0:45");
  assert.equal(countdownText(0, "CONTRAIL"), "CONTRAIL NOW");
  // A card predicted to arrive in 45 s, drawn 3 s and 13 s after its data.
  const c = { hex: "abc123", ac: { hex: "abc123", flight: "TST1", t: "B738", alt_baro: 9000, gs: 250, track: 0 },
    kind: KIND.SOON, score: 500, alt: 9000, dCos: 10, look: null, reasons: [], win: null, entersLook: null,
    status: "IN VIEW IN 0:45", countdownTo: ts + 45_000 };
  const frames = [3_000, 13_000, 13_400].map((dt) => Buffer.from(render({ ts, chosen: c }, view, "UTC", null, ts + dt)));
  assert.ok(!frames[0].equals(frames[1]), "0:42 and 0:32 differ");
  assert.ok(frames[1].equals(frames[2]), "same second, same frame");
});

test("a held card never says IN VIEW NOW", async () => {
  const c = { status: "IN VIEW NOW", countdownTo: null };
  assert.equal(statusText({ ...c, win: "main" }, false, ts), "IN VIEW");
  assert.equal(statusText({ status: "LANDING RWY 35", win: "main", landing: true }, false, ts), "LANDING COS", "landing is news");
  assert.equal(statusText(c, true, ts), "OUT OF VIEW");
  assert.equal(statusText({ status: "IN VIEW IN 0:30", countdownTo: ts + 30_000 }, true, ts), "OUT OF VIEW", "a held prediction neither");
  // And the drawn card changes accordingly.
  assert.ok(!Buffer.from(card("in-view", "visible")).equals(Buffer.from(card("in-view", "held"))));
});

test("a predicted arrival that is already within the window's span shows a dim dot, not an arrow", () => {
  const nm = 22, alt = Math.round(home.elevM * 3.28 + 4000);
  const [lat, lon] = at(home, mid, nm);
  const look = lookAngles(view, lat, lon, alt);
  const c = { hex: "abc123", ac: { hex: "abc123", flight: "TST9", t: "C172", alt_baro: alt, gs: 100, track: 0, lat, lon },
    kind: KIND.SOON, score: 500, alt, dCos: 10, look, reasons: [], win: null, entersLook: { ...look, nm: nm - 2 },
    status: "IN VIEW IN 0:30", countdownTo: ts + 30_000 };
  const buf = render({ ts, chosen: c }, view, "UTC", null);
  assert.equal(countInFrame(buf, KIND_COLOR[KIND.SOON]), 0, "no full-brightness arrow inside the window");
});

test("every countdown fits whole beside the widest clock", () => {
  // The room the board leaves for the status line: see drawLive.
  const room = W - textWidth("12:59") - 4 - 2 * MARGIN;
  for (const label of ["IN VIEW IN", "VISIBLE IN", "LEFT IN", "RIGHT IN", "CONTRAIL"]) for (const ms of [0, 45_000, 599_000]) {
    const s = countdownText(ms, label);
    assert.ok(textWidth(s) <= room, `"${s}" is ${textWidth(s)} px, room for ${room}`);
  }
});

test("a trail in sight says CONTRAIL; a plane in sight says nothing", async () => {
  const card = (o) => ({ kind: "contrail", status: "CONTRAIL", countdownTo: null, ...o });
  assert.equal(statusText(card({ trail: true }), false, 0), "CONTRAIL");
  assert.equal(statusText(card({ trail: true }), true, 0), "CONTRAIL", "the trail outlasts the plane");
  assert.equal(statusText(card({ trail: false }), true, 0), "OUT OF VIEW");
  assert.equal(statusText(card({ trail: true, countdownTo: 45_000, countdownLabel: "CONTRAIL" }), false, 0), "CONTRAIL 0:45");
  assert.equal(statusText(card({ kind: "in-view", status: "IN VIEW NOW", win: "main", trail: false }), false, 0), "IN VIEW");
});

test("the card's color: military first, then the window, then overhead", () => {
  const [lat, lon] = at(home, mid, 6), alt = Math.round(home.elevM * 3.28 + 4000);
  const draw = (chosen, ac = {}) => render({ ts, held: false, chosen: { hex: "a", kind: KIND.IN_VIEW, score: 700, alt, dCos: 10, reasons: [], status: "IN VIEW NOW",
    look: lookAngles(view, lat, lon, alt), win: "main", ac: { hex: "a", flight: "TST42", t: "B738", alt_baro: alt, gs: 250, track: 90, lat, lon, ...ac }, ...chosen } }, view, "UTC");
  // The top tag's frame: the pixel in the upper right corner.
  const corner = (buf) => px(buf, W - 1 - MARGIN, MARGIN);
  assert.ok(same(corner(draw({})), COLORS.amber), "main window: amber tag");
  assert.ok(same(corner(draw({ win: "rare" })), COLORS.amber), "second window: amber tag");
  assert.ok(same(corner(draw({ win: null, outside: true })), COLORS.blue), "outside: blue tag");
  assert.ok(same(corner(draw({ win: null, outside: true }, { dbFlags: 1 })), COLORS.red), "military: red, wherever it is");
});

test("status wording and tags for one window", () => {
  assert.equal(statusText({ status: "IN VIEW NOW", win: "main", countdownTo: null }, false, 0), "IN VIEW");
  assert.equal(statusText({ status: "IN VIEW IN 0:45", countdownTo: 45_000, countdownLabel: "IN VIEW IN" }, false, 0), "VISIBLE IN 0:45");
});

test("a countdown for a plane crossing from the second window names the side", () => {
  const v = { main: [95, 119], rare: [135, 175] };
  const card = (az, win = null, o = {}) => ({ countdownTo: 45_000, countdownLabel: "IN VIEW IN", win, look: { az }, ...o });
  const text = (c, view = v) => statusText(c, false, 0, view);
  assert.equal(text(card(150, "rare")), "LEFT IN 0:45", "still in the right window");
  assert.equal(text(card(127)), "LEFT IN 0:45", "between the windows");
  assert.equal(text(card(85)), "VISIBLE IN 0:45", "coming from the other side");
  assert.equal(text(card(250)), "VISIBLE IN 0:45", "beyond the right window");
  assert.equal(text(card(150, "rare", { countdownLabel: "CONTRAIL" })), "CONTRAIL 0:45");
  assert.equal(text(card(127), { main: [95, 119] }), "VISIBLE IN 0:45", "one window");
  assert.equal(text(card(65, "rare"), { main: [95, 119], rare: [40, 80] }), "RIGHT IN 0:45", "second window on the left");
});

test("a plane in view and landing at COS says so in green, with no COS tag", () => {
  const card = { status: "IN VIEW NOW", win: "main", countdownTo: null, landing: true };
  assert.equal(statusText(card, false, 0), "LANDING COS");
  assert.equal(statusText({ ...card, win: null, outside: true }, false, 0), "LANDING COS");
  assert.equal(statusText(card, true, 0), "OUT OF VIEW");
  assert.equal(statusText({ ...card, countdownTo: 45_000, countdownLabel: "IN VIEW IN" }, false, 0), "VISIBLE IN 0:45");
});

test("the idle clock is centered when nothing is under it", () => {
  const lit = (d) => {
    const buf = render({ ts, chosen: null, nearby: 0, wx: null, ...d }, view, "UTC");
    const rows = [...Array(buf.length / (W * 3)).keys()].filter((y) => buf.subarray(y * W * 3, (y + 1) * W * 3).some((v) => v > 0));
    return [rows[0], rows.at(-1)];
  };
  const [top, bottom] = lit({});
  assert.ok(Math.abs(top - (63 - bottom)) <= 1, `clock rows ${top}-${bottom}`);
  assert.equal(lit({ starting: true })[0], 8, "moves up to make room");
});
