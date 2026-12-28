// Routes from the Virtual Radar Server "standing data" (public domain, CC0):
// callsign -> airports, kept up daily by volunteers, as CSV files split by
// airline and by airport code. Only the files needed are fetched, and each is
// kept for a day. https://github.com/vradarserver/standing-data
const DAY_MS = 24 * 3600_000;
const MAX_FILES = 80; // small text files, up to about 200 KB

/** One CSV line -> fields (double quotes may wrap a field, doubled inside). */
export function csvFields(line) {
  const out = []; let s = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { if (q && line[i + 1] === '"') { s += '"'; i++; } else q = !q; }
    else if (ch === "," && !q) { out.push(s); s = ""; }
    else s += ch;
  }
  out.push(s);
  return out;
}

/** The row starting with `key` as { heading: value }, or null. */
export function csvRow(text, key) {
  const body = text.replace(/^\uFEFF/, "");
  const at = body.indexOf(`\n${key},`);
  if (at < 0) return null;
  const end = body.indexOf("\n", at + 1);
  const row = csvFields(body.slice(at + 1, end < 0 ? undefined : end).replace(/\r$/, ""));
  return Object.fromEntries(csvFields(body.slice(0, body.indexOf("\n")).replace(/\r$/, "")).map((h, i) => [h, row[i]]));
}

/** SWA0123 -> SWA123: the data drops leading zeros. */
export const normalizeCallsign = (cs) => cs.slice(0, 3) + cs.slice(3).replace(/^0+(?=\d)/, "");

export function createStandingRoutes({ userAgent, baseUrl = "https://raw.githubusercontent.com/vradarserver/standing-data/main/", now = Date.now }) {
  const files = new Map(); // path -> { at, text } (text null: no such file)

  async function file(path) {
    const had = files.get(path);
    if (had && now() - had.at < DAY_MS) return had.text;
    const res = await fetch(baseUrl + path, { headers: { "User-Agent": userAgent() }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok && res.status !== 404) throw new Error(`standing data HTTP ${res.status}`);
    const text = res.ok ? await res.text() : null;
    files.delete(path);
    files.set(path, { at: now(), text });
    while (files.size > MAX_FILES) files.delete(files.keys().next().value);
    return text;
  }

  async function airport(code) {
    const text = await file(`airports/schema-01/${code[0]}/${code.slice(0, 2)}.csv`);
    const a = text && csvRow(text, code);
    const lat = parseFloat(a?.Latitude), lon = parseFloat(a?.Longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    return { iata: a.IATA || null, icao: a.ICAO || a.Code, city: a.Location || a.Name || null, lat, lon };
  }

  /** The stops of a callsign's route in flying order; [] when it isn't listed. */
  return async function stopsFor(callsign) {
    const cs = normalizeCallsign(callsign), code = cs.slice(0, 3);
    const dir = `routes/schema-01/${code[0]}/${code}`;
    // Airlines with over 10,000 routes are split by the number's first digit.
    const text = (await file(`${dir}-all.csv`)) ?? (await file(`${dir}-${cs[3]}.csv`));
    const row = text && csvRow(text, cs);
    if (!row?.AirportCodes) return [];
    const stops = [];
    for (const c of row.AirportCodes.split("-")) stops.push(await airport(c));
    return stops.every(Boolean) ? stops : [];
  };
}
