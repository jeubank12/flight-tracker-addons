# Flight Tracker

Phase 1: a recorder. It polls a public ADS-B aggregator (adsb.fi by
default, falling back to adsb.lol) and saves compact, compressed snapshots so
the ranking and prediction logic can later be tuned against real traffic.

## Output

```
/share/flight_tracker/recordings/YYYY-MM-DD/HH.ndjson.gz   (UTC hours)
/share/flight_tracker/status.json                          (counters, last error)
/share/flight_tracker/digests/YYYY-MM-DD.md|.json          (daily digest, local time)
```

The digest is rebuilt hourly for the current local day (and once more for
yesterday just after midnight). It lists military passes with closest approach
to USAFA and COS, military-flagged civil aircraft (usually Civil Air Patrol),
low non-military traffic near USAFA, COS arrivals and departures with runway,
emergency squawks, busiest hours and types seen.

Each line is one snapshot:

```json
{"ts":1795800000000,"kind":"point","src":"adsb_lol","now":1795799999800,"ac":[{"hex":"a1b2c3","flight":"SKW1234","t":"CRJ7","lat":38.8,"lon":-104.7,"alt_baro":7800,"gs":160,"track":172,"baro_rate":-700}]}
```

`kind` is `point` (everything within `radius_nm` of the center) or `mil`
(the global military feed, filtered to `mil_radius_nm`).

Read a file with `zcat HH.ndjson.gz` (the file is a series of gzip members,
which zcat and Python's `gzip` module both handle).

## Options

| Option | Default | Notes |
| --- | --- | --- |
| `center_lat`, `center_lon` | 38.90, -104.80 | Between USAFA and COS. |
| `radius_nm` | 35 | Covers USAFA, COS and the approach paths. |
| `poll_seconds` | 10 | Backs off automatically on errors or HTTP 429. |
| `mil_poll_seconds` | 60 | Set 0 to disable the military feed. |
| `mil_radius_nm` | 250 | 0 keeps the whole global military feed. |
| `source` | adsb_fi | Primary feed. adsb.fi allows ~1 request/s for personal use (attribution required on anything shown publicly). |
| `fallback_source` | adsb_lol | Used while the primary is rate-limited. Keyless adsb.lol allows only ~500 requests/day per IP. |
| `adsblol_api_key` | empty | adsb.lol feeder key (sent as `x-api-key`), which raises its limits. |
| `retention_mb` | 1500 | Oldest hours are deleted past this. |
| `digest_dir` | /share/flight_tracker/digests | |
| `timezone` | America/Denver | Local day boundaries for digests. |
| `contact` | empty | Optional email/URL added to the User-Agent, a courtesy to the feed operators. |
