// Daily digest: turns a local day's recordings into a readable summary.
//
// Reads <recordings>/YYYY-MM-DD/HH.ndjson.gz (UTC hours) covering one local
// day, stitches snapshots into per-aircraft tracks, and writes
//   <digests>/YYYY-MM-DD.md    human-readable
//   <digests>/YYYY-MM-DD.json  same data for code
//
// Reference points are public landmarks (no home location here).

import { wxState } from "./shared/weather.mjs";
import { createReadStream, promises as fs } from "node:fs";
import { createGunzip } from "node:zlib";
import readline from "node:readline";
import path from "node:path";
import { windowFor } from "./shared/geo.mjs";

export const PLACES = {
  // Approximate centre of the cadet area / airfield complex; a 3 nm circle
  // covers the cadet area, Falcon Stadium and the USAFA airfield.
  usafa: { name: "USAFA", lat: 38.995, lon: -104.86 },
  // COS airport reference point, field elevation ~6,187 ft MSL.
  cos: { name: "COS", lat: 38.8058, lon: -104.7008, elevFt: 6187 },
};

const TRACK_GAP_MS = 30 * 60_000; // same hex after this long = new track
const SNAPSHOT_GAP_MS = 2 * 60_000; // coverage gaps worth reporting
const USAFA_NEAR_NM = 3;
const COS_NEAR_NM = 2.5;
const COS_LOW_FT = 7600; // ~1,400 ft above field: on short final / initial climb

// ---------- time zone helpers ----------

function tzOffsetMs(utcMs, tz) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(utcMs)).map((p) => [p.type, p.value])
  );
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
  if (!Number.isFinite(asUtc)) throw new Error(`cannot resolve time zone ${tz}`);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** UTC ms bounds [start, end) of local calendar day `day` (YYYY-MM-DD) in `tz`. */
export function localDayBounds(day, tz) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`bad day "${day}"`);
  const [y, m, d] = day.split("-").map(Number);
  const startOf = (Y, M, D) => {
    const guess = Date.UTC(Y, M - 1, D);
    let t = guess - tzOffsetMs(guess, tz);
    t = guess - tzOffsetMs(t, tz); // settle across DST changes
    return t;
  };
  return [startOf(y, m, d), startOf(y, m, d + 1)];
}

// Locale-independent on purpose: Alpine's Node may ship without full ICU
// locale data, so "en-CA" style YYYY-MM-DD formatting can't be relied on.
export function localDayOf(utcMs, tz) {
  return new Date(utcMs + tzOffsetMs(utcMs, tz)).toISOString().slice(0, 10);
}

export function localHourOf(utcMs, tz) {
  return new Date(utcMs + tzOffsetMs(utcMs, tz)).getUTCHours();
}

function fmtTime(ms, tz) {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(ms));
}

// ---------- geometry ----------

export function distanceNm(lat1, lon1, lat2, lon2) {
  const R = 3440.065;
  const r = (x) => (x * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 +
    Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lon2 - lon1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function bearingDeg(lat1, lon1, lat2, lon2) {
  const r = (x) => (x * Math.PI) / 180;
  const y = Math.sin(r(lon2 - lon1)) * Math.cos(r(lat2));
  const x = Math.cos(r(lat1)) * Math.sin(r(lat2)) - Math.sin(r(lat1)) * Math.cos(r(lat2)) * Math.cos(r(lon2 - lon1));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** "45-90" -> [45, 90]; wraps through north if the first number is larger ("330-20"). */
export function parseWedge(spec) {
  const m = /^\s*(\d{1,3}(?:\.\d+)?)\s*-\s*(\d{1,3}(?:\.\d+)?)\s*$/.exec(spec || "");
  if (!m) return null;
  return [Number(m[1]) % 360, Number(m[2]) % 360];
}

export function inWedge(az, wedge) {
  if (!wedge) return false;
  const [a, b] = wedge;
  return a <= b ? az >= a && az <= b : az >= a || az <= b;
}

const EARTH_EFFECTIVE_M = 6371000 * (7 / 6); // standard refraction

/**
 * Where an aircraft appears from the observer: compass bearing, angle above
 * the horizon (with earth curvature and refraction), and ground distance.
 */
export function lookAngles(view, lat, lon, altFtMsl) {
  const nm = distanceNm(view.home.lat, view.home.lon, lat, lon);
  const d = nm * 1852;
  const h = altFtMsl * 0.3048 - (view.home.elevM + view.heightM);
  const el = (Math.atan2(h - (d * d) / (2 * EARTH_EFFECTIVE_M), d) * 180) / Math.PI;
  return { az: bearingDeg(view.home.lat, view.home.lon, lat, lon), el, nm };
}

function compassWord(az) {
  const names = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  return names[Math.round(az / 22.5) % 16];
}

/** Runway end an aircraft is lined up with, from its track (COS: 17L/R-35L/R, 13-31). */
export function cosRunway(trackDeg) {
  if (typeof trackDeg !== "number") return "?";
  const options = [[350, "35"], [170, "17"], [130, "13"], [310, "31"]];
  let best = "?", bestDiff = 25; // must be within 25 degrees to count
  for (const [hdg, name] of options) {
    const diff = Math.abs(((trackDeg - hdg + 540) % 360) - 180);
    if (diff < bestDiff) { bestDiff = diff; best = name; }
  }
  return best;
}

// ---------- reading ----------

export async function* readRecords(file) {
  let stream;
  try {
    stream = createReadStream(file).pipe(createGunzip());
  } catch {
    return;
  }
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (!line) continue;
      try { yield JSON.parse(line); } catch { /* torn last line after a crash */ }
    }
  } catch {
    // Truncated gzip member (power loss mid-write): keep what was read.
  }
}

export function utcHourFiles(dir, startMs, endMs) {
  const files = [];
  for (let t = startMs - (startMs % 3_600_000); t < endMs; t += 3_600_000) {
    const iso = new Date(t).toISOString();
    files.push(path.join(dir, iso.slice(0, 10), `${iso.slice(11, 13)}.ndjson.gz`));
  }
  return files;
}

// ---------- track building ----------

function newTrack(ac, ts) {
  return {
    hex: ac.hex,
    callsigns: new Set(),
    reg: ac.r, type: ac.t, op: ac.ownOp,
    mil: (ac.dbFlags & 1) === 1,
    first: ts, last: ts, points: 0,
    minAlt: null, maxAlt: null,
    usafa: null, // {nm, ts, alt}
    cos: null,   // {nm, ts, alt}
    cosEvent: null, // {kind: "arrival"|"departure"|"overflight-low", ts, runway}
    emergency: new Set(),
    vis: { main: null, rare: null }, // {first, last, best: {ts, az, el, nm, alt}}
    _prevAlt: null,
  };
}

function noteVisible(slot, ts, look, alt) {
  const best = { ts, az: look.az, el: look.el, nm: look.nm, alt };
  if (!slot) return { first: ts, last: ts, best };
  slot.last = ts;
  if (look.el > slot.best.el) slot.best = best;
  return slot;
}

function updateTrack(tr, ac, ts, view) {
  tr.last = ts;
  tr.points++;
  if (ac.flight) tr.callsigns.add(ac.flight);
  tr.reg ??= ac.r; tr.type ??= ac.t; tr.op ??= ac.ownOp;
  if ((ac.dbFlags & 1) === 1) tr.mil = true;
  if (ac.squawk && ["7500", "7600", "7700"].includes(ac.squawk)) tr.emergency.add(`squawk ${ac.squawk}`);
  if (ac.emergency && ac.emergency !== "none") tr.emergency.add(ac.emergency);

  const onGround = ac.alt_baro === "ground";
  const alt = onGround ? (PLACES.cos.elevFt) : typeof ac.alt_baro === "number" ? ac.alt_baro : null;
  if (alt !== null && !onGround) {
    tr.minAlt = tr.minAlt === null ? alt : Math.min(tr.minAlt, alt);
    tr.maxAlt = tr.maxAlt === null ? alt : Math.max(tr.maxAlt, alt);
  }

  const lat = ac.lat ?? ac.lastPosition?.lat;
  const lon = ac.lon ?? ac.lastPosition?.lon;
  if (typeof lat === "number" && typeof lon === "number") {
    const dU = distanceNm(lat, lon, PLACES.usafa.lat, PLACES.usafa.lon);
    if (!tr.usafa || dU < tr.usafa.nm) tr.usafa = { nm: dU, ts, alt: onGround ? "ground" : alt };
    const dC = distanceNm(lat, lon, PLACES.cos.lat, PLACES.cos.lon);
    if (!tr.cos || dC < tr.cos.nm) tr.cos = { nm: dC, ts, alt: onGround ? "ground" : alt };

    // Window visibility: prefer geometric altitude (GPS, roughly MSL) over
    // pressure altitude, which drifts with the weather.
    const altMsl = typeof ac.alt_geom === "number" ? ac.alt_geom : onGround ? null : alt;
    if (view && altMsl !== null) {
      const look = lookAngles(view, lat, lon, altMsl);
      const win = windowFor(view, look, ac, altMsl, ts);
      if (win === "main") tr.vis.main = noteVisible(tr.vis.main, ts, look, altMsl);
      else if (win === "rare") tr.vis.rare = noteVisible(tr.vis.rare, ts, look, altMsl);
    }

    // COS arrival / departure: low and close to the field.
    if (!tr.cosEvent && dC <= COS_NEAR_NM && (onGround || (alt !== null && alt <= COS_LOW_FT))) {
      const rate = ac.baro_rate ?? ac.geom_rate;
      let kind = null;
      if (onGround) kind = tr._prevAlt !== null && tr._prevAlt > PLACES.cos.elevFt + 300 ? "arrival" : null;
      else if (typeof rate === "number" && rate < -150) kind = "arrival";
      else if (typeof rate === "number" && rate > 150) kind = "departure";
      else if (tr._prevAlt !== null && alt !== null) kind = alt < tr._prevAlt - 50 ? "arrival" : alt > tr._prevAlt + 50 ? "departure" : null;
      if (kind) tr.cosEvent = { kind, ts, runway: onGround ? "?" : cosRunway(ac.track) };
    }
  }
  if (alt !== null && !onGround) tr._prevAlt = alt;
}

export async function buildDigest({ recordingsDir, day, tz, view = null }) {
  const [start, end] = localDayBounds(day, tz);
  const live = new Map(); // hex -> current track
  const done = [];
  let snapshots = 0, milSnapshots = 0, firstTs = null, lastTs = null;
  const gaps = [];
  const hourly = new Array(24).fill(0);
  const sources = {};
  let wxStations = null; // latest weather report seen while reading

  for (const f of utcHourFiles(recordingsDir, start, end)) {
    try { await fs.access(f); } catch { continue; }
    for await (const rec of readRecords(f)) {
      if (rec.ts < start || rec.ts >= end) continue;
      if (rec.kind === "wx") { wxStations = rec.stations; continue; }
      if (rec.kind === "point") {
        snapshots++;
        sources[rec.src] = (sources[rec.src] || 0) + 1;
        if (lastTs !== null && rec.ts - lastTs > SNAPSHOT_GAP_MS) gaps.push([lastTs, rec.ts]);
        firstTs ??= rec.ts;
        lastTs = rec.ts;
      } else {
        milSnapshots++;
      }
      const wx = view && wxStations ? wxState(wxStations, rec.ts) : null;
      const recView = wx ? { ...view, wx } : view;
      for (const ac of rec.ac || []) {
        if (!ac.hex) continue;
        let tr = live.get(ac.hex);
        if (tr && rec.ts - tr.last > TRACK_GAP_MS) { done.push(tr); tr = null; }
        if (!tr) {
          tr = newTrack(ac, rec.ts);
          live.set(ac.hex, tr);
          if (rec.kind === "point") {
            hourly[localHourOf(rec.ts, tz)]++;
          }
        }
        updateTrack(tr, ac, rec.ts, recView);
      }
    }
  }
  done.push(...live.values());

  const tracks = done.map((t) => ({
    hex: t.hex,
    callsign: [...t.callsigns].join("/") || null,
    reg: t.reg ?? null, type: t.type ?? null, operator: t.op ?? null,
    military: t.mil,
    // A military-flagged aircraft on a civil (N-number) registration is most
    // often Civil Air Patrol; keep them apart so they don't drown out real
    // military traffic.
    civilRegMilitary: t.mil && typeof t.reg === "string" && /^N\d/.test(t.reg),
    first: t.first, last: t.last, points: t.points,
    minAlt: t.minAlt, maxAlt: t.maxAlt,
    usafa: t.usafa && { ...t.usafa, nm: Math.round(t.usafa.nm * 10) / 10 },
    cos: t.cos && { ...t.cos, nm: Math.round(t.cos.nm * 10) / 10 },
    cosEvent: t.cosEvent,
    emergency: [...t.emergency],
    visible: (() => {
      const v = t.vis.main ? { zone: "main", ...t.vis.main } : t.vis.rare ? { zone: "rare", ...t.vis.rare } : null;
      if (!v) return null;
      const b = v.best;
      return { ...v, best: { ...b, az: Math.round(b.az), el: Math.round(b.el * 10) / 10, nm: Math.round(b.nm * 10) / 10 } };
    })(),
  }));

  const byFirst = (a, b) => a.first - b.first;
  const military = tracks.filter((t) => t.military && !t.civilRegMilitary).sort(byFirst);
  const civilMil = tracks.filter((t) => t.civilRegMilitary).sort(byFirst);
  const usafaLow = tracks
    .filter((t) => !t.military && t.usafa && t.usafa.nm <= USAFA_NEAR_NM && typeof t.usafa.alt === "number" && t.usafa.alt < 11000)
    .sort(byFirst);
  const arrivals = tracks.filter((t) => t.cosEvent?.kind === "arrival").sort((a, b) => a.cosEvent.ts - b.cosEvent.ts);
  const departures = tracks.filter((t) => t.cosEvent?.kind === "departure").sort((a, b) => a.cosEvent.ts - b.cosEvent.ts);
  const emergencies = tracks.filter((t) => t.emergency.length).sort(byFirst);

  const byVisible = (a, b) => a.visible.first - b.visible.first;
  const inView = tracks.filter((t) => t.visible?.zone === "main").sort(byVisible);
  const rareView = tracks.filter((t) => t.visible?.zone === "rare").sort(byVisible);
  const arrivalsInView = {};
  for (const t of arrivals) {
    const k = `landing ${t.cosEvent.runway}`;
    arrivalsInView[k] ??= { seen: 0, total: 0 };
    arrivalsInView[k].total++;
    if (t.visible?.zone === "main") arrivalsInView[k].seen++;
  }

  const runwayCounts = {};
  for (const t of [...arrivals, ...departures]) {
    const k = `${t.cosEvent.kind === "arrival" ? "landing" : "departing"} ${t.cosEvent.runway}`;
    runwayCounts[k] = (runwayCounts[k] || 0) + 1;
  }
  const typeCounts = {};
  for (const t of tracks) if (t.type) typeCounts[t.type] = (typeCounts[t.type] || 0) + 1;

  return {
    day, tz, generated: Date.now(),
    coverage: { firstTs, lastTs, snapshots, milSnapshots, gaps, sources },
    totals: { tracks: tracks.length, military: military.length, civilRegMilitary: civilMil.length, arrivals: arrivals.length, departures: departures.length },
    hourlyNewAircraft: hourly,
    runwayCounts,
    typeCounts,
    view: view && {
      main: view.main, rare: view.rare, minEl: view.minEl, maxEl: view.maxEl, maxNm: view.maxNm,
      horizonDeg: view.horizon ? view.horizon.filter((x) => x !== null).length : 0,
      inView: inView.length, rareCount: rareView.length, arrivalsInView,
    },
    military, civilMil, usafaLow, arrivals, departures, emergencies, inView, rareView,
  };
}

// ---------- rendering ----------

function altStr(a) {
  if (a === "ground") return "on ground";
  if (typeof a !== "number") return "?";
  return `${a.toLocaleString("en-US")} ft`;
}

function who(t) {
  return [...new Set([t.callsign, t.reg, t.type].filter(Boolean))].join(" · ") || t.hex;
}

export function renderMarkdown(dg) {
  const tz = dg.tz;
  const T = (ms) => fmtTime(ms, tz);
  const L = [];
  const dayName = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" })
    .format(new Date(`${dg.day}T12:00:00Z`));
  L.push(`# Flight digest: ${dayName}`, "");
  const c = dg.coverage;
  if (!c.snapshots) {
    L.push("No recordings for this day yet.");
    return L.join("\n") + "\n";
  }
  L.push(
    `Recorded ${T(c.firstTs)} to ${T(c.lastTs)} (${tz}), ${c.snapshots.toLocaleString("en-US")} snapshots ` +
      `via ${Object.entries(c.sources).map(([k, v]) => `${k} ${v}`).join(", ")}. ` +
      `${dg.totals.tracks} aircraft tracks.`
  );
  L.push(c.gaps.length
    ? `Gaps over 2 min: ${c.gaps.map(([a, b]) => `${T(a)} to ${T(b)}`).join("; ")}.`
    : "No gaps over 2 minutes.");
  L.push("");

  L.push(`## Military (${dg.military.length})`, "");
  if (dg.military.length) {
    L.push("| Seen | Aircraft | Operator | Closest to USAFA | Closest to COS | Alt range |", "|---|---|---|---|---|---|");
    for (const t of dg.military) {
      L.push(`| ${T(t.first)}–${T(t.last)} | ${who(t)} | ${t.operator ?? ""} | ` +
        `${t.usafa ? `${t.usafa.nm} nm at ${T(t.usafa.ts)}, ${altStr(t.usafa.alt)}` : "?"} | ` +
        `${t.cos ? `${t.cos.nm} nm at ${T(t.cos.ts)}` : "?"} | ${altStr(t.minAlt)} – ${altStr(t.maxAlt)} |`);
    }
  } else L.push("None within range.");
  L.push("");

  if (dg.view) {
    const v = dg.view;
    const w = (x) => (x ? `${x[0]}–${x[1]}°` : "none");
    L.push(`## Visible from the window (${dg.inView.length}, plus ${dg.rareView.length} rare)`, "",
      `_Main view ${w(v.main)}, rare ${w(v.rare)}; above ${v.horizonDeg ? `the measured skyline (${v.horizonDeg}° of bearings) or ` : ""}${v.minEl}°, below ${v.maxEl}°; within ${v.maxNm} nm. ` +
      `"Height" is the highest it appeared above the horizon._`, "");
    const arr = Object.entries(v.arrivalsInView);
    if (arr.length) L.push(`COS arrivals in view: ${arr.map(([k, x]) => `${k}: ${x.seen} of ${x.total}`).join(", ")}.`, "");
    const row = (t) => {
      const b = t.visible.best;
      const dur = Math.round((t.visible.last - t.visible.first) / 60000);
      const note = [t.military && !t.civilRegMilitary ? "**military**" : t.civilRegMilitary ? "mil-flagged civil" : "",
        t.cosEvent ? `COS ${t.cosEvent.kind} ${t.cosEvent.runway}` : "", t.emergency.length ? `**${t.emergency.join(", ")}**` : ""]
        .filter(Boolean).join(", ");
      return `| ${T(t.visible.first)}${dur ? ` (${dur} min)` : ""} | ${who(t)} | ${compassWord(b.az)} ${b.az}° | ` +
        `${b.el}° | ${b.nm} nm | ${altStr(b.alt)} | ${note} |`;
    };
    if (dg.inView.length) {
      L.push("| In view | Aircraft | Direction | Height | Distance | Altitude | Note |", "|---|---|---|---|---|---|---|");
      for (const t of dg.inView.slice(0, 40)) L.push(row(t));
      if (dg.inView.length > 40) L.push(`| …and ${dg.inView.length - 40} more | | | | | | |`);
    } else L.push("Nothing in view.");
    L.push("");
    if (dg.rareView.length) {
      L.push("Rare view (second window):", "", "| In view | Aircraft | Direction | Height | Distance | Altitude | Note |", "|---|---|---|---|---|---|---|");
      for (const t of dg.rareView.slice(0, 15)) L.push(row(t));
      if (dg.rareView.length > 15) L.push(`| …and ${dg.rareView.length - 15} more | | | | | | |`);
      L.push("");
    }
  } else {
    L.push("## Visible from the window", "", "_Home location unavailable; section skipped._", "");
  }

  L.push(`## Military-flagged, civil registration (${dg.civilMil.length})`, "",
    "_Civil-registered aircraft flagged military, such as the USAF Aero Club or Civil Air Patrol. Kept separate so they don't crowd out real military traffic._", "");
  for (const t of dg.civilMil) {
    L.push(`- ${T(t.first)}–${T(t.last)} ${who(t)}${t.operator ? ` (${t.operator})` : ""}: ` +
      `closest to USAFA ${t.usafa?.nm ?? "?"} nm, to COS ${t.cos?.nm ?? "?"} nm`);
  }
  if (!dg.civilMil.length) L.push("None.");
  L.push("");

  L.push(`## Low and close to USAFA, non-military (${dg.usafaLow.length})`, "",
    `_Within ${USAFA_NEAR_NM} nm of the Academy below 11,000 ft MSL (includes airfield pattern traffic)._`, "");
  for (const t of dg.usafaLow.slice(0, 25)) {
    L.push(`- ${T(t.usafa.ts)} ${who(t)}: ${t.usafa.nm} nm, ${altStr(t.usafa.alt)}`);
  }
  if (dg.usafaLow.length > 25) L.push(`- …and ${dg.usafaLow.length - 25} more`);
  if (!dg.usafaLow.length) L.push("None.");
  L.push("");

  const n = (k, w) => `${k} ${w}${k === 1 ? "" : "s"}`;
  L.push(`## COS: ${n(dg.arrivals.length, "arrival")}, ${n(dg.departures.length, "departure")}`, "");
  const rc = Object.entries(dg.runwayCounts).sort((a, b) => b[1] - a[1]);
  if (rc.length) L.push(`Runway use: ${rc.map(([k, v]) => `${k} ×${v}`).join(", ")}.`, "");
  if (dg.arrivals.length) {
    L.push("| Landed | Aircraft | Runway |", "|---|---|---|");
    for (const t of dg.arrivals) L.push(`| ${T(t.cosEvent.ts)} | ${who(t)} | ${t.cosEvent.runway} |`);
    L.push("");
  }

  L.push(`## Emergencies (${dg.emergencies.length})`, "");
  for (const t of dg.emergencies) L.push(`- ${T(t.first)} ${who(t)}: ${t.emergency.join(", ")}`);
  if (!dg.emergencies.length) L.push("None.");
  L.push("");

  L.push("## Busiest hours (new aircraft)", "");
  const hours = dg.hourlyNewAircraft.map((n, h) => [h, n]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]).slice(0, 5);
  L.push(hours.map(([h, n]) => `${((h + 11) % 12) + 1}${h < 12 ? "am" : "pm"} (${n})`).join(", ") || "n/a", "");

  L.push("## Types seen", "");
  const types = Object.entries(dg.typeCounts).sort((a, b) => b[1] - a[1]);
  L.push(types.slice(0, 30).map(([t, n]) => `${t} ×${n}`).join(", "));
  const singles = types.filter(([, n]) => n === 1).map(([t]) => t);
  if (singles.length) L.push("", `Seen once: ${singles.join(", ")}`);
  L.push("");
  return L.join("\n");
}

export async function writeDigest({ recordingsDir, digestsDir, day, tz, view = null }) {
  const dg = await buildDigest({ recordingsDir, day, tz, view });
  await fs.mkdir(digestsDir, { recursive: true });
  await fs.writeFile(path.join(digestsDir, `${day}.md`), renderMarkdown(dg));
  await fs.writeFile(path.join(digestsDir, `${day}.json`), JSON.stringify(dg));
  return dg;
}
