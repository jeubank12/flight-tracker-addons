// Draws the 128x64 board into an RGB buffer. Runs in Node (frames for the
// LED panel) and in the browser (preview), so both always match.

import { glyph, GLYPH_W, GLYPH_H, ADVANCE } from "./font5x7.mjs";
import { compassWord, distanceNm, bearingDeg, lookAngles } from "./geo.mjs";
import { typeName } from "./names.mjs";
import { flightLabel, routeCallsign, routeText } from "./routes.mjs";
import { drawImage } from "./logo.mjs";
import { classOf, drawSilhouette } from "./silhouettes.mjs";
const SILHOUETTE_COLOR = [175, 175, 170];
import { KIND } from "./ranker.mjs";

export const W = 128, H = 64;

export const COLORS = {
  white: [255, 244, 225], dim: [110, 104, 96], faint: [58, 54, 50],
  amber: [255, 168, 0], red: [255, 45, 35], green: [70, 225, 95], blue: [80, 155, 255],
  cyan: [0, 205, 225], purple: [190, 110, 255], yellow: [255, 225, 60],
};

export const KIND_COLOR = {
  [KIND.FLYOVER]: COLORS.red, [KIND.MILITARY]: COLORS.red, [KIND.EMERGENCY]: COLORS.red,
  [KIND.IN_VIEW]: COLORS.green, [KIND.SOON]: COLORS.yellow, [KIND.CONTRAIL]: COLORS.cyan,
  [KIND.SECOND]: COLORS.blue, [KIND.AERO_CLUB]: COLORS.purple, [KIND.NOTABLE]: COLORS.amber,
  [KIND.LANDING]: COLORS.blue, [KIND.OUTSIDE]: [255, 120, 30],
};

export class Canvas {
  /** overlays: pass an array to collect the live parts (clock, status line)
   *  as drawing instructions instead of drawing them (see liveText). */
  constructor(overlays = null) { this.px = new Uint8Array(W * H * 3); this.overlays = overlays; }
  set(x, y, c) {
    x |= 0; y |= 0;
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 3;
    this.px[i] = c[0]; this.px[i + 1] = c[1]; this.px[i + 2] = c[2];
  }
  rect(x, y, w, h, c) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c); }
  line(x0, y0, x1, y1, c) {
    x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.set(x0, y0, c);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }
  /** Draws text; returns the x after the last glyph. */
  text(x, y, str, c, scale = 1) {
    for (const ch of String(str)) {
      const g = glyph(ch);
      for (let row = 0; row < GLYPH_H; row++)
        for (let col = 0; col < GLYPH_W; col++)
          if (g[row] & (1 << (GLYPH_W - 1 - col))) this.rect(x + col * scale, y + row * scale, scale, scale, c);
      x += ADVANCE * scale;
    }
    return x;
  }
}

export const textWidth = (s, scale = 1) => (String(s).length * ADVANCE - 1) * scale;

/** Fit a string into `maxPx` at scale 1, trimming with no ellipsis glyph. */
function fit(s, maxPx) {
  const max = Math.floor((maxPx + 1) / ADVANCE);
  return s.length > max ? s.slice(0, max) : s;
}

/**
 * The live parts of the board: the clock and the status line next to it.
 * The physical board draws these itself every second from its own clock, so
 * they never wait for data. Kinds:
 *   clock     - the time, h:mm (12-hour, no leading zero)
 *   status    - fixed text, fitted to the room left of the footer clock
 *   countdown - "<text> m:ss" until toMs (text defaults to "IN VIEW IN"), then
 *               "ARRIVING NOW" / "<text without IN> NOW", fitted the same way
 * align: "left" (x is the left edge), "center" (centered on the board),
 * "right" (right edge at the board's right edge).
 */
export const FOOTER_Y = 55;

/** Draw (or, when collecting, record) one live element. Returns its width. */
export function liveText(cv, spec, nowTs, tz) {
  if (cv.overlays) { cv.overlays.push(spec); return 0; }
  drawLive(cv, spec, nowTs, tz, null);
  return 0;
}

/** Draw one live element at time nowTs. footerClockWidth: width of the footer
 *  clock (for fitting the status line); computed when not given. */
export function drawLive(cv, spec, nowTs, tz, footerClockWidth) {
  const scale = spec.scale || 1;
  let text;
  if (spec.kind === "clock") text = fmtClock(nowTs, tz);
  else if (spec.kind === "countdown") text = countdownText(spec.toMs - nowTs, spec.text || undefined);
  else text = spec.text;
  if (spec.kind !== "clock") {
    const cw = footerClockWidth ?? textWidth(fmtClock(nowTs, tz));
    text = fit(text, W - cw - 4 - 2 * (spec.x || 0));
  }
  const w = textWidth(text, scale);
  const x = spec.align === "center" ? Math.round((W - w) / 2) : spec.align === "right" ? W - w - (spec.x || 0) : spec.x;
  cv.text(x, spec.y, text, spec.color, scale);
}

export function fmtClock(ts, tz) {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" })
      .format(new Date(ts)).replace(/\s?[AP]M$/i, "");
  } catch {
    return new Date(ts).toISOString().slice(11, 16);
  }
}

function fmtAlt(ft) {
  if (typeof ft !== "number") return "";
  return ft >= 18000 ? `FL${Math.round(ft / 100)}` : `${Math.round(ft / 100) * 100}FT`;
}

/**
 * The window as a small square picture: left to right is the window's span of
 * bearings, bottom to top is height above the horizon on a curve that gives
 * the low sky more room (0 deg at the skyline row, view.windowTopDeg at the
 * top). The real skyline is drawn with ground below it, then the aircraft's
 * recent path as a fading white trail and a dot where it is now. An aircraft
 * not yet in view gets an arrow at the edge where it will come in.
 */
function drawWindowView(cv, x0, y0, S, view, wedge, c, trail, color, held = false) {
  const [a, b] = wedge;
  const span = ((b - a + 360) % 360) || 360;
  const top = Number(view?.windowTopDeg) || 25;
  const ground = 4, base = y0 + S - 1 - ground; // row of 0 deg
  const k = 3; // degrees; the curve is near-linear above this, stretched below
  const colOf = (az) => {
    const off = (az - a + 360) % 360;
    if (off <= span) return x0 + (off / span) * (S - 1);
    const left = (a - az + 360) % 360, right = (az - b + 360) % 360;
    return left < right ? x0 - (left / span) * (S - 1) : x0 + S - 1 + (right / span) * (S - 1);
  };
  const rowOf = (el) => el >= 0
    ? base - (Math.log1p(el / k) / Math.log1p(top / k)) * (base - y0)
    : base - el; // one row per degree below level
  const inside = (x, y) => x >= x0 && x < x0 + S && y >= y0 && y < y0 + S;
  const put = (x, y, col) => { x = Math.round(x); y = Math.round(y); if (inside(x, y)) cv.set(x, y, col); };
  const seg = (xa, ya, xb, yb, col) => {
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(xb - xa), Math.abs(yb - ya))));
    for (let i = 0; i <= n; i++) put(xa + ((xb - xa) * i) / n, ya + ((yb - ya) * i) / n, col);
  };

  // Frame, then skyline with ground below it.
  for (let i = -1; i <= S; i++) {
    cv.set(x0 + i, y0 - 1, COLORS.faint); cv.set(x0 + i, y0 + S, COLORS.faint);
    cv.set(x0 - 1, y0 + i, COLORS.faint); cv.set(x0 + S, y0 + i, COLORS.faint);
  }
  for (let i = 0; i < S; i++) {
    const az = Math.round(a + (span * i) / (S - 1)) % 360;
    const sky = view?.horizon?.[az];
    const ys = Math.round(rowOf(typeof sky === "number" ? sky : 0));
    for (let y = ys + 1; y < y0 + S; y++) put(x0 + i, y, [30, 24, 15]);
    put(x0 + i, ys, [120, 100, 70]);
  }

  // Trail, fading from dim (oldest) to bright (newest).
  const pts = (trail || []).map((p) => {
    const l = lookAngles(view, p.lat, p.lon, p.alt);
    return [colOf(l.az), rowOf(l.el)];
  });
  for (let i = 1; i < pts.length; i++) {
    const f = 0.35 + 0.5 * (i / (pts.length - 1));
    seg(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], COLORS.white.map((v) => Math.round(v * f)));
  }

  // A held card (its aircraft stopped qualifying) shows where the aircraft
  // was last seen, as "leaving", rather than its last qualifying position.
  if (held) {
    const last = trail?.length ? trail[trail.length - 1] : null;
    c = { ...c, win: null, entersLook: null, look: last ? lookAngles(view, last.lat, last.lon, last.alt) : c.look };
  }
  const now = c.win ? c.look : null;
  if (now) {
    const x = Math.round(colOf(now.az)), y = Math.round(rowOf(now.el));
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) put(x + i, y + j, color);
  } else if (c.entersLook || c.look) {
    // Arrow on the edge: where it will come in (pointing inward), or where it
    // went after leaving the view (dimmer, pointing outward).
    const leaving = !c.entersLook;
    // Horizontal position comes from where the aircraft is now, never from the
    // predicted entry point: the prediction steps 15 s at a time and bends with
    // turns, so it can land deep inside the window and then drift. Coming in,
    // the arrow sits on the edge on the aircraft's side, at the height it is
    // expected to appear.
    const now = c.look || c.entersLook;
    const ex = colOf(now.az);
    const ey = rowOf(leaving ? now.el : c.entersLook.el);
    if (Math.round(ex) >= x0 && Math.round(ex) < x0 + S) {
      // Within the window's span but not visible (too far, behind the skyline):
      // a dim dot where it is now.
      put(ex, rowOf(now.el), color.map((v) => Math.round(v * 0.5)));
      return;
    }
    if (leaving) color = color.map((v) => Math.round(v * 0.6));
    const x = Math.round(Math.max(x0, Math.min(x0 + S - 1, ex)));
    const y = Math.round(Math.max(y0, Math.min(y0 + S - 1, ey)));
    const dx = ex < x0 ? 1 : ex > x0 + S - 1 ? -1 : 0, dy = ey < y0 ? 1 : ey > y0 + S - 1 ? -1 : 0;
    let [ux, uy] = dx || dy ? [dx, dy] : [x - (x0 + S / 2) > 0 ? -1 : 1, 0];
    if (leaving) { ux = -ux; uy = -uy; }
    put(x, y, color); put(x + ux, y + uy, color);
    put(x - uy, y + ux, color); put(x + uy, y - ux, color);
    put(x - uy * 2 - ux, y + ux * 2 - uy, color); put(x + uy * 2 - ux, y - ux * 2 - uy, color);
  }
}

/**
 * A top-down radar for aircraft outside the window: home in the middle, the
 * edge at RADAR_NM, view.upDeg (the way you face when looking at the board)
 * at the top. A square-root scale leaves room for close traffic; the inner
 * ring is 5 nm. The window's directions are faintly shaded and a small tick
 * marks north. The recent path is a fading trail, the dot is the aircraft.
 */
export const RADAR_NM = 20;
function drawRadar(cv, cx, cy, r, view, ac, trail, color, held) {
  const up = Number(view.upDeg) || 0;
  const at = (brg, k) => { const a = ((brg - up) * Math.PI) / 180; return [cx + Math.sin(a) * k, cy - Math.cos(a) * k]; };
  const dot = (brg, k, c) => { const [x, y] = at(brg, k); cv.set(Math.round(x), Math.round(y), c); };
  const place = (lat, lon) => {
    const nm = distanceNm(view.home.lat, view.home.lon, lat, lon);
    return at(bearingDeg(view.home.lat, view.home.lon, lat, lon), Math.min(r - 1, r * Math.sqrt(nm / RADAR_NM)));
  };
  if (view.main) {
    const [a, b] = view.main, span = ((b - a + 360) % 360) || 360;
    if (span < 180) for (let t = 0; t <= span; t += 2) for (let k = 2; k < r; k += 0.5) dot(a + t, k, [10, 30, 14]);
  }
  const inner = r * Math.sqrt(5 / RADAR_NM);
  for (let t = 0; t < 360; t += 3) { dot(t, r, COLORS.faint); if (t % 30 === 0) dot(t, inner, COLORS.faint); }
  dot(0, r, COLORS.white);
  cv.set(cx, cy, COLORS.dim);
  const pts = (trail || []).map((p) => place(p.lat, p.lon));
  for (let i = 1; i < pts.length; i++) {
    const f = 0.35 + 0.5 * (i / (pts.length - 1));
    cv.line(...pts[i - 1], ...pts[i], COLORS.white.map((v) => Math.round(v * f)));
  }
  const [x, y] = pts.length ? pts[pts.length - 1] : place(ac.lat, ac.lon);
  cv.rect(Math.round(x) - 1, Math.round(y) - 1, 3, 3, held ? color.map((v) => Math.round(v * 0.5)) : color);
}

/** Countdown to a predicted arrival, given milliseconds remaining. */
/** label: what is coming ("IN VIEW IN", "CONTRAIL"); at zero it becomes
 *  "ARRIVING NOW" or, for other labels, "<label without IN> NOW". */
export function countdownText(ms, label = "IN VIEW IN") {
  const s = Math.ceil(ms / 1000);
  if (s <= 0) return label === "IN VIEW IN" ? "ARRIVING NOW" : label.replace(/ IN$/, "") + " NOW";
  return `${label} ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The status line: a held card (its aircraft has stopped qualifying) never
 *  claims to be in view; a predicted arrival counts down to the given time. */
export function statusText(c, held, nowTs) {
  if (held) return c.trail ? "CONTRAIL" : "OUT OF VIEW"; // a trail stays in the window after its plane has left
  if (c.countdownTo) return countdownText(c.countdownTo - nowTs, c.countdownLabel);
  if (c.trail && c.kind !== KIND.FLYOVER && c.kind !== KIND.EMERGENCY) return "CONTRAIL"; // look for the trail, not the plane
  // Only what the rest of the card doesn't already say: the tag gives the
  // kind, and no countdown or OUT OF VIEW means it's in view now.
  return /^(LANDING|USAFA FLYOVER)/.test(c.status || "") ? c.status : "";
}

export function renderIdle(cv, decision, tz, clockTs = null) {
  liveText(cv, { kind: "clock", align: "center", y: 8, scale: 3, color: COLORS.amber }, clockTs ?? decision?.ts ?? Date.now(), tz);
  const n = decision?.nearby ?? 0;
  const line = `${n} AIRCRAFT NEARBY`;
  cv.text(Math.round((W - textWidth(line)) / 2), 40, line, COLORS.dim);
  const quiet = decision?.wx?.label || "QUIET SKIES";
  cv.text(Math.round((W - textWidth(quiet)) / 2), 52, quiet, COLORS.faint);
}

/** True when the second window lies clockwise (to the right, facing out) of the main one. */
function secondIsRight(view) {
  const mid = ([a, b]) => (a + (((b - a) + 360) % 360) / 2) % 360;
  return ((mid(view.rare) - mid(view.main) + 540) % 360) - 180 > 0;
}

/** Margin kept clear on every edge (the frame covers it). */
export const MARGIN = 2;
const BIG_LOGO = 33;

export function renderFlight(cv, c, view, ts, tz, trail = null, held = false, clockTs = null, routes = null, logos = null) {
  const ac = c.ac;
  const color = KIND_COLOR[c.kind] || COLORS.white;
  const callsign = flightLabel((ac.flight || ac.r || ac.hex || "").trim().toUpperCase());
  const L = MARGIN, R = W - 1 - MARGIN; // first and last usable columns

  // Row 1: callsign (large when it fits) and the tag. A tag only says what
  // nothing else on the card does: an emergency, military, aero club, landing.
  const military = (ac.dbFlags & 1) === 1 && !/^N\d/.test(ac.r ?? "");
  const squawking = ["7500", "7600", "7700"].includes(ac.squawk);
  const tag = c.kind === KIND.EMERGENCY || squawking ? ac.squawk || "SOS"
    : military || c.kind === KIND.FLYOVER || c.kind === KIND.MILITARY ? "MIL"
    : { [KIND.AERO_CLUB]: "CLUB", [KIND.LANDING]: "COS" }[c.kind];
  let tagW = 0;
  if (tag) {
    tagW = textWidth(tag) + 6;
    const x0 = R + 1 - tagW, y0 = MARGIN, y1 = MARGIN + 10;
    cv.line(x0, y0, R, y0, color); cv.line(x0, y1, R, y1, color);
    cv.line(x0, y0, x0, y1, color); cv.line(R, y0, R, y1, color);
    cv.text(x0 + 3, y0 + 2, tag, color);
  }
  // With no tag, an airline logo gets the corner at a larger size, unless the
  // second window's picture is on that side.
  const airline = routeCallsign(ac.flight)?.slice(0, 3) ?? null;
  const logo = airline ? logos?.get(airline) : null;
  const second = (c.win === "rare" || (!c.win && c.kind === KIND.SECOND)) && !!view?.rare;
  const onRight = second && secondIsRight(view);
  const big = !!logo && !tag && !onRight;
  const room = R + 1 - L - tagW - (big ? BIG_LOGO + 2 : 0) - 2;
  if (textWidth(callsign, 2) <= room) cv.text(L, MARGIN, callsign, COLORS.white, 2);
  else cv.text(L, MARGIN + 3, fit(callsign, room), COLORS.white, 1);

  // Airline logo: the user's own image files (see logos.mjs). A small one sits
  // below the tag; beside a second-window picture on the right it moves left of
  // the picture.
  const S = 21, PY = 28;                       // window picture size and top row
  const PX = onRight ? R - S : L + 1;          // its left column (its frame is one outside)
  const LS = big ? BIG_LOGO : 25;
  const LOGO = { w: LS, h: LS, y: big ? MARGIN : onRight ? PY : 16, x: onRight ? PX - 3 - LS : R - LS + 1 };
  let rightEdge = R + 1; // text on rows beside the logo stays left of this
  // No logo: a generic silhouette of the aircraft's class instead (silhouettes.mjs).
  const shape = logo ? null : classOf(ac);
  if (logo) drawImage(cv, logo, LOGO.x, LOGO.y, LOGO.w, LOGO.h);
  else if (shape) drawSilhouette(cv, shape, LOGO.x, LOGO.y, LOGO.w, LOGO.h, SILHOUETTE_COLOR);
  if (logo || shape) rightEdge = LOGO.x - 2;

  // Row 2: type, then the route when it's known and fits where the aircraft
  // actually is (see routes.mjs).
  const typeStr = typeName(ac.t).toUpperCase();
  const cs = routeCallsign(ac.flight);
  const route = cs ? routes?.get(cs) : null;
  const leg = route ? routeText(route, ac, () => false) : null; // airport codes
  const routeStr = leg ? leg.replace(/ → /, "→") : null;
  const typeEnd = onRight ? R + 1 : rightEdge; // a logo left of the picture sits below this row
  const typeRoom = typeEnd - L - (routeStr ? textWidth(` ${routeStr}`) + 1 : 0);
  const typeX = cv.text(L, 18, fit(typeStr, typeRoom), COLORS.amber);
  if (routeStr) cv.text(typeStr ? typeX + ADVANCE : L, 18, routeStr, COLORS.dim);

  // Middle: the window picture (where the aircraft is, or the edge it will
  // come in from), then direction, distance, altitude and speed. The second
  // window's picture sits on the side of the board where that window is.
  const look = c.look && c.win ? c.look : c.entersLook || c.look;
  const wedge = second ? view.rare : view?.main;
  const RADAR_R = 12;
  if (c.outside && view) drawRadar(cv, L + RADAR_R, PY + RADAR_R - 1, RADAR_R, view, ac, trail, color, held);
  else if (view && wedge) drawWindowView(cv, PX, PY, S, view, wedge, c, trail, color, held);
  const tx = c.outside ? L + 2 * RADAR_R + 4 : onRight ? L : PX + S + 2;
  const tEnd = onRight ? PX - 2 : R + 1;              // text stops before the picture
  const besideLogo = Math.min(tEnd, rightEdge) - tx;  // rows next to the logo
  const rate = ac.baro_rate ?? ac.geom_rate;
  const trend = typeof rate === "number" ? (rate > 300 ? "↑" : rate < -300 ? "↓" : "") : "";
  if (look) cv.text(tx, PY, fit(`${compassWord(look.az)} ${look.nm.toFixed(1)}NM`, besideLogo), COLORS.white);
  else cv.text(tx, PY, fit(`${c.dCos.toFixed(1)}NM FROM COS`, besideLogo), COLORS.white);
  cv.text(tx, PY + 8, fit(`${fmtAlt(c.alt)}${trend}`, besideLogo), COLORS.white);
  if (typeof ac.gs === "number" && ac.gs >= 1) {
    const kt = `${Math.round(ac.gs)}KT`, mph = `${Math.round(ac.gs * 1.15078)}MPH`;
    const speedEnd = onRight ? Math.min(tEnd, rightEdge) : tEnd;
    cv.text(tx, PY + 16, fit(textWidth(`${kt} ${mph}`) <= speedEnd - tx ? `${kt} ${mph}` : mph, speedEnd - tx), COLORS.amber);
  }

  // Footer: status (only when it says something the rest doesn't) and clock.
  const now = clockTs ?? ts;
  liveText(cv, { kind: "clock", align: "right", x: MARGIN, y: FOOTER_Y, color: COLORS.dim }, now, tz);
  const statusColor = held ? color.map((v) => Math.round(v * 0.6)) : color;
  if (!held && c.countdownTo) liveText(cv, { kind: "countdown", align: "left", x: MARGIN, y: FOOTER_Y, color: statusColor, toMs: c.countdownTo, text: c.countdownLabel }, now, tz);
  else {
    const st = statusText(c, held, now);
    if (st) liveText(cv, { kind: "status", align: "left", x: MARGIN, y: FOOTER_Y, color: statusColor, text: st }, now, tz);
  }
}

/** Render a decision to a fresh 128x64 RGB buffer. */
/**
 * trail: recent positions of the chosen aircraft (see trailFor).
 * clockTs: the time to show on the clock. Live displays pass the real time so
 * the clock never waits on data; replay leaves it out to show the data's time.
 */
export function render(decision, view, tz = "America/Denver", trail = null, clockTs = null, overlays = null, logos = null) {
  const cv = new Canvas(overlays);
  if (decision?.chosen) renderFlight(cv, decision.chosen, view, decision.ts, tz, trail, !!decision.held, clockTs, decision.routes, logos);
  else renderIdle(cv, decision, tz, clockTs);
  return cv.px;
}
