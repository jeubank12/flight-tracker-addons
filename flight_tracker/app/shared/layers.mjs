// The OVH card: what to show when nothing qualifies for a window (the windows
// keep their scoring, in ranker.mjs). The first layer with a plane wins:
//
//   1  an emergency squawk
//   2  big enough to see, or high enough to be trailing (near the sun, or else
//      high enough above the horizon for its distance)
//   3  anything else high enough above the horizon for its distance
//
// Within a layer the closest and lowest, by straight-line distance, wins.

import { HIGH_FT, PLACES, distanceNm, lookAngles, seeRangeNm, skyCeiling, sunEffect } from "./geo.mjs";
import { isDark, sunSeparationDeg } from "./sun.mjs";
import { KIND, landingCos } from "./ranker.mjs";

export const LAYERS = {
  nearNm: 10, nearElDeg: 5,     // minimum angle up to this distance...
  elPerNm: 0.33, maxMinDeg: 20, // ...then rising with distance, up to this
  dwellMs: 40_000,              // a card stays this long against a closer plane in its layer
  upDwellMs: 20_000,            // ...and this long against a better layer
  closerBy: 0.75,               // "closer" means under this share of the card's distance
  graceMs: 20_000,              // a card whose plane no longer qualifies is held this long
};

export const minElFor = (nm) => Math.min(LAYERS.maxMinDeg, LAYERS.nearElDeg + Math.max(0, nm - LAYERS.nearNm) * LAYERS.elPerNm);

/** 0 no contrail, 1 maybe (high enough for one), 2 likely (and near the sun). */
export function contrailValue(view, look, altFt, ts) {
  if (isDark(view.home, ts) || altFt < Math.max(HIGH_FT, view.contrailFloorFt ?? 28000)) return 0;
  const sep = sunSeparationDeg(view.home, ts, look.az, look.el);
  return sep !== null && sep < (view.contrailSunDeg ?? 50) ? 2 : 1;
}

/** An aircraft as an OVH candidate, or null if it isn't worth showing. */
export function layerOf(ac, view, ts) {
  const alt = ac.alt_baro === "ground" ? null : typeof ac.alt_geom === "number" ? ac.alt_geom : ac.alt_baro;
  if (typeof ac.lat !== "number" || typeof ac.lon !== "number" || typeof alt !== "number") return null;
  const look = lookAngles(view, ac.lat, ac.lon, alt);
  const sky = view.horizon?.[Math.round(look.az) % 360];
  const floor = Math.max(view.outsideMinEl ?? 5, typeof sky === "number" ? sky + (view.horizonMargin ?? 0.3) : view.minEl);
  if (look.el < floor) return null;
  if (view.wx && (alt >= skyCeiling(view) || look.nm > view.wx.visNm)) return null;

  const emergency = ["7500", "7600", "7700"].includes(ac.squawk);
  const contrail = look.nm <= (view.contrailNm ?? 35) ? contrailValue(view, look, alt, ts) : 0;
  const sep = sunSeparationDeg(view.home, ts, look.az, look.el);
  if (contrail !== 2 && sep !== null && sep < (view.sunDeg ?? 25)) return null; // lost in the glare
  const sightNm = seeRangeNm(view, ac, ts, look);
  const highEnough = look.el >= minElFor(look.nm);
  // A plane that only might be trailing still has to be high enough up.
  const layer = emergency && (look.nm <= sightNm || contrail) ? 1
    : look.nm <= sightNm || contrail === 2 || (contrail === 1 && highEnough) ? 2
    : highEnough && !contrail ? 3 : null;
  if (!layer) return null;
  const slant = Math.hypot(look.nm, Math.max(0, alt * 0.3048 - view.home.elevM) / 1852);
  return { hex: ac.hex, ac, alt, look, slant, layer, contrail, sightNm, kind: KIND.OUTSIDE, outside: true,
    score: Math.round(1000 - slant), status: "", countdownTo: null, countdownLabel: null,
    trail: sunEffect(view, look, alt, ts) === "lit", landing: landingCos(ac, alt),
    reasons: [`OVH layer ${layer}: ${look.el.toFixed(0)}° up, ${slant.toFixed(1)} nm away`], win: null, entersIn: null, entersLook: null,
    dUsafa: distanceNm(ac.lat, ac.lon, PLACES.usafa.lat, PLACES.usafa.lon), dCos: distanceNm(ac.lat, ac.lon, PLACES.cos.lat, PLACES.cos.lon) };
}

/** Same shape as the OVH picker in ranker.mjs, so decide() can use either. */
export function decideLayered(snapshot, view, prev, t) {
  const ts = snapshot.ts;
  const list = (snapshot.ac || []).map((ac) => layerOf(ac, view, ts)).filter(Boolean)
    .sort((a, b) => a.layer - b.layer || a.slant - b.slant);
  const streaks = {};
  for (const c of list) streaks[c.hex] = (prev?.outsideStreaks?.[c.hex] ?? 0) + 1;
  const leader = list.find((c) => streaks[c.hex] >= t.confirmPolls) ?? null;
  const was = prev?.chosen?.outside ? prev : null;
  let chosen = leader, held = false, lastQualified = leader ? ts : null, why = "layered pick";
  if (was) {
    const cur = list.find((c) => c.hex === was.chosen.hex);
    const age = ts - was.since;
    if (cur) {
      const better = leader && leader.hex !== cur.hex &&
        (leader.layer < cur.layer ? age >= LAYERS.upDwellMs
          : leader.layer === cur.layer && age >= LAYERS.dwellMs && leader.slant < cur.slant * LAYERS.closerBy);
      if (!better) { chosen = cur; lastQualified = ts; }
    } else if (!leader && ts - was.lastQualified <= LAYERS.graceMs) {
      chosen = was.chosen; held = true; lastQualified = was.lastQualified;
    }
  }
  return { chosen, held, lastQualified, why, streaks, list };
}
