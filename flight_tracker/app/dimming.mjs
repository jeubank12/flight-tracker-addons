// When the board should use its night brightness: between two times of day set
// in the add-on options, each a clock time or a Home Assistant entity that has one.

const EVERY_MS = 60_000;
const CLOCK = /^([01]?\d|2[0-3]):([0-5]\d)(:[0-5]\d)?$/;
const ENTITY = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const OFFSET = /\s*([+-])\s*(\d{1,3})$/; // minutes later or earlier, as in sun.sun-10

/** Minutes after local midnight in tz. */
export function minuteOfDay(ts, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(ts).map((x) => [x.type, Number(x.value)]));
  return p.hour * 60 + p.minute;
}

/** "19:30", "2026-01-01 19:30:00" or a timestamp with a zone, as minutes after
 *  local midnight; null if it is none of those. */
export function parseTime(value, tz) {
  const s = String(value ?? "").trim();
  if (/^\d{4}-\d\d-\d\d[T ].*(Z|[+-]\d\d:?\d\d)$/.test(s)) {
    const ts = Date.parse(s);
    return Number.isFinite(ts) ? minuteOfDay(ts, tz) : null;
  }
  const m = s.replace(/^\d{4}-\d\d-\d\d[T ]/, "").match(CLOCK);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Whether `now` falls in [start, end), wrapping past midnight. */
export const inWindow = (now, start, end) => (start <= end ? now >= start && now < end : now >= start || now < end);

/** Polls any entities; isDim() says whether it is night for the board. */
export function createDimSchedule({ start, end, tz, token, log = () => {}, fetchFn = fetch, now = Date.now, everyMs = EVERY_MS }) {
  // sun.sun gives the next sunset for the start and the next sunrise for the end.
  const ends = [[start, "next_setting"], [end, "next_rising"]].map(([v, sunAttr]) => {
    const text = String(v ?? "").trim(), m = text.match(OFFSET);
    return { value: m ? text.slice(0, m.index) : text, offset: m ? Number(m[1] + m[2]) : 0, sunAttr, minute: null, problem: "" };
  });
  const shifted = (e) => (((e.minute + e.offset) % 1440) + 1440) % 1440;
  let timer = null;

  async function readEnd(e) {
    if (!ENTITY.test(e.value)) return;
    try {
      const res = await fetchFn(`http://supervisor/core/api/states/${e.value}`, {
        headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(res.status === 404 ? "no such entity" : `HTTP ${res.status}`);
      const entity = await res.json();
      const minute = parseTime(e.value === "sun.sun" ? entity.attributes?.[e.sunAttr] : entity.state, tz);
      if (minute === null) throw new Error(`${e.value} has no time`);
      e.minute = minute; // kept through later failures: these times move slowly
      e.problem = "";
    } catch (err) {
      if (err.message !== e.problem) log(`board dimming: ${err.message}`);
      e.problem = err.message;
    }
  }
  const read = () => Promise.all(ends.map(readEnd));

  return {
    read,
    start() {
      if (!ends[0].value && !ends[1].value) return this;
      if (!ends[0].value || !ends[1].value) { log("board dimming: needs both dim_start and dim_end; off"); return this; }
      for (const e of ends) {
        if (ENTITY.test(e.value)) continue;
        e.minute = parseTime(e.value, tz);
        if (e.minute === null) log("board dimming: each of dim_start and dim_end must be a time such as 19:30 or an entity ID");
      }
      if (!ends.some((e) => ENTITY.test(e.value))) return this;
      if (!token) { log("board dimming: no Supervisor token; entity times unavailable"); return this; }
      read();
      timer = setInterval(read, everyMs);
      timer.unref?.();
      return this;
    },
    stop: () => clearInterval(timer),
    isDim: () => ends.every((e) => e.minute !== null) && inWindow(minuteOfDay(now(), tz), shifted(ends[0]), shifted(ends[1])),
  };
}
