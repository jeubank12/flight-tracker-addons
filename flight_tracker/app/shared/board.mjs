// Draws the 128x64 board into an RGB buffer. Runs in Node (frames for the
// LED panel) and in the browser (preview), so both always match.

import { glyph, GLYPH_W, GLYPH_H, ADVANCE } from "./font5x7.mjs";
import { compassWord, lookAngles } from "./geo.mjs";
import { typeName, operatorName } from "./names.mjs";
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
  [KIND.LANDING]: COLORS.blue,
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
 *   countdown - "IN VIEW IN m:ss" / "ARRIVING NOW" until toMs, fitted the same way
 * align: "left" (x is the left edge), "center" (centered on the board),
 * "right" (right edge at the board's right edge).
 */
export const FOOTER_Y = 57;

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
  else if (spec.kind === "countdown") text = countdownText(spec.toMs - nowTs);
  else text = spec.text;
  if (spec.kind !== "clock") {
    const cw = footerClockWidth ?? textWidth(fmtClock(nowTs, tz));
    text = fit(text, W - cw - 4);
  }
  const w = textWidth(text, scale);
  const x = spec.align === "center" ? Math.round((W - w) / 2) : spec.align === "right" ? W - w : spec.x;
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

/** Where a point of the sky lands on the dome: center is straight overhead,
 *  the ring is the horizon. A square-root scale spreads out the low sky, where
 *  nearly everything worth seeing is. */
function domeRadius(el, r) {
  const e = Math.max(0, Math.min(90, el ?? 0));
  return r * (1 - Math.sqrt(e / 90));
}

/** The sky as a dome seen from below, with the window wedge shaded, a marker
 *  where to look, and a tail behind it showing which way the aircraft flies.
 *  view.upDeg rotates it so that bearing points up (default north). */
function drawCompass(cv, cx, cy, r, view, az, color, track = null, el = null) {
  const up = Number(view?.upDeg) || 0;
  // Window wedge(s) as faint spokes.
  const wedgeRays = (w, c) => {
    if (!w) return;
    let [a, b] = w;
    if (b < a) b += 360;
    for (let t = a; t <= b; t += 4) {
      const rr = ((t - up) * Math.PI) / 180;
      for (let k = 3; k <= r - 1; k++) cv.set(cx + Math.sin(rr) * k, cy - Math.cos(rr) * k, c);
    }
  };
  wedgeRays(view?.rare, [18, 22, 34]);
  wedgeRays(view?.main, [26, 34, 26]);
  // Horizon ring and the overhead point.
  for (let t = 0; t < 360; t += 6) {
    const rr = (t * Math.PI) / 180;
    cv.set(cx + Math.sin(rr) * r, cy - Math.cos(rr) * r, COLORS.faint);
  }
  cv.set(cx, cy, COLORS.faint);
  // North tick, wherever north falls on the rotated dome.
  const nr = (-up * Math.PI) / 180;
  cv.set(cx + Math.sin(nr) * (r + 2), cy - Math.cos(nr) * (r + 2), COLORS.dim);
  cv.set(cx + Math.sin(nr) * (r + 1), cy - Math.cos(nr) * (r + 1), COLORS.dim);
  if (typeof az !== "number") return;
  const rr = ((az - up) * Math.PI) / 180;
  const d = Math.min(r - 1, domeRadius(el, r));
  const tx = cx + Math.sin(rr) * d, ty = cy - Math.cos(rr) * d;
  // Faint pointer from overhead toward the marker, so direction reads at a glance.
  cv.line(cx, cy, tx, ty, COLORS.faint);
  // Heading: a short white tail behind the marker, so the plane "flies" away from it.
  if (typeof track === "number") {
    const hr = ((track - up) * Math.PI) / 180;
    cv.line(tx, ty, tx - Math.sin(hr) * 4, ty + Math.cos(hr) * 4, COLORS.white);
  }
  cv.rect(Math.round(tx) - 1, Math.round(ty) - 1, 3, 3, color);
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

/** How high to look, in fists held at arm's length (about 10 degrees each). */
export function heightWords(el) {
  if (typeof el !== "number") return "";
  if (el < 2) return "ON HORIZON";
  if (el < 7) return "HALF FIST UP";
  if (el >= 60) return "OVERHEAD";
  const f = Math.round(el / 10);
  return `${f} FIST${f === 1 ? "" : "S"} UP`;
}

/** Countdown to a predicted arrival, given milliseconds remaining. */
export function countdownText(ms) {
  const s = Math.ceil(ms / 1000);
  if (s <= 0) return "ARRIVING NOW";
  return `IN VIEW IN ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The status line: a held card (its aircraft has stopped qualifying) never
 *  claims to be in view; a predicted arrival counts down to the given time. */
export function statusText(c, held, nowTs) {
  if (held) return "OUT OF VIEW";
  if (c.countdownTo) return countdownText(c.countdownTo - nowTs);
  return c.status;
}

export function renderIdle(cv, decision, tz, clockTs = null) {
  liveText(cv, { kind: "clock", align: "center", y: 8, scale: 3, color: COLORS.amber }, clockTs ?? decision?.ts ?? Date.now(), tz);
  const n = decision?.nearby ?? 0;
  const line = `${n} AIRCRAFT NEARBY`;
  cv.text(Math.round((W - textWidth(line)) / 2), 40, line, COLORS.dim);
  const quiet = decision?.wx?.label || "QUIET SKIES";
  cv.text(Math.round((W - textWidth(quiet)) / 2), 52, quiet, COLORS.faint);
}

export function renderFlight(cv, c, view, ts, tz, trail = null, held = false, clockTs = null) {
  const ac = c.ac;
  const color = KIND_COLOR[c.kind] || COLORS.white;
  const callsign = (ac.flight || ac.r || ac.hex || "").toUpperCase();

  // Row 1: callsign (large when it fits) and the tag.
  const tag = { [KIND.FLYOVER]: "MIL", [KIND.MILITARY]: "MIL", [KIND.EMERGENCY]: ac.squawk || "SOS",
    [KIND.AERO_CLUB]: "CLUB", [KIND.NOTABLE]: "HEAVY", [KIND.CONTRAIL]: "HIGH", [KIND.LANDING]: "COS" }[c.kind];
  let tagW = 0;
  if (tag) {
    tagW = textWidth(tag) + 6;
    const x0 = W - tagW;
    cv.line(x0, 0, W - 1, 0, color); cv.line(x0, 10, W - 1, 10, color);
    cv.line(x0, 0, x0, 10, color); cv.line(W - 1, 0, W - 1, 10, color);
    cv.text(x0 + 3, 2, tag, color);
  }
  const room = W - tagW - 2;
  if (textWidth(callsign, 2) <= room) cv.text(0, 0, callsign, COLORS.white, 2);
  else cv.text(0, 3, fit(callsign, room), COLORS.white, 1);

  // Rows 2-3: type and operator / registration.
  cv.text(0, 17, fit(typeName(ac.t).toUpperCase(), W), COLORS.amber);
  const op = operatorName(ac.flight, ac.ownOp);
  const reg = ac.r && ac.r !== callsign ? ac.r : "";
  const line3 = [op.toUpperCase(), reg].filter(Boolean).join(" ");
  cv.text(0, 26, fit(line3, W), COLORS.dim);

  // Middle: where to look (compass + elevation gauge), then distance and altitude.
  const look = c.look && c.win ? c.look : c.entersLook || c.look;
  // Every card gets the window picture except USAFA flyovers, which happen
  // outside the windows. Cards held after their aircraft leaves keep it too.
  const wedge = (c.win === "rare" || (!c.win && c.kind === KIND.SECOND)) && view?.rare ? view.rare : view?.main;
  const windowCard = !!(view && wedge && c.kind !== KIND.FLYOVER);
  if (windowCard) drawWindowView(cv, 1, 35, 21, view, wedge, c, trail, color, held);
  else drawCompass(cv, 11, 45, 10, view, look?.az, color, ac.track ?? ac.true_heading, look?.el);
  const tx = 25;
  const rate = ac.baro_rate ?? ac.geom_rate;
  const trend = typeof rate === "number" ? (rate > 300 ? "↑" : rate < -300 ? "↓" : "") : "";
  if (look) {
    cv.text(tx, 34, fit(windowCard ? `${compassWord(look.az)} ${look.nm.toFixed(1)}NM` : `${compassWord(look.az)} ${heightWords(look.el)}`, W - tx), COLORS.white);
    cv.text(tx, 42, fit(windowCard ? `${fmtAlt(c.alt)}${trend}` : `${look.nm.toFixed(1)}NM ${fmtAlt(c.alt)}${trend}`, W - tx), COLORS.white);
  } else {
    cv.text(tx, 34, fit(`${c.dCos.toFixed(1)}NM FROM COS`, W - tx), COLORS.white);
    cv.text(tx, 42, fit(`${fmtAlt(c.alt)}${trend}`, W - tx), COLORS.white);
  }
  if (typeof ac.gs === "number" && ac.gs >= 1) {
    cv.text(tx, 50, fit(`${Math.round(ac.gs)}KT ${Math.round(ac.gs * 1.15078)}MPH`, W - tx), COLORS.amber);
  }

  // Footer: status and clock, separated by a faint rule.
  const now = clockTs ?? ts;
  liveText(cv, { kind: "clock", align: "right", y: FOOTER_Y, color: COLORS.dim }, now, tz);
  const statusColor = held ? color.map((v) => Math.round(v * 0.6)) : color;
  if (!held && c.countdownTo) liveText(cv, { kind: "countdown", align: "left", x: 0, y: FOOTER_Y, color: statusColor, toMs: c.countdownTo }, now, tz);
  else liveText(cv, { kind: "status", align: "left", x: 0, y: FOOTER_Y, color: statusColor, text: statusText(c, held, now) }, now, tz);
}

/** Render a decision to a fresh 128x64 RGB buffer. */
/**
 * trail: recent positions of the chosen aircraft (see trailFor).
 * clockTs: the time to show on the clock. Live displays pass the real time so
 * the clock never waits on data; replay leaves it out to show the data's time.
 */
export function render(decision, view, tz = "America/Denver", trail = null, clockTs = null, overlays = null) {
  const cv = new Canvas(overlays);
  if (decision?.chosen) renderFlight(cv, decision.chosen, view, decision.ts, tz, trail, !!decision.held, clockTs);
  else renderIdle(cv, decision, tz, clockTs);
  return cv.px;
}
