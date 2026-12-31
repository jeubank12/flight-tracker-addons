// Which airline a SkyWest flight is flying for, from Aviationstack. The free
// plan allows 100 requests a month, so at most one is made per local day:
// every few days the SkyWest arrivals or departures at the airport (one
// request covers up to 100 flights), once a week those at the hub most of its
// other flights pass through (a page of 100 a day until all are read), otherwise
// a single flight number that has turned up on two days or more and still has
// no airline. Answers are kept in a file of their own, and go into the
// recordings as "airline" records.
import { readFileSync, promises as fs } from "node:fs";
import { routeCallsign } from "./shared/routes.mjs";

const BULK_MS = 3.5 * 86_400_000;  // arrivals and departures: twice a week each
const HUB_MS = 7 * 86_400_000;     // the hub's: once a week each
const AGAIN_MS = 14 * 86_400_000;  // a number that came back without an airline
const PARTNERS = [[/united/i, "UAL"], [/delta/i, "DAL"], [/american/i, "AAL"], [/alaska/i, "ASA"]];
const partnerOf = (name) => PARTNERS.find(([re]) => re.test(name ?? ""))?.[1] ?? null;
const numberOf = (n) => /^0*([1-9]\d*)$/.exec(n ?? "")?.[1] ?? null;

/** The SkyWest flights in a /flights response: [{ number, airline, leg }],
 *  oldest first. A flight is listed under SkyWest itself (the airline name is
 *  then often the partner's) or as the operator behind a partner's listing. */
export function skywestFlights(json) {
  const out = [];
  for (const row of json?.data ?? []) {
    const shared = row.flight?.codeshared;
    let number = null, name = null;
    if (String(row.airline?.icao).toUpperCase() === "SKW") { number = row.flight?.number; name = row.airline.name; }
    else if (String(shared?.airline_icao).toUpperCase() === "SKW") { number = shared.flight_number; name = shared.airline_name; }
    number = numberOf(number);
    if (!number) continue;
    const from = row.departure?.iata, to = row.arrival?.iata;
    out.push({ number, airline: partnerOf(name), leg: from && to ? `${from}-${to}` : null, date: row.flight_date ?? "" });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export function createAirlineLookup({ append, key, file, dayOf, userAgent, airport = "COS", hub = "DEN", log = () => {},
  baseUrl = "https://api.apilayer.net/aviationstack/v1/flights", now = Date.now }) {
  let state = { askedDay: null, bulk: {}, next: {}, numbers: {} };
  try {
    state = { ...state, ...JSON.parse(readFileSync(file, "utf8")) };
  } catch (e) {
    if (e.code !== "ENOENT") log(`skywest: could not read ${file} (${e.message}); starting over`);
  }
  const recorded = new Set(); // `${day}|${callsign}|${airline}` already in the recordings
  let busy = false, writing = Promise.resolve();

  const save = () => (writing = writing.catch(() => {}).then(async () => {
    await fs.writeFile(`${file}.tmp`, JSON.stringify(state));
    await fs.rename(`${file}.tmp`, file);
  }));
  const saveSoon = () => save().catch((e) => log(`skywest: could not save ${file}: ${e.message}`));

  function record(number) {
    const airline = state.numbers[number]?.airline;
    if (!airline) return;
    const callsign = `SKW${number}`, id = `${dayOf(now())}|${callsign}|${airline}`;
    if (recorded.has(id)) return;
    recorded.add(id);
    append({ ts: now(), kind: "airline", callsign, airline });
  }

  /** The request to make now for this number, if any. */
  function nextRequest(number) {
    for (const [bulk, end] of [["hubArr", "arr_iata"], ["hubDep", "dep_iata"]]) {
      const offset = state.next[bulk] ?? 0; // pages still to read
      if (offset || now() - (state.bulk[bulk] ?? 0) >= HUB_MS)
        return { bulk, params: { airline_icao: "SKW", [end]: hub, ...(offset && { offset }) } };
    }
    if (now() - (state.bulk.arr ?? 0) >= BULK_MS) return { bulk: "arr", params: { airline_icao: "SKW", arr_iata: airport } };
    if (now() - (state.bulk.dep ?? 0) >= BULK_MS) return { bulk: "dep", params: { airline_icao: "SKW", dep_iata: airport } };
    const n = state.numbers[number];
    if (n.airline || n.days.length < 2 || now() - (n.asked ?? 0) < AGAIN_MS) return null;
    return { number, params: { flight_icao: `SKW${number}` } };
  }

  async function ask(request) {
    const url = `${baseUrl}?${new URLSearchParams({ access_key: key, ...request.params })}`;
    const res = await fetch(url, { headers: { "User-Agent": userAgent(), Accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
    const json = await res.json().catch(() => null);
    if (!res.ok || !Array.isArray(json?.data)) throw new Error(`HTTP ${res.status}${json?.error?.code ? ` ${json.error.code}` : ""}`);
    const flights = skywestFlights(json);
    for (const f of flights) {
      const n = (state.numbers[f.number] ??= { days: [] });
      if (f.airline) n.airline = f.airline;
      if (f.leg && !n.legs?.includes(f.leg)) n.legs = [...(n.legs ?? []), f.leg].slice(-5);
    }
    const total = json.pagination?.total;
    if (request.bulk?.startsWith("hub")) {
      const read = (request.params.offset ?? 0) + json.data.length;
      state.next[request.bulk] = json.data.length && total > read ? read : 0;
    }
    if (request.bulk) state.bulk[request.bulk] = now();
    else (state.numbers[request.number]).asked = now();
    const what = Object.values(request.params).join(" ");
    log(`skywest: asked ${what}: ${flights.length} flights, ${flights.filter((f) => f.airline).length} with an airline${total > json.data.length ? ` (${json.data.length} of ${total} returned)` : ""}`);
    const today = dayOf(now());
    for (const [number, n] of Object.entries(state.numbers)) if (n.days.includes(today)) record(number);
  }

  return {
    /** Today's airline records from before a restart, returned for the board. */
    restore(records) {
      const today = dayOf(now());
      const kept = records.filter((r) => r.kind === "airline" && dayOf(r.ts) === today);
      for (const r of kept) recorded.add(`${today}|${r.callsign}|${r.airline}`);
      return kept;
    },
    /** A flight on the board or close to it. Returns the request, if one was started. */
    want(flight) {
      const number = numberOf(/^SKW(\d+)$/.exec(routeCallsign(flight) ?? "")?.[1]);
      if (!number) return null;
      const today = dayOf(now());
      const n = (state.numbers[number] ??= { days: [] });
      if (!n.days.includes(today)) { n.days = [...n.days, today].slice(-30); saveSoon(); }
      record(number);
      if (!key || busy || state.askedDay === today) return null;
      const request = nextRequest(number);
      if (!request) return null;
      busy = true;
      state.askedDay = today; // counted even if it fails
      // Saved before asking, so a restart can't spend a second request today.
      return save().then(() => ask(request))
        .catch((e) => log(`skywest: lookup failed: ${e.message.replaceAll(key, "***")}`))
        .then(saveSoon).finally(() => { busy = false; });
    },
  };
}
