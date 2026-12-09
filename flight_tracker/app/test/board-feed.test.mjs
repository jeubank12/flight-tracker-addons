// The physical board's feed. The board (esphome/flight_board.h) redraws the
// clock and status line itself; these tests require that what it draws is
// exactly what the add-on's renderer draws, for random worlds and times.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { boardFrame, encodeFrame, decodeFrame, composite, offlineScreen, STALE_MS, OFFLINE_MS } from "../shared/boardfeed.mjs";
import { render, COLORS, W } from "../shared/board.mjs";
import { SnapshotStream, trailFor } from "../shared/snapshots.mjs";
import { decide } from "../shared/ranker.mjs";
import { rng, makeWorld, genRecords, pick, SEED } from "./helpers.mjs";

const ESPHOME = fileURLToPath(new URL("../../../esphome/", import.meta.url));
const COMPONENT = fileURLToPath(new URL("../../../components/flight_board/", import.meta.url));
const TZS = ["America/Denver", "America/New_York", "America/Los_Angeles", "America/Phoenix", "Pacific/Honolulu"];
const eq = (a, b) => Buffer.from(a).equals(Buffer.from(b));

/** A day of decisions in a random world, built the live way. */
function world(seedOffset) {
  const r = rng(SEED + seedOffset);
  const { home, view } = makeWorld(r);
  const snaps = new SnapshotStream().push(genRecords(r, home, { minutes: 60 }));
  let d = null;
  const decisions = snaps.map((s) => (d = decide(s, view, d)));
  return { r, view, snaps, decisions, tz: pick(r, TZS) };
}

function hm(ts, tz) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ts));
  return { hour: Number(parts.find((p) => p.type === "hour").value) % 24, minute: Number(parts.find((p) => p.type === "minute").value) };
}

test("a fresh frame on the board looks exactly like the add-on's own render", () => {
  const { r, view, snaps, decisions, tz } = world(21);
  let checked = 0;
  for (let i = 0; i < decisions.length; i += 9) {
    const d = decisions[i], trail = trailFor(snaps, i, d.chosen?.hex);
    const now = d.ts + Math.floor(r() * 55_000); // within a minute: not stale
    const frame = decodeFrame(encodeFrame({ seq: i, ...boardFrame(d, view, tz, trail) }));
    assert.ok(eq(composite(frame, now, tz), render(d, view, tz, trail, now)), `snapshot ${i}, ${(now - d.ts) / 1000}s after the data`);
    checked++;
  }
  assert.ok(checked > 20);
});

test("stale data turns the clock red; silence for 10 minutes shows FEED OFFLINE", () => {
  const { view, decisions, tz } = world(22);
  const d = decisions.find((x) => x.chosen) ?? decisions[0];
  const frame = boardFrame(d, view, tz);
  const fresh = composite(frame, d.ts + 30_000, tz);
  const stale = composite(frame, d.ts + STALE_MS + 1_000, tz);
  const count = (px, c) => { let n = 0; for (let i = 0; i < px.length; i += 3) if (px[i] === c[0] && px[i + 1] === c[1] && px[i + 2] === c[2]) n++; return n; };
  assert.ok(count(stale, COLORS.red) > count(fresh, COLORS.red), "more red once stale");
  assert.ok(eq(composite(frame, d.ts + OFFLINE_MS + 1_000, tz), offlineScreen(d.ts + OFFLINE_MS + 1_000, tz)));
  assert.ok(eq(composite(null, d.ts, tz), offlineScreen(d.ts, tz)), "no data yet");
});

test("the board's compiled code draws exactly what the add-on's reference does", () => {
  const dir = mkdtempSync(join(tmpdir(), "ftb-"));
  const exe = join(dir, "harness");
  const cc = spawnSync("g++", ["-std=c++17", "-O1", "-Wall", "-Wextra", "-Werror", `-I${COMPONENT}`, join(ESPHOME, "test_harness.cpp"), "-o", exe], { encoding: "utf8" });
  assert.equal(cc.status, 0, `board code failed to compile (is g++ installed?)\n${cc.stderr}`);

  const cases = [];
  for (const off of [31, 32, 33]) {
    const { r, view, snaps, decisions, tz } = world(off);
    for (let i = 0; i < decisions.length; i += 13) {
      const d = decisions[i], trail = trailFor(snaps, i, d.chosen?.hex);
      // Fresh, stale, offline, and a countdown at its last seconds.
      const now = d.ts + pick(r, [0, 7_000, 45_000, STALE_MS + 5_000, OFFLINE_MS + 5_000, Math.floor(r() * 120_000)]);
      cases.push({ bin: encodeFrame({ seq: i, ...boardFrame(d, view, tz, trail) }), now, tz });
    }
    // Every countdown card, at moments between whole seconds.
    decisions.forEach((d, i) => {
      if (d.held || !d.chosen?.countdownTo) return;
      const bin = encodeFrame({ seq: i, ...boardFrame(d, view, tz, trailFor(snaps, i, d.chosen.hex)) });
      for (const dt of [250, 1_400, 9_999]) cases.push({ bin, now: d.ts + dt, tz, countdown: true });
    });
    // Plus one guaranteed countdown card, from any shown aircraft (or, in a
    // world where nothing was shown, any aircraft at all).
    let k = decisions.findIndex((d) => d.chosen);
    let base = decisions[k]?.chosen;
    if (k < 0) {
      k = snaps.findIndex((s) => s.ac.length);
      const ac = snaps[k]?.ac[0];
      base = ac && { hex: ac.hex, ac, kind: "soon", score: 500, alt: ac.alt_baro, dCos: 10, look: null, win: null, reasons: [], status: "IN VIEW IN 0:37" };
    }
    if (k >= 0 && base) {
      const d = { ...decisions[k], held: false, chosen: { ...base, countdownTo: decisions[k].ts + 37_400 } };
      const bin = encodeFrame({ seq: k, ...boardFrame(d, view, tz, trailFor(snaps, k, d.chosen.hex)) });
      for (const dt of [250, 1_400, 9_999, 37_000, 38_000]) cases.push({ bin, now: d.ts + dt, tz, countdown: true });
      // ...and the same as a contrail countdown, which carries its own label.
      const dc = { ...d, chosen: { ...d.chosen, countdownLabel: "CONTRAIL IN" } };
      const binC = encodeFrame({ seq: k, ...boardFrame(dc, view, tz, trailFor(snaps, k, d.chosen.hex)) });
      for (const dt of [1_400, 38_000]) cases.push({ bin: binC, now: d.ts + dt, tz, countdown: true });
    }
    cases.push({ bin: null, now: decisions[0].ts, tz });
  }
  const input = Buffer.concat(cases.flatMap(({ bin, now, tz }) => {
    const { hour, minute } = hm(now, tz);
    const head = Buffer.alloc(4); head.writeUInt32LE(bin ? bin.length : 0);
    const tail = Buffer.alloc(16); tail.writeBigInt64LE(BigInt(now)); tail.writeInt32LE(hour, 8); tail.writeInt32LE(minute, 12);
    return bin ? [head, bin, tail] : [head, tail];
  }));
  assert.ok(cases.some((c) => c.countdown), "control: some cases have a countdown");
  const run = spawnSync(exe, [], { input, maxBuffer: 1 << 28 });
  assert.equal(run.status, 0, `harness exited ${run.status}`);
  const size = W * 64 * 3;
  assert.equal(run.stdout.length, cases.length * size);
  cases.forEach(({ bin, now, tz }, k) => {
    const expected = composite(bin ? decodeFrame(bin) : null, now, tz);
    assert.ok(eq(run.stdout.subarray(k * size, (k + 1) * size), expected), `case ${k}: board differs from the add-on`);
  });
});

test("the board's font header matches the add-on's font", async () => {
  const { fontHeader } = await import(new URL("../../../esphome/gen-font.mjs", import.meta.url));
  const path = join(COMPONENT, "ft_font5x7.h");
  assert.ok(existsSync(path));
  assert.equal(readFileSync(path, "utf8"), fontHeader(), "run: node esphome/gen-font.mjs");
});
