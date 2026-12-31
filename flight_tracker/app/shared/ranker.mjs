// Decides what deserves the board. Pure functions; runs in Node and the browser.
//
// Input: one snapshot ({ts, ac: [...]}) plus the observer `view`
// ({home, main, rare, minEl, maxEl, maxNm, heightM}; may be null).
// Output: scored candidates with human-readable reasons, and a chosen card.

import { floorAt } from "./contrail.mjs";
import { distanceNm, bearingDeg, inWedge, lookAngles, windowFor, canSee, seeRangeNm, skyCeiling, profileFactor, travel, PLACES, cosRunway, HIGH_FT, sunEffect } from "./geo.mjs";
import { isDark } from "./sun.mjs";
import { NOTABLE } from "./names.mjs";
import { decideLayered, layerOf } from "./layers.mjs";

export const KIND = {
  MILITARY: "military", FLYOVER: "flyover", EMERGENCY: "emergency", IN_VIEW: "in-view",
  SOON: "soon", CONTRAIL: "contrail", SECOND: "second-window", AERO_CLUB: "aero-club",
  NOTABLE: "notable", LANDING: "landing", OUTSIDE: "outside", IDLE: "idle",
};

// A heavy or military aircraft is a little more worth a look than another in the
// same spot, no more: what is easiest to spot should win.
const LOW_BONUS = 60, HIGH_BONUS = 30;

const LOOKAHEAD_S = [15, 30, 45, 60, 75, 90, 105, 120];

// A USAFA flyover: a military aircraft already close to campus, low, on a line
// that passes over it soon (or just did). Far-off tracks that happen to point
// at campus don't count.
export const FLYOVER = {
  detectNm: 8,        // only consider aircraft within this distance of campus
  passNm: 1.5,        // inbound: closest approach along the current track
  lookS: 180,         // ...within this many seconds
  justPassedNm: 2.5,  // outbound: still this close and moving away
  maxAglFt: 5000,     // above campus elevation
  minGs: 200,         // knots (230 mph): formation jets, not traffic going by
  campusElevFt: 7250,
};
// The Academy's own trainers (T-53s report as Cirrus SR20s), gliders and the
// Twin Otter jump planes work the field all day.
const ROUTINE_USAFA = new Set(["T53", "SR20", "SR22", "DHC6", "TG16", "TG15", "TG10", "DG50", "DG1T", "ASK2"]);

// Gliders circle and rarely hold a line, so a straight-line look-ahead says
// nothing about whether they'll come into view: they only count once seen.
const GLIDER_TYPES = new Set(["GLID", "GLIM", "TG16", "TG15", "TG10", "DG50", "DG1T", "ASK2"]);
export const isGlider = (ac) => ac.category === "B1" || GLIDER_TYPES.has(ac.t);

// Academy airfield traffic (tow planes, jump plane, trainers, gliders) circles
// and climbs rather than holding a line. Anything seen close to KAFF and low is
// treated as local traffic for a while: no look-ahead, it counts once seen.
export const KAFF_LOCAL = { nm: 2.5, aglFt: 2000, keepMs: 3 * 3600_000 };
function noteKaffTraffic(local, ac, ts) {
  if (typeof ac.lat !== "number") return;
  const alt = typeof ac.alt_baro === "number" ? ac.alt_baro : ac.alt_geom;
  if (typeof alt !== "number" || alt > PLACES.kaff.elevFt + KAFF_LOCAL.aglFt) return;
  if (distanceNm(ac.lat, ac.lon, PLACES.kaff.lat, PLACES.kaff.lon) <= KAFF_LOCAL.nm) local.set(ac.hex, ts);
}

function flyoverCheck(ac, alt, dUsafa) {
  const F = FLYOVER;
  if (dUsafa > F.detectNm || alt > F.campusElevFt + F.maxAglFt) return null;
  if (!(ac.gs >= F.minGs) || typeof ac.track !== "number") return null;
  if (ROUTINE_USAFA.has(ac.t) || ac.category === "B1") return null;
  let cpa = dUsafa, cpaS = 0;
  for (let s = 10; s <= F.lookS; s += 10) {
    const p = predict(ac, alt, s);
    const d = distanceNm(p.lat, p.lon, PLACES.usafa.lat, PLACES.usafa.lon);
    if (d < cpa) { cpa = d; cpaS = s; }
  }
  if (cpaS > 0 && cpa <= F.passNm) return { inbound: true, cpa, inS: cpaS };
  if (cpaS === 0 && dUsafa <= F.justPassedNm) return { inbound: false, cpa: dUsafa, inS: 0 };
  return null;
}

function altitudeOf(ac) {
  if (ac.alt_baro === "ground") return null;
  if (typeof ac.alt_geom === "number") return ac.alt_geom;
  return typeof ac.alt_baro === "number" ? ac.alt_baro : null;
}

function predict(ac, alt, seconds) {
  if (typeof ac.gs !== "number" || typeof ac.track !== "number") return null;
  const [lat, lon] = travel(ac.lat, ac.lon, ac.track, (ac.gs * seconds) / 3600);
  const rate = ac.baro_rate ?? ac.geom_rate ?? 0;
  return { lat, lon, alt: alt + (rate * seconds) / 60 };
}

/** Descending into COS: low, near, coming down, and headed for the field or
 *  lined up with one of its runways. */
export function landingCos(ac, alt) {
  const rate = ac.baro_rate ?? ac.geom_rate ?? 0;
  if (rate >= -300 || alt >= PLACES.cos.elevFt + 5000 || isGlider(ac) || typeof ac.track !== "number") return false;
  if (distanceNm(ac.lat, ac.lon, PLACES.cos.lat, PLACES.cos.lon) >= 15) return false;
  const off = Math.abs(((ac.track - bearingDeg(ac.lat, ac.lon, PLACES.cos.lat, PLACES.cos.lon) + 540) % 360) - 180);
  return off < 45 || cosRunway(ac.track) !== null;
}

// Proposed window scores, off unless view.newScores (only /api/compare sets it):
// distance only takes points away, at one rate for every plane; a plane near its
// size limit loses up to EDGE more; and a sunlit contrail starts high.
export const PROPOSED = { perNm: 2, edge: 300, edgeFrom: 0.5, litStart: 500, litSoon: 480 };
const edgeLoss = (nm, sightNm) => PROPOSED.edge * Math.min(1, Math.max(0, (nm / sightNm - PROPOSED.edgeFrom) / (1 - PROPOSED.edgeFrom)));
// Seen through cloud: what a layer under the plane costs. A high layer (thin
// cirrus) costs nothing, a lower broken one more than a scattered one.
export const CLOUD = { highAglFt: 18000, broken: 150, scattered: 50 };
function cloudLoss(view, alt) {
  const l = view?.newScores && view.wx?.layers;
  if (!l) return 0;
  const under = (x) => x && x.agl < CLOUD.highAglFt && alt >= x.msl;
  return under(l.broken) ? CLOUD.broken : under(l.scattered) ? CLOUD.scattered : 0;
}
// The lowest a trail is worth looking for, in degrees: crossing your view it
// shows its length, coming toward you or going away it is foreshortened.
export const TRAIL_MIN_EL = { side: 5, end: 9 };
export function trailMinEl(view, ac, look) {
  const side = view.trailMinSide ?? TRAIL_MIN_EL.side, end = view.trailMinEnd ?? TRAIL_MIN_EL.end;
  return end - (end - side) * (profileFactor(ac, look) ?? 0.5);
}
// Proposed tiers: (1) window planes, but a daytime trail only from `windowEl` up;
// (2) a trail at least `overheadEl` up, anywhere; (3) the low window trails, only
// when tier 2 is empty.
export const TIERS = { windowEl: 10, overheadEl: 30 };
// A trail also has to be worth turning to look at: this long still to come in
// the window, and this many degrees of it drawn there.
export const TRAIL_SHOW = { secs: 60, deg: 8 };
/** How long a trail will stay in a window from `from` seconds ahead, and how
 *  many degrees of sky it covers there, counting the two minutes already behind. */
export function trailShow(view, ac, alt, wedge, from = 0) {
  let secs = 0, deg = 0, last = null, gone = false;
  for (let s = from - 120; s <= from + 300; s += 15) {
    const p = predict(ac, alt, s);
    if (!p) return null;
    const l = lookAngles(view, p.lat, p.lon, p.alt);
    const inside = inWedge(l.az, wedge) && l.el <= view.maxEl && l.nm <= (view.contrailNm ?? 35) && l.el >= trailMinEl(view, ac, l);
    if (inside && last) deg += Math.hypot((((l.az - last.az + 540) % 360) - 180) * Math.cos((l.el * Math.PI) / 180), l.el - last.el);
    last = inside ? l : null;
    if (s > from) { if (!inside) gone = true; else if (!gone) secs += 15; }
  }
  return { secs, deg };
}
const litPoints = (view, look) => view.newScores ? PROPOSED.litStart - PROPOSED.perNm * look.nm : 250 + Math.max(0, 55 - look.nm) * 2;

/** Score one aircraft. Returns null when it isn't worth the board at all. */
/** local: Map of hex -> last time seen as KAFF traffic (see decide). */
export function scoreAircraft(ac, view, ts = null, local = null) {
  const kaffSeen = local?.get(ac.hex);
  const kaffLocal = kaffSeen !== undefined && (ts ?? kaffSeen) - kaffSeen <= KAFF_LOCAL.keepMs;
  if (typeof ac.lat !== "number" || typeof ac.lon !== "number") return null;
  const alt = altitudeOf(ac);
  if (alt === null) return null; // on the ground

  const military = (ac.dbFlags & 1) === 1;
  const civilMil = military && typeof ac.r === "string" && /^N\d/.test(ac.r);
  const emergency = ["7500", "7600", "7700"].includes(ac.squawk) ? ac.squawk : null;
  const notable = NOTABLE.has(ac.t);
  const dUsafa = distanceNm(ac.lat, ac.lon, PLACES.usafa.lat, PLACES.usafa.lon);
  const dCos = distanceNm(ac.lat, ac.lon, PLACES.cos.lat, PLACES.cos.lon);
  const rate = ac.baro_rate ?? ac.geom_rate ?? 0;
  const special = notable || (military && !civilMil); // earns the small bonus

  const look = view ? lookAngles(view, ac.lat, ac.lon, alt) : null;
  const geoWin = look ? windowFor(view, look) : null;
  const win = look ? windowFor(view, look, ac, alt, ts) : null;
  const sightNm = look ? seeRangeNm(view, ac, ts, look) : null;
  const dark = !!ts && isDark(view?.home, ts);
  const sun = look ? sunEffect(view, look, alt, ts) : null;

  // Look ahead up to two minutes along the current track.
  let entersIn = null, entersLook = null;
  for (const s of isGlider(ac) || kaffLocal ? [] : LOOKAHEAD_S) {
    const p = predict(ac, alt, s);
    if (!p) break;
    if (view && win !== "main" && entersIn === null) {
      const l = lookAngles(view, p.lat, p.lon, p.alt);
      if (windowFor(view, l, ac, p.alt, ts ? ts + s * 1000 : null) === "main") { entersIn = s; entersLook = l; }
    }
  }

  const reasons = [];
  let score = 0, kind = null, status = "";
  const take = (s, k, st, why) => {
    reasons.push(`${why} (${Math.round(s)})`);
    if (s > score) { score = s; kind = k; status = st; }
  };

  if (military && !civilMil) {
    let s = 1000 - Math.min(dUsafa, 150) * 2;
    const fly = flyoverCheck(ac, alt, dUsafa);
    if (fly?.inbound) take(s + 250, KIND.FLYOVER, "USAFA FLYOVER", `military, heading over USAFA: passes ${fly.cpa.toFixed(1)} nm in ${fly.inS}s`);
    else if (fly) take(s + 250, KIND.FLYOVER, "USAFA FLYOVER", `military, just passed over USAFA (${dUsafa.toFixed(1)} nm, moving away)`);
    else if (!view) take(s, KIND.MILITARY, "MILITARY", `military, ${dUsafa.toFixed(0)} nm from USAFA`);
  }
  if (emergency) take(950, KIND.EMERGENCY, `SQUAWK ${emergency}`, `emergency squawk ${emergency}`);

  if (win === "main") {
    if (alt < HIGH_FT || dark) { // no contrails to see after dark
      let s = 600 + Math.min(look.el, 20) * 2;
      s += view.newScores ? -PROPOSED.perNm * look.nm - edgeLoss(look.nm, sightNm) : Math.max(0, 25 - look.nm) * 3;
      if (special) s += LOW_BONUS;
      s += 40 * (profileFactor(ac, look) ?? 0.5); // side-on is easier to see
      take(s, KIND.IN_VIEW, "IN VIEW NOW", `in the window, ${look.el.toFixed(1)}° up, ${look.nm.toFixed(1)} nm`);
    } else {
      if (sun === "lit") take(litPoints(view, look) + (special ? HIGH_BONUS : 0), KIND.CONTRAIL, "CONTRAIL", `contrail lit by the sun, ${look.el.toFixed(1)}° up, ${look.nm.toFixed(1)} nm`);
      else take(250 + look.el * 3 + (special ? HIGH_BONUS : 0), KIND.CONTRAIL, "HIGH OVERHEAD", `high overhead in the window, ${look.el.toFixed(0)}° up`);
    }
  } else if (entersIn !== null) {
    const high = entersLook && alt >= HIGH_FT && !dark; // after dark it's a plane, not a contrail
    let s = (high ? 230 : 560) - entersIn * 0.5 + (special ? (high ? HIGH_BONUS : LOW_BONUS) : 0);
    if (view.newScores) { // judged where it will enter
      const at = ts + entersIn * 1000;
      if (!high) s -= edgeLoss(entersLook.nm, seeRangeNm(view, ac, at, entersLook));
      else if (sunEffect(view, entersLook, alt, at) === "lit") s += PROPOSED.litSoon - 230;
    }
    take(s, high ? KIND.CONTRAIL : KIND.SOON, `${high ? "CONTRAIL" : "IN VIEW IN"} ${Math.floor(entersIn / 60)}:${String(entersIn % 60).padStart(2, "0")}`,
      `enters the window in ${entersIn}s`);
  } else if (win === "rare") {
    // Up high only a trail lit by the sun is easy to spot from there.
    take((alt < HIGH_FT || sun === "lit" ? 240 : 120) + (special ? HIGH_BONUS : 0), KIND.SECOND, "SECOND WINDOW", `in the second window, ${look.el.toFixed(1)}° up`);
  }

  if (civilMil && (win || dUsafa < 5)) take(320, KIND.AERO_CLUB, "AERO CLUB", "military-flagged civil aircraft nearby");
  // With a window to judge by, a heavy ranks by how easy it is to spot; the flat
  // score is only for when there is no view to judge it with.
  if (notable && !view && (dCos < 20 || dUsafa < 20)) take(420, KIND.NOTABLE, "HEAVY", `notable type ${ac.t} nearby`);

  if (dCos < 15 && alt < PLACES.cos.elevFt + 5000 && rate < -300) {
    const rwy = cosRunway(ac.track);
    // Only worth the board when it can actually be seen; otherwise it stays in
    // the candidate list below the minimum score.
    const seen = win || entersIn !== null;
    take(seen ? 150 + (15 - dCos) * 4 : 100, KIND.LANDING, rwy ? `LANDING RWY ${rwy}` : "LANDING COS", `descending into COS, ${dCos.toFixed(1)} nm out`);
  }

  if (!kind) return null;
  if (kind !== KIND.EMERGENCY && kind !== KIND.FLYOVER && cloudLoss(view, alt)) {
    score -= cloudLoss(view, alt);
    reasons.push(`seen through cloud (-${cloudLoss(view, alt)})`);
  }
  if (view?.newScores && !dark && alt >= HIGH_FT && kind !== KIND.EMERGENCY && kind !== KIND.FLYOVER) {
    const where = entersIn !== null && win !== "main" ? entersLook : win ? look : null;
    if (where && where.el < trailMinEl(view, ac, where)) {
      score = Math.min(score, 100);
      reasons.push(`trail too low to see on this heading (under ${trailMinEl(view, ac, where).toFixed(0)}°)`);
    }
    const show = where && trailShow(view, ac, alt, win === "rare" && entersIn === null ? view.rare : view.main, win === "main" ? 0 : entersIn ?? 0);
    if (show && (show.secs < (view.trailSecs ?? TRAIL_SHOW.secs) || show.deg < (view.trailDeg ?? TRAIL_SHOW.deg))) {
      score = Math.min(score, 100);
      reasons.push(`too little trail to see (${show.secs}s left, ${show.deg.toFixed(0)}° of it)`);
    }
  }
  // Nothing earns the board unless it can be seen now or within the look-ahead.
  // It stays in the candidate list, below the minimum score.
  // USAFA flyovers are the exception: worth a heads-up even out of the window.
  if (view && !win && entersIn === null && kind !== KIND.FLYOVER) {
    reasons.push("out of sight and not coming into view");
    score = Math.min(score, 100);
  }
  if (geoWin && !win) {
    if (view.wx && alt >= skyCeiling(view)) reasons.push(`in the window but above the clouds (${view.wx.label || "ceiling"})`);
    else if (view.wx && look.nm > view.wx.visNm) reasons.push(`in the window but beyond the visibility (${(view.wx.visNm / 0.868976).toFixed(0)} mi)`);
    else if (alt >= HIGH_FT && !dark && alt < (view.contrailFloorFt ?? 28000) && look.el < (view.highMinEl ?? 20)) reasons.push(`in the window but below where contrails form now (${Math.round((view.contrailFloorFt ?? 28000) / 100) * 100} ft)`);
    else if (sun === "glare") reasons.push(`in the window but lost in the sun's glare (within ${view.sunDeg ?? 25}° of the sun)`);
    else if (!dark && alt >= HIGH_FT && look.el < (view.highMinEl ?? 20)) reasons.push(`in the window but high traffic only counts ${view.highMinEl ?? 20}° or more up (it is ${look.el.toFixed(1)}°)`);
    else reasons.push(`in the window but too ${dark ? "far for its lights" : "small"} to see at ${look.nm.toFixed(1)} nm (limit ${sightNm.toFixed(1)} nm)`);
  }
  // For "IN VIEW IN m:ss" / "CONTRAIL m:ss" cards, the predicted arrival as a time, so the board
  // can count down every second instead of in steps of the poll interval.
  const countdownLabel = /^(IN VIEW IN|CONTRAIL) \d/.test(status ?? "") ? status.replace(/ \d+:\d+$/, "") : null;
  const countdownTo = ts && entersIn !== null && countdownLabel ? ts + entersIn * 1000 : null;
  // A flyover shows wherever it is, so say whether it can actually be seen.
  const inSight = kind === KIND.FLYOVER && !!look && look.el >= (view.outsideMinEl ?? 5) && canSee(view, look, ac, alt, ts);
  return { inSight, sightNm, landing: !kaffLocal && landingCos(ac, alt), hex: ac.hex, score: Math.round(score), kind, status, countdownTo, countdownLabel, trail: !!win && sun === "lit", reasons, ac, alt, look, win, entersIn, entersLook, dUsafa, dCos };
}

/**
 * Score an aircraft that can be seen from outside in any direction, for when
 * nothing qualifies for the window (view.outside). The same measures as a
 * plane in the window, without the window. Null when it can't be seen.
 */
export function scoreOutside(ac, view, ts = null) {
  if (typeof ac.lat !== "number" || typeof ac.lon !== "number") return null;
  const alt = altitudeOf(ac);
  if (alt === null) return null;
  const look = lookAngles(view, ac.lat, ac.lon, alt);
  if (look.el < (view.outsideMinEl ?? 5) || !canSee(view, look, ac, alt, ts)) return null;
  const military = (ac.dbFlags & 1) === 1, emergency = ["7500", "7600", "7700"].includes(ac.squawk);
  const highByDay = alt >= HIGH_FT && !(ts && isDark(view.home, ts));
  let s = highByDay ? 250 + Math.min(look.el, 60) * 3
    : 600 + Math.max(0, 25 - look.nm) * 3 + Math.min(look.el, 20) * 2 + 40 * (profileFactor(ac, look) ?? 0.5);
  if (NOTABLE.has(ac.t) || military) s += highByDay ? HIGH_BONUS : LOW_BONUS;
  if (emergency) s += 350;
  const score = Math.round(s);
  return { sightNm: seeRangeNm(view, ac, ts, look), landing: landingCos(ac, alt), hex: ac.hex, score, kind: KIND.OUTSIDE, status: "", countdownTo: null, countdownLabel: null, trail: sunEffect(view, look, alt, ts) === "lit",
    reasons: [`visible outside, ${look.el.toFixed(0)}° up, ${look.nm.toFixed(1)} nm (${score})`],
    ac, alt, look, win: null, entersIn: null, entersLook: null, outside: true,
    dUsafa: distanceNm(ac.lat, ac.lon, PLACES.usafa.lat, PLACES.usafa.lon), dCos: distanceNm(ac.lat, ac.lon, PLACES.cos.lat, PLACES.cos.lon) };
}

// A high plane already showing in a window keeps its card down to this angle.
const KEEP_HIGH_EL_DEG = 10;

/** The card for a high plane that was already showing in a window and no longer
 *  qualifies as a new one: it stays in view until it leaves the window or gets
 *  low, however far off and wherever the sun is. Null otherwise. */
function keepHigh(was, ac, view, ts) {
  if (!view || !ac || !was.win || was.outside || was.countdownTo || isDark(view.home, ts)) return null;
  const alt = altitudeOf(ac);
  const floor = Math.max(HIGH_FT, view.contrailFloorFt ?? 28000);
  if (alt === null || alt < floor || typeof ac.lat !== "number") return null;
  const look = lookAngles(view, ac.lat, ac.lon, alt);
  const win = inWedge(look.az, view.main) ? "main" : inWedge(look.az, view.rare) ? "rare" : null;
  if (!win || look.el > view.maxEl || look.el < KEEP_HIGH_EL_DEG) return null;
  if (view.wx && (alt >= view.wx.ceilingMsl || look.nm > view.wx.visNm)) return null;
  const sun = sunEffect(view, look, alt, ts);
  if (sun === "glare") return null;
  if (view.newScores) {
    const show = trailShow(view, ac, alt, win === "rare" ? view.rare : view.main);
    if (look.el < trailMinEl(view, ac, look) || (show && show.secs < (view.trailSecs ?? TRAIL_SHOW.secs))) return null;
  }
  // Scored as any high plane in the window, so a better one takes over.
  return { ...was, ac, alt, look, win, score: Math.round(view.newScores && sun === "lit" ? litPoints(view, look) : 250 + look.el * 3), kind: KIND.CONTRAIL, status: "HIGH OVERHEAD",
    countdownTo: null, countdownLabel: null, trail: sun === "lit", reasons: [`still in the window, ${look.el.toFixed(1)}° up`] };
}

/** Whether an aircraft will still be visible outside `s` seconds from now. */
function staysOutside(c, view, ts, s) {
  const p = predict(c.ac, c.alt, s);
  return !p || scoreOutside({ ...c.ac, lat: p.lat, lon: p.lon, alt_geom: p.alt }, view, ts + s * 1000) !== null;
}

/** The earlier outside pick, by score, kept for /api/compare: the best score seen on two polls in a row that will
 *  still be visible in a minute. It then stays: only a much better aircraft
 *  replaces it, and not soon. */
export function decideOutside(snapshot, view, prev, t) {
  const ts = snapshot.ts;
  const list = (snapshot.ac || []).map((ac) => scoreOutside(ac, view, ts)).filter(Boolean).sort((a, b) => b.score - a.score);
  const streaks = {};
  for (const c of list) streaks[c.hex] = (prev?.outsideStreaks?.[c.hex] ?? 0) + 1;
  const leader = list.find((c) => streaks[c.hex] >= t.confirmPolls && staysOutside(c, view, ts, t.outsideOutlookS)) ?? null;
  const was = prev?.chosen?.outside ? prev : null;
  let chosen = leader, held = false, lastQualified = leader ? ts : null, why = "nothing for the window: best of what's visible outside";
  if (was) {
    const cur = list.find((c) => c.hex === was.chosen.hex);
    const dwell = ts - was.since;
    if (cur) {
      const beaten = leader && leader.hex !== cur.hex && dwell >= t.outsideDwellMs &&
        leader.score - cur.score >= Math.max(t.switchMargin, cur.score * t.switchRatio);
      if (!beaten) { chosen = cur; lastQualified = ts; }
    } else if (!leader && ts - was.lastQualified <= t.outsideGraceMs) {
      chosen = was.chosen; held = true; lastQualified = was.lastQualified;
      why = `holding: last seen outside ${Math.round((ts - lastQualified) / 1000)}s ago`;
    }
  }
  return { chosen, held, lastQualified, why, streaks, list };
}

const KEEP_TRAIL_DEG = 25;

export const DEFAULT_TUNING = {
  outsideGraceMs: 20_000, // keep an outside card this long after it can't be seen
  outsideDwellMs: 90_000, // ...and this long before a better outside aircraft can take over
  outsideOutlookS: 60,    // an outside card must stay visible this much longer to be shown
  outsideHoldMs: 45_000,  // a countdown to the window waits until an outside card has had this long
  minScore: 140,       // below this, nothing deserves the board
  graceMs: 45_000,     // keep a card this long after it stops qualifying
  trailGraceMs: 90_000, // ...or this long for a contrail, which outlasts its plane in the window
  minDwellMs: 40_000,  // a card that still qualifies is shown at least this long...
  minDwellUrgentMs: 20_000, // ...or this long, when a flyover, an emergency or (over a countdown) a visible aircraft comes up
  switchMargin: 60,    // a challenger must beat the current card by this many points...
  switchRatio: 0.15,
  heldYieldMs: 20_000, // a held card yields to any qualifying aircraft after this long
  confirmPolls: 2,     // a new card must qualify on this many polls in a row...
  confirmKinds: ["flyover", "emergency"], // ...except these, which show at once   // ...or by this fraction of its score, whichever is larger
};

/**
 * Pick the card for a snapshot. `prev` is the previous decision, so the board
 * doesn't blink: a card stays up for `graceMs` after its aircraft stops
 * qualifying (edge of the window, a missed poll, a prediction that flickers),
 * and a different aircraft only takes over when it is clearly better.
 */
export function decide(snapshot, baseView, prevAny = null, tuning = DEFAULT_TUNING, pickOutside = decideLayered) {
  // An outside card is only a filler: the window logic treats it as an idle board.
  const prev = prevAny?.chosen?.outside ? { ...prevAny, chosen: null, lastQualified: null } : prevAny;
  const t = { ...DEFAULT_TUNING, ...tuning };
  // The weather at this moment limits what can be seen.
  // Weather and the contrail floor at this moment limit what can be seen.
  const ts = snapshot.ts;
  const floor = baseView ? floorAt(snapshot?.upper, ts, baseView.contrailMaxTempC ?? -45) : null;
  const view = baseView && (snapshot?.wx || floor !== null)
    ? { ...baseView, ...(snapshot.wx ? { wx: snapshot.wx } : {}), ...(floor !== null ? { contrailFloorFt: floor } : {}) }
    : baseView;
  // One map carried along the chain of decisions; old entries pruned hourly.
  const local = prev?.kaffLocal ?? new Map();
  for (const ac of snapshot?.ac || []) noteKaffTraffic(local, ac, ts);
  if (ts % 3600_000 < 15_000) for (const [h, t0] of local) if (ts - t0 > KAFF_LOCAL.keepMs) local.delete(h);
  const cands = [];
  for (const ac of snapshot?.ac || []) {
    // A trail doesn't vanish at the edge of the sunlit zone: one already on the
    // board keeps counting well past it, until it leaves the window.
    const shown = prev?.chosen?.trail && prev.chosen.hex === ac.hex;
    const v = shown ? { ...view, contrailSunDeg: (view.contrailSunDeg ?? 50) + KEEP_TRAIL_DEG } : view;
    const c = scoreAircraft(ac, v, ts, local);
    if (c) cands.push(c);
  }
  if (prev?.chosen) {
    const i = cands.findIndex((c) => c.hex === prev.chosen.hex);
    if (i < 0 || cands[i].score < t.minScore) {
      const kept = keepHigh(prev.chosen, (snapshot.ac || []).find((a) => a.hex === prev.chosen.hex), view, ts);
      if (kept) cands.splice(i < 0 ? cands.length : i, i < 0 ? 0 : 1, kept);
    }
  }
  // With a trail high overhead, the low window trails step aside for it.
  let outsideSnapshot = snapshot, card = prev;
  if (view?.newScores && view.outside) {
    const overhead = (snapshot.ac || []).filter((ac) => {
      const o = layerOf(ac, view, ts);
      return o && o.contrail && o.look.el >= (view.overheadEl ?? TIERS.overheadEl);
    });
    if (overhead.length) {
      const low = (c) => {
        const at = c.win ? c.look : c.entersLook;
        return at && c.alt >= HIGH_FT && !isDark(view.home, ts) && c.kind !== KIND.EMERGENCY && c.kind !== KIND.FLYOVER
          && at.el < (view.windowEl ?? TIERS.windowEl);
      };
      const aside = new Set(cands.filter(low).map((c) => c.hex));
      cands.splice(0, cands.length, ...cands.filter((c) => !aside.has(c.hex)));
      if (aside.has(card?.chosen?.hex)) card = { ...card, chosen: null, lastQualified: null };
      outsideSnapshot = { ...snapshot, ac: overhead };
    }
  }
  cands.sort((a, b) => b.score - a.score);
  // Count consecutive qualifying polls so a one-poll blip can't take the board.
  const streaks = {};
  for (const c of cands) if (c.score >= t.minScore) streaks[c.hex] = (prev?.streaks?.[c.hex] ?? 0) + 1;
  const leader = cands.find((c) => c.score >= t.minScore &&
    (streaks[c.hex] >= t.confirmPolls || t.confirmKinds.includes(c.kind) || c.hex === card?.chosen?.hex)) ?? null;

  let chosen = leader, why = leader ? "highest score" : "nothing interesting: idle card";
  let lastQualified = leader ? ts : null, held = false;

  if (card?.chosen) {
    const cur = cands.find((c) => c.hex === card.chosen.hex);
    const qualifies = cur && cur.score >= t.minScore;
    const lastOk = qualifies ? ts : card.lastQualified ?? card.since;
    const graceMs = card.chosen.trail ? Math.max(t.graceMs, t.trailGraceMs) : t.graceMs;
    const inGrace = ts - lastOk <= graceMs;
    const dwell = ts - card.since;

    if (qualifies || inGrace) {
      // The current card is still valid (or within its grace period).
      // Show its latest data if the aircraft is still reported.
      const current = qualifies ? cur
        : { ...(cur || card.chosen), score: card.chosen.score, kind: card.chosen.kind, status: card.chosen.status, trail: card.chosen.trail,
            reasons: [`holding ${Math.round((ts - lastOk) / 1000)}s of ${graceMs / 1000}s grace`] };
      held = !qualifies;
      chosen = current;
      lastQualified = lastOk;
      why = qualifies ? "still the best" : `holding: stopped qualifying ${Math.round((ts - lastOk) / 1000)}s ago`;

      if (leader && leader.hex !== current.hex) {
        // A card only in its grace period yields to any qualifying aircraft.
        // A held card keeps its old score for display only. Right away only a
        // higher-scoring aircraft beats it (its own aircraft may be back on
        // the next poll); after heldYieldMs anything that qualifies does.
        const goneMs = ts - lastOk;
        const needed = qualifies ? Math.max(t.switchMargin, current.score * t.switchRatio)
          : goneMs >= t.heldYieldMs ? -Infinity : 0;
        const ahead = leader.score - current.score;
        // A prediction never displaces an aircraft that is actually visible.
        const predictionOverVisible = qualifies && current.win && leader.kind === KIND.SOON;
        const urgent = !qualifies || t.confirmKinds.includes(leader.kind) || (leader.win === "main" && current.win !== "main");
        const minDwell = urgent ? Math.min(t.minDwellUrgentMs, t.minDwellMs) : t.minDwellMs;
        if (dwell >= minDwell && ahead >= needed && !predictionOverVisible) {
          chosen = leader; lastQualified = ts; held = false;
          why = qualifies ? `switched: ${leader.ac.flight || leader.hex} is ${ahead} points ahead`
            : `switched: ${leader.ac.flight || leader.hex} replaces a card whose aircraft left`;
        } else if (qualifies) {
          why = `kept (${leader.ac.flight || leader.hex} only ${ahead} ahead` +
            `${dwell < minDwell ? `, current shown ${Math.round(dwell / 1000)}s < ${minDwell / 1000}s` : ""})`;
        }
      }
    }
  }
  let outsideStreaks, shown = cands.slice(0, 8);
  if (view?.outside) {
    const o = pickOutside(outsideSnapshot, view, prevAny, t);
    outsideStreaks = o.streaks;
    const was = prevAny?.chosen?.outside ? prevAny : null;
    const staying = was && o.chosen?.hex === was.chosen.hex;
    // Something visible in the window takes over at once. A mere countdown lets
    // the outside card finish its minimum time, and a new outside card isn't
    // started while an aircraft for the window is about to be confirmed.
    const wait = chosen?.countdownTo && staying && ts - was.since < t.outsideHoldMs;
    const pending = !chosen && !staying && cands.some((c) => c.score >= t.minScore);
    if ((!chosen && !pending || wait) && o.chosen) {
      ({ chosen, held, lastQualified, why } = o);
      const top = o.list.slice(0, 4);
      shown = [...top, ...cands.filter((c) => !top.some((x) => x.hex === c.hex))].slice(0, 8);
    }
  }
  const since = prevAny?.chosen && chosen && prevAny.chosen.hex === chosen.hex && !!prevAny.chosen.outside === !!chosen.outside ? prevAny.since : ts;
  return { ts, chosen, since, lastQualified, held, why, streaks, kaffLocal: local, wx: snapshot.wx ?? null, contrailFloorFt: view?.contrailFloorFt ?? null, contrailFloorSource: floor !== null ? "forecast" : "default", routes: snapshot.routes ?? null, airlines: snapshot.airlines ?? null, outsideStreaks, candidates: shown, nearby: (snapshot.ac || []).length };
}
