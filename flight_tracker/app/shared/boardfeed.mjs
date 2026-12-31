// The physical board's feed: a frame rendered without its live parts, plus
// instructions for drawing those parts (the clock and the status line), which
// the board redraws every second from its own clock. See esphome/flight_board.h
// for the board's side; composite() here is the reference for what it draws.

import { render, drawLive, Canvas, COLORS, W, H, FOOTER_Y, fmtClock, textWidth } from "./board.mjs";

export const MAGIC = "FTB1";
export const STALE_MS = 60_000;          // older data: the clock turns red
export const OFFLINE_MS = 10 * 60_000;   // older still (or no data): FEED OFFLINE
const KIND_CODE = { clock: 1, status: 2, countdown: 3 };
const KIND_NAME = { 1: "clock", 2: "status", 3: "countdown" };
const ALIGN_CODE = { left: 0, center: 1, right: 2 };
const ALIGN_NAME = { 0: "left", 1: "center", 2: "right" };

/** The board's frame for a decision: pixels without the live parts, plus their instructions. */
export function boardFrame(decision, view, tz, trail = null, logos = null, dim = false) {
  const overlays = [];
  const rgb = render(decision, view, tz, trail, null, overlays, logos);
  return { frameMs: decision?.ts ?? 0, overlays, rgb, dim };
}

/** Binary form (little-endian):
 *  "FTB1" | u32 seq | u64 frameMs | u8 count | count x overlay | 128*64*3 RGB | u8 flags (1: night, use the night brightness)
 *  overlay: u8 kind | u8 align | u8 scale | u8 r g b | i16 x | i16 y | u64 toMs | u8 len | ASCII text */
export function encodeFrame({ seq = 0, frameMs, overlays, rgb, dim = false }) {
  const texts = overlays.map((o) => Buffer.from(String(o.text ?? "").replace(/[^\x20-\x7e]/g, "?"), "latin1").subarray(0, 255));
  const size = 17 + overlays.reduce((n, _, i) => n + 20 + texts[i].length, 0) + W * H * 3 + 1;
  const b = Buffer.alloc(size);
  b.write(MAGIC, 0, "latin1");
  b.writeUInt32LE(seq >>> 0, 4);
  b.writeBigUInt64LE(BigInt(Math.max(0, Math.round(frameMs))), 8);
  b.writeUInt8(overlays.length, 16);
  let o = 17;
  overlays.forEach((ov, i) => {
    b.writeUInt8(KIND_CODE[ov.kind], o); b.writeUInt8(ALIGN_CODE[ov.align] ?? 0, o + 1); b.writeUInt8(ov.scale || 1, o + 2);
    b.writeUInt8(ov.color[0], o + 3); b.writeUInt8(ov.color[1], o + 4); b.writeUInt8(ov.color[2], o + 5);
    b.writeInt16LE(ov.x ?? 0, o + 6); b.writeInt16LE(ov.y, o + 8);
    b.writeBigUInt64LE(BigInt(Math.max(0, Math.round(ov.toMs ?? 0))), o + 10);
    b.writeUInt8(texts[i].length, o + 18); texts[i].copy(b, o + 19);
    o += 19 + texts[i].length + 1; // +1 reserved byte keeps records easy to skip
  });
  Buffer.from(rgb).copy(b, o);
  b.writeUInt8(dim ? 1 : 0, o + W * H * 3);
  return b.subarray(0, o + W * H * 3 + 1);
}

export function decodeFrame(buf) {
  const b = Buffer.from(buf);
  if (b.toString("latin1", 0, 4) !== MAGIC) throw new Error("not a board frame");
  const seq = b.readUInt32LE(4), frameMs = Number(b.readBigUInt64LE(8)), n = b.readUInt8(16);
  const overlays = [];
  let o = 17;
  for (let i = 0; i < n; i++) {
    const len = b.readUInt8(o + 18);
    const ov = { kind: KIND_NAME[b.readUInt8(o)], align: ALIGN_NAME[b.readUInt8(o + 1)], scale: b.readUInt8(o + 2),
      color: [b.readUInt8(o + 3), b.readUInt8(o + 4), b.readUInt8(o + 5)], x: b.readInt16LE(o + 6), y: b.readInt16LE(o + 8) };
    const toMs = Number(b.readBigUInt64LE(o + 10));
    if (ov.kind === "countdown") ov.toMs = toMs;
    if (ov.kind === "status" || (ov.kind === "countdown" && len)) ov.text = b.toString("latin1", o + 19, o + 19 + len);
    overlays.push(ov);
    o += 19 + len + 1;
  }
  return { seq, frameMs, overlays, dim: !!(b[o + W * H * 3] & 1), rgb: new Uint8Array(b.subarray(o, o + W * H * 3)) };
}

/** What the board shows at nowTs for a frame (or null: no frame yet). */
export function composite(frame, nowTs, tz) {
  if (!frame || nowTs - frame.frameMs > OFFLINE_MS) return offlineScreen(nowTs, tz);
  const cv = new Canvas();
  cv.px.set(frame.rgb);
  const stale = nowTs - frame.frameMs > STALE_MS;
  const footerClock = frame.overlays.find((o) => o.kind === "clock" && o.y === FOOTER_Y);
  const fcw = footerClock ? textWidth(fmtClock(nowTs, tz)) : 0;
  for (const ov of frame.overlays) {
    const spec = ov.kind === "clock" && stale ? { ...ov, color: COLORS.red } : ov;
    drawLive(cv, spec, nowTs, tz, fcw);
  }
  return cv.px;
}

/** The board's own screen when the feed has been silent too long. */
export function offlineScreen(nowTs, tz) {
  const cv = new Canvas();
  drawLive(cv, { kind: "clock", align: "center", y: 8, scale: 3, color: COLORS.red }, nowTs, tz, 0);
  drawLive(cv, { kind: "status", align: "center", y: 44, color: COLORS.dim, text: "FEED OFFLINE" }, nowTs, tz, 0);
  return cv.px;
}
