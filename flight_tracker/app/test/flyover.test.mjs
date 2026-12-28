import { test } from "node:test";
import assert from "node:assert/strict";
import { rng, makeWorld, plane, timeWhere } from "./helpers.mjs";
import { scoreAircraft, KIND, FLYOVER } from "../shared/ranker.mjs";
import { bearingDeg, PLACES, travel } from "../shared/geo.mjs";

const { view } = makeWorld(rng());
const noon = timeWhere(view.home, (el) => el > 15);

/** A military aircraft low, a mile short of campus and heading over it. */
function inbound(gs) {
  const [lat, lon] = travel(PLACES.usafa.lat, PLACES.usafa.lon, 180, 1);
  return plane(view.home, 0, 1, { lat, lon, gs, track: bearingDeg(lat, lon, PLACES.usafa.lat, PLACES.usafa.lon), alt_baro: FLYOVER.campusElevFt + 800, dbFlags: 1, t: "F16" });
}

test("only something fast is a flyover, and one that can't be seen is marked so", () => {
  assert.notEqual(scoreAircraft(inbound(170), view, noon)?.kind, KIND.FLYOVER);
  const c = scoreAircraft(inbound(350), view, noon);
  assert.equal(c.kind, KIND.FLYOVER);
  assert.equal(c.inSight, false, "the random observer is far from campus");
});
