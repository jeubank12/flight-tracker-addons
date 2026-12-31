// HTTP server for the Home Assistant sidebar panel (Ingress).
//
// Serves the preview page, the shared board modules, and the recorded data
// they replay. Only Home Assistant's Ingress proxy may connect, so the home
// location in /api/config is visible only to signed-in Home Assistant users.

import http from "node:http";
import { createGzip } from "node:zlib";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { localDayBounds, localDayOf, readRecords, utcHourFiles } from "./digest.mjs";
import { lookAngles, windowFor, seeRangeNm, distanceNm, bearingDeg, PLACES } from "./shared/geo.mjs";
import { decide, scoreAircraft, DEFAULT_TUNING } from "./shared/ranker.mjs";
import { buildSnapshots, switchStats } from "./shared/snapshots.mjs";
import { composite, decodeFrame } from "./shared/boardfeed.mjs";
import { W, H } from "./shared/board.mjs";
import { encodePng } from "./png.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INGRESS_IPS = new Set(["172.30.32.2", "::ffff:172.30.32.2"]);

function send(res, status, body, type = "application/json", extra = {}) {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", ...extra });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

export function startServer({ port, opts, dir, writer, ring, getView, version, log, logos = null, getSlot = () => null, profile = "home", vacationPort = null, vacationName = null }) {
  const allowAny = process.env.FT_ALLOW_ANY === "1"; // tests only
  // The vacation recorder listens on loopback only; the home server is its
  // sole client, after Ingress has already checked the request.
  const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
  const allowed = (ip) => (profile === "vacation" ? LOOPBACK.has(ip) : INGRESS_IPS.has(ip));

  function proxyVacation(req, res, rest) {
    if (!vacationPort) return send(res, 404, "<p>Vacation recording is off. Turn it on in the add-on options.</p>", "text/html; charset=utf-8");
    const up = http.request({ host: "127.0.0.1", port: vacationPort, path: rest, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${vacationPort}` } }, (r) => {
      res.writeHead(r.statusCode || 502, r.headers);
      r.pipe(res);
    });
    up.on("error", () => { if (!res.headersSent) send(res, 503, "<p>Vacation recorder is starting; try again in a few seconds.</p>", "text/html; charset=utf-8"); else res.end(); });
    req.pipe(up);
  }

  async function listDays() {
    const days = new Set([localDayOf(Date.now(), opts.timezone)]);
    try {
      for (const f of await fs.readdir(opts.digest_dir)) {
        const m = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(f);
        if (m) days.add(m[1]);
      }
    } catch {}
    return [...days].sort().reverse();
  }

  async function streamDay(res, day) {
    const [start, end] = localDayBounds(day, opts.timezone);
    await writer.flush();
    res.writeHead(200, { "Content-Type": "application/x-ndjson", "Content-Encoding": "gzip", "Cache-Control": "no-store" });
    const gz = createGzip({ level: 4 });
    gz.pipe(res);
    for (const f of utcHourFiles(dir, start, end)) {
      try { await fs.access(f); } catch { continue; }
      for await (const rec of readRecords(f)) {
        if (rec.ts < start || rec.ts >= end) continue;
        if (!gz.write(JSON.stringify(rec) + "\n")) await new Promise((r) => gz.once("drain", r));
      }
    }
    gz.end();
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!allowAny && !allowed(req.socket.remoteAddress)) return send(res, 403, { error: "ingress only" });
      const url = new URL(req.url, "http://x");
      const p = url.pathname;

      if (profile === "home" && (p === "/vacation" || p.startsWith("/vacation/"))) {
        if (p === "/vacation") { res.writeHead(302, { Location: "vacation/" }); return res.end(); }
        return proxyVacation(req, res, p.slice("/vacation".length) + url.search);
      }

      if (p === "/favicon.ico") { res.writeHead(204); return res.end(); }
      if (p === "/" || p === "/index.html") {
        return send(res, 200, await fs.readFile(path.join(HERE, "ui", "index.html")), "text/html; charset=utf-8");
      }
      const mod = /^\/shared\/([a-z0-9]+\.mjs)$/.exec(p);
      if (mod) {
        return send(res, 200, await fs.readFile(path.join(HERE, "shared", mod[1])), "text/javascript; charset=utf-8");
      }
      if (p === "/api/logos") return send(res, 200, logos ? logos.toJSON() : {});
      if (p === "/api/config") {
        const v = getView();
        return send(res, 200, {
          version, tz: opts.timezone, pollSeconds: opts.poll_seconds,
          profile, profileName: profile === "vacation" ? vacationName : null, vacation: vacationPort ? { name: vacationName } : null,
          view: v && { home: v.home, main: v.main, rare: v.rare, minEl: v.minEl, maxEl: v.maxEl, maxNm: v.maxNm, heightM: v.heightM, sightFtPerMile: v.sightFtPerMile, nightSightNm: v.nightSightNm, upDeg: v.upDeg, outside: v.outside, outsideMinEl: v.outsideMinEl, windowTopDeg: v.windowTopDeg, highMinEl: v.highMinEl, sunDeg: v.sunDeg, contrailNm: v.contrailNm, contrailSunDeg: v.contrailSunDeg, contrailFloorFt: v.contrailFloorFt, contrailMaxTempC: v.contrailMaxTempC, horizon: v.horizon || null },
        });
      }
      if (p === "/api/upperair") {
        // Diagnostic: hourly temperature and humidity near airliner altitudes
        // (Open-Meteo), for judging whether contrails would form. ?days=N back.
        const days = Math.max(0, Math.min(30, Number(url.searchParams.get("days")) || 0));
        const lv = [200, 250, 300].flatMap((l) => [`temperature_${l}hPa`, `relative_humidity_${l}hPa`]).join(",");
        const q = `latitude=${opts.center_lat}&longitude=${opts.center_lon}&hourly=${lv}&past_days=${days}&forecast_days=1&timezone=${encodeURIComponent(opts.timezone)}`;
        try {
          const r = await fetch(`https://api.open-meteo.com/v1/forecast?${q}`, { signal: AbortSignal.timeout(15_000) });
          return send(res, r.status, await r.json());
        } catch (e) {
          return send(res, 502, { error: e.message });
        }
      }
      if (p === "/api/days") return send(res, 200, { days: await listDays() });
      if (p === "/api/day") {
        const day = url.searchParams.get("day") || "";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return send(res, 400, { error: "day=YYYY-MM-DD required" });
        return await streamDay(res, day);
      }
      if (p === "/api/fast") {
        // Diagnostic: fast, low targets near the Academy, the signature of
        // military jets that don't broadcast (civil traffic must stay under
        // 250 kt below 10,000 ft). ?day=YYYY-MM-DD[&minKt=250][&maxAlt=18000][&nm=40]
        const day = url.searchParams.get("day") || "";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return send(res, 400, { error: "day=YYYY-MM-DD required" });
        const minKt = Number(url.searchParams.get("minKt")) || 250;
        const maxAlt = Number(url.searchParams.get("maxAlt")) || 18000;
        const maxNm = Number(url.searchParams.get("nm")) || 40;
        const [start, end] = localDayBounds(day, opts.timezone);
        const tracks = new Map();
        const tod = (ts) => new Date(ts).toLocaleTimeString("en-GB", { timeZone: opts.timezone });
        for (const f of utcHourFiles(dir, start, end)) {
          try { await fs.access(f); } catch { continue; }
          for await (const rec of readRecords(f)) {
            if (rec.kind !== "point" || rec.ts < start || rec.ts >= end) continue;
            for (const ac of rec.ac || []) {
              const alt = typeof ac.alt_baro === "number" ? ac.alt_baro : null;
              if (alt === null || alt > maxAlt || typeof ac.lat !== "number" || !(ac.gs >= minKt)) continue;
              const d = distanceNm(ac.lat, ac.lon, PLACES.usafa.lat, PLACES.usafa.lon);
              if (d > maxNm) continue;
              const t = tracks.get(ac.hex) || { hex: ac.hex, flight: (ac.flight || "").trim(), t: ac.t || null, src: ac.type || null,
                mil: ((ac.dbFlags ?? 0) & 1) === 1, n: 0, minNm: Infinity, minAlt: Infinity, maxKt: 0, fixes: [] };
              t.n++; t.minNm = Math.min(t.minNm, +d.toFixed(1)); t.minAlt = Math.min(t.minAlt, alt); t.maxKt = Math.max(t.maxKt, Math.round(ac.gs));
              if (!t.fixes.length || rec.ts - t.fixes.at(-1).ts >= 30_000) t.fixes.push({ ts: rec.ts, time: tod(rec.ts), alt, kt: Math.round(ac.gs), trk: Math.round(ac.track ?? -1), nm: +d.toFixed(1), brgFromUsafa: Math.round(bearingDeg(PLACES.usafa.lat, PLACES.usafa.lon, ac.lat, ac.lon)) });
              tracks.set(ac.hex, t);
            }
          }
        }
        const out = [...tracks.values()].sort((a, b) => a.fixes[0].ts - b.fixes[0].ts)
          .map((t) => ({ ...t, first: t.fixes[0].time, last: t.fixes.at(-1).time, start: t.fixes[0].ts, end: t.fixes.at(-1).ts }));
        return send(res, 200, { day, minKt, maxAlt, nm: maxNm, tracks: out });
      }
      if (p === "/api/look") {
        // Diagnostic: how flights inside a lat/lon box looked from the window.
        // ?day=YYYY-MM-DD&box=minLat,maxLat,minLon,maxLon[&trk=min,max][&maxAlt=ft][&step=0.01]
        const v = getView();
        if (!v) return send(res, 503, { error: "home location not loaded" });
        const day = url.searchParams.get("day") || "";
        const box = (url.searchParams.get("box") || "").split(",").map(Number);
        const trk = (url.searchParams.get("trk") || "0,360").split(",").map(Number);
        const maxAlt = Number(url.searchParams.get("maxAlt")) || 60000;
        const step = Number(url.searchParams.get("step")) || 0.01;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || box.length !== 4 || box.some((x) => !Number.isFinite(x))) {
          return send(res, 400, { error: "day=YYYY-MM-DD and box=minLat,maxLat,minLon,maxLon required" });
        }
        const [start, end] = localDayBounds(day, opts.timezone);
        const flights = new Map();
        for (const f of utcHourFiles(dir, start, end)) {
          try { await fs.access(f); } catch { continue; }
          for await (const rec of readRecords(f)) {
            if (rec.kind !== "point" || rec.ts < start || rec.ts >= end) continue;
            for (const ac of rec.ac || []) {
              const alt = typeof ac.alt_geom === "number" ? ac.alt_geom : typeof ac.alt_baro === "number" ? ac.alt_baro : null;
              if (alt === null || typeof ac.lat !== "number" || typeof ac.track !== "number") continue;
              if (ac.lat < box[0] || ac.lat > box[1] || ac.lon < box[2] || ac.lon > box[3]) continue;
              const inTrk = trk[0] <= trk[1] ? ac.track >= trk[0] && ac.track <= trk[1] : ac.track >= trk[0] || ac.track <= trk[1];
              if (!inTrk || alt > maxAlt) continue;
              const key = `${(ac.flight || ac.hex).trim()}`;
              const band = Math.round(ac.lat / step);
              if (!flights.has(key)) flights.set(key, new Map());
              const m = flights.get(key);
              if (m.has(band)) continue;
              const look = lookAngles(v, ac.lat, ac.lon, alt);
              const sky = v.horizon?.[Math.round(look.az) % 360];
              m.set(band, {
                t: new Date(rec.ts).toISOString().slice(11, 19), lat: +ac.lat.toFixed(3), lon: +ac.lon.toFixed(3),
                alt: Math.round(alt), az: +look.az.toFixed(1), el: +look.el.toFixed(2), nm: +look.nm.toFixed(1),
                sky: typeof sky === "number" ? +sky.toFixed(2) : null, win: windowFor(v, look, ac, alt, rec.ts), seeNm: +seeRangeNm(v, ac, rec.ts, look).toFixed(1),
              });
            }
          }
        }
        return send(res, 200, {
          flights: [...flights].map(([flight, m]) => ({ flight, samples: [...m.values()].sort((a, b) => b.lat - a.lat) })),
        });
      }
      if (p === "/api/switches") {
        // Diagnostic: how often the board changes card / blinks over a day.
        // ?day=YYYY-MM-DD[&graceMs=..&minDwellMs=..] (graceMs=0 approximates the old behaviour)
        const day = url.searchParams.get("day") || "";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return send(res, 400, { error: "day=YYYY-MM-DD required" });
        const tuning = { ...DEFAULT_TUNING };
        for (const k of Object.keys(DEFAULT_TUNING)) if (url.searchParams.has(k)) tuning[k] = Number(url.searchParams.get(k));
        const [start, end] = localDayBounds(day, opts.timezone);
        const records = [];
        for (const f of utcHourFiles(dir, start, end)) {
          try { await fs.access(f); } catch { continue; }
          for await (const rec of readRecords(f)) if (rec.ts >= start && rec.ts < end) records.push(rec);
        }
        // &sight=N overrides the eyesight limit (ft per mile; 0 = off).
        // &trace=CALLSIGN lists how that flight scored on every poll.
        let v = getView();
        if (v && url.searchParams.has("sight")) v = { ...v, sightFtPerMile: Number(url.searchParams.get("sight")) || 1e-6 };
        const want = (url.searchParams.get("trace") || "").trim().toUpperCase();
        const trace = [];
        let prev = null;
        const decisions = buildSnapshots(records).map((snap) => {
          prev = decide(snap, v, prev, tuning);
          if (want && trace.length < 300) {
            const ac = snap.ac.find((a) => (a.flight || a.hex).trim().toUpperCase() === want);
            if (ac) {
              // Scored under the weather and contrail floor the board used.
              const seen = v && { ...v, ...(prev.wx ? { wx: prev.wx } : {}), ...(prev.contrailFloorFt ? { contrailFloorFt: prev.contrailFloorFt } : {}) };
              const c = scoreAircraft(ac, seen, snap.ts, prev.kaffLocal);
              trace.push({
                t: new Date(snap.ts).toISOString().slice(11, 19), shown: prev.chosen?.hex === ac.hex, held: !!prev.held,
                t_: ac.t, src: ac.type ?? null, seenPos: ac.seen_pos ?? null, alt: c?.alt ?? null, nm: c?.look ? +c.look.nm.toFixed(1) : null, el: c?.look ? +c.look.el.toFixed(2) : null,
                az: c?.look ? Math.round(c.look.az) : null, kind: c?.kind ?? null, score: c?.score ?? null, why: c?.reasons ?? [],
              });
            }
          }
          return prev;
        });
        // &cards=1 lists every card shown: who, type, kind, start, seconds.
        let cards;
        if (url.searchParams.get("cards")) {
          cards = [];
          for (const d of decisions) {
            const k = d.chosen?.hex || "idle", last = cards[cards.length - 1];
            if (last && last.k === k) { last.secs = Math.round((d.ts - last.ts) / 1000); continue; }
            cards.push({ k, ts: d.ts, t: new Date(d.ts).toISOString().slice(11, 19), name: (d.chosen?.ac?.flight || k).trim(),
              type: d.chosen?.ac?.t ?? null, cat: d.chosen?.ac?.category ?? null, kind: d.chosen?.kind ?? null, secs: 0 });
          }
          cards = cards.filter((c) => c.k !== "idle").map(({ k, ts, ...c }) => c);
        }
        return send(res, 200, { day, tuning, sight: v?.sightFtPerMile, snapshots: decisions.length, ...switchStats(decisions), trace: want ? trace : undefined, cards });
      }
      if (p === "/api/compare") {
        // Diagnostic: when the proposed window scores would show something else
        // than the live ones. ?day=YYYY-MM-DD
        const day = url.searchParams.get("day") || "";
        const v = getView();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !v) return send(res, 400, { error: "day=YYYY-MM-DD and a window view required" });
        const [start, end] = localDayBounds(day, opts.timezone);
        const records = [];
        for (const f of utcHourFiles(dir, start, end)) {
          try { await fs.access(f); } catch { continue; }
          for await (const rec of readRecords(f)) if (rec.ts >= start && rec.ts < end) records.push(rec);
        }
        const tod = (ts) => new Date(ts).toLocaleTimeString("en-GB", { timeZone: opts.timezone });
        const text = (c) => c ? `${(c.ac.flight || c.ac.r || c.hex).trim()} ${c.ac.t ?? "?"} ${c.kind} ` +
          `${c.look ? `${Math.round(c.look.el)}deg ${Math.round(c.look.nm)}nm ` : ""}${c.score ?? ""}` : "clock";
        // &side=N&end=N try other lowest angles for a trail (crossing / head-on).
        const angle = (name) => (url.searchParams.has(name) ? Number(url.searchParams.get(name)) : undefined);
        const proposed = { ...v, newScores: true, trailMinSide: angle("side"), trailMinEnd: angle("end"), windowEl: angle("windowEl"), overheadEl: angle("overheadEl"), trailSecs: angle("secs"), trailDeg: angle("deg") };
        const spans = [];
        let a = null, b = null, open = null;
        for (const snap of buildSnapshots(records)) {
          a = decide(snap, v, a);
          b = decide(snap, proposed, b);
          const ha = a.chosen?.hex ?? null, hb = b.chosen?.hex ?? null, key = `${ha}|${hb}`;
          if (open?.key === key) { open.end = snap.ts; continue; }
          open = { key, start: snap.ts, end: snap.ts, differ: ha !== hb, live: text(a.chosen), proposed: text(b.chosen) };
          spans.push(open);
        }
        const changed = spans.filter((x) => x.differ && x.end - x.start >= 20_000);
        return send(res, 200, { day, changes: changed.length,
          secondsDifferent: changed.reduce((n, x) => n + Math.round((x.end - x.start) / 1000), 0),
          list: changed.slice(0, 200).map((x) => `${tod(x.start)} ${Math.round((x.end - x.start) / 1000)}s live: ${x.live} | proposed: ${x.proposed}`) });
      }
      if (p === "/api/tail") {
        // after=N: records delivered after number N (0 = the whole recent
        // buffer; repeats are harmless to a SnapshotStream).
        const after = Number(url.searchParams.get("after")) || 0;
        const items = ring.filter((r) => r.seq > after);
        return send(res, 200, { records: items.map((r) => r.rec), seq: ring.length ? ring[ring.length - 1].seq : after, slot: getSlot() });
      }
      return send(res, 404, { error: "not found" });
    } catch (e) {
      log(`http error ${req.url}: ${e.message}`);
      if (!res.headersSent) send(res, 500, { error: e.message });
      else res.end();
    }
  });
  server.listen(port, profile === "vacation" ? "127.0.0.1" : "0.0.0.0", () => log(`preview panel listening on ${port}`));
  return server;
}

/**
 * The physical board's feed, on the local network (port 8098). It serves only
 * board frames: no recordings, settings or location. Endpoints:
 *   /board.bin  the current frame for the board (see shared/boardfeed.mjs)
 *   /board.png  what the board shows right now, enlarged, for checking by eye
 */
export function startBoardServer({ port, board, tz, log, watch = null }) {
  if (watch) setInterval(() => watch.tick(), 5000).unref?.();
  const srv = http.createServer((req, res) => {
    const [p, q = ""] = (req.url || "/").split("?");
    const frame = board.frame();
    if (req.method !== "GET") { res.writeHead(405); return res.end(); }
    if (p === "/board.bin") {
      watch?.fetched(new URLSearchParams(q), (req.socket.remoteAddress || "").replace(/^::ffff:/, ""));
      if (!frame) { res.writeHead(503, { "Retry-After": "10" }); return res.end("no frame yet"); }
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "Content-Length": frame.length });
      return res.end(frame);
    }
    if (p === "/board.png") {
      const rgb = composite(frame ? decodeFrame(frame) : null, Date.now(), tz);
      const png = encodePng(rgb, W, H, 6);
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store", "Content-Length": png.length });
      return res.end(png);
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("flight board feed: /board.bin, /board.png\n");
  });
  srv.on("error", (e) => log(`board feed: ${e.message}`));
  srv.listen(port, () => log(`board feed listening on ${port}`));
  return srv;
}
