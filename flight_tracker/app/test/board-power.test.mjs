// The board's power limit (components/flight_board/flight_board.h), compiled
// and run here with g++.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const exe = join(mkdtempSync(join(tmpdir(), "ftp-")), "power");
const cc = spawnSync("g++", ["-std=c++17", "-Wall", "-Wextra", "-Werror", `-I${join(ROOT, "components/flight_board")}`, join(ROOT, "esphome/test_power.cpp"), "-o", exe], { encoding: "utf8" });
const ask = (cases) => spawnSync(exe, [], { input: cases.map((c) => c.join(" ")).join("\n"), encoding: "utf8" }).stdout.trim().split("\n")
  .map((l) => l.split(" ").map(Number)).map(([b, w, unlimited]) => ({ b, w, unlimited }));

test("the power limit compiles", () => assert.equal(cc.status, 0, cc.stderr));

test("a picture within the limit keeps the chosen brightness", () => {
  const [a, off] = ask([[0.08, 128, 10], [0.5, 0, 10]]);
  assert.equal(a.b, 128);
  assert.equal(off.b, 0, "off stays off");
});

test("a picture over the limit is dimmed to fit, with the ESP32 counted", () => {
  for (const max of [10, 15, 20, 30]) for (const share of [0.3, 0.6, 1]) {
    const [r] = ask([[share, 255, max]]);
    if (r.unlimited <= max) { assert.equal(r.b, 255); continue; }
    assert.ok(r.w <= max, `${share} of white at ${max} W: ${r.w} W`);
    assert.ok(r.w > max - 1.2, "no dimmer than needed");
  }
  const [black] = ask([[0, 255, 45]]);
  assert.ok(black.w >= 2.5, "a black board still counts its electronics");
});

test("an impossible limit bottoms out dim, not off", () => {
  assert.equal(ask([[1, 255, 1]])[0].b, 5);
});

test("night brightness applies only to a fresh night frame, and never brightens", () => {
  const cases = [[1, 0, 128, 32], [0, 0, 128, 32], [1, 0, 20, 32], [1, 11 * 60_000, 128, 32], [-1, 0, 128, 32]];
  const out = spawnSync(exe, ["night"], { input: cases.map((c) => c.join(" ")).join("\n"), encoding: "utf8" }).stdout.trim().split("\n").map(Number);
  assert.deepEqual(out, [32, 128, 20, 128, 128]);
});
