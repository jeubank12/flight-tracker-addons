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
const PAUSE_AFTER = 3;            // this many adsbdb failures in a row...
const PAUSE_MS = 30 * 60_000;     // ...and it isn't asked at all for this long

class Paused extends Error {}

export function createRouteLookup({ append, userAgent, dayOf, log = () => {}, baseUrl = "https://api.adsbdb.com/v0/callsign/",
  standingUrl = undefined, now = Date.now }) {
  const standing = createStandingRoutes({ userAgent, baseUrl: standingUrl });
  let inARow = 0, pausedUntil = 0; // adsbdb failures, for all callsigns
  async function adsbdb(cs) {
    if (now() < pausedUntil) throw new Paused();
    try {
      const stops = await askAdsbdb(cs);
      inARow = 0;
      return stops;
    } catch (e) {
      if (++inARow >= PAUSE_AFTER) {
        pausedUntil = now() + PAUSE_MS;
        log(`route: adsbdb failed ${inARow} times in a row; not asking it for ${PAUSE_MS / 60_000} minutes`);
      }
      throw e;
    }
  }
  async function askAdsbdb(cs) {
    const res = await fetch(baseUrl + encodeURIComponent(cs), { headers: { "User-Agent": userAgent(), Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`adsbdb HTTP ${res.status}`);
    return stopsFromAdsbdb(await res.json());
  }
  const names = (stops) => stops.map((s) => s.iata || s.icao).join(" > ") || "unknown";

  const done = new Map();   // `${day}|${callsign}` -> true (recorded) or retry-after time
  const queue = [];
  const fails = new Map(); // key -> failed attempts today
  const recorded = new Map(); // key -> the answer last recorded, so retries don't repeat it
  let busy = false;

  async function work() {
    if (busy) return;
    busy = true;
    try {
      while (queue.length) {
        const cs = queue.shift();
        const key = `${dayOf(now())}|${cs}`;
        try {
          const [a, b] = await Promise.allSettled([standing(cs), adsbdb(cs)]);
          if (a.status === "fulfilled" || b.status === "fulfilled") {
            const stops = a.value ?? [], alt = b.value ?? [];
            // partial: a source is still to be asked (see restore).
            const partial = a.status === "rejected" || b.status === "rejected";
            const answer = JSON.stringify([stops, alt, partial]);
            if (recorded.get(key) !== answer) {
              recorded.set(key, answer);
              append({ ts: now(), kind: "route", callsign: cs, stops, ...(alt.length ? { alt } : {}), ...(partial ? { partial } : {}) });
              log(`route: ${cs} ${names(stops)}${alt.length ? ` (adsbdb: ${names(alt)})` : ""}`);
            }
          }
          const failed = [a, b].find((r) => r.status === "rejected");
          if (failed) throw failed.reason;
          done.set(key, true);
        } catch (e) {
          if (e instanceof Paused) { // ask again once the pause is over
            done.set(key, pausedUntil);
            continue;
          }
          const n = (fails.get(key) || 0) + 1;
          fails.set(key, n);
          const wait = RETRY_MS[Math.min(n, RETRY_MS.length) - 1];
          done.set(key, now() + wait);
          log(`route: ${cs}: ${e.message}; will retry in ${Math.round(wait / 1000)}s`);
        }
        await new Promise((r) => setTimeout(r, GAP_MS));
      }
    } finally {
      busy = false;
    }
  }

  return {
    /** Take in today's route records from before a restart. Returns them, and
     *  doesn't ask again for those both sources answered. */
    restore(records) {
      const today = dayOf(now());
      const kept = records.filter((r) => r.kind === "route" && r.callsign && dayOf(r.ts) === today);
      for (const r of kept) {
        const key = `${today}|${r.callsign}`;
        recorded.set(key, JSON.stringify([r.stops ?? [], r.alt ?? [], !!r.partial]));
        if (r.partial) done.delete(key);
        else done.set(key, true);
      }
      return kept;
    },
    /** Ask for a callsign's route (ignored if not airline-style or already known today). */
    want(flight) {
      const cs = routeCallsign(flight);
      if (!cs) return;
      const key = `${dayOf(now())}|${cs}`;
      const d = done.get(key);
      if (d === true || (typeof d === "number" && now() < d) || queue.includes(cs)) return;
      done.set(key, now() + 60_000); // in flight
      queue.push(cs);
      work();
    },
  };
}
