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
  const red = { w: 25, h: 25, rgba: new Uint8Array(25 * 25 * 4).map((_, i) => (i % 4 === 0 || i % 4 === 3 ? 255 : 0)) };
  const buf = render(card("SWA1316"), null, "UTC", null, null, null, new Map([["SWA", red]]));
  let red40 = 0;
  for (let y = 16; y < 41; y++) for (let x = W - MARGIN - 25; x < W - MARGIN; x++) if (buf[(y * W + x) * 3] === 255 && !buf[(y * W + x) * 3 + 1]) red40++;
  assert.equal(red40, 625, "the whole 25x25 logo drawn");
  const plain = render(card("N123AB"), null, "UTC");
  const row = (b, y0, y1) => Buffer.from(b.subarray(y0 * W * 3, (y1 + 1) * W * 3));
  assert.ok(row(buf, 44, 50).equals(row(plain, 44, 50)), "speed line unchanged: knots and mph");
  const none = render(card("SWA1316"), null, "UTC");
  assert.equal(lit(none, W - 24, W - 1, 13, 23), 0, "without a logo file: nothing there");
  const ga = render(card("N123AB"), null, "UTC");
  assert.equal(lit(ga, W - 24, W - 1, 13, 23), 0, "no airline: no badge");
});
