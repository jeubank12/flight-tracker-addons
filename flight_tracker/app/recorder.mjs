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

import { createBoardLive } from "./boardlive.mjs";
import { createEntitySlot } from "./entity.mjs";
import { createDimSchedule } from "./dimming.mjs";
import { createRouteLookup } from "./routelookup.mjs";
import { createAirlineLookup } from "./airlinelookup.mjs";
import { createLogoStore } from "./logos.mjs";
import { createBoardWatch } from "./boardwatch.mjs";
import { retryPlan } from "./retry.mjs";
import { parseMetars, wxState } from "./shared/weather.mjs";
import { levelsFromOpenMeteo, contrailFloorFt, UPPER_HPA } from "./shared/contrail.mjs";
import { gzipSync } from "node:zlib";
import * as childProcess from "node:child_process";
import { promises as fs, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { writeDigest, localDayOf, localDayBounds, localHourOf, parseWedge, readRecords, utcHourFiles } from "./digest.mjs";
import { startServer, startBoardServer } from "./server.mjs";
import { parseHorizon, buildHorizon, horizonFromRings } from "./shared/geo.mjs";

const VERSION = "0.27.2";
// Env overrides exist only so tests can run fast.
const FLUSH_MS = Number(process.env.FT_FLUSH_MS) || 60_000;
const RETENTION_CHECK_MS = Number(process.env.FT_RETENTION_MS) || 10 * 60_000;
const SUMMARY_MS = 10 * 60_000;
const MAX_BACKOFF_MS = 5 * 60_000;
const FETCH_TIMEOUT_MS = 6_000; // a healthy source answers in about a second


// ---------- options ----------

const DEFAULTS = {
  center_lat: 38.9,
  center_lon: -104.8,
  radius_nm: 35,
  poll_seconds: 10,
  mil_poll_seconds: 60,
  mil_radius_nm: 250,
  source: "adsb_fi",
  fallback_source: "adsb_lol",
  adsblol_api_key: "",
  aviationstack_key: "",
  retention_mb: 1500,
  output_dir: "/share/flight_tracker/recordings",
  digest_dir: "/share/flight_tracker/digests",
  timezone: "America/Denver",
  view_main: "0-359",
  view_rare: "",
  view_min_elevation_deg: 2,
  view_max_elevation_deg: 35,
  view_max_nm: 25,
  view_height_m: 2,
  view_horizon: "",
  view_heywhatsthat_id: "",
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

// ---------- vacation profile ----------
//
// A second recorder, run as a child process, that watches a temporary
// location from the add-on options while the home recorder keeps going. It
// keeps its own recordings under <base>/vacation and serves its own preview,
// which the home preview proxies at vacation/. No board feed, no military
// polling (the home recorder already covers that), no home skyline.

export function vacationValid(o) {
  return !!o.vacation_enabled && Number.isFinite(o.vacation_lat) && Number.isFinite(o.vacation_lon) &&
    !(o.vacation_lat === 0 && o.vacation_lon === 0);
}

export function vacationOptions(o) {
  const base = path.join(path.dirname(o.output_dir), "vacation");
  return {
    ...o,
    profile: "vacation",
    center_lat: o.vacation_lat,
    center_lon: o.vacation_lon,
    radius_nm: o.vacation_radius_nm || 25,
    timezone: o.vacation_timezone || o.timezone,
    view_main: o.vacation_view_main || "0-359",
    view_rare: "",
    view_horizon: "",
    view_heywhatsthat_id: "",
    view_height_m: o.vacation_height_m ?? 2,
    weather_stations: o.vacation_weather_stations || "",
    mil_poll_seconds: 0,
    output_dir: path.join(base, "recordings"),
    digest_dir: path.join(base, "digests"),
    retention_mb: Math.min(o.retention_mb, 500),
  };
}

// Ground elevation for the vacation spot (Open-Meteo), so look angles are
// measured from the right height. Falls back to sea level.
async function vacationHome(opts, log) {
  const u = process.env.FT_ELEV_URL || "https://api.open-meteo.com/v1/elevation";
  try {
    const r = await fetch(`${u}?latitude=${opts.center_lat}&longitude=${opts.center_lon}`, { signal: AbortSignal.timeout(15_000) });
    const e = (await r.json())?.elevation?.[0];
    if (Number.isFinite(e)) { log(`vacation location: ground elevation ${Math.round(e)} m`); return { lat: opts.center_lat, lon: opts.center_lon, elevM: e }; }
  } catch (e) { log(`vacation location: elevation lookup failed (${e.message}); using 0 m`); }
  return { lat: opts.center_lat, lon: opts.center_lon, elevM: 0 };
}

// Runs the vacation recorder alongside, restarting it if it stops.
function startVacationChild(log) {
  const { fork } = childProcess;
  let child = null, stopped = false, delay = 5_000;
  const spawn = () => {
    const t0 = Date.now();
    child = fork(new URL(import.meta.url).pathname, [], { env: { ...process.env, FT_PROFILE: "vacation", FT_PORT: String(VACATION_PORT) } });
    child.on("exit", (code, sig) => {
      child = null;
      if (stopped) return;
      if (Date.now() - t0 > 10 * 60_000) delay = 5_000;
      log(`vacation recorder stopped (${sig || code}); restarting in ${delay / 1000}s`);
      setTimeout(spawn, delay);
      delay = Math.min(delay * 2, 5 * 60_000);
    });
  };
  spawn();
  return { stop() { stopped = true; child?.kill("SIGTERM"); } };
}
export const VACATION_PORT = Number(process.env.FT_VACATION_PORT) || 8097;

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

export function sourceUrl(opts, name, kind) {
  const src = SOURCES[name];
  // FT_BASE_URL lets tests point at a local mock server (all sources share it).
  const base = process.env[`FT_BASE_URL_${name.toUpperCase()}`] || process.env.FT_BASE_URL || src.base;
  const p =
    kind === "mil"
      ? src.mil()
      : src.point(opts.center_lat.toFixed(4), opts.center_lon.toFixed(4), opts.radius_nm);
  return base + p;
}

// Sources to try, in order. adsb.fi is the default primary: adsb.lol allows
// only ~500 keyless requests per IP per day, which a 10 s poll uses up in
// about an hour, so it serves as a fallback unless an API key is configured.
export function sourceOrder(opts) {
  const order = [opts.source, opts.fallback_source].filter(
    (s, i, a) => s && s !== "none" && SOURCES[s] && a.indexOf(s) === i
  );
  return order.length ? order : ["adsb_fi"];
}

function sourceHeaders(opts, name) {
  const h = { "User-Agent": userAgent(opts), Accept: "application/json" };
  if (name === "adsb_lol" && opts.adsblol_api_key) h["x-api-key"] = opts.adsblol_api_key;
  return h;
}

// ---------- source cooldowns ----------
//
// Shared by both poll loops: when a source rate-limits or blocks us, stop
// asking it (rejected requests can still count against a quota) and use the
// next source until the cooldown ends.

const cooldowns = new Map(); // source -> { until: ms, strikes: n, reason }

function nextUtcMidnight(now) {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 1);
}

export function noteSourceFailure(name, err, now = Date.now()) {
  const prev = cooldowns.get(name) || { strikes: 0 };
  let until;
  if (err.status === 429) {
    const strikes = prev.strikes + 1;
    const escalating = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000][Math.min(strikes - 1, 3)];
    until = now + Math.max(err.retryAfterMs || 0, escalating);
    // A daily quota: wait for the reset instead of probing all day.
    if (/1d|day|daily/i.test(err.body || "") || (err.retryAfterMs || 0) > 60 * 60_000) {
      until = Math.max(until, nextUtcMidnight(now));
    }
    cooldowns.set(name, { until, strikes, reason: `429 ${(err.body || "").slice(0, 80)}`.trim() });
  } else if (err.status === 403 || err.status === 401) {
    until = now + 15 * 60_000;
    cooldowns.set(name, { until, strikes: prev.strikes + 1, reason: `HTTP ${err.status}` });
  } else {
    return null; // network blips and 5xx: retry normally, no cooldown
  }
  return cooldowns.get(name);
}

function noteSourceSuccess(name) {
  cooldowns.delete(name);
}

export function availableSources(opts, now = Date.now()) {
  return sourceOrder(opts).filter((s) => !(cooldowns.get(s)?.until > now));
}

function earliestCooldownEnd(opts) {
  return Math.min(...sourceOrder(opts).map((s) => cooldowns.get(s)?.until ?? Infinity));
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

const LOG_PREFIX = process.env.FT_PROFILE === "vacation" ? "[vacation] " : "";
function log(msg) {
  console.log(`${new Date().toISOString()} ${LOG_PREFIX}${msg}`);
}

export async function fetchSnapshot(url, headers) {
  let res;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (e) {
    // Node's "fetch failed" hides the real reason (DNS, reset, TLS) in cause.
    const why = e.cause?.code || e.cause?.message;
    throw new Error(why ? `${e.message} (${why})` : e.message);
  }
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    err.body = (await res.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 200);
    const ra = Number(res.headers.get("retry-after"));
    if (Number.isFinite(ra) && ra > 0) err.retryAfterMs = ra * 1000;
    throw err;
  }
  const body = await res.json();
  // adsb.lol and adsb.fi's /v2/mil use "ac"; adsb.fi's /v2/lat/.../dist uses "aircraft".
  const list = Array.isArray(body?.ac) ? body.ac : Array.isArray(body?.aircraft) ? body.aircraft : null;
  if (!list) throw new Error(`response has no aircraft list (keys: ${Object.keys(body || {}).join(",")})`);
  return { ...body, ac: list, now: body.now ?? body.ctime ?? Date.now() };
}

// Airport weather (cloud ceiling, visibility) every weather_minutes, written
// into the recordings so replays use the weather of the time.
async function weatherLoop(opts, writer, stats, signal) {
  const ids = String(opts.weather_stations || "").split(/[\s,]+/).filter((s) => /^[A-Za-z0-9]{3,4}$/.test(s)).map((s) => s.toUpperCase());
  const everyMs = Math.max(5, Number(opts.weather_minutes) || 30) * 60_000;
  if (!ids.length) { log("weather: no stations configured; skipping"); return; }
  const url = process.env.FT_WX_URL || `https://aviationweather.gov/api/data/metar?ids=${ids.join(",")}&format=json&hours=3`;
  log(`weather: ${ids.join(", ")} every ${everyMs / 60_000} min`);
  while (!signal.aborted) {
    let waitMs = everyMs;
    try {
      const res = await fetch(url, { headers: { "User-Agent": userAgent(opts), Accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const stations = parseMetars(text.trim() ? JSON.parse(text) : []);
      writer.append({ ts: Date.now(), kind: "wx", stations });
      const st = wxState(stations, Date.now());
      stats.weather = { at: new Date().toISOString(), stations: stations.map((s) => `${s.id} ${s.raw || ""}`.trim()), limit: st?.label ?? "none" };
      log(`weather: ${stations.map((s) => `${s.id} ceiling ${s.ceilingFt ?? "none"} vis ${s.visSm ?? "10+"}`).join("; ") || "no reports"} -> ${st?.label ?? "no limit"}`);
    } catch (e) {
      stats.weather = { ...(stats.weather || {}), error: `${new Date().toISOString()} ${e.message}` };
      log(`weather: ${e.message}; retrying in 5 min`);
      waitMs = 5 * 60_000;
    }
    await new Promise((r) => { const t = setTimeout(r, waitMs); signal.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true }); });
  }
}

// Upper-air temperatures (for how high contrails can form) every hour, written
// into the recordings so replays use the conditions of the time.
async function upperAirLoop(opts, writer, stats, signal) {
  const vars = UPPER_HPA.flatMap((p) => [`temperature_${p}hPa`, `geopotential_height_${p}hPa`, `relative_humidity_${p}hPa`]).join(",");
  const url = process.env.FT_UPPER_URL ||
    `https://api.open-meteo.com/v1/forecast?latitude=${opts.center_lat}&longitude=${opts.center_lon}&hourly=${vars}&forecast_days=2&timezone=GMT`;
  while (!signal.aborted) {
    let waitMs = 60 * 60_000 - (Date.now() % 3_600_000) + 5 * 60_000; // a few minutes past each hour
    try {
      const res = await fetch(url, { headers: { "User-Agent": userAgent(opts), Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const now = Date.now();
      const levels = levelsFromOpenMeteo(await res.json(), now);
      if (!levels.length) throw new Error("no levels in the response");
      writer.append({ ts: now, kind: "upper", levels });
      const f = contrailFloorFt(levels, opts.view_contrail_max_temp_c ?? -45);
      stats.upper = { at: new Date(now).toISOString(), contrailFloorFt: f === Infinity ? "none" : f };
      log(`upper air: ${levels.map((l) => `${l.hPa}hPa ${Math.round(l.zM * 3.28084 / 100) * 100}ft ${l.tC}C${l.rh === undefined ? "" : ` ${l.rh}%`}`).join(", ")} -> contrails ${f === Infinity ? "unlikely at any height" : `above ${f} ft`}`);
    } catch (e) {
      stats.upper = { ...(stats.upper || {}), error: `${new Date().toISOString()} ${e.message}` };
      log(`upper air: ${e.message}; retrying in 10 min`);
      waitMs = 10 * 60_000;
    }
    await new Promise((r) => { const t = setTimeout(r, waitMs); signal.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true }); });
  }
}

// The free sources allow about one request a second, for everything together.
// The two loops share this queue so their requests never land at once (which
// they otherwise do at every start, costing a minute's pause).
const REQUEST_GAP_MS = Number(process.env.FT_REQUEST_GAP_MS ?? 2000);
let nextRequestAt = 0;
async function requestSlot(signal) {
  const at = Math.max(Date.now(), nextRequestAt);
  nextRequestAt = at + REQUEST_GAP_MS;
  if (at > Date.now()) await sleep(at - Date.now(), signal);
}

async function pollLoop(kind, opts, writer, stats, signal) {
  const baseMs = (kind === "mil" ? opts.mil_poll_seconds : opts.poll_seconds) * 1000;
  let failures = 0;
  log(`${kind}: polling every ${baseMs / 1000}s via ${sourceOrder(opts).join(" then ")}`);

  while (!signal.aborted) {
    const started = Date.now();
    let waitMs = baseMs;
    const usable = availableSources(opts, started);

    if (!usable.length) {
      // Every source is cooling down; sleep until the first one is back.
      waitMs = Math.max(baseMs, Math.min(earliestCooldownEnd(opts) - started, MAX_BACKOFF_MS));
    } else {
      // After one failure, the retry plan may pick the next source instead.
      const name = failures ? retryPlan(failures, usable, baseMs).next : usable[0];
      try {
        await requestSlot(signal);
        if (signal.aborted) break;
        const body = await fetchSnapshot(sourceUrl(opts, name, kind), sourceHeaders(opts, name));
        let ac = body.ac.map(trimAircraft);
        if (kind === "mil") {
          stats.mil.raw += ac.length;
          for (const a of ac) {
            const lat = a.lat ?? a.lastPosition?.lat, lon = a.lon ?? a.lastPosition?.lon;
            if (typeof lat !== "number") continue;
            const d = distanceNm(opts.center_lat, opts.center_lon, lat, lon);
            if (stats.mil.nearestNm === null || d < stats.mil.nearestNm) {
              stats.mil.nearestNm = Math.round(d);
              stats.mil.nearest = `${a.flight || a.r || a.hex} ${a.t || "?"}`;
            }
          }
          ac = filterMil(ac, opts);
        }
        // Stamped when the data arrived (not when the fetch started), so
        // records are always written and served in time order.
        writer.append({ ts: Date.now(), kind, src: name, now: body.now, ac });
        noteSourceSuccess(name);
        stats[kind].ok++;
        stats[kind].aircraft += ac.length;
        stats.bySource[name] = (stats.bySource[name] || 0) + 1;
        stats.lastOk = new Date().toISOString();
        if (failures) log(`${kind}: recovered via ${name} after ${failures} failure(s)`);
        failures = 0;
      } catch (e) {
        failures++;
        stats[kind].err++;
        stats.lastError = `${new Date().toISOString()} ${kind} ${name}: ${e.message}`;
        const cd = noteSourceFailure(name, e);
        if (cd) {
          log(`${kind}: ${name} ${e.message}; pausing it until ${new Date(cd.until).toISOString()}` +
              (e.body ? ` (${e.body.slice(0, 100)})` : ""));
          // Another source may still be usable: try it promptly.
          waitMs = availableSources(opts).length ? 1000 : baseMs;
        } else {
          waitMs = retryPlan(failures, usable, baseMs).waitMs;
          if (failures === 1 || failures % 10 === 0) {
            log(`${kind}: ${name} ${e.message} (failure ${failures}); retrying in ${Math.round(waitMs / 1000)}s`);
          }
        }
      }
    }
    const elapsed = Date.now() - started;
    const jitter = Math.random() * 500;
    await sleep(Math.max(0, waitMs - elapsed) + jitter, signal);
  }
}

// ---------- home location ----------
//
// Read from Home Assistant's own configuration so the coordinates never live
// in this repo, the add-on options or the logs.

function supervisorToken() {
  // s6-overlay (the HA base image's init) can start CMD with a reset
  // environment; it keeps a copy of the container environment on disk.
  let token = process.env.SUPERVISOR_TOKEN || process.env.HASSIO_TOKEN;
  for (const f of ["/run/s6/container_environment/SUPERVISOR_TOKEN", "/var/run/s6/container_environment/SUPERVISOR_TOKEN"]) {
    if (token) break;
    try { token = readFileSync(f, "utf8").trim(); } catch {}
  }
  return token;
}

export async function loadHome(log) {
  const token = supervisorToken();
  if (process.env.FT_HOME_JSON) return JSON.parse(process.env.FT_HOME_JSON); // tests only
  if (!token) {
    log("home location: no Supervisor token found (homeassistant_api off?); window section disabled");
    return null;
  }
  for (let attempt = 1; attempt <= 10; attempt++) {
    try {
      const res = await fetch("http://supervisor/core/api/config", {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const c = await res.json();
      if (typeof c.latitude !== "number" || typeof c.longitude !== "number") throw new Error("no latitude/longitude in config");
      const elevM = typeof c.elevation === "number" ? c.elevation : 1900;
      log(`home location: read from Home Assistant (elevation ${Math.round(elevM)} m)`);
      return { lat: c.latitude, lon: c.longitude, elevM };
    } catch (e) {
      log(`home location: attempt ${attempt} failed (${e.message})`);
      await new Promise((r) => setTimeout(r, Math.min(60_000, 5_000 * attempt)));
    }
  }
  log("home location: giving up for now; window section disabled until restart");
  return null;
}

export function buildView(opts, home, log = () => {}) {
  if (!home) return null;
  const view = {
    home,
    main: parseWedge(opts.view_main),
    rare: parseWedge(opts.view_rare),
    minEl: opts.view_min_elevation_deg,
    maxEl: opts.view_max_elevation_deg,
    maxNm: opts.view_max_nm,
    heightM: opts.view_height_m,
    sightFtPerMile: opts.view_sight_ft_per_mile ?? 1.7,
    nightSightNm: opts.view_night_sight_nm ?? 20,
    upDeg: opts.board_up_deg ?? 0,
    outside: opts.view_outside ?? true,
    outsideMinEl: opts.view_outside_min_elevation_deg ?? 5,
    windowTopDeg: opts.view_window_top_deg ?? 25,
    highMinEl: opts.view_high_min_elevation_deg ?? 20,
    sunDeg: opts.view_sun_deg ?? 25,
    contrailNm: opts.view_contrail_nm ?? 35,
    contrailSunDeg: opts.view_contrail_sun_deg ?? 50,
    contrailFloorFt: opts.view_contrail_floor_ft ?? 28000,
    contrailMaxTempC: opts.view_contrail_max_temp_c ?? -45,
  };
  const pts = parseHorizon(opts.view_horizon);
  if (pts.length >= 2) {
    view.horizon = buildHorizon(view, pts);
    const covered = view.horizon.map((v, d) => (v === null ? null : d)).filter((d) => d !== null);
    const els = view.horizon.filter((v) => v !== null);
    log(`skyline: ${pts.length} points cover ${covered.length} bearings (${covered[0]}°–${covered[covered.length - 1]}°), ` +
        `${Math.min(...els).toFixed(2)}° to ${Math.max(...els).toFixed(2)}° above level`);
  } else if (opts.view_horizon) {
    log("skyline: view_horizon needs at least two 'lat,lon,elevM' points; ignoring it");
  }
  return view;
}

// ---------- HeyWhatsThat skyline ----------
//
// Fetched once from the Pi and cached in the add-on's private /data, so the
// panorama ID only lives in the add-on options.

export async function loadHeyWhatsThat(opts, log) {
  const id = String(opts.view_heywhatsthat_id || "").trim();
  if (!id) return null;
  if (!/^[A-Za-z0-9]{4,20}$/.test(id)) { log("skyline: HeyWhatsThat ID looks malformed; ignoring it"); return null; }
  const cacheFile = path.join(process.env.FT_DATA_DIR || "/data", "heywhatsthat.json");
  try {
    const cached = JSON.parse(readFileSync(cacheFile, "utf8"));
    if (cached.id === id && cached.data?.rings) return cached.data;
  } catch {}
  // Several altitudes so the rings can be cross-checked; refraction 0.14 is
  // the optical value (radio receivers use 0.25).
  const base = process.env.FT_HWT_URL || "https://www.heywhatsthat.com/api/upintheair.json";
  const url = `${base}?id=${encodeURIComponent(id)}&refraction=0.14&alts=3048,4572,6096,9144`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": userAgent(opts) }, signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!Array.isArray(data?.rings) || !data.rings.length) throw new Error("no rings in response");
      try { writeFileSync(cacheFile, JSON.stringify({ id, fetched: new Date().toISOString(), data })); } catch {}
      log(`skyline: downloaded HeyWhatsThat panorama (${data.rings.length} rings)`);
      return data;
    } catch (e) {
      log(`skyline: HeyWhatsThat fetch attempt ${attempt} failed (${e.message})`);
      await new Promise((r) => setTimeout(r, 5000 * attempt));
    }
  }
  return null;
}

// ---------- main ----------

export async function main() {
  const homeOpts = loadOptions();
  const isVacation = process.env.FT_PROFILE === "vacation";
  if (isVacation && !vacationValid(homeOpts)) { log("vacation profile is off or has no location; exiting"); process.exit(0); }
  const opts = isVacation ? vacationOptions(homeOpts) : homeOpts;
  const dir = opts.output_dir;
  await fs.mkdir(dir, { recursive: true });
  const statusPath = path.join(path.dirname(dir), "status.json");
  const writer = new Writer(dir);
  // Recent records for the live preview (last two hours, in memory), each
  // with a delivery number so a client can ask for "everything after N".
  const ring = [];
  const RING_MS = 2 * 3_600_000;
  let seq = 0;
  const appendRecord = writer.append.bind(writer);
  // The physical board's logic runs here continuously (see boardlive.mjs).
  let view = null;
  let restored = [], routesReady = false; // today's routes from before a restart
  const logos = createLogoStore({ dir: opts.logo_dir || "/share/flight_tracker/logos", log }).start();
  const vacation = !isVacation && vacationValid(opts) ? startVacationChild(log) : null;
  // The vacation profile has no board, so it reads no entity.
  const slot = createEntitySlot({ entityId: isVacation ? "" : opts.board_entity, token: supervisorToken(), log }).start();
  const dimming = createDimSchedule({ start: isVacation ? "" : opts.dim_start, end: isVacation ? "" : opts.dim_end, tz: opts.timezone, token: supervisorToken(), log }).start();
  const board = createBoardLive({ getView: () => view, tz: opts.timezone, recent: () => [...restored, ...ring.map((r) => r.rec)], getLogos: () => logos.get(), getSlot: slot.get, isDim: dimming.isDim });
  writer.append = (rec) => {
    appendRecord(rec);
    ring.push({ seq: ++seq, rec });
    const cutoff = Date.now() - RING_MS;
    while (ring.length && ring[0].rec.ts < cutoff) ring.shift();
    try { board.push(rec); } catch (e) { log(`board: ${e.message}`); }
    // Routes for the card on the board and the ones likely to be next.
    if (rec.kind === "point" && routesReady) {
      const d = board.decision();
      if (d?.chosen) routes.want(d.chosen.ac?.flight, d.chosen.ac);
      for (const c of d?.candidates || []) if (c.score >= 140) routes.want(c.ac?.flight, c.ac);
      if (d?.chosen) airlines?.want(d.chosen.ac?.flight);
      for (const c of d?.candidates || []) if (c.score >= 140) airlines?.want(c.ac?.flight);
    }
  };
  const routes = createRouteLookup({
    append: (rec) => writer.append(rec), userAgent: () => userAgent(opts), dayOf: (ts) => localDayOf(ts, opts.timezone), log,
    baseUrl: process.env.FT_ROUTE_URL || undefined, standingUrl: process.env.FT_STANDING_URL || undefined,
  });
  // The vacation profile would share the same monthly requests, so it asks none.
  const airlines = isVacation ? null : createAirlineLookup({
    append: (rec) => writer.append(rec), key: opts.aviationstack_key, file: path.join(path.dirname(dir), "skywest.json"),
    dayOf: (ts) => localDayOf(ts, opts.timezone), userAgent: () => userAgent(opts), log,
    baseUrl: process.env.FT_AIRLINE_URL || undefined,
  });
  restoreRoutes().catch((e) => log(`routes: could not reload today's: ${e.message}`)).finally(() => { routesReady = true; });
  async function restoreRoutes() {
    const [start, end] = localDayBounds(localDayOf(Date.now(), opts.timezone), opts.timezone);
    const found = [];
    for (const f of utcHourFiles(dir, start, end)) {
      try { await fs.access(f); } catch { continue; }
      for await (const rec of readRecords(f)) if (rec.kind === "route" || rec.kind === "airline") found.push(rec);
    }
    const kept = airlines?.restore(found) ?? [];
    restored = [...routes.restore(found), ...kept];
    for (const rec of restored) board.push(rec);
    if (restored.length) log(`routes: ${restored.length - kept.length} reloaded from today's recordings`);
  }
  const stats = {
    version: VERSION,
    started: new Date().toISOString(),
    point: { ok: 0, err: 0, aircraft: 0 },
    mil: { ok: 0, err: 0, aircraft: 0, raw: 0, nearestNm: null, nearest: null },
    bySource: {},
    cooldowns: {},
    lastOk: null,
    lastError: null,
    recordings: null,
  };
  const ctrl = new AbortController();

  log(
    `flight tracker recorder ${VERSION}: sources=${sourceOrder(opts).join(",")}` +
      `${opts.adsblol_api_key ? " (adsb.lol key set)" : ""} radius=${opts.radius_nm}nm ` +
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
    stats.cooldowns = Object.fromEntries(
      [...cooldowns].map(([k, v]) => [k, { until: new Date(v.until).toISOString(), reason: v.reason }])
    );
    await fs.writeFile(statusPath, JSON.stringify(stats, null, 2)).catch(() => {});
  }

  const flushTimer = setInterval(() => housekeeping(false).catch((e) => log(`flush error: ${e.message}`)), FLUSH_MS);
  const retentionTimer = setInterval(() => housekeeping(true).catch((e) => log(`retention error: ${e.message}`)), RETENTION_CHECK_MS);
  const summaryTimer = setInterval(() => {
    const mb = (writer.bytesWritten / 1024 / 1024).toFixed(2);
    log(
      `summary: point ok=${stats.point.ok} err=${stats.point.err}, ` +
        `mil ok=${stats.mil.ok} err=${stats.mil.err} (kept ${stats.mil.aircraft} of ${stats.mil.raw} military positions; nearest since start ${stats.mil.nearestNm ?? "?"}nm ${stats.mil.nearest ?? ""}), ` +
        `by source ${JSON.stringify(stats.bySource)}, written this run=${mb}MB`
    );
  }, SUMMARY_MS);

  let stopping = false;
  const stop = async (sig) => {
    if (stopping) return;
    stopping = true;
    log(`${sig}: flushing and exiting`);
    ctrl.abort();
    vacation?.stop();
    clearInterval(flushTimer);
    clearInterval(retentionTimer);
    clearInterval(summaryTimer);
    await housekeeping(false).catch(() => {});
    process.exit(0);
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));

  // Daily digests: today every hour, plus yesterday shortly after midnight.
  (isVacation ? vacationHome(opts, log) : loadHome(log)).then(async (home) => {
    const v = buildView(opts, home, log);
    if (v && !isVacation) {
      const hwt = await loadHeyWhatsThat(opts, log);
      if (hwt) {
        const site = Number.isFinite(hwt.elev_amsl) ? hwt.elev_amsl : home.elevM;
        const r = horizonFromRings(v, hwt.rings, site);
        if (r) {
          // Measured terrain wins; a hand-drawn line fills any gaps.
          v.horizon = r.horizon.map((x, d) => (x !== null ? x : v.horizon?.[d] ?? null));
          const covered = r.horizon.filter((x) => x !== null);
          const inMain = r.horizon.filter((x, d) => x !== null && v.main && (v.main[0] <= v.main[1] ? d >= v.main[0] && d <= v.main[1] : d >= v.main[0] || d <= v.main[1]));
          log(`skyline: HeyWhatsThat covers ${covered.length} bearings (ring altitudes read as above ${r.ref}, ` +
              `rings agree within ${r.spread.toFixed(2)}°); main view ${Math.min(...inMain).toFixed(2)}° to ${Math.max(...inMain).toFixed(2)}°`);
        }
      }
    }
    view = v;
  });
  startServer({
    port: Number(process.env.FT_PORT) || 8099, opts, dir, writer, ring,
    getView: () => view, version: VERSION, log, logos, getSlot: slot.get,
    profile: isVacation ? "vacation" : "home",
    vacationPort: !isVacation && vacationValid(opts) ? VACATION_PORT : null,
    vacationName: opts.vacation_name || "Vacation",
  });
  if (!isVacation) startBoardServer({ port: Number(process.env.FT_BOARD_PORT) || 8098, board, tz: opts.timezone, log, watch: createBoardWatch({ file: path.join(path.dirname(opts.output_dir), "board.log"), log }) });
  let digesting = false;
  async function digests(includeYesterday) {
    if (digesting) return;
    digesting = true;
    try {
      const now = Date.now();
      const days = [localDayOf(now, opts.timezone)];
      if (includeYesterday) days.unshift(localDayOf(now - 24 * 3_600_000, opts.timezone));
      for (const day of days) {
        await writer.flush();
        const t0 = Date.now();
        const dg = await writeDigest({ recordingsDir: dir, digestsDir: opts.digest_dir, day, tz: opts.timezone, view });
        log(`digest ${day}: ${dg.totals.tracks} tracks, ${dg.totals.military} military, ` +
            `${dg.totals.arrivals} COS arrivals` +
            (dg.view ? `, ${dg.view.inView} in window view (+${dg.view.rareCount} rare)` : ", no window view") +
            ` (${Date.now() - t0} ms)`);
      }
    } catch (e) {
      log(`digest error: ${e.stack || e.message}`);
    } finally {
      digesting = false;
    }
  }
  const DIGEST_MS = Number(process.env.FT_DIGEST_MS) || 60 * 60_000;
  setTimeout(() => digests(true), Number(process.env.FT_DIGEST_DELAY_MS) || 60_000);
  setInterval(() => {
    digests(localHourOf(Date.now(), opts.timezone) < 2);
  }, DIGEST_MS);

  await housekeeping(true);
  const loops = [pollLoop("point", opts, writer, stats, ctrl.signal)];
  if (opts.mil_poll_seconds > 0) loops.push(pollLoop("mil", opts, writer, stats, ctrl.signal));
  loops.push(weatherLoop(opts, writer, stats, ctrl.signal));
  loops.push(upperAirLoop(opts, writer, stats, ctrl.signal));
  await Promise.all(loops);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    log(`fatal: ${e.stack || e.message}`);
    process.exit(1);
  });
}
