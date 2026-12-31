// How high contrails can form right now, from forecast upper-air temperatures.
//
// A jet leaves a trail only where the air is cold enough (roughly -45 C or
// colder at airliner heights; the Schmidt-Appleman criterion). The recorder
// fetches temperature and height at a few pressure levels every hour and
// records them as "upper" records; this turns one into the lowest altitude
// where trails form. Visibility (how bright a trail looks) is handled by the
// sun rules in geo.mjs; this only says whether there is a trail at all.

export const UPPER_FRESH_MS = 3 * 3600_000;
export const FT_PER_M = 3.28084;

/**
 * levels: [{ hPa, tC, zM }] (any order). Returns the altitude in feet (MSL)
 * where the temperature first drops to maxTempC going up, interpolated between
 * levels; Infinity when no level is cold enough; the lowest level's height when
 * even that one is.
 */
export function contrailFloorFt(levels, maxTempC = -45) {
  const ls = (levels || []).filter((l) => typeof l.tC === "number" && typeof l.zM === "number").sort((a, b) => a.zM - b.zM);
  if (!ls.length) return null;
  if (ls[0].tC <= maxTempC) return Math.round(ls[0].zM * FT_PER_M);
  for (let i = 1; i < ls.length; i++) {
    const a = ls[i - 1], b = ls[i];
    if (b.tC <= maxTempC) {
      const f = (a.tC - maxTempC) / (a.tC - b.tC);
      return Math.round((a.zM + f * (b.zM - a.zM)) * FT_PER_M);
    }
  }
  return Infinity;
}

/** The floor in effect at ts from the latest upper-air record, or null when it's stale or missing. */
export function floorAt(upper, ts, maxTempC = -45) {
  if (!upper || ts - upper.ts > UPPER_FRESH_MS || upper.ts - ts > 60_000) return null;
  return contrailFloorFt(upper.levels, maxTempC);
}

/** Open-Meteo hourly response -> levels for the hour containing ts. Humidity
 *  (rh, percent) isn't used yet: it is recorded to compare with contrail days. */
export const UPPER_HPA = [450, 400, 350, 300, 250, 200];
export function levelsFromOpenMeteo(json, ts) {
  const h = json?.hourly;
  if (!h?.time?.length) return [];
  // Times are in UTC ("GMT" requested); pick the hour at or before ts.
  let i = 0;
  for (let k = 0; k < h.time.length; k++) if (Date.parse(h.time[k] + "Z") <= ts) i = k;
  return UPPER_HPA.map((p) => {
      const rh = h[`relative_humidity_${p}hPa`]?.[i];
      return { hPa: p, tC: h[`temperature_${p}hPa`]?.[i], zM: h[`geopotential_height_${p}hPa`]?.[i], ...(typeof rh === "number" ? { rh } : {}) };
    })
    .filter((l) => typeof l.tC === "number" && typeof l.zM === "number");
}
