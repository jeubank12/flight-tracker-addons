import { test } from "node:test";
import assert from "node:assert/strict";
import { createBoardWatch } from "../boardwatch.mjs";

test("board watch notes restarts with their reason, fetch gaps and low memory", () => {
  let t = 0;
  const lines = [];
  const w = createBoardWatch({ file: null, log: (m) => lines.push(m), now: () => t });
  const fetch = (up, rr = 1, heap = 90000) => w.fetched(new URLSearchParams(`up=${up}&rr=${rr}&heap=${heap}&blk=30000`), "192.0.2.5");
  fetch(100); t += 5000; fetch(105); t += 5000; fetch(110);
  assert.equal(lines.length, 1, "only the first fetch is noted while all is well");
  t += 5000; fetch(3, 4);
  assert.ok(lines.at(-1).includes("RESTARTED") && lines.at(-1).includes("crash"), lines.at(-1));
  t += 40_000; w.tick();
  assert.ok(lines.at(-1).includes("no fetch for 40s"));
  w.tick();
  assert.equal(lines.filter((l) => l.includes("no fetch")).length, 1, "a gap is noted once");
  fetch(45, 4, 30000);
  assert.ok(lines.some((l) => l.includes("fetching again")));
  assert.ok(lines.some((l) => l.includes("low memory")));
});

test("a board on older firmware (no health report) isn't mistaken for a restart", () => {
  let t = 0;
  const lines = [];
  const w = createBoardWatch({ file: null, log: (m) => lines.push(m), now: () => t });
  w.fetched(new URLSearchParams(""), "192.0.2.5");
  t += 5000; w.fetched(new URLSearchParams("up=7&rr=3"), "192.0.2.5");
  assert.ok(!lines.some((l) => l.includes("up 0s")), lines.join("\n"));
  assert.ok(!lines.some((l) => l.includes("RESTARTED")));
});
