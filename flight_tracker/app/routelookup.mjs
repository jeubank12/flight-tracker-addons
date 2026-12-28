// Looks up flight routes (origin, stops, destination) for airline callsigns
// and writes them into the recordings as "route" records. Once per callsign
// per local day; unknown callsigns are recorded too (empty stops) so they
// aren't asked again. Two sources: the VRS standing data (`stops`), then
// adsbdb (`alt`), which fills some of the gaps; the board shows the first one
// that fits what the aircraft is doing. What one source answers is recorded
// even when the other fails; a failed source is asked again later.
import { routeCallsign, stopsFromAdsbdb } from "./shared/routes.mjs";
import { createStandingRoutes } from "./standingroutes.mjs";

const GAP_MS = 1500;          // between requests
const RETRY_MS = [20_000, 60_000, 5 * 60_000]; // after the 1st, 2nd, later failed requests

export function createRouteLookup({ append, userAgent, dayOf, log = () => {}, baseUrl = "https://api.adsbdb.com/v0/callsign/",
  standingUrl = undefined }) {
  const standing = createStandingRoutes({ userAgent, baseUrl: standingUrl });
  async function adsbdb(cs) {
    const res = await fetch(baseUrl + encodeURIComponent(cs), { headers: { "User-Agent": userAgent(), Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`adsbdb HTTP ${res.status}`);
    return stopsFromAdsbdb(await res.json());
  }
  const names = (stops) => stops.map((s) => s.iata || s.icao).join(" > ") || "unknown";

  const done = new Map();   // `${day}|${callsign}` -> true (recorded) or retry-after time
  const queue = [];
  const fails = new Map(); // key -> failed attempts today
  let busy = false;

  async function work() {
    if (busy) return;
    busy = true;
    try {
      while (queue.length) {
        const cs = queue.shift();
        const key = `${dayOf(Date.now())}|${cs}`;
        try {
          const [a, b] = await Promise.allSettled([standing(cs), adsbdb(cs)]);
          if (a.status === "fulfilled" || b.status === "fulfilled") {
            const stops = a.value ?? [], alt = b.value ?? [];
            append({ ts: Date.now(), kind: "route", callsign: cs, stops, ...(alt.length ? { alt } : {}) });
            log(`route: ${cs} ${names(stops)}${alt.length ? ` (adsbdb: ${names(alt)})` : ""}`);
          }
          const failed = [a, b].find((r) => r.status === "rejected");
          if (failed) throw failed.reason;
          done.set(key, true);
        } catch (e) {
          const n = (fails.get(key) || 0) + 1;
          fails.set(key, n);
          const wait = RETRY_MS[Math.min(n, RETRY_MS.length) - 1];
          done.set(key, Date.now() + wait);
          log(`route: ${cs}: ${e.message}; will retry in ${Math.round(wait / 1000)}s`);
        }
        await new Promise((r) => setTimeout(r, GAP_MS));
      }
    } finally {
      busy = false;
    }
  }

  return {
    /** Ask for a callsign's route (ignored if not airline-style or already known today). */
    want(flight) {
      const cs = routeCallsign(flight);
      if (!cs) return;
      const key = `${dayOf(Date.now())}|${cs}`;
      const d = done.get(key);
      if (d === true || (typeof d === "number" && Date.now() < d) || queue.includes(cs)) return;
      done.set(key, Date.now() + 60_000); // in flight
      queue.push(cs);
      work();
    },
  };
}
