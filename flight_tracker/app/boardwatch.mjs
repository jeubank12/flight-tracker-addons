// Keeps an eye on the LED board through its own fetches. The board reports
// its uptime, last reset reason and memory in the query string of each
// /board.bin request; this notices restarts (uptime going backwards), gaps in
// fetching and low memory, and writes them to the add-on log and to a file on
// the share, so problems are on record without anyone watching live logs.
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

// esp_reset_reason() values (ESP-IDF).
export const RESET_REASONS = {
  0: "unknown", 1: "power on", 2: "external pin", 3: "software restart (update or reboot)", 4: "crash (panic or abort)",
  5: "interrupt watchdog", 6: "task watchdog", 7: "other watchdog", 8: "deep sleep", 9: "brownout (power dip)", 10: "SDIO", 11: "USB", 12: "JTAG",
};

export function createBoardWatch({ file, log = () => {}, gapMs = 30_000, now = () => Date.now() }) {
  let last = null;          // { at, up, ip }
  let gapLogged = false;
  let minHeap = Infinity;
  const write = (msg) => {
    const line = `${new Date(now()).toISOString()} ${msg}`;
    log(`board: ${msg}`);
    if (file) try { mkdirSync(path.dirname(file), { recursive: true }); appendFileSync(file, line + "\n"); } catch {}
  };

  return {
    /** A /board.bin request: query params from the board, and its address. */
    fetched(params, ip) {
      const t = now();
      const num = (k) => (params.has(k) ? Number(params.get(k)) : NaN); // older firmware sends nothing
      const up = num("up"), heap = num("heap"), blk = num("blk"), rr = params.get("rr");
      const reason = rr !== null ? RESET_REASONS[Number(rr)] ?? `code ${rr}` : null;
      const mem = Number.isFinite(heap) && heap > 0 ? ` (memory free ${Math.round(heap / 1024)}K, largest block ${Math.round(blk / 1024)}K)` : "";
      if (!last) write(`first fetch since the add-on started from ${ip}${Number.isFinite(up) ? `, board up ${Math.round(up)}s` : ""}${reason ? `, last reset: ${reason}` : ""}${mem}`);
      else {
        if (gapLogged) write(`fetching again after ${Math.round((t - last.at) / 1000)}s`);
        if (Number.isFinite(up) && Number.isFinite(last.up) && up < last.up) {
          write(`RESTARTED: was up ${Math.round(last.up)}s, now ${Math.round(up)}s; reset reason: ${reason ?? "not reported"}${mem}`);
        }
        if (last.ip !== ip) write(`now fetching from ${ip} (was ${last.ip})`);
      }
      if (Number.isFinite(heap) && heap > 0 && heap < minHeap) {
        if (minHeap !== Infinity && heap < 40 * 1024) write(`low memory: ${Math.round(heap / 1024)}K free, largest block ${Math.round(blk / 1024)}K`);
        minHeap = heap;
      }
      last = { at: t, up, ip };
      gapLogged = false;
    },
    /** Called every few seconds: notes when the board stops fetching. */
    tick() {
      if (last && !gapLogged && now() - last.at > gapMs) {
        write(`no fetch for ${Math.round((now() - last.at) / 1000)}s (board off, restarting, or off the network)`);
        gapLogged = true;
      }
    },
  };
}
