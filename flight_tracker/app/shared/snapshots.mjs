import { wxState } from "./weather.mjs";

// Turns recorded records into snapshots for the ranker. Shared by the
// preview page and the server.

/**
 * Point records carry the local area; military records carry wider-area
 * military traffic. Merge the latest military record (if under 2 minutes
 * old) into each point snapshot.
 */
export function buildSnapshots(records) {
  const points = records.filter((r) => r.kind === "point").sort((a, b) => a.ts - b.ts);
  const mil = records.filter((r) => r.kind === "mil").sort((a, b) => a.ts - b.ts);
  const wx = records.filter((r) => r.kind === "wx").sort((a, b) => a.ts - b.ts);
  let m = -1, w = -1;
  return points.map((p) => {
    while (m + 1 < mil.length && mil[m + 1].ts <= p.ts) m++;
    while (w + 1 < wx.length && wx[w + 1].ts <= p.ts) w++;
    const extra = m >= 0 && p.ts - mil[m].ts < 120_000 ? mil[m].ac : [];
    const seen = new Set(p.ac.map((a) => a.hex));
    const snap = { ts: p.ts, ac: p.ac.concat(extra.filter((a) => !seen.has(a.hex))) };
    const state = w >= 0 ? wxState(wx[w].stations, p.ts) : null;
    if (state) snap.wx = state;
    return snap;
  });
}

/** Card changes and blinks (a card that disappears and returns within a minute). */
export function switchStats(decisions) {
  const key = (d) => d.chosen?.hex || "idle";
  const runs = [];
  for (const d of decisions) {
    const k = key(d);
    if (!runs.length || runs[runs.length - 1].k !== k) runs.push({ k, start: d.ts, end: d.ts, name: d.chosen?.ac?.flight || d.chosen?.hex || "idle" });
    else runs[runs.length - 1].end = d.ts;
  }
  let blinks = 0, short = 0;
  const examples = [];
  for (let i = 1; i < runs.length - 1; i++) {
    const r = runs[i], next = runs[i + 1];
    const len = next.start - r.start;
    if (len < 20_000) short++;
    if (runs[i - 1].k === next.k && len <= 60_000) {
      blinks++;
      if (examples.length < 8) examples.push(`${runs[i - 1].name} → ${r.name} (${Math.round(len / 1000)}s) → back`);
    }
  }
  return { changes: Math.max(0, runs.length - 1), blinks, shortShows: short, examples };
}

/** Recent positions of one aircraft, oldest first, ending at snapshot idx. */
export function trailFor(snaps, idx, hex, ms = 120_000) {
  if (!hex || !snaps?.[idx]) return [];
  const until = snaps[idx].ts - ms, out = [];
  for (let i = idx; i >= 0 && snaps[i].ts >= until; i--) {
    const a = snaps[i].ac.find((x) => x.hex === hex);
    const alt = typeof a?.alt_geom === "number" ? a.alt_geom : typeof a?.alt_baro === "number" ? a.alt_baro : null;
    if (a && typeof a.lat === "number" && alt !== null) out.push({ lat: a.lat, lon: a.lon, alt });
  }
  return out.reverse();
}
