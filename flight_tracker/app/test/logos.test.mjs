import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { encodePng } from "../png.mjs";
import { decodePng, fitRgba } from "../pngdecode.mjs";
import { render, W, MARGIN } from "../shared/board.mjs";

// A PNG with RGBA pixels, each row using a different filter (0-4), built the
// long way so the decoder's un-filtering is checked against plain arithmetic.
function rgbaPng(w, h, px) {
  const bpp = 4, stride = w * 4, raw = [];
  let prev = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const cur = px.subarray(y * stride, (y + 1) * stride), f = y % 5;
    raw.push(f);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
      raw.push((cur[i] - pred) & 0xff);
    }
    prev = cur;
  }
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); return Buffer.concat([l, Buffer.from(t), d, Buffer.alloc(4)]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from(raw))), chunk("IEND", Buffer.alloc(0))]);
}

test("PNG decoding: RGBA with every row filter, and plain RGB", () => {
  const w = 7, h = 10, px = new Uint8Array(w * h * 4).map((_, i) => (i * 37 + (i >> 3) * 11) & 0xff);
  assert.deepEqual(decodePng(rgbaPng(w, h, px)).rgba, px);
  const rgb = new Uint8Array(5 * 3 * 3).map((_, i) => (i * 53) & 0xff);
  const d = decodePng(encodePng(rgb, 5, 3));
  assert.equal(d.w, 5); assert.equal(d.h, 3);
  for (let i = 0; i < 15; i++) assert.deepEqual([...d.rgba.subarray(i * 4, i * 4 + 4)], [rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], 255]);
  assert.throws(() => decodePng(Buffer.from("nope")));
});

test("logos shrink to fit, keeping their shape", () => {
  const big = { w: 200, h: 100, rgba: new Uint8Array(200 * 100 * 4).fill(255) };
  const f = fitRgba(big, 40, 40);
  assert.deepEqual([f.w, f.h], [40, 20]);
  assert.equal(fitRgba({ w: 10, h: 10, rgba: new Uint8Array(400) }, 40, 40).w, 10, "never enlarged");
});

const ts = Date.parse("2026-12-09T16:00:00Z");
const card = (flight) => ({ ts, held: false, chosen: { hex: "a", kind: "in-view", score: 600, alt: 31000, dCos: 20, look: null, win: null, reasons: [], status: "IN VIEW NOW",
  ac: { hex: "a", flight, t: "B737", alt_baro: 31000, gs: 400, track: 190, lat: 39, lon: -105 } } });
const lit = (buf, x0, x1, y0, y1) => { let n = 0; for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (buf[(y * W + x) * 3] || buf[(y * W + x) * 3 + 1] || buf[(y * W + x) * 3 + 2]) n++; return n; };

test("an airline's logo goes in the top-right corner; text stays clear of it", () => {
  const red = { w: 40, h: 40, rgba: new Uint8Array(40 * 40 * 4).map((_, i) => (i % 4 === 0 || i % 4 === 3 ? 255 : 0)) };
  const buf = render(card("SWA1316"), null, "UTC", null, null, null, new Map([["SWA", red]]));
  const reds = (b, size, top) => { let n = 0; for (let y = top; y < top + size; y++) for (let x = W - MARGIN - size; x < W - MARGIN; x++) if (b[(y * W + x) * 3] === 255 && !b[(y * W + x) * 3 + 1]) n++; return n; };
  assert.equal(reds(buf, 33, MARGIN), 33 * 33, "with no tag the logo fills the corner");
  const mil = card("SWA1316");
  mil.chosen.ac.dbFlags = 1;
  const tagged = render(mil, null, "UTC", null, null, null, new Map([["SWA", red]]));
  assert.equal(reds(tagged, 25, 16), 625, "under a MIL tag the logo stays small");
  const plain = render(card("N123AB"), null, "UTC");
  const row = (b, y0, y1) => Buffer.from(b.subarray(y0 * W * 3, (y1 + 1) * W * 3));
  assert.ok(row(buf, 44, 50).equals(row(plain, 44, 50)), "speed line unchanged: knots and mph");
  const none = render(card("SWA1316"), null, "UTC");
  assert.ok(lit(none, W - MARGIN - 25, W - MARGIN - 1, 16, 40) > 20, "without a logo file: the aircraft's silhouette");
  const unknown = render({ ...card("SWA1316"), chosen: { ...card("SWA1316").chosen, ac: { ...card("SWA1316").chosen.ac, t: "ZZZZ" } } }, null, "UTC");
  assert.equal(lit(unknown, W - MARGIN - 25, W - MARGIN - 1, 16, 27), 0, "unknown type and category: nothing");
});

test("silhouette classes from type codes, then the ADS-B category", async () => {
  const { classOf, SHAPES, SIL } = await import("../shared/silhouettes.mjs");
  for (const [rows] of Object.values(SHAPES).map((r) => [r])) {
    assert.equal(rows.length, SIL); for (const r of rows) assert.equal(r.length, SIL);
  }
  assert.equal(classOf({ t: "C172" }), "highwing");
  assert.equal(classOf({ t: "SR22" }), "lowwing");
  assert.equal(classOf({ t: "B738" }), "narrow");
  assert.equal(classOf({ t: "E75L" }), "regional");
  assert.equal(classOf({ t: "B763" }), "wide");
  assert.equal(classOf({ t: "K35R" }), "quad");
  assert.equal(classOf({ t: "F16" }), "fighter");
  assert.equal(classOf({ t: "C17" }), "miltransport");
  assert.equal(classOf({ t: "UH60" }), "heli");
  assert.equal(classOf({ t: "ZZZZ", category: "A6" }), "fighter", "unknown fighter by category");
  assert.equal(classOf({ t: "ZZZZ", category: "A5", dbFlags: 1 }), "miltransport");
  assert.equal(classOf({ t: "ZZZZ" }), null);
});

test("logo files: empty margins trimmed, dark colours lifted", async () => {
  const { trim, brighten } = await import("../logos.mjs");
  const w = 10, h = 6, rgba = new Uint8Array(w * h * 4);
  for (let y = 2; y < 4; y++) for (let x = 3; x < 8; x++) rgba.set([0, 40, 80, 255], (y * w + x) * 4);
  const t = trim({ w, h, rgba });
  assert.deepEqual([t.w, t.h], [5, 2]);
  const b = brighten(t);
  assert.deepEqual([...b.rgba.subarray(0, 4)], [0, 100, 200, 255], "navy becomes a visible blue, same hue");
  const bright = { w: 1, h: 1, rgba: new Uint8Array([250, 10, 10, 255]) };
  assert.equal(brighten(bright), bright, "already bright: untouched");
});
