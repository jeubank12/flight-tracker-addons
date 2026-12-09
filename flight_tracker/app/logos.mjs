// Airline logos the user supplies: PNG files named by the airline's ICAO code
// (SWA.png, AAL.png, ...) in a folder on the Home Assistant share. Read again
// whenever files change, so new logos appear without a restart.
import { promises as fs } from "node:fs";
import path from "node:path";
import { decodePng, fitRgba } from "./pngdecode.mjs";

export const LOGO_MAX = 40; // stored at most this big; the board fits them into its box

/** Cut away transparent (or near-transparent) margins, so the logo itself fills the box. */
export function trim(img) {
  const { w, h, rgba } = img;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (rgba[(y * w + x) * 4 + 3] > 24) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0 || (x0 === 0 && y0 === 0 && x1 === w - 1 && y1 === h - 1)) return img;
  const W2 = x1 - x0 + 1, H2 = y1 - y0 + 1, out = new Uint8Array(W2 * H2 * 4);
  for (let y = 0; y < H2; y++) out.set(rgba.subarray(((y + y0) * w + x0) * 4, ((y + y0) * w + x1 + 1) * 4), y * W2 * 4);
  return { w: W2, h: H2, rgba: out };
}

/** LEDs show dark colours barely at all: lift a dark logo so its brightest
 *  part is reasonably bright, keeping its hues. */
export function brighten(img, target = 200) {
  const { rgba } = img;
  let peak = 0;
  for (let i = 0; i < rgba.length; i += 4) if (rgba[i + 3] > 128) peak = Math.max(peak, rgba[i], rgba[i + 1], rgba[i + 2]);
  if (!peak || peak >= target) return img;
  const k = target / peak, out = new Uint8Array(rgba);
  for (let i = 0; i < out.length; i += 4) for (let c = 0; c < 3; c++) out[i + c] = Math.min(255, Math.round(out[i + c] * k));
  return { ...img, rgba: out };
}

export function createLogoStore({ dir, log = () => {}, everyMs = 60_000 }) {
  let logos = new Map(), sig = "", version = 0, timer = null;

  async function scan() {
    try {
      await fs.mkdir(dir, { recursive: true });
      const names = (await fs.readdir(dir)).filter((f) => /^[A-Za-z0-9]{2,4}\.png$/i.test(f)).sort();
      const stats = await Promise.all(names.map((f) => fs.stat(path.join(dir, f))));
      const s = names.map((f, i) => `${f}:${stats[i].size}:${stats[i].mtimeMs}`).join("|");
      if (s === sig) return;
      const next = new Map(), bad = [];
      for (const f of names) {
        try {
          const img = fitRgba(brighten(trim(decodePng(await fs.readFile(path.join(dir, f))))), LOGO_MAX, LOGO_MAX);
          next.set(f.slice(0, -4).toUpperCase(), img);
        } catch (e) {
          bad.push(`${f} (${e.message})`);
        }
      }
      logos = next; sig = s; version++;
      log(`logos: ${next.size} loaded from ${dir}${next.size ? ` (${[...next.keys()].join(", ")})` : ""}${bad.length ? `; skipped ${bad.join(", ")}` : ""}`);
    } catch (e) {
      log(`logos: ${e.message}`);
    }
  }

  return {
    start() { scan(); timer = setInterval(scan, everyMs); timer.unref?.(); return this; },
    scan,
    get: () => logos,
    version: () => version,
    /** For the preview page: { CODE: { w, h, rgba: base64 } }. */
    toJSON() {
      const out = {};
      for (const [k, v] of logos) out[k] = { w: v.w, h: v.h, rgba: Buffer.from(v.rgba).toString("base64") };
      return out;
    },
  };
}
