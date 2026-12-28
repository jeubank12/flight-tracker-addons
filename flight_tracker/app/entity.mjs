// The board's value slot: the state of one Home Assistant entity, chosen in
// the add-on options, shortened to fit beside the clock.

const EVERY_MS = 30_000;
const KEEP_MS = 5 * 60_000; // how long the last value survives failed reads
export const SLOT_CHARS = 8;

/** A Home Assistant state object as slot text, or null when there's nothing to show. */
export function slotText(entity) {
  const state = String(entity?.state ?? "").trim();
  if (!state || /^(unknown|unavailable|none)$/i.test(state)) return null;
  const n = Number(state);
  if (!Number.isFinite(n)) return state.toUpperCase().slice(0, SLOT_CHARS);
  const unit = String(entity.attributes?.unit_of_measurement ?? "");
  if (unit.startsWith("°")) return `${Math.round(n)}°`; // temperature: whole degrees, no F or C
  const num = String(Math.abs(n) < 10 ? Math.round(n * 10) / 10 : Math.round(n));
  return (num + unit).length <= SLOT_CHARS ? num + unit : num.slice(0, SLOT_CHARS);
}

/** Polls the entity; get() is the current slot text or null. */
export function createEntitySlot({ entityId, token, log = () => {}, fetchFn = fetch, now = Date.now, everyMs = EVERY_MS }) {
  const id = String(entityId ?? "").trim();
  let text = null, readAt = 0, problem = "", timer = null;

  async function read() {
    try {
      const res = await fetchFn(`http://supervisor/core/api/states/${id}`, {
        headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 404) { text = null; throw new Error("no such entity"); }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      text = slotText(await res.json());
      readAt = now();
      problem = "";
    } catch (e) {
      if (e.message !== problem) log(`board entity: ${e.message}`);
      problem = e.message;
    }
  }

  return {
    read,
    start() {
      if (!id) return this;
      if (!/^[a-z0-9_]+\.[a-z0-9_]+$/.test(id)) { log("board entity: not an entity ID (expected something like sensor.name)"); return this; }
      if (!token) { log("board entity: no Supervisor token; value slot disabled"); return this; }
      read();
      timer = setInterval(read, everyMs);
      timer.unref?.();
      return this;
    },
    stop: () => clearInterval(timer),
    get: () => (now() - readAt > KEEP_MS ? null : text),
  };
}
