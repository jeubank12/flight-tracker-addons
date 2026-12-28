import { test } from "node:test";
import assert from "node:assert/strict";
import { flightLabel, routeCallsign, currentLeg, routeText, stopsFromAdsbdb } from "../shared/routes.mjs";
import { SnapshotStream, buildSnapshots } from "../shared/snapshots.mjs";
import { render, W, textWidth } from "../shared/board.mjs";
import { travel } from "../shared/geo.mjs";

const DEN = { iata: "DEN", icao: "KDEN", city: "Denver", lat: 39.8617, lon: -104.6731 };
const COS = { iata: "COS", icao: "KCOS", city: "Colorado Springs", lat: 38.8058, lon: -104.7008 };
const PHX = { iata: "PHX", icao: "KPHX", city: "Phoenix", lat: 33.4343, lon: -112.0116 };
const MDW = { iata: "MDW", icao: "KMDW", city: "Chicago", lat: 41.7868, lon: -87.7522 };
const fits = (t) => textWidth(t) <= W;

test("major airlines show their ticket flight number", () => {
  for (const [cs, shown] of [["AAL949", "AA949"], ["ASA12", "AS12"], ["DAL0405", "DL405"], ["SWA1290", "WN1290"], ["UAL2425", "UA2425"]])
    assert.equal(flightLabel(cs), shown);
  for (const cs of ["SKW5400", "ROU8VK", "UAL12K", "N467WN", "AAL", ""]) assert.equal(flightLabel(cs), cs);
});

test("only airline-style callsigns are looked up", () => {
  assert.equal(routeCallsign("SWA1316 "), "SWA1316");
  assert.equal(routeCallsign("swa1316"), "SWA1316");
  for (const cs of ["N467WN", "CONGO63", "", null, "SABER1"]) assert.equal(routeCallsign(cs), null, String(cs));
});

test("a route shows only when the aircraft is near the leg it claims", () => {
  const route = { stops: [MDW, COS] };
  // Halfway along Chicago -> Springs, a little off the line.
  const mid = { lat: 40.4, lon: -96.0 };
  assert.deepEqual(currentLeg(route, mid), [MDW, COS]);
  assert.equal(routeText(route, mid, fits), "MDW → COS", "CHICAGO → COLORADO SPRINGS is too long");
  // Over Phoenix: not this flight's route (stale or reused flight number).
  assert.equal(currentLeg(route, { lat: 33.5, lon: -112 }), null);
  assert.equal(routeText(route, { lat: 33.5, lon: -112 }, fits), null);
});

test("multi-leg flights show the leg being flown", () => {
  const route = { stops: [PHX, DEN, MDW] };
  assert.deepEqual(currentLeg(route, { lat: 37, lon: -108.5 }), [PHX, DEN], "between Phoenix and Denver");
  assert.deepEqual(currentLeg(route, { lat: 40.8, lon: -96 }), [DEN, MDW], "between Denver and Chicago");
});

test("city names when they fit, airport codes when they don't", () => {
  const near = { lat: 39.3, lon: -104.7 };
  assert.equal(routeText({ stops: [DEN, COS] }, near, fits), "DEN → COS", "DENVER → COLORADO SPRINGS is too long");
  assert.equal(routeText({ stops: [DEN, COS] }, near, () => true), "DENVER → COLORADO SPRINGS");
  assert.equal(routeText({ stops: [] }, near, fits), null, "unknown route");
});

test("adsbdb responses become stops", () => {
  const ap = (code, city, lat, lon) => ({ iata_code: code, icao_code: "K" + code, municipality: city, latitude: lat, longitude: lon, name: city + " Intl" });
  const json = { response: { flightroute: { callsign: "SWA1316", origin: ap("PHX", "Phoenix", 33.43, -112.01), midpoint: null, destination: ap("COS", "Colorado Springs", 38.8, -104.7) } } };
  assert.deepEqual(stopsFromAdsbdb(json).map((s) => s.iata), ["PHX", "COS"]);
  assert.deepEqual(stopsFromAdsbdb({ response: "unknown callsign" }), []);
});

test("routes travel through the record stream: live equals replay, and earlier snapshots keep earlier routes", () => {
  const t0 = Date.parse("2026-12-09T16:00:00Z");
  const [lat, lon] = travel(COS.lat, COS.lon, 10, 30);
  const ac = { hex: "abc", flight: "SWA1316", lat, lon, alt_baro: 12000 };
  const recs = [
    { ts: t0, kind: "point", ac: [ac] },
    { ts: t0 + 5000, kind: "route", callsign: "SWA1316", stops: [DEN, COS] },
    { ts: t0 + 10_000, kind: "point", ac: [ac] },
  ];
  const batch = buildSnapshots(recs);
  const s = new SnapshotStream();
  const live = recs.flatMap((r) => s.push([r]));
  assert.equal(batch.length, 2);
  assert.equal(batch[0].routes, undefined, "no route before it was looked up");
  assert.deepEqual(batch[1].routes.get("SWA1316").stops.map((x) => x.iata), ["DEN", "COS"]);
  assert.deepEqual(live.map((x) => x.routes?.get("SWA1316")?.stops?.length ?? 0), batch.map((x) => x.routes?.get("SWA1316")?.stops?.length ?? 0));
});

test("the route follows the type on the second line, or nothing", () => {
  const [lat, lon] = travel(COS.lat, COS.lon, 10, 30);
  const ac = { hex: "abc", flight: "SWA1316", r: "N467WN", t: "B737", lat, lon, alt_baro: 12000, gs: 300, track: 190 };
  const c = { hex: "abc", ac, kind: "in-view", score: 600, alt: 12000, dCos: 30, look: null, reasons: [], status: "IN VIEW NOW" };
  const ts = Date.parse("2026-12-09T16:00:00Z");
  const line = (buf) => Buffer.from(buf.subarray(18 * W * 3, 25 * W * 3));
  const withRoute = render({ ts, chosen: c, routes: new Map([["SWA1316", { stops: [DEN, COS] }]]) }, null, "UTC");
  const wrong = render({ ts, chosen: c, routes: new Map([["SWA1316", { stops: [PHX, MDW] }]]) }, null, "UTC");
  const none = render({ ts, chosen: c }, null, "UTC");
  assert.ok(!line(withRoute).equals(line(none)), "route drawn after the type");
  assert.ok(line(wrong).equals(line(none)), "a route that doesn't fit the aircraft's position is not drawn");
  const rest = (buf) => Buffer.from(buf.subarray(26 * W * 3));
  assert.ok(rest(withRoute).equals(rest(none)), "nothing else moves");
});
