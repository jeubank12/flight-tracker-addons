// Minimal PNG decoder (no dependencies) for airline logos: 8-bit grayscale,
// RGB, palette (1/2/4/8-bit), grayscale+alpha and RGBA; not interlaced.
// Returns { w, h, rgba } with 4 bytes per pixel.
import { inflateSync } from "node:zlib";

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function decodePng(input) {
  const buf = Buffer.from(input);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) throw new Error("not a PNG");
  let o = 8, w = 0, h = 0, depth = 0, ctype = 0, interlace = 0, palette = null, trns = null;
  const idat = [];
  while (o + 8 <= buf.length) {
    const len = buf.readUInt32BE(o), type = buf.toString("latin1", o + 4, o + 8), data = buf.subarray(o + 8, o + 8 + len);
    if (type === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; interlace = data[12]; }
    else if (type === "PLTE") palette = data;
    else if (type === "tRNS") trns = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    o += 12 + len;
  }
  if (!w || !h || w > 4096 || h > 4096) throw new Error("bad size");
  if (interlace) throw new Error("interlaced PNGs aren't supported (re-save without interlacing)");
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!channels) throw new Error(`unsupported color type ${ctype}`);
  if (ctype === 3 ? ![1, 2, 4, 8].includes(depth) : depth !== 8) throw new Error(`unsupported bit depth ${depth}`);
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = Math.max(1, (channels * depth) >> 3);        // bytes per pixel for filtering
  const stride = Math.ceil((w * channels * depth) / 8);
  const lines = Buffer.alloc(stride * h);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = lines.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = src[i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[i] = v & 0xff;
    }
    prev = cur;
  }
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const row = lines.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < w; x++) {
      const d = (y * w + x) * 4;
      if (ctype === 3) {
        const bits = depth, per = 8 / bits, byte = row[Math.floor(x / per)];
        const idx = (byte >> (8 - bits * ((x % per) + 1))) & ((1 << bits) - 1);
        rgba[d] = palette?.[idx * 3] ?? 0; rgba[d + 1] = palette?.[idx * 3 + 1] ?? 0; rgba[d + 2] = palette?.[idx * 3 + 2] ?? 0;
        rgba[d + 3] = trns && idx < trns.length ? trns[idx] : 255;
      } else {
        const s = x * channels;
        if (ctype === 0 || ctype === 4) { rgba[d] = rgba[d + 1] = rgba[d + 2] = row[s]; rgba[d + 3] = ctype === 4 ? row[s + 1] : 255; }
        else { rgba[d] = row[s]; rgba[d + 1] = row[s + 1]; rgba[d + 2] = row[s + 2]; rgba[d + 3] = ctype === 6 ? row[s + 3] : 255; }
      }
    }
  }
  return { w, h, rgba };
}

export { fitRgba } from "./shared/logo.mjs";
