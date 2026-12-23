import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { rng, between } from "./helpers.mjs";
import { vacationOptions, vacationValid } from "../recorder.mjs";
import { startServer } from "../server.mjs";

const r = rng();
const base = { output_dir: "/x/ft/recordings", digest_dir: "/x/ft/digests", timezone: "America/Denver", retention_mb: 1500,
  view_main: "10-20", view_rare: "30-40", view_horizon: "1,2,3 4,5,6", view_heywhatsthat_id: "abcd", mil_poll_seconds: 60,
  weather_stations: "KAAA", center_lat: between(r, 30, 47), center_lon: between(r, -122, -75) };

test("vacation profile: off, or on without a location, does nothing", () => {
  assert.equal(vacationValid(base), false);
  assert.equal(vacationValid({ ...base, vacation_enabled: true, vacation_lat: 0, vacation_lon: 0 }), false);
  assert.equal(vacationValid({ ...base, vacation_enabled: true, vacation_lat: 36.1, vacation_lon: -115.2 }), true);
});

test("vacation profile: own location, folders and settings; no home skyline or military polling", () => {
  const lat = between(r, 30, 47), lon = between(r, -122, -75);
  const o = vacationOptions({ ...base, vacation_enabled: true, vacation_lat: lat, vacation_lon: lon, vacation_view_main: "70-130",
    vacation_timezone: "America/Los_Angeles", vacation_weather_stations: "KBBB", vacation_height_m: 80 });
  assert.equal(o.center_lat, lat); assert.equal(o.center_lon, lon);
  assert.equal(o.output_dir, "/x/ft/vacation/recordings");
  assert.equal(o.digest_dir, "/x/ft/vacation/digests");
  assert.equal(o.timezone, "America/Los_Angeles");
  assert.equal(o.view_main, "70-130");
  assert.equal(o.view_rare, ""); assert.equal(o.view_horizon, ""); assert.equal(o.view_heywhatsthat_id, "");
  assert.equal(o.mil_poll_seconds, 0);
  assert.equal(o.weather_stations, "KBBB");
  assert.equal(o.view_height_m, 80);
  assert.ok(o.retention_mb <= 500);
  // Unset optional fields fall back sensibly.
  const d = vacationOptions({ ...base, vacation_enabled: true, vacation_lat: lat, vacation_lon: lon });
  assert.equal(d.timezone, base.timezone); assert.equal(d.view_main, "0-359"); assert.equal(d.weather_stations, "");
});

test("home preview proxies vacation/ to the vacation recorder", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ftv-"));
  const writer = { flush: async () => {} };
  const quiet = () => {};
  const vOpts = { timezone: "America/Los_Angeles", poll_seconds: 10, digest_dir: dir };
  const vac = startServer({ port: 0, opts: vOpts, dir, writer, ring: [], getView: () => null, version: "t", log: quiet, profile: "vacation", vacationName: "Trip" });
  await new Promise((ok) => vac.once("listening", ok));
  process.env.FT_ALLOW_ANY = "1";
  const home = startServer({ port: 0, opts: { ...vOpts, timezone: "America/Denver" }, dir, writer, ring: [], getView: () => null, version: "t", log: quiet,
    vacationPort: vac.address().port, vacationName: "Trip" });
  await new Promise((ok) => home.once("listening", ok));
  const at = (p) => fetch(`http://127.0.0.1:${home.address().port}${p}`);
  try {
    const hc = await (await at("/api/config")).json();
    assert.equal(hc.profile, "home"); assert.deepEqual(hc.vacation, { name: "Trip" });
    const vc = await (await at("/vacation/api/config")).json();
    assert.equal(vc.profile, "vacation"); assert.equal(vc.tz, "America/Los_Angeles"); assert.equal(vc.profileName, "Trip");
    const page = await at("/vacation/");
    assert.equal(page.status, 200); assert.match(await page.text(), /Flight Board/);
    const bare = await fetch(`http://127.0.0.1:${home.address().port}/vacation`, { redirect: "manual" });
    assert.equal(bare.status, 302);
  } finally {
    delete process.env.FT_ALLOW_ANY;
    home.close(); vac.close();
  }
});

test("vacation/ explains when vacation recording is off", async () => {
  process.env.FT_ALLOW_ANY = "1";
  const home = startServer({ port: 0, opts: { timezone: "America/Denver", digest_dir: "/nonexistent" }, dir: "/nonexistent", writer: { flush: async () => {} }, ring: [], getView: () => null, version: "t", log: () => {} });
  await new Promise((ok) => home.once("listening", ok));
  try {
    const res = await fetch(`http://127.0.0.1:${home.address().port}/vacation/api/config`);
    assert.equal(res.status, 404); assert.match(await res.text(), /off/);
  } finally { delete process.env.FT_ALLOW_ANY; home.close(); }
});
