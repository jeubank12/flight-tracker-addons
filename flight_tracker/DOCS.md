# Flight Tracker

**Flight Board panel:** the add-on adds a *Flight Board* entry to the Home
Assistant sidebar. It shows a pixel-exact preview of the 128x64 LED board,
live or replaying any recorded day (slider, play at up to 300x, jump to the
next military / in-view / contrail event), with the reasons each card was
chosen. The same drawing code will produce the frames for the real board.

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
| `aviationstack_key` | empty | Aviationstack API key. With it, a SkyWest flight shows under the airline it flies for (United, Delta, American or Alaska) once that is known. It looks up SkyWest flights at COS and at Denver, then single numbers. At most one request a day, so the free plan's 100 a month is enough. Answers are kept in `/share/flight_tracker/skywest.json`. |
| `retention_mb` | 1500 | Oldest hours are deleted past this. |
| `digest_dir` | /share/flight_tracker/digests | |
| `timezone` | America/Denver | Local day boundaries for digests. |
| `view_main` | 0-359 | Compass bearings (from the home location) of the main window view. Wraps through north if the first number is larger, e.g. 330-20. |
| `view_rare` | empty | Optional second view, shown separately as rare sightings. Empty disables it. |
| `view_min_elevation_deg` | 2 | Lowest visible angle above the horizon (trees, roofs). Update once measured. |
| `view_max_elevation_deg` | 35 | Highest angle visible through the window from the viewing position. |
| `view_max_nm` | 25 | Ignore anything farther than this. |
| `view_sight_ft_per_mile` | 1.7 | Eyesight limit by day: an aircraft only counts as visible while its height (from its type) is at least this many feet per mile of distance, for a plane seen side-on. Seen nose- or tail-on the range shrinks to 60%. 1.7 means a 17 ft tall jet side-on is visible to about 10 mi and a 9 ft Cessna to about 5 mi. Lower it if you can see farther than the board thinks. |
| `view_night_sight_nm` | 20 | After dark (sun more than 6° below the horizon), aircraft are seen by their lights instead: anything within this distance counts, whatever its size. High jets count only by their lights at night, since contrails can't be seen. |
| `board_up_deg` | 0 | Compass bearing at the top of the board's radar: the direction you face when looking at the board. A small tick marks north. |
| `board_entity` | (empty) | A Home Assistant entity ID to show above the clock, such as a temperature sensor. A temperature shows as whole degrees; other numbers keep their unit, and text is cut to 8 characters. Hidden while the entity is unavailable, and on a card with two tags. Changing it restarts the add-on. |
| `dim_start`, `dim_end` | (empty) | When the board uses its **Night brightness** setting instead of **Brightness**. Each is a local time such as `19:30`, or a Home Assistant entity ID whose state is a time (`sensor.sun_next_setting` and `sensor.sun_next_rising`, or an `input_datetime`). `sun.sun` in both means sunset to sunrise. Add minutes to shift either one: `sun.sun-10` as `dim_end` ends 10 minutes before sunrise. Both empty never dims. The board firmware needs the Night brightness number from `esphome/flight-board.yaml`. Changing them restarts the add-on. |
| `view_outside` | true | When nothing qualifies for the window, show the best aircraft visible outside in any other direction, on a top-down radar (edge 20 nm, inner ring 5 nm, window directions shaded). Planes big enough to see, or high enough to be trailing (away from the sun these must also meet a minimum angle), come first; then others above that angle, which is 5° within 10 nm and rises to 20°. The closest and lowest wins, and an emergency squawk goes first. Anything for the window replaces it at once. |
| `view_outside_min_elevation_deg` | 5 | How far above level an aircraft must be to count as visible outside, to clear trees and roofs. |
| `view_window_top_deg` | 25 | How high the top of the window reaches, in degrees above level from where you sit. Sets the vertical scale of the board's window picture. |
| `view_high_min_elevation_deg` | 20 | By day, traffic above 20,000 ft only counts when at least this high in the sky (and close enough to see by size): a contrail is never assumed (except near the sun, below). Once such a plane is showing in a window, its card stays until it leaves the window or gets down to 10°, unless a better plane takes over. |
| `view_sun_deg` | 25 | By day, aircraft below 20,000 ft within this many degrees of the sun are treated as lost in the glare. 0 turns this off. |
| `view_contrail_floor_ft` | 28000 | Contrails only count above this altitude when the upper-air forecast isn't available. Normally the add-on works the height out each hour from forecast temperatures (Open-Meteo) as where the air is colder than `view_contrail_max_temp_c`. |
| `view_contrail_max_temp_c` | -45 | How cold the air must be for a jet to leave a trail. |
| `view_contrail_sun_deg` | 50 | By day, high traffic within this many degrees of the sun counts as a sunlit contrail: shown as CONTRAIL, out to `view_contrail_nm`, with no size or height check. 0 turns this off. |
| `view_contrail_nm` | 35 | How far a sunlit contrail counts as visible. |
| `weather_stations` | KCOS | Airport weather stations (ICAO codes, comma-separated) whose reports limit what counts as visible. The lowest broken or overcast cloud layer is a ceiling: nothing above it counts. The worst reported visibility caps distance. Reports older than 2 hours are ignored, so a part-time station simply drops out. Leave empty to ignore weather. |
| `weather_minutes` | 30 | How often to fetch the weather reports. |
| `view_height_m` | 2 | Eye height above ground. |
| `view_heywhatsthat_id` | empty | ID of a heywhatsthat.com panorama made at the home location. The add-on downloads its terrain skyline once (cached in the add-on's private storage) and uses it for every bearing; `view_horizon` then only fills gaps. |
| `view_horizon` | empty | Optional skyline: two or more `lat,lon,elevM` points separated by `;`, tracing the farthest ground you can see (a ridge, a road). Where it covers a bearing, aircraft must appear above that ground instead of `view_min_elevation_deg`. Kept in the add-on settings only. |
| `logo_dir` | /share/flight_tracker/logos | Folder of airline logo PNGs (see Airline logos). |
| `contact` | empty | Optional email/URL added to the User-Agent, a courtesy to the feed operators. |

## Board health log

Each time the LED board fetches a frame it reports its uptime, why it last
restarted and how much memory it has free. The add-on writes anything unusual
(a restart and its reason, the board going quiet for more than 30 seconds,
low memory) to its log and to `/share/flight_tracker/board.log`.

## Flight routes

The board's third line shows where an airline flight is coming from and going
to (city names when they fit, airport codes otherwise). ADS-B doesn't carry
routes, so the add-on looks up the callsigns of the card on the board and the
likely next ones once a day in two free databases, the
[Virtual Radar Server standing data](https://github.com/vradarserver/standing-data)
and, only when none of those legs fits the plane, [adsbdb](https://www.adsbdb.com).
It records the answers alongside
the traffic. Both go by flight number and can be stale or list several stops,
so a route only shows when the aircraft is near the leg it claims to be flying
and heading, climbing or descending the right way for it. Other aircraft leave
the line empty.

## Card colors

The tag in the upper right says where to look: LEFT (main window), RIGHT
(second window) or OVH (visible outside only). The tag, plane type, route and
map point share one color, the first that fits: red for military or an
emergency, amber for either window, blue overhead. The bottom line is green
IN VIEW, yellow VISIBLE IN with a countdown (LEFT IN for a plane crossing from
the right window), or cyan CONTRAIL.
OUT OF VIEW and the clock are white, like the flight number. A plane in view
that is descending into COS reads LANDING COS, in green, instead of IN VIEW.

## Flight numbers

Alaska, American, Delta, Southwest and United show the two-letter ticket number
(`AA949` for callsign `AAL949`) when the rest of the callsign is digits. Every
other flight shows its callsign as the plane sends it.

## Airline logos

Put PNG files named by the airline's three-letter ICAO code (the start of its
callsigns: `SWA.png`, `UAL.png`, `AAL.png`, ...) in `logo_dir`
(default `/share/flight_tracker/logos`, created on start). They show in the
board's right side, centered below the card's tag, scaled to fit 25x25, and are
picked up within a
minute of being added or changed. Transparent backgrounds work best: on an LED
panel white is fully lit. Airlines without a file show nothing
there. The add-on ships no logos; they are your own files. Without a logo the corner
shows a generic silhouette of the aircraft's class (single, twin, business
jet, airliner, fighter, helicopter, ...), from its type code or ADS-B category.

## Vacation recording

Set `vacation_enabled` with a temporary location (`vacation_lat`, `vacation_lon`)
to record a second spot while the home recorder keeps going. It runs as a
separate recorder with its own recordings under `<base>/vacation` (500 MB
retention at most), its own preview at the **Vacation →** link in the panel,
and no board feed or military polling. `vacation_view_main` is the window
wedge there, `vacation_height_m` how far above the ground you are (ground
elevation is looked up automatically), `vacation_timezone` an IANA zone such
as `America/Los_Angeles`, and `vacation_weather_stations` METAR station IDs.
Turn it off when you're home; the recordings stay until retention removes them.

## Home location

The window section uses the latitude, longitude and elevation configured in
Home Assistant (Settings → System → General), read at startup through the
Supervisor API. The coordinates are not stored in this repo, the add-on
options, the logs or the digests.

## The LED board feed

The add-on runs the board's logic continuously and serves the current frame on
port **8098** of your Home Assistant host, for the LED board (see the
`esphome/` folder of this repository):

- `http://<home-assistant-ip>:8098/board.bin`: the frame the board fetches.
- `http://<home-assistant-ip>:8098/board.png`: what the board shows right
  now, enlarged; open it in a browser to check.

The port serves only board frames: no recordings, settings or location. To
turn it off, clear the port under the add-on's Network settings.

The board draws the clock and the status line itself every second from its own
time, so they keep running between fetches. When the data is more than a
minute old its clock turns red; after 10 minutes without data it shows its own
clock and **FEED OFFLINE**.
