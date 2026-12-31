// Runs the board's logic continuously in the add-on, the same code path the
// preview and the tests use, and keeps the physical board's current frame.
import { SnapshotStream, trailFor } from "./shared/snapshots.mjs";
import { decide, DEFAULT_TUNING } from "./shared/ranker.mjs";
import { boardFrame, encodeFrame } from "./shared/boardfeed.mjs";

const TRAIL_KEEP_MS = 3 * 60_000;

/**
 * getView: returns the current view (null until the home location is known).
 * recent: records seen so far (oldest first), replayed when the view first
 * becomes available so the board starts with a full picture.
 */
export function createBoardLive({ getView, tz, recent = () => [], getLogos = () => null, getSlot = () => null, isDim = () => false }) {
  let stream = null, prev = null, snaps = [], frame = null, seq = 0, view = null, polls = 0;
  // Shown from the start until the first poll is in (a restart takes a moment).
  const startup = encodeFrame({ seq: 0, ...boardFrame({ ts: Date.now(), chosen: null, starting: true }, null, tz, null, null, isDim()) });

  function step(s, render) {
    prev = decide(s, view, prev);
    snaps.push(s);
    while (snaps.length && snaps[0].ts < s.ts - TRAIL_KEEP_MS) snaps.shift();
    // A new card has to qualify on several polls, so an empty board means
    // nothing until then.
    const starting = ++polls < DEFAULT_TUNING.confirmPolls;
    if (render) frame = encodeFrame({ seq: ++seq, ...boardFrame({ ...prev, starting, slot: getSlot() }, view, tz, trailFor(snaps, snaps.length - 1, prev.chosen?.hex), getLogos(), isDim()) });
  }

  return {
    /** Feed one new record (after it has been added to the recent list). */
    push(rec) {
      const v = getView();
      if (!v) return;
      if (v !== view) {
        // First record with a view (or the view changed): rebuild from recent records.
        view = v; stream = new SnapshotStream(); prev = null; snaps = []; polls = 0;
        const all = stream.push(recent());
        all.forEach((s, i) => step(s, i === all.length - 1));
        return;
      }
      for (const s of stream.push([rec])) step(s, true);
    },
    /** The current encoded frame. */
    frame: () => frame ?? startup,
    decision: () => prev,
  };
}
