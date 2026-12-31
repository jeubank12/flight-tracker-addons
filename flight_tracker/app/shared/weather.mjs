// Cloud ceiling and visibility from airport weather reports (METARs), used to
// decide what can actually be seen. Shared by the server and the browser.

const BLOCKING = new Set(["BKN", "OVC", "OVX", "VV"]); // broken, overcast, sky obscured
const COVER_WORD = { BKN: "BROKEN", OVC: "OVERCAST", OVX: "OBSCURED", VV: "OBSCURED" };
// Ignore reports older than this. Airports report hourly and we fetch every
// 30 minutes, so a current report can be ~95 minutes old just before a fetch.
export const WX_FRESH_MS = 2 * 3_600_000;

// US METARs report visibility up to 10 statute miles; "10SM" (served as
// "10+") means 10 or more, i.e. no meaningful limit. Anything reported as
// "N+" or at least this value counts as unlimited (null).
export const VIS_UNLIMITED_SM = 10;

export function parseVisSm(v) {
  if (typeof v === "number") return v >= VIS_UNLIMITED_SM ? null : v;
  if (typeof v !== "string") return null;
  if (v.includes("+")) return null;
  const s = v.trim();
  const frac = s.match(/^(?:(\d+)\s+)?(\d+)\/(\d+)$/);
  if (frac) return (Number(frac[1] || 0)) + Number(frac[2]) / Number(frac[3]);
  const n = Number(s);
  return Number.isFinite(n) && n < VIS_UNLIMITED_SM ? n : null;
}

/** aviationweather.gov /api/data/metar?format=json -> compact station list. */
export function parseMetars(list) {
  const latest = new Map();
  for (const m of Array.isArray(list) ? list : []) {
    const id = m.icaoId || m.station_id;
    const obsMs = typeof m.obsTime === "number" ? m.obsTime * 1000 : Date.parse(m.reportTime || m.observation_time || "");
    if (!id || !Number.isFinite(obsMs)) continue;
    if (latest.has(id) && latest.get(id).obsMs >= obsMs) continue;
    const layers = (m.clouds || []).filter((c) => BLOCKING.has(c.cover) && typeof c.base === "number");
    const ceil = layers.length ? layers.reduce((a, b) => (b.base < a.base ? b : a)) : null;
    latest.set(id, {
      id, obsMs,
      elevFt: typeof m.elev === "number" ? Math.round(m.elev * 3.28084) : null,
      visSm: parseVisSm(m.visib),
      ceilingFt: ceil ? ceil.base : null, // above the station
      cover: ceil ? ceil.cover : null,
      raw: m.rawOb || m.raw_text || null,
    });
  }
  return [...latest.values()];
}

/** The lowest scattered, broken and overcast layers any station reports, as
 *  { msl, agl } or null. Only /api/compare's proposed rules use these. */
function cloudLayers(stations, ts) {
  const out = { scattered: null, broken: null, overcast: null };
  const NAMES = { SCT: "scattered", BKN: "broken", OVC: "overcast", OVX: "overcast", VV: "overcast" };
  for (const s of stations || []) {
    if (ts - s.obsMs > WX_FRESH_MS || s.elevFt === null) continue;
    const seen = [...String(s.raw ?? "").split(" RMK")[0].matchAll(/\b(SCT|BKN|OVC|OVX|VV)(\d{3})/g)].map((m) => [m[1], m[2] * 100]);
    if (s.ceilingFt !== null && s.cover) seen.push([s.cover, s.ceilingFt]);
    for (const [cover, agl] of seen) {
      const name = NAMES[cover], msl = s.elevFt + agl;
      if (name && (!out[name] || msl < out[name].msl)) out[name] = { msl, agl };
    }
  }
  return out;
}

/**
 * Combine stations into what limits seeing: the lowest ceiling (as MSL) and the
 * worst visibility among reports fresher than WX_FRESH_MS. Null if nothing limits.
 */
export function wxState(stations, ts) {
  let ceilingMsl = Infinity, ceilingAgl = null, cover = null, ceilingFrom = null, visSm = Infinity, from = [];
  const used = [];
  for (const s of stations || []) {
    if (ts - s.obsMs > WX_FRESH_MS) continue;
    from.push(s.id);
    const vis = typeof s.visSm === "number" && s.visSm < VIS_UNLIMITED_SM ? s.visSm : null;
    used.push({ id: s.id, ageMin: Math.round((ts - s.obsMs) / 60_000), visSm: vis, ceilingFt: s.ceilingFt ?? null, cover: s.cover ?? null, raw: s.raw ?? null });
    if (s.ceilingFt !== null && s.elevFt !== null && s.elevFt + s.ceilingFt < ceilingMsl) {
      ceilingMsl = s.elevFt + s.ceilingFt; ceilingAgl = s.ceilingFt; cover = s.cover; ceilingFrom = s.id;
    }
    // Records from before this rule stored "10+" as 10: treat it as unlimited too.
    if (typeof s.visSm === "number" && s.visSm < VIS_UNLIMITED_SM && s.visSm < visSm) visSm = s.visSm;
  }
  if (!from.length) return null;
  const v = visSm < 1 ? visSm.toFixed(1) : String(Math.round(visSm));
  const hasCeil = ceilingAgl !== null, hasVis = visSm < Infinity;
  // Shown on the idle board instead of QUIET SKIES whenever anything is filtered.
  const label = hasCeil && hasVis ? `${cover} ${ceilingAgl} VIS ${v}MI`
    : hasCeil ? `${COVER_WORD[cover] || cover} ${ceilingAgl}FT`
    : hasVis ? `VISIBILITY ${v} MI` : null;
  return {
    ceilingMsl, visNm: visSm * 0.868976, label, from, layers: cloudLayers(stations, ts),
    ceiling: hasCeil ? { feetAgl: ceilingAgl, cover, station: ceilingFrom } : null,
    visSm: hasVis ? visSm : null, stations: used,
  };
}

/** Plain-language summary of the weather and what it filters, for the preview page. */
export function wxSummary(w) {
  if (!w) return "Weather: no report in the last 2 hours, so nothing is filtered.";
  const fmt = (n) => Math.round(n).toLocaleString("en-US");
  const cov = (c) => ({ BKN: "broken", OVC: "overcast", OVX: "sky obscured", VV: "sky obscured" })[c] || c;
  const st = w.stations.map((s) => `${s.id} (${s.ageMin} min ago): visibility ${s.visSm === null ? "10+ mi" : `${s.visSm} mi`}, ` +
    (s.ceilingFt === null ? "no ceiling" : `${cov(s.cover)} ${fmt(s.ceilingFt)} ft`)).join(" · ");
  const f = [];
  if (w.ceiling) f.push(`anything above ${fmt(w.ceilingMsl)} ft (${cov(w.ceiling.cover)} ${fmt(w.ceiling.feetAgl)} ft at ${w.ceiling.station})`);
  if (w.visSm !== null) f.push(`anything beyond ${w.visSm} mi`);
  return `Weather: ${st}. Filtering: ${f.length ? f.join("; ") : "nothing"}.`;
}
