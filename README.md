# Flight Tracker Add-ons

Home Assistant add-on repository.

- **Flight Tracker** (`flight_tracker`): phase 1 records nearby ADS-B traffic from public
  aggregators (adsb.lol / adsb.fi) to compressed files under `/share/flight_tracker`.
  Later phases add flight ranking and a frame endpoint for a HUB75 LED board.

Install: Settings → Add-ons → Add-on Store → ⋮ → Repositories → add this repo's URL.

## Tests

```sh
cd flight_tracker/app && npm test
```

No dependencies; uses Node's built-in test runner. Every run places a random
observer and window somewhere in the US (the seed is printed; rerun a failure
with `FT_TEST_SEED=<seed> npm test`). The core requirement is that the live
board, fed one poll at a time, behaves exactly like a replay of the same
records. GitHub Actions runs the tests on every push; releases go to `main`
only after they pass on a branch.
