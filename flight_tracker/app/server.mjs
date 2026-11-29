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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INGRESS_IPS = new Set(["172.30.32.2", "::ffff:172.30.32.2"]);

function send(res, status, body, type = "application/json", extra = {}) {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", ...extra });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

export function startServer({ port, opts, dir, writer, ring, getView, version, log }) {
  const allowAny = process.env.FT_ALLOW_ANY === "1"; // tests only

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
      if (!allowAny && !INGRESS_IPS.has(req.socket.remoteAddress)) return send(res, 403, { error: "ingress only" });
      const url = new URL(req.url, "http://x");
      const p = url.pathname;

      if (p === "/favicon.ico") { res.writeHead(204); return res.end(); }
      if (p === "/" || p === "/index.html") {
        return send(res, 200, await fs.readFile(path.join(HERE, "ui", "index.html")), "text/html; charset=utf-8");
      }
      const mod = /^\/shared\/([a-z0-9]+\.mjs)$/.exec(p);
      if (mod) {
        return send(res, 200, await fs.readFile(path.join(HERE, "shared", mod[1])), "text/javascript; charset=utf-8");
      }
      if (p === "/api/config") {
        const v = getView();
        return send(res, 200, {
          version, tz: opts.timezone, pollSeconds: opts.poll_seconds,
          view: v && { home: v.home, main: v.main, rare: v.rare, minEl: v.minEl, maxEl: v.maxEl, maxNm: v.maxNm, heightM: v.heightM, horizon: v.horizon || null },
        });
      }
      if (p === "/api/days") return send(res, 200, { days: await listDays() });
      if (p === "/api/day") {
        const day = url.searchParams.get("day") || "";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return send(res, 400, { error: "day=YYYY-MM-DD required" });
        return await streamDay(res, day);
      }
      if (p === "/api/tail") {
        const since = Number(url.searchParams.get("since")) || 0;
        return send(res, 200, { records: ring.filter((r) => r.ts > since) });
      }
      return send(res, 404, { error: "not found" });
    } catch (e) {
      log(`http error ${req.url}: ${e.message}`);
      if (!res.headersSent) send(res, 500, { error: e.message });
      else res.end();
    }
  });
  server.listen(port, "0.0.0.0", () => log(`preview panel listening on ${port}`));
  return server;
}
