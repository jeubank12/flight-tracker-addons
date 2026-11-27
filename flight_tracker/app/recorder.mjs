// Flight Tracker recorder.
//
// Polls a public ADS-B aggregator for traffic around a point (plus the
// global military feed, filtered to a wider radius) and appends compact,
// gzip-compressed NDJSON snapshots to hourly files:
//
//   <output_dir>/YYYY-MM-DD/HH.ndjson.gz   (UTC)
//
// Each line: {"ts":<ms>,"kind":"point"|"mil","src":"adsb_lol","now":<ms>,"ac":[...]}
//
// Files are written as concatenated gzip members (one per flush), which is
// valid gzip, so a crash loses at most one flush interval and never corrupts
// earlier data. Oldest files are deleted once the total passes retention_mb.

import { gzipSync } from "node:zlib";
import { promises as fs, readFileSync } from "node:fs";
import path from "node:path";

const VERSION = "0.1.0";
// Env overrides exist only so tests can run fast.
const FLUSH_MS = Number(process.env.FT_FLUSH_MS) || 60_000;
const RETENTION_CHECK_MS = Number(process.env.FT_RETENTION_MS) || 10 * 60_000;
const SUMMARY_MS = 10 * 60_000;
const MAX_BACKOFF_MS = 5 * 60_000;
const FETCH_TIMEOUT_MS = 15_000;

// ---------- options ----------

const DEFAULTS = {
  center_lat: 38.9,
  center_lon: -104.8,
  radius_nm: 35,
  poll_seconds: 10,
  mil_poll_seconds: 60,
  mil_radius_nm: 250,
  source: "adsb_lol",
  retention_mb: 1500,
  output_dir: "/share/flight_tracker/recordings",
  contact: "",
};

export function loadOptions() {
  const p = process.env.OPTIONS_PATH || "/data/options.json";
  let fromFile = {};
  try {
    fromFile = JSON.parse(readFileSync(p, "utf8"));
  } catch (e) {
    log(`no options at ${p} (${e.code || e.message}); using defaults`);
  }
  return { ...DEFAULTS, ...fromFile };
}

// ---------- sources ----------

const SOURCES = {
  adsb_lol: {
    base: "https://api.adsb.lol",
    point: (lat, lon, r) => `/v2/point/${lat}/${lon}/${r}`,
    mil: () => `/v2/mil`,
  },
  adsb_fi: {
    base: "https://opendata.adsb.fi/api",
    point: (lat, lon, r) => `/v2/lat/${lat}/lon/${lon}/dist/${r}`,
    mil: () => `/v2/mil`,
  },
};

function sourceUrl(opts, kind) {
  const src = SOURCES[opts.source] || SOURCES.adsb_lol;
  // FT_BASE_URL lets tests point at a local mock server.
  const base = process.env.FT_BASE_URL || src.base;
  const p =
    kind === "mil"
      ? src.mil()
      : src.point(opts.center_lat.toFixed(4), opts.center_lon.toFixed(4), opts.radius_nm);
  return base + p;
}

function userAgent(opts) {
  // adsb.lol rejects requests without a descriptive User-Agent.
  const contact = opts.contact ? `; ${opts.contact}` : "";
  return `flight-tracker/${VERSION} (Home Assistant add-on, personal use${contact})`;
}

// ---------- trimming ----------

// Fields worth keeping for prediction, ranking and display. Everything else
// (signal quality, NIC/NAC, etc.) is dropped to keep recordings small.
const KEEP = [
  "hex", "type", "flight", "r", "t", "ownOp", "dbFlags", "category",
  "lat", "lon", "alt_baro", "alt_geom", "gs", "track", "true_heading",
  "baro_rate", "geom_rate", "squawk", "emergency",
  "nav_altitude_mcp", "nav_heading", "seen", "seen_pos",
];

export function trimAircraft(ac) {
  const out = {};
  for (const k of KEEP) {
    let v = ac[k];
    if (v === undefined || v === null || v === "") continue;
    if (k === "flight" && typeof v === "string") v = v.trim();
    if ((k === "lat" || k === "lon") && typeof v === "number") v = Math.round(v * 1e5) / 1e5;
    if (
      (k === "seen" || k === "seen_pos" || k === "gs" || k === "track" || k === "true_heading" || k === "nav_heading") &&
      typeof v === "number"
    ) v = Math.round(v * 10) / 10;
    out[k] = v;
  }
  // Keep a stale-but-useful position when the live one is missing.
  if (out.lat === undefined && ac.lastPosition && typeof ac.lastPosition.lat === "number") {
    out.lastPosition = {
      lat: Math.round(ac.lastPosition.lat * 1e5) / 1e5,
      lon: Math.round(ac.lastPosition.lon * 1e5) / 1e5,
      seen_pos: ac.lastPosition.seen_pos,
    };
  }
  return out;
}

export function distanceNm(lat1, lon1, lat2, lon2) {
  const R = 3440.065; // earth radius in nautical miles
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function filterMil(acList, opts) {
  if (!opts.mil_radius_nm) return acList;
  return acList.filter((ac) => {
    const lat = ac.lat ?? ac.lastPosition?.lat;
    const lon = ac.lon ?? ac.lastPosition?.lon;
    if (typeof lat !== "number" || typeof lon !== "number") return false;
    return distanceNm(opts.center_lat, opts.center_lon, lat, lon) <= opts.mil_radius_nm;
  });
}

// ---------- writer ----------

function utcParts(ms) {
  const d = new Date(ms);
  const iso = d.toISOString(); // YYYY-MM-DDTHH:...
  return { day: iso.slice(0, 10), hour: iso.slice(11, 13) };
}

export class Writer {
  constructor(dir) {
    this.dir = dir;
    this.buf = [];
    this.bytesWritten = 0;
    this.flushing = Promise.resolve();
  }

  append(record) {
    this.buf.push(record);
  }

  // Groups buffered lines by their UTC hour so a flush that straddles an
  // hour boundary still lands each line in the right file.
  flush() {
    const lines = this.buf;
    this.buf = [];
    this.flushing = this.flushing.then(() => this.#write(lines));
    return this.flushing;
  }

  async #write(records) {
    if (!records.length) return;
    const byFile = new Map();
    for (const r of records) {
      const { day, hour } = utcParts(r.ts);
      const f = path.join(this.dir, day, `${hour}.ndjson.gz`);
      if (!byFile.has(f)) byFile.set(f, []);
      byFile.get(f).push(JSON.stringify(r));
    }
    for (const [f, lines] of byFile) {
      const gz = gzipSync(lines.join("\n") + "\n", { level: 9 });
      await fs.mkdir(path.dirname(f), { recursive: true });
      await fs.appendFile(f, gz);
      this.bytesWritten += gz.length;
    }
  }
}

// ---------- retention ----------

async function listRecordings(dir) {
  const files = [];
  let days = [];
  try {
    days = await fs.readdir(dir);
  } catch {
    return files;
  }
  for (const day of days.sort()) {
    const dayDir = path.join(dir, day);
    let names = [];
    try {
      names = await fs.readdir(dayDir);
    } catch {
      continue;
    }
    for (const n of names.sort()) {
      if (!n.endsWith(".ndjson.gz")) continue;
      const f = path.join(dayDir, n);
      const st = await fs.stat(f);
      files.push({ f, size: st.size, dayDir });
    }
  }
  return files; // oldest first (sorted by day, then hour)
}

export async function enforceRetention(dir, maxBytes, currentFile) {
  const files = await listRecordings(dir);
  let total = files.reduce((s, x) => s + x.size, 0);
  let deleted = 0;
  for (const x of files) {
    if (total <= maxBytes) break;
    if (x.f === currentFile) break; // never delete the file being written
    await fs.unlink(x.f);
    total -= x.size;
    deleted++;
    try {
      if ((await fs.readdir(x.dayDir)).length === 0) await fs.rmdir(x.dayDir);
    } catch {}
  }
  return { totalBytes: total, files: files.length - deleted, deleted };
}

// ---------- polling ----------

function sleep(ms, signal) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });
}

function log(msg) {
  console.log(`${new Date().toISOString()} ${msg}`);
}

export async function fetchSnapshot(url, ua) {
  const res = await fetch(url, {
    headers: { "User-Agent": ua, Accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    const ra = Number(res.headers.get("retry-after"));
    if (Number.isFinite(ra) && ra > 0) err.retryAfterMs = ra * 1000;
    throw err;
  }
  const body = await res.json();
  if (!body || !Array.isArray(body.ac)) throw new Error("response has no ac[] array");
  return body;
}

async function pollLoop(kind, opts, writer, stats, signal) {
  const baseMs = (kind === "mil" ? opts.mil_poll_seconds : opts.poll_seconds) * 1000;
  const url = sourceUrl(opts, kind);
  const ua = userAgent(opts);
  let failures = 0;
  log(`${kind}: polling ${url} every ${baseMs / 1000}s`);

  while (!signal.aborted) {
    const started = Date.now();
    let waitMs = baseMs;
    try {
      const body = await fetchSnapshot(url, ua);
      let ac = body.ac.map(trimAircraft);
      if (kind === "mil") ac = filterMil(ac, opts);
      writer.append({ ts: started, kind, src: opts.source, now: body.now, ac });
      stats[kind].ok++;
      stats[kind].aircraft += ac.length;
      stats.lastOk = new Date().toISOString();
      if (failures) log(`${kind}: recovered after ${failures} failure(s)`);
      failures = 0;
    } catch (e) {
      failures++;
      stats[kind].err++;
      stats.lastError = `${new Date().toISOString()} ${kind}: ${e.message}`;
      waitMs = Math.min(MAX_BACKOFF_MS, baseMs * 2 ** Math.min(failures, 6));
      if (e.retryAfterMs) waitMs = Math.max(waitMs, e.retryAfterMs);
      // Log the first failure and then every 10th, to avoid log spam.
      if (failures === 1 || failures % 10 === 0) {
        log(`${kind}: ${e.message} (failure ${failures}); retrying in ${Math.round(waitMs / 1000)}s`);
      }
    }
    const elapsed = Date.now() - started;
    const jitter = Math.random() * 500;
    await sleep(Math.max(0, waitMs - elapsed) + jitter, signal);
  }
}

// ---------- main ----------

export async function main() {
  const opts = loadOptions();
  const dir = opts.output_dir;
  await fs.mkdir(dir, { recursive: true });
  const statusPath = path.join(path.dirname(dir), "status.json");
  const writer = new Writer(dir);
  const stats = {
    version: VERSION,
    started: new Date().toISOString(),
    point: { ok: 0, err: 0, aircraft: 0 },
    mil: { ok: 0, err: 0, aircraft: 0 },
    lastOk: null,
    lastError: null,
    recordings: null,
  };
  const ctrl = new AbortController();

  log(
    `flight tracker recorder ${VERSION}: source=${opts.source} radius=${opts.radius_nm}nm ` +
      `mil_radius=${opts.mil_radius_nm}nm retention=${opts.retention_mb}MB dir=${dir}`
  );

  const currentFile = () => {
    const { day, hour } = utcParts(Date.now());
    return path.join(dir, day, `${hour}.ndjson.gz`);
  };

  async function housekeeping(doRetention) {
    await writer.flush();
    if (doRetention) {
      stats.recordings = await enforceRetention(dir, opts.retention_mb * 1024 * 1024, currentFile());
      if (stats.recordings.deleted) log(`retention: deleted ${stats.recordings.deleted} old file(s)`);
    }
    await fs.writeFile(statusPath, JSON.stringify(stats, null, 2)).catch(() => {});
  }

  const flushTimer = setInterval(() => housekeeping(false).catch((e) => log(`flush error: ${e.message}`)), FLUSH_MS);
  const retentionTimer = setInterval(() => housekeeping(true).catch((e) => log(`retention error: ${e.message}`)), RETENTION_CHECK_MS);
  const summaryTimer = setInterval(() => {
    const mb = (writer.bytesWritten / 1024 / 1024).toFixed(2);
    log(
      `summary: point ok=${stats.point.ok} err=${stats.point.err}, ` +
        `mil ok=${stats.mil.ok} err=${stats.mil.err}, written this run=${mb}MB`
    );
  }, SUMMARY_MS);

  let stopping = false;
  const stop = async (sig) => {
    if (stopping) return;
    stopping = true;
    log(`${sig}: flushing and exiting`);
    ctrl.abort();
    clearInterval(flushTimer);
    clearInterval(retentionTimer);
    clearInterval(summaryTimer);
    await housekeeping(false).catch(() => {});
    process.exit(0);
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));

  await housekeeping(true);
  const loops = [pollLoop("point", opts, writer, stats, ctrl.signal)];
  if (opts.mil_poll_seconds > 0) loops.push(pollLoop("mil", opts, writer, stats, ctrl.signal));
  await Promise.all(loops);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    log(`fatal: ${e.stack || e.message}`);
    process.exit(1);
  });
}
