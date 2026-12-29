import { wxState } from "./weather.mjs";

// Turns recorded records into snapshots for the ranker. Shared by the
// preview page and the server.

/** An all-zero flight number says nothing: without it, the aircraft goes by
 *  its tail number, or its hex code. */
const named = (a) => (/^0+\s*$/.test(a.flight ?? "") ? { ...a, flight: undefined } : a);

/**
 * The one way snapshots are built, live or replayed. Point records carry the
 * local area (one per poll); military records carry wider-area military
 * traffic (about once a minute); weather records carry airport reports (about
 * every 30 minutes); route records carry a flight's origin and destination
 * (looked up once per callsign per day); airline records say which airline a
 * SkyWest flight is flying for. The stream remembers the latest
 * military and weather record and every route across batches, so feeding records one poll at a time gives exactly
 * the same snapshots as feeding a whole day at once.
 */
export class SnapshotStream {
  constructor() {
    this.mil = null; // latest military record
    this.wx = null;  // latest weather record
    this.upper = null; // latest upper-air record (contrail.mjs)
    this.routes = new Map(); // callsign -> route record; replaced, never mutated
    this.airlines = new Map(); // callsign -> airline record; replaced, never mutated
    this.pending = []; // out-of-order mil/wx records newer than the last point
    this.lastPointTs = -Infinity;
  }

  /** Add records (any order within the batch); returns the new snapshots. */
  push(records) {
    const sorted = [...records].sort((a, b) => a.ts - b.ts || (a.kind === "point") - (b.kind === "point"));
    const out = [];
    for (const r of sorted) {
      if (r.kind === "mil") { if (!this.mil || r.ts >= this.mil.ts) this.mil = r; continue; }
      if (r.kind === "wx") { if (!this.wx || r.ts >= this.wx.ts) this.wx = r; continue; }
      if (r.kind === "upper") { if (!this.upper || r.ts >= this.upper.ts) this.upper = r; continue; }
      if (r.kind === "route") {
        // A new map each time, so snapshots taken earlier keep the routes of their moment.
        if (r.callsign && (this.routes.get(r.callsign)?.ts ?? -Infinity) <= r.ts) this.routes = new Map(this.routes).set(r.callsign, r);
        continue;
      }
      if (r.kind === "airline") {
        if (r.callsign && (this.airlines.get(r.callsign)?.ts ?? -Infinity) <= r.ts) this.airlines = new Map(this.airlines).set(r.callsign, r);
        continue;
      }
      if (r.kind !== "point" || r.ts <= this.lastPointTs) continue;
      this.lastPointTs = r.ts;
      out.push(this.#snapshot(r));
    }
    return out;
  }

  #snapshot(p) {
    const extra = this.mil && this.mil.ts <= p.ts && p.ts - this.mil.ts < 120_000 ? this.mil.ac : [];
    const seen = new Set(p.ac.map((a) => a.hex));
    const snap = { ts: p.ts, ac: p.ac.concat(extra.filter((a) => !seen.has(a.hex))).map(named) };
    const state = this.wx && this.wx.ts <= p.ts ? wxState(this.wx.stations, p.ts) : null;
    if (state) snap.wx = state;
    if (this.routes.size) snap.routes = this.routes;
    if (this.airlines.size) snap.airlines = this.airlines;
    if (this.upper && this.upper.ts <= p.ts) snap.upper = this.upper;
    return snap;
  }
}

/** A whole batch of records at once (replay, diagnostics). */
export function buildSnapshots(records) {
  return new SnapshotStream().push(records);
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
