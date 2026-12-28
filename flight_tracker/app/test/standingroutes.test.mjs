import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createStandingRoutes, csvFields } from "../standingroutes.mjs";
import { createRouteLookup } from "../routelookup.mjs";
import { currentLeg } from "../shared/routes.mjs";

const AP = "\uFEFFCode,Name,ICAO,IATA,Location,CountryISO2,Latitude,Longitude,AltitudeFeet\r\n";
const FILES = {
  "/routes/schema-01/S/SWA-all.csv": "\uFEFFCallsign,Code,Number,AirlineCode,AirportCodes\r\nSWA129,SWA,129,SWA,KLAS-KDEN\r\nSWA1290,SWA,1290,SWA,KLAS-KCOS-KDEN",
  "/routes/schema-01/U/UAL-2.csv": "\uFEFFCallsign,Code,Number,AirlineCode,AirportCodes\nUAL2425,UAL,2425,UAL,KDEN-XXXX\n",
  "/airports/schema-01/K/KL.csv": AP + 'KLAS,"Harry ""X"" Reid, Intl",KLAS,LAS,Las Vegas,US,36.08,-115.15,2181\r\n',
  "/airports/schema-01/K/KC.csv": AP + "KCOS,Springs,KCOS,COS,Colorado Springs,US,38.8058,-104.7008,6187\r\n",
  "/airports/schema-01/K/KD.csv": AP + "KDEN,Denver,KDEN,DEN,Denver,US,39.8617,-104.6731,5431\r\n",
};
async function serve(t, handler) {
  const s = http.createServer(handler);
  await new Promise((ok) => s.listen(0, "127.0.0.1", ok));
  t.after(() => s.close());
  return `http://127.0.0.1:${s.address().port}/`;
}
const files = (hits) => (req, res) => { hits.push(req.url); const f = FILES[req.url]; res.writeHead(f ? 200 : 404); res.end(f || ""); };

test("quoted CSV fields", () => assert.deepEqual(csvFields('a,"b, ""c""",,d'), ["a", 'b, "c"', "", "d"]));

test("standing data: callsign to stops, fetching each file once a day", async (t) => {
  const hits = [];
  let now = 1e12;
  const stopsFor = createStandingRoutes({ userAgent: () => "test", baseUrl: await serve(t, files(hits)), now: () => now });
  assert.deepEqual((await stopsFor("SWA1290")).map((s) => [s.iata, s.city]), [["LAS", "Las Vegas"], ["COS", "Colorado Springs"], ["DEN", "Denver"]]);
  assert.deepEqual((await stopsFor("SWA0129")).map((s) => s.icao), ["KLAS", "KDEN"], "leading zeros are dropped; no partial matches");
  assert.deepEqual(await stopsFor("SWA12"), []);
  assert.deepEqual(await stopsFor("UAL2425"), [], "an unknown airport spoils the route; big airlines are split by digit");
  assert.equal(hits.filter((u) => u.includes("SWA-all")).length, 1);
  now += 25 * 3600_000;
  await stopsFor("SWA1290");
  assert.equal(hits.filter((u) => u.includes("SWA-all")).length, 2);
});

test("lookup records both sources, and keeps one's answer when the other fails", async (t) => {
  const standingUrl = await serve(t, files([]));
  const ap = (c, lat, lon) => ({ iata_code: c, icao_code: "K" + c, municipality: c, latitude: lat, longitude: lon });
  const good = await serve(t, (q, r) => r.end(JSON.stringify({ response: { flightroute: { origin: ap("BWI", 39.2, -76.7), destination: ap("BDL", 41.9, -72.7) } } })));
  const bad = await serve(t, (q, r) => { r.writeHead(500); r.end(); });
  const ask = (baseUrl, sUrl) => new Promise((ok) => createRouteLookup({ append: ok, userAgent: () => "test", dayOf: () => "d", baseUrl, standingUrl: sUrl }).want("SWA1290"));
  const both = await ask(good, standingUrl);
  assert.deepEqual([both.stops.map((s) => s.iata), both.alt.map((s) => s.iata)], [["LAS", "COS", "DEN"], ["BWI", "BDL"]]);
  const one = await ask(bad, standingUrl);
  assert.deepEqual([one.stops.length, one.alt], [3, undefined]);
  const other = await ask(good, bad);
  assert.deepEqual([other.stops, other.alt.length], [[], 2]);
});

const DFW = { iata: "DFW", lat: 32.897, lon: -97.038 }, COS = { iata: "COS", lat: 38.8058, lon: -104.7008 }, LAX = { iata: "LAX", lat: 33.94, lon: -118.41 }, ORD = { iata: "ORD", lat: 41.98, lon: -87.9 };
const leg = (route, ac) => currentLeg(route, ac)?.map((s) => s.iata).join("-") ?? null;

test("out-and-back flights: the direction comes from climb, descent and heading", () => {
  const near = { lat: 38.6, lon: -104.4 }, r = { stops: [DFW, COS, DFW] };
  assert.equal(leg(r, { ...near, track: 310, baro_rate: -1200 }), "DFW-COS");
  assert.equal(leg(r, { ...near, track: 130, baro_rate: 2000 }), "COS-DFW");
  const over = { lat: 38.9, lon: -104.2 }, back = { stops: [ORD, LAX, ORD] };
  assert.equal(leg(back, { ...over, track: 245 }), "ORD-LAX");
  assert.equal(leg(back, { ...over, track: 62 }), "LAX-ORD");
});

test("a route flown the wrong way isn't shown; the second source is used instead", () => {
  const over = { lat: 38.9, lon: -104.2, track: 245 };
  assert.equal(leg({ stops: [LAX, ORD] }, over), null);
  assert.equal(leg({ stops: [LAX, ORD], alt: [ORD, LAX] }, over), "ORD-LAX");
  assert.equal(leg({ stops: [], alt: [ORD, LAX] }, over), "ORD-LAX");
});

test("a failing second source is paused for every flight, and repeats aren't recorded", async (t) => {
  const standingUrl = await serve(t, files([]));
  let asked = 0, now = 1e12;
  const bad = await serve(t, (q, r) => { asked++; r.writeHead(502); r.end(); });
  const out = [];
  const lookup = createRouteLookup({ append: (r) => out.push(r), userAgent: () => "test", dayOf: () => "d", baseUrl: bad, standingUrl, now: () => now });
  const settle = () => new Promise((ok) => setTimeout(ok, 1800));
  for (const cs of ["SWA1290", "SWA129", "UAL1", "UAL2"]) { lookup.want(cs); await settle(); }
  assert.equal(asked, 3, "the fourth flight doesn't reach it");
  const n = out.length;
  now += 6 * 60_000;
  lookup.want("SWA1290"); await settle();
  assert.equal(out.length, n, "the same answer isn't recorded twice");
  assert.equal(asked, 3, "still paused");
  now += 30 * 60_000;
  lookup.want("SWA1290"); await settle();
  assert.equal(asked, 4, "asked again after the pause");
});

test("routes from before a restart are reused, unless the second source may still be needed", async (t) => {
  let asked = 0;
  const url = await serve(t, (q, r) => { asked++; r.writeHead(404); r.end(); });
  const lookup = createRouteLookup({ append: () => {}, userAgent: () => "test", dayOf: () => "d", baseUrl: url, standingUrl: url });
  const rec = (callsign, o = {}) => ({ ts: 1, kind: "route", callsign, stops: [], altAsked: true, ...o });
  assert.equal(lookup.restore([rec("SWA1290"), rec("UAL1", { altAsked: false }), { ts: 1, kind: "point", ac: [] }]).length, 2);
  lookup.want("SWA1290");
  await new Promise((ok) => setTimeout(ok, 300));
  assert.equal(asked, 0, "already answered");
  lookup.want("UAL1");
  await new Promise((ok) => setTimeout(ok, 300));
  assert.ok(asked > 0, "asked again");
});

test("the second source is asked only when no leg of the first fits; later legs come from the cache", async (t) => {
  let asked = 0;
  const hits = [], out = [];
  const url = await serve(t, (q, r) => { asked++; r.writeHead(404); r.end(); });
  const lookup = createRouteLookup({ append: (r) => out.push(r), userAgent: () => "test", dayOf: () => "d", baseUrl: url, standingUrl: await serve(t, files(hits)) });
  const settle = () => new Promise((ok) => setTimeout(ok, 1800));
  // SWA1290 flies Las Vegas - Colorado Springs - Denver.
  lookup.want("SWA1290", { lat: 37.5, lon: -109.5, track: 75 }); await settle();
  assert.equal(asked, 0, "first leg fits");
  const fetched = hits.length;
  lookup.want("SWA1290", { lat: 39.3, lon: -104.7, track: 0, baro_rate: 1500 }); await settle();
  assert.deepEqual([asked, hits.length, out.length], [0, fetched, 1], "second leg: from the cache");
  const elsewhere = { lat: 30, lon: -85, track: 90 };
  lookup.want("SWA1290", elsewhere); await settle();
  lookup.want("SWA1290", elsewhere); await settle();
  assert.equal(asked, 1, "nothing fits: asked, once");
});
