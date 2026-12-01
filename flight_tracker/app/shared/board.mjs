// Draws the 128x64 board into an RGB buffer. Runs in Node (frames for the
// LED panel) and in the browser (preview), so both always match.

import { glyph, GLYPH_W, GLYPH_H, ADVANCE } from "./font5x7.mjs";
import { compassWord } from "./geo.mjs";
import { typeName, operatorName } from "./names.mjs";
import { KIND } from "./ranker.mjs";

export const W = 128, H = 64;

export const COLORS = {
  white: [255, 244, 225], dim: [110, 104, 96], faint: [58, 54, 50],
  amber: [255, 168, 0], red: [255, 45, 35], green: [70, 225, 95], blue: [80, 155, 255],
  cyan: [0, 205, 225], purple: [190, 110, 255], yellow: [255, 225, 60],
};

const KIND_COLOR = {
  [KIND.FLYOVER]: COLORS.red, [KIND.MILITARY]: COLORS.red, [KIND.EMERGENCY]: COLORS.red,
  [KIND.IN_VIEW]: COLORS.green, [KIND.SOON]: COLORS.yellow, [KIND.CONTRAIL]: COLORS.cyan,
  [KIND.SECOND]: COLORS.blue, [KIND.AERO_CLUB]: COLORS.purple, [KIND.NOTABLE]: COLORS.amber,
  [KIND.LANDING]: COLORS.blue,
};

export class Canvas {
  constructor() { this.px = new Uint8Array(W * H * 3); }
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

function fmtClock(ts, tz) {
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

/** Compass rose with the window wedge shaded and an arrow toward the aircraft.
 *  view.upDeg rotates it so that bearing points up (default north). */
function drawCompass(cv, cx, cy, r, view, az, color, track = null) {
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
  // Ring
  for (let t = 0; t < 360; t += 6) {
    const rr = (t * Math.PI) / 180;
    cv.set(cx + Math.sin(rr) * r, cy - Math.cos(rr) * r, COLORS.faint);
  }
  // North tick, wherever north falls on the rotated rose.
  const nr = (-up * Math.PI) / 180;
  cv.set(cx + Math.sin(nr) * (r + 2), cy - Math.cos(nr) * (r + 2), COLORS.dim);
  cv.set(cx + Math.sin(nr) * (r + 1), cy - Math.cos(nr) * (r + 1), COLORS.dim);
  if (typeof az !== "number") return;
  const rr = ((az - up) * Math.PI) / 180;
  const tx = cx + Math.sin(rr) * (r - 1), ty = cy - Math.cos(rr) * (r - 1);
  cv.line(cx, cy, tx, ty, color);
  // Heading: a short white tail behind the marker, so the plane "flies" away from it.
  if (typeof track === "number") {
    const hr = ((track - up) * Math.PI) / 180;
    cv.line(tx, ty, tx - Math.sin(hr) * 5, ty + Math.cos(hr) * 5, COLORS.white);
  }
  cv.rect(Math.round(tx) - 1, Math.round(ty) - 1, 3, 3, color);
}

/** Elevation gauge: a vertical bar, 0° at the bottom to view.maxEl at the top. */
function drawElevation(cv, x, y, h, el, maxEl, color) {
  for (let j = 0; j < h; j += 2) cv.set(x, y + j, COLORS.faint);
  if (typeof el !== "number") return;
  const f = Math.max(0, Math.min(1, el / (maxEl || 35)));
  const top = y + h - 1 - Math.round(f * (h - 1));
  cv.rect(x - 1, top, 3, 2, color);
}

export function renderIdle(cv, decision, tz) {
  const clock = fmtClock(decision?.ts ?? Date.now(), tz);
  const x = Math.round((W - textWidth(clock, 3)) / 2);
  cv.text(x, 8, clock, COLORS.amber, 3);
  const n = decision?.nearby ?? 0;
  const line = `${n} AIRCRAFT NEARBY`;
  cv.text(Math.round((W - textWidth(line)) / 2), 40, line, COLORS.dim);
  const quiet = "QUIET SKIES";
  cv.text(Math.round((W - textWidth(quiet)) / 2), 52, quiet, COLORS.faint);
}

export function renderFlight(cv, c, view, ts, tz) {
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
  drawCompass(cv, 10, 45, 9, view, look?.az, color, ac.track ?? ac.true_heading);
  drawElevation(cv, 23, 36, 19, look?.el, view?.maxEl, color);
  const tx = 28;
  const rate = ac.baro_rate ?? ac.geom_rate;
  const trend = typeof rate === "number" ? (rate > 300 ? "↑" : rate < -300 ? "↓" : "") : "";
  if (look) {
    cv.text(tx, 34, fit(`${compassWord(look.az)} ${Math.round(look.az)}° ${look.el.toFixed(1)}°UP`, W - tx), COLORS.white);
    cv.text(tx, 42, fit(`${look.nm.toFixed(1)}NM ${fmtAlt(c.alt)}${trend}`, W - tx), COLORS.white);
  } else {
    cv.text(tx, 34, fit(`${c.dCos.toFixed(1)}NM FROM COS`, W - tx), COLORS.white);
    cv.text(tx, 42, fit(`${fmtAlt(c.alt)}${trend}`, W - tx), COLORS.white);
  }
  if (typeof ac.gs === "number" && ac.gs >= 1) {
    cv.text(tx, 50, fit(`${Math.round(ac.gs)}KT ${Math.round(ac.gs * 1.15078)}MPH`, W - tx), COLORS.amber);
  }

  // Footer: status and clock, separated by a faint rule.
  const clock = fmtClock(ts, tz);
  const cw = textWidth(clock);
  cv.text(W - cw, 57, clock, COLORS.dim);
  cv.text(0, 57, fit(c.status, W - cw - 4), color);
}

/** Render a decision to a fresh 128x64 RGB buffer. */
export function render(decision, view, tz = "America/Denver") {
  const cv = new Canvas();
  if (decision?.chosen) renderFlight(cv, decision.chosen, view, decision.ts, tz);
  else renderIdle(cv, decision, tz);
  return cv.px;
}
