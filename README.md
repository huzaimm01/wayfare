# Wayfare

Next GO, TTC subway, bus and streetcar departures, and when to leave to catch them + extra options, like “comfort” (minimize TTC and prioritize GO Train wherever possible so you can get work done on the train or just not deal with the TTC).

Live at https://wayfare.huzaim.ca

## What it does

| Service | Coverage |
| --- | --- |
| GO Transit | Trains and buses, 8 lines, 82 stations, live from Metrolinx, including UP Express |
| TTC subway | Lines 1, 2, 4, 5 and 6; 117 stations |
| TTC surface | Buses and streetcars, live predictions |

- Pick a station. See the next departures. See when to leave.
- Sort by distance if you share your location. Your location never leaves your device.
- Save favourite stations. Switch direction in one tap.
- The board works offline. The service worker caches the shell and the last departures.

## What it does not do

- No YRT, MiWay, Brampton or DRT yet. Each needs its own adapter and data source.
- Times are the next few departures from the live feed. Not the full day timetable.
- Walking time is straight line distance with a detour factor. Not a routed path.

## How it works

- Static site on GitHub Pages. No accounts, no cookies, no analytics, no ads.
- One small Cloudflare Worker sits in front of the transit APIs. It holds the Metrolinx key and caches responses. It stores nothing about you.
- Maps and fares come from static files in data/. Five build scripts in tools/ generate them from GTFS feeds.
- 16 JavaScript modules. main.js mounts the views.

## Deploy

- Serve the repo root from any static host. GitHub Pages serves it live.
- Deploy worker/ with Wrangler. The Metrolinx key goes in as a secret, never in a file.

## Layout

```
index.html        entry point
css/app.css       all styling
js/               16 modules, main.js mounts the views
data/             5 JSON files, built by tools/ from GTFS feeds
tools/            5 build scripts
worker/           Cloudflare Worker proxy
privacy.html      privacy policy
sw.js             offline cache, version wayfare-v1
manifest.json     web app manifest
```

## Safety

- The Metrolinx key lives in the Worker. It never ships to the browser.
- index.html carries a Content-Security-Policy meta tag. It blocks script injection.
- The proxy only accepts requests from this site. It validates every input.

## Privacy

No accounts. No tracking. Settings live on your device only. Full policy: privacy.html.

Unofficial. Not affiliated with the TTC, GO Transit or Metrolinx.
