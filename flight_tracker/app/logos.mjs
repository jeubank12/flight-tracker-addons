// Airline logos the user supplies: PNG files named by the airline's ICAO code
// (SWA.png, AAL.png, ...) in a folder on the Home Assistant share. Read again
// whenever files change, so new logos appear without a restart.
import { promises as fs } from "node:fs";
import path from "node:path";
import { decodePng, fitRgba } from "./pngdecode.mjs";

export const LOGO_MAX = 40; // stored at most this big; the board fits them into its box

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
          const img = fitRgba(decodePng(await fs.readFile(path.join(dir, f))), LOGO_MAX, LOGO_MAX);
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
