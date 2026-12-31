import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mkdtempSync, readFileSync } from "node:fs";
import { createAirlineLookup, skywestFlights } from "../airlinelookup.mjs";
import { carrierCallsign, flightLabel } from "../shared/routes.mjs";
import { SnapshotStream, buildSnapshots } from "../shared/snapshots.mjs";
import { render } from "../shared/board.mjs";

const row = (airline, number, codeshared = null, date = "2030-01-02") => ({
  flight_date: date, airline, flight: { number, codeshared }, departure: { iata: "DEN" }, arrival: { iata: "COS" },
});
const skw = (name, number, date) => row({ name, icao: "SKW" }, number, null, date);
const reply = { pagination: { total: 4 }, data: [
  skw("United Airlines", "4001"),
  skw("SkyWest Airlines", "4002"),
  row({ name: "Japan Airlines", icao: "JTL" }, "9", { airline_name: "alaska airlines", airline_icao: "skw", flight_number: "3001" }),
  skw("SkyWest Airlines", "4001", "2030-01-03"),
] };

async function server(handler) {
  const asked = [];
  const s = http.createServer((req, res) => { asked.push(new URL(req.url, "http://x").searchParams); handler(res); });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return { asked, url: `http://127.0.0.1:${s.address().port}/`, close: () => s.close() };
}
const ok = (res) => res.end(JSON.stringify(reply));
const DAY = 86_400_000;

function setup(url, extra = {}) {
  const clock = { t: Date.UTC(2030, 0, 1, 12) };
  const records = [], logs = [];
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), "skw-")), "skywest.json");
  const options = { append: (r) => records.push(r), key: "test-key", file, baseUrl: url, userAgent: () => "test",
    dayOf: (ts) => new Date(ts).toISOString().slice(0, 10), now: () => clock.t, log: (m) => logs.push(m), ...extra };
  return { clock, records, logs, file, options, lookup: createAirlineLookup(options) };
}

test("reads the partner from SkyWest rows and from partners' listings", () => {
  assert.deepEqual(skywestFlights(reply).map((f) => [f.number, f.airline, f.leg]), [
    ["4001", "UAL", "DEN-COS"], ["4002", null, "DEN-COS"], ["3001", "ASA", "DEN-COS"], ["4001", null, "DEN-COS"]]);
});

test("one request a day: the hub, then the airport, then a number seen on two days", async () => {
  const s = await server(ok);
  const t = setup(s.url);
  const sent = () => Object.fromEntries([...s.asked.at(-1)].filter(([k]) => k !== "access_key" && k !== "airline_icao"));
  await t.lookup.want("SKW4001");
  assert.equal(s.asked[0].get("airline_icao"), "SKW");
  assert.deepEqual(sent(), { arr_iata: "DEN" });
  assert.deepEqual(t.records, [{ ts: t.clock.t, kind: "airline", callsign: "SKW4001", airline: "UAL" }]);
  assert.equal(t.lookup.want("SKW5000"), null, "the day's request is spent");
  for (const wanted of [{ dep_iata: "DEN" }, { arr_iata: "COS" }, { dep_iata: "COS" }]) {
    t.clock.t += DAY;
    await t.lookup.want("SKW4001");
    assert.deepEqual(sent(), wanted);
  }
  t.clock.t += DAY;
  assert.equal(t.lookup.want("SKW6000"), null, "first day seen");
  assert.equal(t.lookup.want("SKW4001"), null, "already known");
  await t.lookup.want("SKW5000");
  assert.deepEqual(sent(), { flight_icao: "SKW5000" });
  t.clock.t += DAY;
  assert.equal(t.lookup.want("SKW5000"), null, "not asked again so soon");
  t.clock.t += DAY;
  await t.lookup.want("SKW5000");
  assert.deepEqual(sent(), { arr_iata: "COS" });
  t.clock.t += DAY;
  await t.lookup.want("SKW5000");
  assert.deepEqual(sent(), { arr_iata: "DEN" }, "a week on, the hub again");
  s.close();
});

test("a long hub list is read a page a day, across a restart", async () => {
  const s = await server((res) => res.end(JSON.stringify({ ...reply, pagination: { total: 6 } })));
  const t = setup(s.url);
  await t.lookup.want("SKW4001");
  assert.equal(s.asked[0].get("offset"), null);
  t.clock.t += DAY;
  await createAirlineLookup(t.options).want("SKW4001");
  assert.equal(s.asked[1].get("arr_iata"), "DEN");
  assert.equal(s.asked[1].get("offset"), "4");
  t.clock.t += DAY;
  await createAirlineLookup(t.options).want("SKW4001");
  assert.equal(s.asked[2].get("dep_iata"), "DEN");
  s.close();
});

test("a restart keeps the answers and the day's count, and a failure hides the key", async () => {
  const s = await server((res) => { res.statusCode = 401; res.end(JSON.stringify({ error: { code: "invalid_access_key" } })); });
  const t = setup(s.url);
  await t.lookup.want("SKW4001");
  assert.match(t.logs.join(), /invalid_access_key/);
  assert.doesNotMatch(t.logs.join() + readFileSync(t.file, "utf8"), /test-key/);
  assert.equal(createAirlineLookup(t.options).want("SKW4001"), null);
  assert.equal(s.asked.length, 1);
  s.close();
});

test("without a key nothing is asked, and other airlines are ignored", () => {
  const t = setup("http://127.0.0.1:1/", { key: "" });
  assert.equal(t.lookup.want("SKW4001"), null);
  assert.equal(setup("http://127.0.0.1:1/").lookup.want("UAL4001"), null);
});

test("the board shows the partner, the same live and replayed", () => {
  const airlines = new Map([["SKW4001", { airline: "UAL" }]]);
  assert.equal(flightLabel(carrierCallsign("SKW4001", airlines)), "UA4001");
  assert.equal(carrierCallsign("SKW4002", airlines), "SKW4002");
  const ts = Date.UTC(2030, 0, 1, 12);
  const ac = { hex: "a1", flight: "SKW4001", t: "CRJ7", lat: 39, lon: -104, gs: 300 };
  const records = [{ ts, kind: "point", ac: [ac] }, { ts: ts + 5000, kind: "airline", callsign: "SKW4001", airline: "UAL" }, { ts: ts + 10000, kind: "point", ac: [ac] }];
  const stream = new SnapshotStream();
  const live = records.flatMap((r) => stream.push([r]));
  const seen = (snaps) => snaps.map((x) => x.airlines?.get("SKW4001")?.airline ?? null);
  assert.deepEqual(seen(live), [null, "UAL"]);
  assert.deepEqual(seen(buildSnapshots(records)), seen(live));
  const logos = { get: (code) => { assert.equal(code, "UAL"); return null; } };
  const c = { ac, kind: "window", win: null, dCos: 3, alt: 30000 };
  const before = render({ ts, chosen: c }, null, "UTC");
  const after = render({ ts, chosen: c, airlines }, null, "UTC", null, null, null, logos);
  assert.notDeepEqual(after, before);
});
