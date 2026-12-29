// Draws the 128x64 board into an RGB buffer. Runs in Node (frames for the
// LED panel) and in the browser (preview), so both always match.

import { glyph, GLYPH_W, GLYPH_H, ADVANCE } from "./font5x7.mjs";
import { compassWord, distanceNm, bearingDeg, lookAngles } from "./geo.mjs";
import { typeName } from "./names.mjs";
import { carrierCallsign, flightLabel, routeCallsign, routeText } from "./routes.mjs";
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

/** The value slot: one short reading chosen by the user (see entity.mjs),
 *  above the clock. On a card it sits on this row, right-aligned. */
export const SLOT_Y = FOOTER_Y - 9;
export const SLOT_COLOR = [170, 162, 150];
const SLOT_GAP = 7; // between the slot, the big clock and its note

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

/** The board's wording for a countdown. Countdowns are to the main window:
 *  for a plane crossing over from the second one they name the side to move to
 *  ("LEFT IN"), otherwise "IN VIEW IN" reads "VISIBLE IN". */
function countdownWords(c, view) {
  const label = c.countdownLabel;
  if (label && label !== "IN VIEW IN") return label;
  if (!fromSecondWindow(c, view)) return "VISIBLE IN";
  return secondIsRight(view) ? "LEFT IN" : "RIGHT IN";
}

/** Whether the aircraft is in the second window, or between it and the main one. */
function fromSecondWindow(c, view) {
  if (!view?.rare) return false;
  if (c.win === "rare") return true;
  if (!c.look) return false;
  const mid = ([a, b]) => a + ((b - a + 360) % 360) / 2, half = ([a, b]) => ((b - a + 360) % 360) / 2;
  const off = (az) => ((((az - mid(view.main)) % 360) + 540) % 360) - 180; // degrees from the main window's middle
  const toward = off(c.look.az) * (secondIsRight(view) ? 1 : -1);
  return toward > half(view.main) && toward <= Math.abs(off(mid(view.rare))) + half(view.rare);
}

/** The status line: a held card (its aircraft has stopped qualifying) never
 *  claims to be in view; a predicted arrival counts down to the given time. */
export function statusText(c, held, nowTs, view = null) {
  if (held) return c.trail ? "CONTRAIL" : "OUT OF VIEW"; // a trail stays in the window after its plane has left
  if (c.countdownTo) return countdownText(c.countdownTo - nowTs, countdownWords(c, view));
  if (c.trail && c.kind !== KIND.FLYOVER && c.kind !== KIND.EMERGENCY) return "CONTRAIL"; // look for the trail, not the plane
  if (c.status === "USAFA FLYOVER") return c.status;
  if (!c.win && !c.outside) return "";
  return c.landing ? "LANDING COS" : "IN VIEW";
}

/** The status line's color says what the plane is doing, not what it is. */
function statusColor(text) {
  if (/^CONTRAIL/.test(text)) return COLORS.cyan;
  if (text === "IN VIEW" || text === "LANDING COS") return COLORS.green;
  if (text === "USAFA FLYOVER") return COLORS.red;
  return COLORS.white; // OUT OF VIEW: nothing to look for, so no state color
}

/** Nothing to show: a big clock, with the weather limit when the weather is
 *  hiding traffic, or STARTING UP while the add-on hasn't seen enough to choose. */
export function renderIdle(cv, decision, tz, clockTs = null) {
  const note = decision?.starting ? "STARTING UP" : decision?.wx?.label;
  const slot = decision?.slot;
  // Alone, or with only the value above it, the clock is centered; with all
  // three, the same clock row leaves even gaps around it.
  const y = note && !slot ? 8 : Math.floor((H - GLYPH_H * 3) / 2);
  liveText(cv, { kind: "clock", align: "center", y, scale: 3, color: COLORS.amber }, clockTs ?? decision?.ts ?? Date.now(), tz);
  const center = (text, y, color) => cv.text(Math.round((W - textWidth(text)) / 2), y, text, color);
  if (slot) center(slot, note ? y - GLYPH_H - SLOT_GAP : 10, SLOT_COLOR);
  if (note) center(note, slot ? y + GLYPH_H * 3 + SLOT_GAP : 40, COLORS.dim);
}

/** True when the second window lies clockwise (to the right, facing out) of the main one. */
function secondIsRight(view) {
  const mid = ([a, b]) => (a + (((b - a) + 360) % 360) / 2) % 360;
  return ((mid(view.rare) - mid(view.main) + 540) % 360) - 180 > 0;
}

/** Margin kept clear on every edge (the frame covers it). */
export const MARGIN = 2;

export function renderFlight(cv, c, view, ts, tz, trail = null, held = false, clockTs = null, routes = null, logos = null, slot = null, airlines = null) {
  const ac = c.ac;
  const carried = carrierCallsign((ac.flight || ac.r || ac.hex || "").trim().toUpperCase(), airlines);
  const callsign = flightLabel(carried);
  const L = MARGIN, R = W - 1 - MARGIN; // first and last usable columns

  // The card's color, first match: military (or an emergency), a window, overhead.
  const military = (ac.dbFlags & 1) === 1 && !/^N\d/.test(ac.r ?? "");
  const squawking = c.kind === KIND.EMERGENCY || ["7500", "7600", "7700"].includes(ac.squawk);
  const alarm = military || squawking || c.kind === KIND.FLYOVER || c.kind === KIND.MILITARY;
  const color = alarm ? COLORS.red : c.outside ? COLORS.blue : COLORS.amber;
  const faded = color.map((v) => Math.round(v * 0.55));

  // Tags, upper right: where to look (LEFT or RIGHT window, or OVH), under an
  // emergency code or CLUB when there is one. Military is the color alone.
  const second = (c.win === "rare" || (!c.win && c.kind === KIND.SECOND)) && !!view?.rare;
  const unseen = !c.win && c.entersIn == null && c.kind === KIND.FLYOVER;
  const mainSide = view?.rare && !secondIsRight(view) ? "RIGHT" : "LEFT";
  const place = c.outside || (unseen && c.inSight) ? "OVH" // never for one that can't be seen
    : unseen || !view?.rare ? null // one window: nothing to tell apart
    : second ? (mainSide === "LEFT" ? "RIGHT" : "LEFT") : mainSide;
  const extra = squawking ? ac.squawk || "SOS" : c.kind === KIND.AERO_CLUB ? "CLUB" : null;
  const tags = [extra, place].filter(Boolean);

  const taken = []; // what stands on the right: { x, y, h }
  tags.forEach((text, i) => {
    const w = textWidth(text) + 6, x0 = R + 1 - w, y0 = MARGIN + i * 12, y1 = y0 + 10;
    cv.line(x0, y0, R, y0, color); cv.line(x0, y1, R, y1, color);
    cv.line(x0, y0, x0, y1, color); cv.line(R, y0, R, y1, color);
    cv.text(x0 + 3, y0 + 2, text, color);
    taken.push({ x: x0, y: y0, h: 11 });
  });

  // Above the clock, the value slot; a card with two tags has no room for it.
  const value = tags.length < 2 ? slot : null;
  if (value) {
    const x = R + 1 - textWidth(value);
    cv.text(x, SLOT_Y, value, SLOT_COLOR);
    taken.push({ x, y: SLOT_Y, h: GLYPH_H });
  }

  // Below the tags, centered, the airline logo (the user's own image files, see
  // logos.mjs) or else a silhouette of the aircraft's class (silhouettes.mjs).
  const airline = routeCallsign(carried)?.slice(0, 3) ?? null;
  const logo = airline ? logos?.get(airline) : null;
  const shape = logo ? null : classOf(ac);
  // Centered in the height between the tags (or the top) and the bottom line.
  const top = tags.length ? MARGIN + tags.length * 12 - 1 : MARGIN;
  const bottom = value ? SLOT_Y - 1 : FOOTER_Y;
  const LOGO = { w: 25, h: 25, x: R - 24, y: top + Math.floor((bottom - top - 25) / 2) };
  if (logo) drawImage(cv, logo, LOGO.x, LOGO.y, LOGO.w, LOGO.h);
  else if (shape) drawSilhouette(cv, shape, LOGO.x, LOGO.y, LOGO.w, LOGO.h, SILHOUETTE_COLOR);
  if (logo || shape) taken.push(LOGO);
  // Text in a row of this height stops before whatever stands to its right.
  const rowEnd = (y, h = 7) => Math.min(R + 1, ...taken.filter((t) => y < t.y + t.h && y + h > t.y).map((t) => t.x - 2));

  // Row 1: flight number, large when it fits.
  const room = rowEnd(MARGIN, 14) - L;
  if (textWidth(callsign, 2) <= room) cv.text(L, MARGIN, callsign, COLORS.white, 2);
  else cv.text(L, MARGIN + 3, fit(callsign, room), COLORS.white, 1);

  // Row 2: type (faded), then the route when it's known and fits where the
  // aircraft actually is (see routes.mjs).
  const typeStr = typeName(ac.t).toUpperCase();
  const cs = routeCallsign(ac.flight);
  const route = cs ? routes?.get(cs) : null;
  const leg = route ? routeText(route, ac, () => false) : null; // airport codes
  const routeStr = leg ? leg.replace(/ → /, "→") : null;
  const typeRoom = rowEnd(18) - L - (routeStr ? textWidth(` ${routeStr}`) + 1 : 0);
  const typeX = cv.text(L, 18, fit(typeStr, typeRoom), faded);
  if (routeStr) cv.text(typeStr ? typeX + ADVANCE : L, 18, routeStr, color);

  // Middle: the window picture, always on the left (where the aircraft is, or
  // the edge it will come in from), then direction and distance, altitude, speed.
  const look = c.look && c.win ? c.look : c.entersLook || c.look;
  const wedge = second ? view.rare : view?.main;
  const S = 21, PY = 28, RADAR_R = 12; // window picture size and top row
  if (c.outside && view) drawRadar(cv, L + RADAR_R, PY + RADAR_R - 1, RADAR_R, view, ac, trail, color, held);
  else if (view && wedge) drawWindowView(cv, L + 1, PY, S, view, wedge, c, trail, color, held);
  const tx = c.outside ? L + 2 * RADAR_R + 4 : L + S + 3;
  const line = (y, text) => cv.text(tx, y, fit(text, rowEnd(y) - tx), COLORS.white);
  line(PY, look ? `${compassWord(look.az)} ${look.nm.toFixed(1)}NM` : `${c.dCos.toFixed(1)}NM FROM COS`);
  if (typeof c.alt === "number") line(PY + 8, `${Math.round(c.alt / 100) * 100}FT`);
  if (typeof ac.gs === "number" && ac.gs >= 1) line(PY + 16, `${Math.round(ac.gs * 1.15078)}MPH`);

  // Footer: status (only when it says something the rest doesn't) and clock.
  const now = clockTs ?? ts;
  liveText(cv, { kind: "clock", align: "right", x: MARGIN, y: FOOTER_Y, color: COLORS.white }, now, tz);
  const dimmed = (col) => (held ? col.map((v) => Math.round(v * 0.6)) : col);
  if (!held && c.countdownTo) {
    const text = countdownWords(c, view);
    liveText(cv, { kind: "countdown", align: "left", x: MARGIN, y: FOOTER_Y, color: text === "CONTRAIL" ? COLORS.cyan : COLORS.yellow, toMs: c.countdownTo, text }, now, tz);
  }
  else {
    const st = statusText(c, held, now, view);
    if (st) liveText(cv, { kind: "status", align: "left", x: MARGIN, y: FOOTER_Y, color: st === "OUT OF VIEW" ? COLORS.white : dimmed(statusColor(st)), text: st }, now, tz);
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
  if (decision?.chosen) renderFlight(cv, decision.chosen, view, decision.ts, tz, trail, !!decision.held, clockTs, decision.routes, logos, decision.slot, decision.airlines);
  else renderIdle(cv, decision, tz, clockTs);
  return cv.px;
}
