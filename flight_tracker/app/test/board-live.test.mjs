// The add-on's continuously running board logic must produce the same frame
// as computing the day from scratch: live is the real path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { createBoardLive } from "../boardlive.mjs";
import { encodePng } from "../png.mjs";
import { SnapshotStream, trailFor } from "../shared/snapshots.mjs";
import { decide } from "../shared/ranker.mjs";
import { boardFrame, decodeFrame } from "../shared/boardfeed.mjs";
import { rng, makeWorld, genRecords, SEED } from "./helpers.mjs";

function expectedLast(records, view, tz) {
  const snaps = new SnapshotStream().push(records);
  let d = null;
  for (const s of snaps) d = decide(s, view, d);
  const i = snaps.length - 1;
  return boardFrame(d, view, tz, trailFor(snaps.filter((s) => s.ts >= snaps[i].ts - 180_000), snaps.filter((s) => s.ts >= snaps[i].ts - 180_000).length - 1, d.chosen?.hex));
}

test("the live board frame matches the day computed from scratch, at every point", () => {
  const r = rng(SEED + 41);
  const { home, view } = makeWorld(r);
  const records = genRecords(r, home, { minutes: 45 });
  const seen = [];
  const live = createBoardLive({ getView: () => view, tz: "America/Denver", recent: () => seen });
  records.forEach((rec, k) => {
    seen.push(rec);
    live.push(rec);
    if (rec.kind === "point" && k % 17 === 0 && seen.filter((x) => x.kind === "point").length > 1) { // the first poll still says STARTING UP
      const got = decodeFrame(live.frame()), want = expectedLast(seen, view, "America/Denver");
      assert.equal(got.frameMs, want.frameMs);
      assert.deepEqual(got.overlays.map((o) => o.kind), want.overlays.map((o) => o.kind));
      assert.ok(Buffer.from(got.rgb).equals(Buffer.from(want.rgb)), `frame after record ${k}`);
    }
  });
});

test("when the location arrives late, the board starts from the recent records", () => {
  const r = rng(SEED + 42);
  const { home, view } = makeWorld(r);
  const records = genRecords(r, home, { minutes: 30 });
  const seen = [];
  let v = null;
  const live = createBoardLive({ getView: () => v, tz: "America/Denver", recent: () => seen });
  const half = Math.floor(records.length / 2);
  records.slice(0, half).forEach((rec) => { seen.push(rec); live.push(rec); });
  const waiting = decodeFrame(live.frame());
  assert.equal(waiting.seq, 0, "only the starting-up frame without a location");
  v = view;
  records.slice(half).forEach((rec) => { seen.push(rec); live.push(rec); });
  const got = decodeFrame(live.frame()), want = expectedLast(seen, view, "America/Denver");
  assert.ok(Buffer.from(got.rgb).equals(Buffer.from(want.rgb)));
});

test("the PNG check image holds the board's pixels", () => {
  const rgb = new Uint8Array(4 * 2 * 3).map((_, i) => (i * 37) % 256);
  const png = encodePng(rgb, 4, 2, 3);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const idatAt = png.indexOf("IDAT"), len = png.readUInt32BE(idatAt - 4);
  const raw = inflateSync(png.subarray(idatAt + 4, idatAt + 4 + len));
  const w = 12, rowBytes = w * 3 + 1;
  for (let y = 0; y < 6; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++)
    assert.equal(raw[y * rowBytes + 1 + x * 3 + c], rgb[((Math.floor(y / 3) * 4) + Math.floor(x / 3)) * 3 + c]);
});
