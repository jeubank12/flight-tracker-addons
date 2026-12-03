// The board runs live, one poll at a time. Replay (a whole day at once) is
// the diagnostic path. These tests require that both produce exactly the
// same snapshots, decisions and board frames.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SnapshotStream, buildSnapshots, trailFor } from "../shared/snapshots.mjs";
import { decide } from "../shared/ranker.mjs";
import { render } from "../shared/board.mjs";
import { rng, makeWorld, genRecords, SEED } from "./helpers.mjs";

/**
 * Emulate the preview's live loop: a day load of the records so far, then
 * /api/tail polls of random size. The first poll resends the whole buffer
 * (as the page does after a day load), and some polls resend the last few
 * records again, to prove repeats are harmless.
 */
function liveSnapshots(r, records) {
  const stream = new SnapshotStream();
  const cut = Math.floor(records.length * (0.2 + r() * 0.5));
  const out = stream.push(records.slice(0, cut));
  out.push(...stream.push(records.slice(0, cut))); // first tail poll: whole buffer again
  let i = cut;
  while (i < records.length) {
    const n = 1 + Math.floor(r() * 4);
    const batch = records.slice(i, i + n);
    if (r() < 0.2) batch.unshift(...records.slice(Math.max(0, i - 3), i)); // resend
    out.push(...stream.push(batch));
    i += n;
  }
  return out;
}

const decideAll = (snaps, view) => {
  let d = null;
  return snaps.map((s) => (d = decide(s, view, d)));
};

for (let run = 0; run < 4; run++) {
  test(`live polls match a replay of the same records (world ${run})`, () => {
    const r = rng(SEED + run);
    const { home, view } = makeWorld(r);
    const records = genRecords(r, home);

    const replay = buildSnapshots(records);
    const live = liveSnapshots(r, records);
    assert.equal(live.length, replay.length, "same number of snapshots");
    assert.deepEqual(live, replay, "identical snapshots, including weather and military traffic");
    assert.ok(replay.some((s) => s.wx), "the generated day includes weather");
    assert.ok(replay.some((s) => s.ac.some((a) => a.dbFlags === 1)), "the generated day includes military traffic");

    const dLive = decideAll(live, view), dReplay = decideAll(replay, view);
    const key = (d) => JSON.stringify([d.ts, d.chosen?.hex ?? null, d.chosen?.kind ?? null, !!d.held, d.why, d.wx?.label ?? null]);
    assert.deepEqual(dLive.map(key), dReplay.map(key), "identical decisions");

    for (let i = 0; i < replay.length; i += 7) {
      const a = render(dLive[i], view, "UTC", trailFor(live, i, dLive[i].chosen?.hex));
      const b = render(dReplay[i], view, "UTC", trailFor(replay, i, dReplay[i].chosen?.hex));
      assert.ok(Buffer.from(a).equals(Buffer.from(b)), `identical board frame at snapshot ${i}`);
    }
  });
}

test("records in any order within a batch give the same snapshots", () => {
  const r = rng(SEED + 99);
  const { home } = makeWorld(r);
  const records = genRecords(r, home, { minutes: 30 });
  const shuffled = [...records].sort(() => r() - 0.5);
  assert.deepEqual(buildSnapshots(shuffled), buildSnapshots(records));
});

test("weather stays in effect between half-hourly reports", () => {
  const r = rng(SEED + 7);
  const { home } = makeWorld(r);
  const t0 = Date.parse("2026-11-28T15:00:00Z");
  const wx = { ts: t0, kind: "wx", stations: [{ id: "KTST", obsMs: t0 - 60_000, elevFt: 5000, visSm: 10, ceilingFt: 4000, cover: "OVC", raw: "" }] };
  const stream = new SnapshotStream();
  stream.push([wx]);
  for (let i = 1; i <= 30; i++) {
    const [snap] = stream.push([{ ts: t0 + i * 10_000, kind: "point", ac: [] }]);
    assert.equal(snap.wx?.label, "OVERCAST 4000FT", `poll ${i} keeps the ceiling`);
  }
});

test("an older weather report arriving late never replaces a newer one", () => {
  const t0 = Date.parse("2026-11-28T15:00:00Z");
  const report = (ts, ceilingFt) => ({ ts, kind: "wx", stations: [{ id: "KTST", obsMs: ts - 60_000, elevFt: 5000, visSm: 10, ceilingFt, cover: "OVC", raw: "" }] });
  const stream = new SnapshotStream();
  stream.push([report(t0, 3000)]);
  stream.push([report(t0 - 1_800_000, 9000)]); // a resend of the previous report
  const [snap] = stream.push([{ ts: t0 + 10_000, kind: "point", ac: [] }]);
  assert.equal(snap.wx?.label, "OVERCAST 3000FT");
});

test("military traffic stays in every poll between minute-by-minute updates", () => {
  const t0 = Date.parse("2026-11-28T15:00:00Z");
  const stream = new SnapshotStream();
  stream.push([{ ts: t0, kind: "mil", ac: [{ hex: "ae0001", dbFlags: 1 }] }]);
  for (let i = 1; i <= 5; i++) {
    const [snap] = stream.push([{ ts: t0 + i * 10_000, kind: "point", ac: [{ hex: "a00001" }] }]);
    assert.deepEqual(snap.ac.map((a) => a.hex).sort(), ["a00001", "ae0001"], `poll ${i}`);
  }
});
