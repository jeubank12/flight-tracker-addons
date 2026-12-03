// What to do after a failed poll that is not a rate limit (a timeout, a
// network error, a bad response).

export const MAX_BACKOFF_MS = 5 * 60_000;

/**
 * failures: consecutive failures so far (1 after the first).
 * usable: sources not cooling down, in preference order.
 * Returns the source for the next attempt and how long to wait before it.
 *
 *  1st failure: retry the same source after 1 s (most stalls are momentary,
 *               and the backup may have a small daily quota).
 *  2nd failure: switch to the next source after 1 s.
 *  then:        alternate sources, waiting longer each time (up to 5 min).
 */
export function retryPlan(failures, usable, baseMs) {
  if (!usable.length) return { next: null, waitMs: baseMs };
  const next = failures >= 2 ? usable[(failures - 1) % usable.length] : usable[0];
  const waitMs = failures <= 2 ? 1_000 : Math.min(MAX_BACKOFF_MS, baseMs * 2 ** Math.min(failures - 3, 6));
  return { next, waitMs };
}
