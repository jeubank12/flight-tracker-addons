// Airline logos on the board: images the user supplies (see logos.mjs),
// fitted into a box. Pure code, shared by the add-on and the preview page.

/** Area-average downscale to fit within maxW x maxH (never upscales). */
export function fitRgba({ w, h, rgba }, maxW, maxH) {
  const k = Math.min(1, maxW / w, maxH / h);
  const W2 = Math.max(1, Math.round(w * k)), H2 = Math.max(1, Math.round(h * k));
  if (W2 === w && H2 === h) return { w, h, rgba };
  const out = new Uint8Array(W2 * H2 * 4);
  for (let y = 0; y < H2; y++) {
    const y0 = (y * h) / H2, y1 = ((y + 1) * h) / H2;
    for (let x = 0; x < W2; x++) {
      const x0 = (x * w) / W2, x1 = ((x + 1) * w) / W2;
      let r = 0, g = 0, b = 0, a = 0, area = 0;
      for (let sy = Math.floor(y0); sy < Math.ceil(y1); sy++) {
        const fy = Math.min(sy + 1, y1) - Math.max(sy, y0);
        for (let sx = Math.floor(x0); sx < Math.ceil(x1); sx++) {
          const f = (Math.min(sx + 1, x1) - Math.max(sx, x0)) * fy, s = (sy * w + sx) * 4, al = rgba[s + 3] / 255;
          // Average colour weighted by alpha, so transparent edges don't darken it.
          r += rgba[s] * al * f; g += rgba[s + 1] * al * f; b += rgba[s + 2] * al * f; a += al * f; area += f;
        }
      }
      const d = (y * W2 + x) * 4;
      out[d] = a ? Math.round(r / a) : 0; out[d + 1] = a ? Math.round(g / a) : 0; out[d + 2] = a ? Math.round(b / a) : 0;
      out[d + 3] = Math.round((a / area) * 255);
    }
  }
  return { w: W2, h: H2, rgba: out };
}

/** Draw an RGBA image centered in the box (x, y, bw, bh), shrunk to fit,
 *  blended onto the board's black background. */
export function drawImage(cv, img, x, y, bw, bh) {
  const f = fitRgba(img, bw, bh);
  const ox = x + Math.floor((bw - f.w) / 2), oy = y + Math.floor((bh - f.h) / 2);
  for (let j = 0; j < f.h; j++) for (let i = 0; i < f.w; i++) {
    const s = (j * f.w + i) * 4, a = f.rgba[s + 3] / 255;
    if (a < 0.08) continue;
    cv.set(ox + i, oy + j, [Math.round(f.rgba[s] * a), Math.round(f.rgba[s + 1] * a), Math.round(f.rgba[s + 2] * a)]);
  }
}
