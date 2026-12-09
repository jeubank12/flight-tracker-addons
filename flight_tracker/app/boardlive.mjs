// Runs the board's logic continuously in the add-on, the same code path the
// preview and the tests use, and keeps the physical board's current frame.
import { SnapshotStream, trailFor } from "./shared/snapshots.mjs";
import { decide } from "./shared/ranker.mjs";
import { boardFrame, encodeFrame } from "./shared/boardfeed.mjs";

const TRAIL_KEEP_MS = 3 * 60_000;

/**
 * getView: returns the current view (null until the home location is known).
 * recent: records seen so far (oldest first), replayed when the view first
 * becomes available so the board starts with a full picture.
 */
export function createBoardLive({ getView, tz, recent = () => [], getLogos = () => null }) {
  let stream = null, prev = null, snaps = [], frame = null, seq = 0, view = null;

  function step(s, render) {
    prev = decide(s, view, prev);
    snaps.push(s);
    while (snaps.length && snaps[0].ts < s.ts - TRAIL_KEEP_MS) snaps.shift();
    if (render) frame = encodeFrame({ seq: ++seq, ...boardFrame(prev, view, tz, trailFor(snaps, snaps.length - 1, prev.chosen?.hex), getLogos()) });
  }

  return {
    /** Feed one new record (after it has been added to the recent list). */
    push(rec) {
      const v = getView();
      if (!v) return;
      if (v !== view) {
        // First record with a view (or the view changed): rebuild from recent records.
        view = v; stream = new SnapshotStream(); prev = null; snaps = [];
        const all = stream.push(recent());
        all.forEach((s, i) => step(s, i === all.length - 1));
        return;
      }
      for (const s of stream.push([rec])) step(s, true);
    },
    /** The current encoded frame, or null before the first one. */
    frame: () => frame,
    decision: () => prev,
  };
}
