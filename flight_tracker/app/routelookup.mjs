// Looks up flight routes (origin, stops, destination) for airline callsigns
// and writes them into the recordings as "route" records, once per callsign per
// local day. Two sources: the VRS standing data (`stops`), and only when none
// of its legs fits the aircraft, adsbdb (`alt`). Unknown callsigns are recorded
// too (empty stops) so they aren't asked again; a failed source is asked again
// later.
import { routeCallsign, currentLeg, stopsFromAdsbdb } from "./shared/routes.mjs";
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

  // key (`${day}|${callsign}`) -> what each source has answered today (null: not
  // asked yet, or it failed). A route keeps all its stops, so the later legs of
  // the same flight number are matched from here without asking again.
  const cache = new Map();
  const wait = new Map();   // key -> not before this time (in flight, or retrying)
  const fails = new Map();  // key -> failed attempts today
  const recorded = new Map(); // key -> the answer last recorded, so retries don't repeat it
  const queue = [];
  let busy = false;

  const fits = (stops, ac) => currentLeg({ stops }, ac) !== null;
  /** Whether there's nothing more to ask for this aircraft. */
  const answered = (s, ac) => !!s?.stops && (s.alt !== null || fits(s.stops, ac));
  const answer = (s) => ({ stops: s.stops ?? [], ...(s.alt?.length ? { alt: s.alt } : {}),
    ...(s.stops ? {} : { noMain: true }), ...(s.alt ? { altAsked: true } : {}) });

  async function work() {
    if (busy) return;
    busy = true;
    try {
      while (queue.length) {
        const { cs, ac } = queue.shift();
        const key = `${dayOf(now())}|${cs}`;
        const s = { stops: null, alt: null, ...cache.get(key) };
        const errors = [];
        if (!s.stops) await standing(cs).then((x) => { s.stops = x; }, (e) => errors.push(e));
        // The second source is only asked when the first has no leg that fits.
        if (!s.alt && !(s.stops && fits(s.stops, ac))) await adsbdb(cs).then((x) => { s.alt = x; }, (e) => errors.push(e));
        if (s.stops || s.alt) {
          cache.set(key, s);
          const a = answer(s), text = JSON.stringify(a);
          if (recorded.get(key) !== text) {
            recorded.set(key, text);
            append({ ts: now(), kind: "route", callsign: cs, ...a });
            log(`route: ${cs} ${names(a.stops)}${a.alt ? ` (adsbdb: ${names(a.alt)})` : ""}`);
          }
        }
        const error = errors.find((e) => !(e instanceof Paused));
        if (error) {
          const n = (fails.get(key) || 0) + 1;
          fails.set(key, n);
          const ms = RETRY_MS[Math.min(n, RETRY_MS.length) - 1];
          wait.set(key, now() + ms);
          log(`route: ${cs}: ${error.message}; will retry in ${Math.round(ms / 1000)}s`);
        } else if (errors.length) wait.set(key, pausedUntil); // ask again once the pause is over
        else wait.delete(key);
        await new Promise((r) => setTimeout(r, GAP_MS));
      }
    } finally {
      busy = false;
    }
  }

  return {
    /** Take in today's route records from before a restart, and return them. */
    restore(records) {
      const today = dayOf(now());
      const kept = records.filter((r) => r.kind === "route" && r.callsign && dayOf(r.ts) === today);
      for (const r of kept) {
        const s = { stops: r.noMain ? null : r.stops ?? [], alt: r.altAsked || r.alt?.length ? r.alt ?? [] : null };
        cache.set(`${today}|${r.callsign}`, s);
        recorded.set(`${today}|${r.callsign}`, JSON.stringify(answer(s)));
      }
      return kept;
    },
    /** Ask for a callsign's route (ignored if not airline-style, or if what is
     *  known already serves the aircraft where it is now). */
    want(flight, ac) {
      const cs = routeCallsign(flight);
      if (!cs) return;
      const key = `${dayOf(now())}|${cs}`;
      if (answered(cache.get(key), ac) || now() < (wait.get(key) ?? 0) || queue.some((q) => q.cs === cs)) return;
      wait.set(key, now() + 60_000); // in flight
      queue.push({ cs, ac });
      work();
    },
  };
}
