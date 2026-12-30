# Open Brookline

**Recreating Brookline, Massachusetts, block by block, from public records anyone can check.**

**Try it: [citizenlee.github.io/openbrookline](https://citizenlee.github.io/openbrookline/)**

![Coolidge Corner in Open Brookline — cycling past the S.S. Pierce Building and Coolidge Corner Theatre in day, night, rain, and snow](screenshots/coolidge-corner-hero.png)
*Street-level cycling past the S.S. Pierce Building (Beacon St & Harvard St) and Coolidge Corner Theatre (Harvard St) in day, night, rain, and snow.*

Open Brookline is an open, contributable 3D model and civic digital twin of the Town of Brookline. It runs in a browser. You can orbit the whole town, walk Beacon Street at eye level, and click any building, parcel, street tree, street or MBTA stop to see the public record behind it: which dataset it came from, when that dataset was captured, and whether a value is **measured**, **estimated** or **community-verified**.

It is inspired by [Open Cambridge](https://github.com/burhanazeem/open-cambridge). Everything here is built from real public data: Town of Brookline GIS, MassGIS (including the 2025 aerial imagery), OpenStreetMap, the MBTA, MassDOT traffic volumes and USGS elevation. Values we derive are labelled as derived. Details that are illustrative are labelled as illustrative: tree crown shapes, and in the realistic look the wall materials, colours, windows, doors and porches, which are drawn by documented rules from the assessor's building style, year built, storeys and use, because no open dataset records what Brookline's walls look like.

Version 0.2 adds a realistic look (procedural facades and roofs, aerial-imagery ground, sky lighting), weather, and four ways to move through town: walk, bike, drive and jet pack, with simulated traffic based on MassDOT volumes.

Version 0.3 adds **construction signs**: large hovering signs over the town's major building projects, from public Brookline records checked on 26 December 2026, each with a plain-English card, status, caveat and source links (see [Construction signs](#construction-signs)). It also fixes the v0.2 review findings: bike lanes drawn on the correct side, no driving off the road network, a jet pack that falls when it walks off a roof, traffic that follows the clock in place, better MassDOT matching on divided Beacon Street, sharper facade detail at street distance, cars with wheels and glass, and working deep links.


| | |
|---|---|
| ![Facades near Coolidge Corner](screenshots/07-facades-coolidge-beacon.png) | ![Triple-deckers on Winchester Street](screenshots/08-facades-triple-deckers.png) |
| ![Bike mode in the Beacon Street bike lane](screenshots/09-bike-lane-beacon.png) | ![Jet pack over Washington Square](screenshots/10-jetpack-air.png) |
| ![Driving with traffic](screenshots/11-driving-traffic.png) | ![Rain](screenshots/12-weather-rain-drive.png) |
| ![Snow on a bike](screenshots/13-weather-snow-bike.png) | ![Lit windows at night](screenshots/19-night-lit-windows.png) |
| ![Driving on Beacon Street at 5 pm on a weekday](screenshots/20-driving-rush-hour.png) | ![The same drive at 10:30 pm](screenshots/21-driving-night.png) |
| ![Planning sign over the cleared Waldo–Durgin site behind Los Amigos](screenshots/22-construction-los-amigos-sign.png) | ![A construction sign card with sources](screenshots/24-construction-sign-card.png) |

| | |
|---|---|
| ![Inspector and layers](screenshots/02-inspector-and-layers.png) | ![Street-level walk on Beacon Street](screenshots/03-street-level-walk.png) |
| ![Brookline overview](screenshots/04-brookline-overview.png) | ![X-ray: parcels, transit, provenance](screenshots/05-xray-parcels-transit.png) |

## Help get a block right

Brookline residents know things no dataset does. If something is wrong or missing (a building's height, a storefront's name, a tree's species, a bike lane that isn't there), you can fix it:

1. Click the feature and press **Suggest a correction**. For buildings you can also correct `facade_material`, `facade_colour`, `roof_shape` and `roof_colour`.
2. Change only the values you know. Add **when** you saw it and **how you know**: a photo you took, a permit, an assessor card or a historic atlas.
3. Open an issue with the generated text, or add the JSON to a file in [`corrections/`](corrections/) and open a pull request.

The bake step layers your correction on top of the public baseline. The viewer then marks that feature **Community-verified** and links your source. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for step-by-step guides for non-coders and developers.

## Leave a street note

Aim the dot and press **I** to inspect, or **N** to leave a note in walk, bike, drive and jet modes. You can tap the equivalent controls. On the public GitHub Pages site, notes stay on your device: save or export them, then share them as an issue. A self-hosted preview can also accept notes for review. See [photo guidance](PHOTO-GUIDE.md) and [review workflow](SURVEY.md).

## What's in the model (snapshot 2026-12-26)

| Layer | Count | Source |
|---|---:|---|
| Building footprints | 13,703 | Town of Brookline GIS |
| … with a **measured** height (Town `BLDGHEIGHT`) | 10,389 | Town of Brookline GIS |
| … with an **estimated** height (storeys × 3.96 m, or default) | 3,314 | derived, documented per building |
| Assessor parcels (with year built, style, zoning) | 8,510 | Town GIS + MassGIS Level 3 |
| Address points → 19,606 searchable addresses | 32,424 | Town of Brookline GIS |
| Street & park trees with species, DBH and condition | 16,346 | Town of Brookline Tree Inventory |
| Street, sidewalk, crosswalk, path and cycleway ways | 6,917 | OpenStreetMap |
| Parks, open space, water & wetland polygons | 1,231 | OpenStreetMap |
| MBTA Green Line C/D stops in town · bus stops in town | 16 · 105 | MBTA V3 API |
| Historic inventory records (MACRIS) | 3,699 | MassGIS / Massachusetts Historical Commission |
| Terrain | 10 m grid, 0.4–109.5 m | USGS 3DEP via AWS Terrain Tiles |
| Ground imagery (leaf-off, spring 2025, about 0.9 m/pixel) | 1,085 tiles | MassGIS Aerial Imagery 2025 |
| Roof colours sampled from that imagery | 12,616 | derived from MassGIS imagery |
| Facade and roof descriptions (material, colour, roof form) | 13,703 | **estimated** by documented rules; 129 roof shapes from OSM tags |
| Buildings drawn with a shopfront | 986 | assessor use code, Town Storefront Survey, OpenStreetMap businesses |
| MassDOT traffic segments (2024 AADT) → OSM street ways matched | 1,988 → 1,151 | MassDOT Road Inventory (only 5 source segments are actual counts; the rest are grown or modeled by MassDOT) |
| Construction signs (default) · planning signs (optional) · routine permit markers (optional) | 13 · 2 · 117 | Town of Brookline permits, Planning and news sources, checked 2026-12-26 |

Full per-layer detail, including endpoints, licences, joins and known gaps, is in [`layers/catalog.json`](layers/catalog.json), [`DATA_SOURCES.md`](DATA_SOURCES.md) and [`BASELINE.md`](BASELINE.md).

## Run it locally

Requirements: Node.js 20+ (tested on Node 26) and npm.

```bash
cd open-brookline
npm install
npm run dev
```

Then open **http://127.0.0.1:5173/**.

The baked data in `public/data/` is committed, so the viewer works immediately and never calls a remote API at runtime.

Other commands:

```bash
npm run build         # type-check + production build into dist/
npm run preview       # serve dist/ at http://127.0.0.1:4173/
npm run verify        # data integrity checks (schema, counts, inside-Brookline, corrections)
npm run fetch         # re-download public sources into data/raw/ (cached; add -- --refresh to force)
npm run bake          # rebuild public/data/ + layers/catalog.json from data/raw/ and corrections/
npm run ortho         # after a bake: aerial ground texture + roof colours (then bake again)
npm run screenshots   # headless Chromium check, screenshots and smoke tests (run `npm run build` first)
```

`npm run screenshots` writes `screenshots/verification.json` (v0.1 views), `screenshots/v2-verification.json` (facades, modes, weather, traffic and smoke tests: mode and weather switching, picking in the realistic look, search, deep links and braking distance dry versus wet versus snow) and `screenshots/v3-verification.json` (bike lane side, jet pack roof edge, no off-road driving, wrong-way limit, traffic following the clock, Parks toggle in the realistic look, panels above the fold, construction signs in every mode and by keyboard, roof clutter culling, deep-link round trip). It fails on any console, page or WebGL error.

`npm run screenshots` uses Playwright's Chromium, installed inside `node_modules`. If it is missing, run `PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium` once.

## Using the viewer

Mode buttons sit at the top right. Number keys switch modes too.

| Mode | Key | Controls |
|---|---|---|
| **Atlas** | `1` | Drag to pan, right-drag or two-finger drag to rotate and tilt, scroll to zoom. |
| **Walk** | `2` | <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> or arrows to move, drag to look, <kbd>Shift</kbd> to hurry, <kbd>Esc</kbd> back to the atlas. Buildings block you. |
| **X-ray** | `3` | Translucent buildings coloured by data source, with parcel lines, trees and transit emphasised. |
| **Bike** | `4` | <kbd>W</kbd> pedal, <kbd>S</kbd> brake, <kbd>A</kbd>/<kbd>D</kbd> steer, <kbd>Shift</kbd> sprint, <kbd>Space</kbd> hop, drag to look, <kbd>V</kbd> first person, <kbd>R</kbd> back to the street, <kbd>J</kbd> jet pack. Rides on streets, paths and bike lanes. Respects one-way streets unless OSM allows contraflow cycling. Lane assist keeps you in the painted bike lane on the side OSM tags it (on one-way Beacon Street that is the right-hand side), and the HUD says which side you are on. Buildings and curbs block you. HUD: speed, street, bike-lane status, grip. |
| **Drive** | `5` | <kbd>W</kbd> accelerate, <kbd>S</kbd> brake then reverse, <kbd>A</kbd>/<kbd>D</kbd> steer, drag to look, <kbd>V</kbd> first person, <kbd>R</kbd> back to the street, <kbd>J</kbd> jet pack. Drive mode only starts on or next to a drivable street, and the car stays on the road network: if it loses the road it is put back at its last legal position. Going the wrong way down a one-way street is limited to about 12 m (enough to reverse out or make a K-turn); after that the car will not move further against traffic. HUD: speed, street, posted limit (when OSM has it), grip. |
| **Jet pack** | `6` | <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> fly, <kbd>Space</kbd> climb, <kbd>Q</kbd> sink, <kbd>Shift</kbd> faster, drag or arrows to turn, <kbd>J</kbd> drop straight down. <kbd>Q</kbd> (or a <kbd>J</kbd> drop) touches down on a street, the ground or a roof and keeps the jet pack on: you can walk slowly, and walking off a roof edge makes you fall until you land or press <kbd>Space</kbd>. You never stand on air. From bike or drive, <kbd>J</kbd> takes off; a <kbd>J</kbd> drop that lands on a street puts you back on the bike or in the car (if no street is within 60 m, you stay in the jet pack and the HUD says why). Slides along walls, never goes below ground. |

- **Buildings look**: *Realistic* (procedural facades and roofs, aerial-imagery ground, sky light) or the thematic colourings: use, data source (measured / estimated / verified), age (assessor year built) and height. Thematic views keep the flat v0.1 look so legend colours stay true.
- **Weather**: clear, cloudy, fog, rain or snow, in every mode. Rain and snow make roads wet or white, add particles and cut grip: bikes and cars brake later and slide more (grip 100% dry, 90% fog, 68% rain, 45% snow). Weather is a simulation, not a forecast.
- **Quality**: low, medium or high (shadow resolution, particles, interior windows, bloom and the traffic cap).
- **Date, time & shadow**: month, weekday and a 24-hour time slider. Sun position is real for Brookline. Windows light up after dark (lit windows are illustrative). For a meaningful shadow study, use clear weather.
- **Conditions** (weather and traffic, one panel): **traffic** is simulated cars on the street network, scaled by MassDOT 2024 traffic volumes and by estimated time-of-day, weekday and month profiles. Changing the hour, weekday or month changes the number of cars in place, up or down, without moving the camera. The panel says what the level is based on, including that only 5 of the 1,988 MassDOT source segments are actual counts. Cars yield to you in walk, bike and drive modes.
- **Construction signs** (layer, on by default): see below.
- **Search** (key `/`): addresses, streets, landmarks, Green Line stops and neighbourhoods.
- **Click anything**: the inspector shows the public record and a provenance badge for every value. Buildings also list facade and roof attributes with their basis.
- **Suggest a correction**: produces a ready-to-paste correction JSON (or issue text), pre-filled with the feature id, coordinates and current values, including facade material and colour and roof shape and colour.
- **Tour**: nine curated stops, from Coolidge Corner to Chestnut Hill.
- **Deep links**: `#select=<feature-id>`, `#sign=cons-<id>` (open a construction card), `#view=x,y,distance,heading,pitch`, `#mode=bike` (walk, bike, drive, jet, xray), `#weather=rain` (overcast, fog, rain, snow), `#time=1020` (minutes after midnight), `#season=winter` (summer, equinox, winter) or `#month=1&day=10`, `#dow=0` (0 = Monday … 6 = Sunday), `#look=map` (start thematic), `#quality=low` and `#layers=planning,permits` (optional construction layers). Combine them with `&`. The address bar updates as you move, so copying it keeps the view, time, date, weekday, look and quality.

## News Owl

Press **O**, choose **News Owl**, or click the owl to see a local headline. Prev and Next move through nearby stories. Follow owl keeps the bird in view while you orbit. In street modes you can keep moving with the card open. Choose Watch from above to switch to Atlas. Escape closes the card. Turn off News Owl in Layers to hide it.

Locations are estimates from publisher feeds. Open the article for the publisher’s account. The owl and its route are illustrative. With reduced motion enabled it stays perched until you change stories. Without a usable local snapshot it patrols three familiar places.

Run `npm run news -- --report` to review matches and refresh the snapshot. Run `npm run verify` for offline checks, then `npm run build` and `node scripts/verify_owl.mjs` for browser checks and captures in `screenshots/owl/`.

## Construction signs

Large signs hover over Brookline's major building projects. They are readable in every mode (atlas, walk, bike, drive and jet pack) and can be clicked or reached with <kbd>Tab</kbd> and opened with <kbd>Enter</kbd> (<kbd>Esc</kbd> closes the card). Each card gives a plain-English description, the status, a caveat, the date it was checked, the source links and record numbers. Where public records say nothing, the card says **"Details not found in public data"**. Cards never show applicant, owner or contractor details, and never invent storeys, units or dates.

- **Construction signs** (on by default, 13): *Under construction* only for the **Pierce School** and **The Bartlett**, where a dated public source reports work underway. Ten more say **Building permit issued**: the Town permit portal showed the permit as Issued on 26 December 2026. That does not prove crews are on site. One planning sign marks the **Waldo–Durgin / The Coolidge** site behind Los Amigos Taqueria (1294 Beacon Street): *"Cleared site. Former garages. Plans: about 143 apartments, shops and a hotel. Building construction not confirmed as of 2026-12-26."* It is not labelled under construction.
- **Proposals (not started)** (off by default, 2): 26 Pleasant Street and 1299 Beacon Street, labelled proposed or approved, not started.
- **Routine building permits** (off by default, 117): small markers for other issued permits, such as additions and renovations. They are never drawn as giant signs over homes.

The data is a snapshot taken on 26 December 2026 (`data/construction/`, see [`DATA_SOURCES.md`](DATA_SOURCES.md)). It goes out of date, so check the linked records before relying on it.

## Project layout

```
index.html, src/          viewer (Vite + TypeScript + three.js)
public/data/              baked layers the viewer loads (generated; committed)
layers/catalog.json       every layer: source, licence, snapshot, count, CRS, gaps
layers/tour.source.json   curated tour stops (anchored to named features)
corrections/              community correction files (+ schema.json, README)
evidence/                 dated evidence records that corrections cite
scripts/fetch_all.mjs     repeatable, cached downloads from public endpoints
scripts/bake_ortho.mjs    aerial imagery → ground texture + roof colour samples (npm run ortho)
scripts/build_layers.mjs  joins, height provenance, terrain, facades, traffic, corrections → public/data
scripts/lib/facades.mjs   facade and roof rules (all estimated, each with its basis)
scripts/lib/traffic.mjs   MassDOT AADT → OSM matching and the estimated hour/day/month profiles
scripts/check_project.mjs data integrity verification (npm run verify)
scripts/screenshots.mjs   headless browser verification + screenshots
```

## Licence & attribution

Code is MIT (see [`LICENSE`](LICENSE)). Data keeps its own licences:

- **OpenStreetMap:** © OpenStreetMap contributors, [ODbL 1.0](https://opendatacommons.org/licenses/odbl/).
- **Town of Brookline GIS:** public records of the Town of Brookline.
- **MassGIS:** Commonwealth of Massachusetts, Executive Office of Technology Services and Security.
- **MBTA:** data used under the MassDOT Developers License Agreement.
- **Terrain:** USGS 3DEP (public domain), via AWS Open Data Terrain Tiles.
- **Aerial imagery:** MassGIS Massachusetts Aerial Imagery 2025 (public domain).
- **Traffic volumes:** MassDOT Road Inventory, Traffic Inventory 2024.

Parcel **owner names and mailing addresses are deliberately not downloaded or republished.**

Projects and posts that inspired Open Brookline are listed in [SOURCES.md](SOURCES.md).
