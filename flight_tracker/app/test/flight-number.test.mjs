import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSnapshots } from "../shared/snapshots.mjs";

test("an all-zero flight number is dropped, so the tail number or hex shows", () => {
  const ac = [{ hex: "a1", flight: "00000   ", r: "00-0000" }, { hex: "a2", flight: "0000" }, { hex: "a3", flight: "TST100  " }];
  const [snap] = buildSnapshots([{ ts: 1, kind: "point", ac }]);
  assert.deepEqual(snap.ac.map((a) => a.flight || a.r || a.hex), ["00-0000", "a2", "TST100  "]);
});
