import { test } from "node:test";
import assert from "node:assert/strict";
import { retryPlan, MAX_BACKOFF_MS } from "../retry.mjs";

const both = ["adsb_fi", "adsb_lol"];

test("a single stall retries the same source after a second", () => {
  assert.deepEqual(retryPlan(1, both, 10_000), { next: "adsb_fi", waitMs: 1_000 });
});

test("a second failure switches to the backup source straight away", () => {
  assert.deepEqual(retryPlan(2, both, 10_000), { next: "adsb_lol", waitMs: 1_000 });
});

test("after that it alternates sources and backs off, up to a cap", () => {
  const plans = [3, 4, 5, 6].map((f) => retryPlan(f, both, 10_000));
  assert.deepEqual(plans.map((p) => p.next), ["adsb_fi", "adsb_lol", "adsb_fi", "adsb_lol"]);
  assert.ok(plans.every((p, i) => i === 0 || p.waitMs >= plans[i - 1].waitMs), "waits never shrink");
  assert.equal(retryPlan(50, both, 10_000).waitMs, MAX_BACKOFF_MS);
});

test("with one source it keeps retrying that source", () => {
  for (const f of [1, 2, 3, 9]) assert.equal(retryPlan(f, ["adsb_fi"], 10_000).next, "adsb_fi");
});

test("a typical stall costs well under 30 seconds between good polls", () => {
  // poll interval 10 s, then a 6 s timeout, then the 1 s retry (about a second to answer)
  const gap = 10_000 + 6_000 + retryPlan(1, both, 10_000).waitMs + 1_000;
  assert.ok(gap <= 20_000, `${gap / 1000}s`);
});
