# Progress

## 2026-12-26: v0.1 baseline (complete)

- [x] **Source discovery.** Probed endpoints and validated record counts against each server's own count:
  - Town of Brookline ArcGIS Online org: buildings 13,708, parcels 8,510, address points 32,424, trees 16,348, storefronts 695.
  - MassGIS: L3 parcels for TOWN_ID 46, 18,124 rows; MHC inventory 3,699.
  - OSM via Overpass: relation 2306361.
  - MBTA V3 API.
  - AWS Terrain Tiles: 25 at z14.
  - `gisweb.brooklinema.gov` timed out and is noted for a later release.
- [x] **Repeatable fetch** (`scripts/fetch_all.mjs`): cache-first, paged, count-validated, and polite to Overpass and MBTA. Owner and realtor fields are never requested.
- [x] **Bake** (`scripts/build_layers.mjs`):
  - joins: parcel → MassGIS L3; MACRIS by location, then address; OSM tags; storefronts;
  - explicit height provenance: 10,389 measured / 3,314 estimated, with a 3.96 m/storey factor derived from the data;
  - 10 m terrain grid; search index; tour anchors;
  - `layers/catalog.json`.
- [x] **Corrections pipeline:**
  - `corrections/` with schema and README, `evidence/` with README and an example record;
  - merge step with baseline preservation and `verified` flags;
  - two documentary worked examples.
- [x] **Data-quality flags:** 11 trees with DBH > 80 in; 172 OSM right-of-way `width` tags rejected. Both kept visible, not hidden.
- [x] **Verification** (`npm run verify`): 121 checks, 0 failures. Covers schema, minimum counts, inside-Brookline share, id uniqueness, catalog consistency, privacy, and correction merges.
- [x] **Viewer** (Vite + TypeScript + three.js):
  - atlas / walk / X-ray modes;
  - chunked merged buildings (~60 fps, 30–230 draw calls);
  - terrain with painted land cover and hillshade; draped streets, sidewalks, crosswalks and bike lanes;
  - Green Line C/D tracks, shapes and stops; bus routes and stops; 16.5k instanced trees; labels;
  - search across 26,762 entries; inspector with provenance badges; Suggest-a-correction (JSON and issue text);
  - colour by use, source, age or height; NOAA sun and shadow study; 9-stop tour; deep links.
- [x] **Production build:** `npm run build` passes with zero TypeScript or bundler errors.
- [x] **Headless verification** (`npm run screenshots`): Playwright Chromium, real WebGL2 (ANGLE Metal), zero console, page or WebGL errors. Six non-blank screenshots; search and click-to-inspect smoke tests pass.
- [x] **Docs:** README, LICENSE (MIT + data attribution), CONTRIBUTING, BASELINE, DATA_SOURCES, ROADMAP, AGENTS, issue template.

## 2026-12-26: v0.2 realism, modes, weather and traffic (complete)

- [x] **New public data:**
  - MassDOT Traffic Inventory 2024 for Brookline (1,988 segments), matched to 1,102 OSM streets;
  - MassGIS 2025 aerial imagery (1,085 z17 tiles) → ground texture and 12,616 roof colours (`npm run ortho`).
- [x] **Facades and roofs** (`scripts/lib/facades.mjs`, `src/buildings.ts`):
  - every building gets a family, material, colour and roof form, each with its basis and an *estimated / OSM / verified* label;
  - one facade shader draws clapboard, shingle, brick, stone, stucco, half-timber, concrete and glass, with windows by storey, doors, shopfronts with sign bands, cornices, interior-mapped rooms and lit windows at night;
  - gabled and hipped roofs fitted to each footprint, flat roofs with parapets, stacked porches on triple-deckers, chimneys and rooftop units (illustrative);
  - chunked geometry and picking kept; porches and clutter shown only near the camera;
  - inspector section with badges; corrections for facade colour and roof colour added to the existing material and shape fields.
- [x] **Realistic look and thematic toggle:** ACES tone mapping, sky dome and image-based light, soft shadows, fog, PBR materials, painted road markings, wet roads with puddles, snow cover, optional bloom. Thematic views and x-ray keep the v0.1 look.
- [x] **Bike, drive and jet pack modes** (`src/ride.ts`, `src/roadnet.ts`): street network from OSM with one-way and contraflow rules, grip-limited braking, capped slip, curb and building collision, chase and first-person cameras, HUD. Jet pack with hover assist, wall sliding and landing on streets, ground or flat roofs.
- [x] **Weather** (`src/atmosphere.ts`): clear, cloudy, fog, rain and snow with matching sky, light, fog, surfaces and particles in every mode. Grip 1.0 / 0.9 / 0.68 / 0.45. Braking from 30 mph: 11.5 m dry, 16.9 m rain, 25.5 m snow.
- [x] **Traffic** (`src/traffic.ts`): instanced cars, capped by quality, scaled by AADT and estimated hour, weekday and month profiles. Cars follow each other, yield to the player and use lights at night and in bad weather. Controls for month, weekday, time and on/off, with a readout of the basis.
- [x] **UI:** six mode buttons, weather and quality selectors, per-mode help, ride HUD, deep links for mode, weather, time, month, weekday, look and quality. Fixed: search results no longer stay open over the view after a mode change.
- [x] **Verification:**
  - `npm run verify`: 154 checks, 0 failures (new checks for facades, roofs, imagery, traffic and catalog entries);
  - `npm run build` clean;
  - `npm run screenshots`: 19 screenshots, zero console, page or WebGL errors, plus smoke tests for mode switching, weather switching, picking in the realistic look, search, deep links and braking (`screenshots/v2-verification.json`).
- [x] **Docs:** README, DATA_SOURCES, ROADMAP, BASELINE, REALISM (new), corrections README.

## 2026-12-26: v0.3 review fixes and construction signs (complete)
- [x] **Construction signs (OB-V2-10)** (`src/construction.ts`, `data/construction/`, `public/data/construction.json`): 13 default signs: Pierce School and The Bartlett *Under construction*, 10 *Building permit issued*, and a planning sign for the cleared Waldo–Durgin / The Coolidge site behind Los Amigos (1294 Beacon), clearly not under construction. Optional layers: 2 proposals (26 Pleasant, 1299 Beacon) and 117 small routine-permit markers. Cards with plain-English text, status, caveat, checked date, sources and record numbers. Signs work by click or keyboard and are readable in every mode. Deep link `#sign=`.
- [x] **Bike lanes:** per-side OSM cycleway tags kept in the bake (`bikeL/bikeR` with direction). Drawn lane, rider lane assist and HUD share `src/bikelane.ts`. Beacon Street's buffered lane is now on the right.
- [x] **Jet pack:** walking off a roof edge starts a fall (no standing on air). Q touch-down keeps the jet pack on; only a J drop onto a street resumes the bike or car. README matches.
- [x] **Driving:** no start without a drivable road nearby; losing the road restores the last legal pose; wrong-way travel on one-ways capped at about 12 m (reversing and K-turns still work).
- [x] **Traffic:** the count follows hour, weekday and month in place, up and down. MassDOT matching searches neighbouring cells, checks distance before the name bonus, and handles divided boulevards: 1,151 ways matched (was 1,102), 60 of 66 Beacon Street ways. Label separates 5 actual-count source segments from the 5 OSM ways that use them.
- [x] **Facades and realism:** per-axis pattern fades and antialiased mortar (brick and clapboard visible at 10–20 m), Fresnel window glass, porch undersides, railings and steps, chimneys kept inside footprints, roof clutter culled by chunk. Cars with body silhouette, glass and wheels; IK cyclist; tree crowns fade out of the camera's view line; bloom threshold 1.2.
- [x] **Regressions:** `ob.setSun` updates month and day (winter study shows 21 December); Parks & water toggle works in the realistic look; deep links keep view, time, season or month/day, weekday, look, quality and optional layers; README weekday numbering (0 = Monday); stale "Roofs rendered flat" gap removed; sidebar panels collapsible, Weather and Traffic merged into Conditions, so Date/time and Tour fit at 1600×1000.
- [x] **Verification:** `npm run build` clean; `npm run verify` passes with new checks for every fixed defect and the construction layer; `npm run screenshots`: 24 screenshots, zero console, page or WebGL errors, plus v0.3 smoke tests (`screenshots/v3-verification.json`). New shots: 20 rush-hour drive, 21 same drive at night, 22 Los Amigos sign, 23 construction overview, 24 sign card; 07 and 08 re-shot as close street-level facades.
- [x] **Docs:** README, DATA_SOURCES (§7 matching, §9 construction), BASELINE, REALISM, PROGRESS.

## Next up
See `ROADMAP.md`. Highest value:
1. A community push on the 3,314 estimated heights, and on facade materials and colours (all 13,703 are estimated).
2. Street-tree verification walks.
3. Integrating the Town's `gisweb` open-data server.
4. LiDAR roof detail.

### 2026-12-26 · Street objects

Added the offline objects bake, catalog and integrity checks, a default-on nearby layer, 812 mapped features and 3,363 illustrative placements. Upgraded 105 MBTA stop markers in place. Checked the street views in Chromium and recorded the benchmark and limitations in [OBJECTS-SUMMARY.md](OBJECTS-SUMMARY.md).

## Street-level rendering pass, 2026-12-26

- Replaced dithered tree crowns, added nearby branches and dimensional shop trim, and revised glass, pavement, lighting and vehicle geometry. Kept street-object placement and source layers intact.
- Production build passed. All 198 project checks passed. Inspected the four 1440 × 900 Playwright canvas captures in `screenshots/look-*.png` at medium quality, 15:35. The corner, mailbox and village use the requested viewpoints. The street view uses Beacon Street (1452, 1934, heading 74°) for visible moving traffic.
- The sandbox denied the Vite listener on 127.0.0.1 port 4191. Playwright fulfilled requests directly from dist. Chromium SwiftShader reported no console or page errors and issued ReadPixels performance warnings. FPS samples were 0.82, 0.71, 0.92 and 0.74 respectively. Hardware performance remains unverified.

## Street-level rendering, Pass 2 · 2026-12-26

- Restored exposed facade bays, added six illustrative shop displays, revised glazing, and rebuilt the shared vehicle model with curved geometry and instanced traffic shadows.
- Added shoulder infill, gutter wear, lane sheen, tree clearance checks and framed mulch patches. Revised the foliage masks, sky and haze.
- Production build and all 198 checks passed. Inspected four Playwright captures at medium quality with zero console or page errors. The Pass 2 review captures are `screenshots/look-*.png`.

## Blender street preview · 2026-12-26

The local scene copy loads six illustrative Rocketbox poses and four street props near the camera. It retains procedural distance fallbacks and the original object coordinates. See the sibling Blender project's BUILD-2.md for provenance and limitations. Run scripts/blender-view.mjs against the local preview on port 43971 to reproduce the seven street captures.

## Progressive loading · 2026-12-26

- The first frame uses six files, including 13,703 oriented blocks and simplified roads. Full terrain, streets, transit, search and signs arrive next. Facades and roofs build in batches, followed by trees and street objects. Parcels load on demand.
- Mobile starts at low quality with a 1024-pixel shadow map. Narrow screens have a collapsible sidebar. The viewer marks itself ready once street objects are in place. Two workers continue replacing procedural models as GLBs arrive.
- Production build and 202 integrity checks passed. A Node smoke test with real layers and mocked browser, renderer and model loading exercised the five stages, early layer changes, deep links, parcel deduplication and failure fallbacks. Browser verification is pending. The sandbox denied Chromium's Mach service registration and local HTTP binding. After building, run `node scripts/test_progressive.mjs` for the 390 × 844 Chromium check with 4× CPU slowdown, 100 ms latency and 10 Mbps download. Captures go in `test-results/progressive/`.

## Resumable refinement and Atlas rendering · 2026-12-26

- Added direct Vite preview host support, transient download retries, byte progress with file-completion fallback, and four resumable stages. The HUD keeps its high-water mark on failure and hides before the full readiness flags are set.
- Atlas foliage keeps 21 sprays with 84 triangles per crown. Street views retain 504 triangles per crown and query nearby 200 m cells. Daylight bypasses bloom. High quality caps pixel ratio at 1.5 and uses a 2048² shadow map.
- Production build and all 202 integrity checks passed. The throttled Chromium progressive test reached coarse at 2.51 s and full at 111.43 s with no errors and two concurrent model downloads at peak. The concurrent recovery test (node scripts/test_refinement.mjs) exhausted four 502 attempts, resumed at 17%, paused on a 404 at 65%, and reused the same buildings through completion. Headless daytime Atlas reported 7,648,702 triangles and 243 calls at 1280 × 800 CSS pixels. These runs do not measure MacBook Air frame rate.
- A temporary loopback preview returned 200 for all eight parallel street requests.

## Phone controls, street traffic and business signs · 2026-12-26

- Ported the touch controls and local minimap. All six modes remain available, with Hop and Sprint on Bike, Brake / Reverse on Drive, and Up and Down on Jet pack.
- Traffic uses curb margins, centres single-lane one-way cars and clamps lane indices on turns. Drive prefers named public streets within 140 m. The Coolidge Corner start landed on Harvard Street.
- Removed generic shop lettering. Mounted 231 illustrative fascia signs from 262 OSM business points. Points without a suitable wall were skipped. Both Buildings and Landmarks control visibility. Business pills appear only beyond 55 m and within 250 m in Atlas.
- TypeScript and Vite passed, along with 202 integrity checks. Chromium touch emulation confirmed mode access at 320×640, 390×844 and 844×390, simultaneous stick and action input, bike hop, walk camera drag, sign names and layer visibility. A simulated lane transition and single-lane one-way placement passed.

## Blender bicycle, animated pedestrians and photorealism pass · 2026-12-26

- Bike mode swaps its procedural fallback for `models/blender/bicycle_rider.glb` once loaded. The model faces +z with the tyres resting at y = 0. `WheelFront`, `WheelRear` and `Crank` rotate about local X with distance travelled. The pedals stay level, and a two-bone IK keeps the rider's thighs, shins and shoes on the pedals. The bike leans into turns and every mesh casts and receives shadows.
- Up to 18 of the nearest people within 75 m are rigged Rocketbox characters (16 on medium, 10 on low quality). Everyone else stays a static instance. Walkers pace 10–18 m back and forth along the OSM sidewalk way their anchor was sampled from, turning at each end. Height is `ground(x, y)` plus the anchor's measured sidewalk lift. Speeds are about 1.2–1.4 m/s (0.85 m/s for the older walker), and the clip `timeScale` comes from foot travel measured in each in-place clip. The resident and parent play idle loops; the parent keeps `stroller.glb` 0.895 m ahead (the Blender composition offset). Hair uses alphaTest 0.36, DoubleSide and depthWrite; skinned meshes are never frustum-culled.
- The four exported walk loops contain isolated keys where a bone flips about 180° for one frame. `repairClip` re-slerps them (160 keys) at load. Placement and walking stay illustrative.
- Lighting: ACES exposure 1.1, with sun intensity reduced to keep sunlit brick off the shoulder. Clear-day `scene.environmentIntensity` is 0.65. The PMREM probe adds an illustrative band of brick rooflines and tree crowns on the horizon, so glass, clearcoats and rims reflect a street. Street-level shadows use a tighter frustum (52 m walk, 60 m bike, 85 m drive half-width) placed ahead of the eye and snapped to texels. PCF radius is 2.6 on high, 2.2 on medium and 1 on low (three r188 removed PCFSoftShadowMap).
- Surfaces: the facade shader writes a relief height for recessed mortar, brick-to-brick variation, ashlar joints and clapboard laps, driving the normal and roughness. Sidewalks gain exposed aggregate and speckled granite curbs with gutter grime. Upper-storey glass has a warmer interior. Sidewalk albedo is slightly lower.
- Build and 202 integrity checks passed. `node scripts/verify_shots.mjs` (against `vite preview --port 43971`) wrote 9 captures to `verify-shots/` with no console or WebGL errors. Headless Chromium on Apple Silicon held 60 fps in every view. Walkers moved 1.2–2.3 m between frames 1.5 s apart. Simulated cars near Coolidge Corner (13) and Brookline Village (12) were all inside their road, with a worst excess of 0 m. Phone emulation at 390 × 844 showed touch controls, no visible keyboard prompts and 10 animated people. MacBook Air and real-phone frame rates were not measured.

## 2026-12-27 — Experimental Bike and Jet pack riders

- Ported the illustrative bicycle, jetpack, rig, cloth and materials from Jetpack City (39b530f). Vite bundles the Rocketbox scan and texture locally. The two figures share the texture and have independent skeletons. Both MIT notices are in public/THIRD-PARTY-LICENSES.txt and linked from About & sources.
- The bicycle follows the visible street and bike-layer triangles at both tire contacts. The pilot pose, rotor motion, thrust plumes and nozzle angles follow the flight state. The chase camera has extra clearance in portrait mode.
- Production build and all 202 integrity checks passed. Run `RIDER_SHOTS=verify-shots/riders node scripts/check_riders.mjs` after building to repeat the desktop rig checks and Chromium touch tests at 390 × 844. Walk, Bike, Drive and Jet pack passed with no browser or WebGL errors. Physical phones were not tested.

## 2026-12-27 — Harvard Street frontage pilot in the riders copy

- The schedule covers 69 wall faces with 25 OSM places. Town ring indices identify the facade, including the split S.S. Pierce corner and 290 Harvard theatre entrance. The four locally stored Commons crops are credited in About and the third-party notices. See BASELINE.md for illustrative placement and reuse.
- The production build, 202 project checks, and the four-mode touch and rig tests in `scripts/check_riders.mjs` passed. After building, run `PLAYWRIGHT_BROWSERS_PATH=0 node scripts/verify_riders_and_fronts.mjs` to start Vite preview and capture the five requested PNGs and five detail views in `verify-shots/`. The browser run checked scheduled signs and textures, About credits, moving riders, a simulated vehicle inside the Harvard Street road width and two-finger bike input. No browser or WebGL errors were reported.
- The three Village signs are spread along the street. Separate Warhammer and Starbucks views show lettering that is distant or obscured by trees from Martin's. Touch testing used Chromium emulation at 390 × 844. No physical device test was performed.

### Coolidge Corner travel and parking · 2026-12-27

- Street activities start at Harvard and Beacon. Mapped sidewalks, lower rails, inferred curb geometry and low-speed steering support travel across the intersection.
- Added double-tap protection, Atlas reset and a default-on parking layer with search, source records, meter posts and illustrative occupancy.
- The parking bake uses the four local Town extracts and cached OSM highway tags. It produced 2,309 records. Geometry checks found 976 illustrative cars, including 46 within 150 m of the intersection.
- Tested simulated curb impact, stationary steering, median traversal, rail contact, parking clearance and touch events. The sandbox prevented a Chromium launch, so browser rendering and device gestures still need visual verification.

### Harvard Street storefronts and Pierce turret

- Added six illustrative glass displays, striped canopies and valances, varied Village upper-wall crops and townwide return-wall awning rules.
- Added the timbered Pierce clock turret, inset the Upper Crust Pizza board and trimmed the two illustrative crowns near the theatre. Inventory and building records are unchanged.
- Verified 69 scheduled walls and 75 display bays with a local geometry check using a mock canvas. All six tiles appeared, the turret cleared the roof and the pizza board left 0.71 m at the shared edge. Street-level appearance still needs visual inspection.

### Harvard and Beacon street-level comparison · 2026-12-27

- Replaced the Pierce upper-wall photo repeats, including a duplicated signal and glare, with modeled timber bays, multiple gables, reflective glazing, and trim that casts shadows. Extended the treatment around the recessed corner and added a dial facing Beacon.
- Production build and 212 integrity checks passed. Compared Chromium walk views at 1360 × 860, equinox 10:15, traffic and construction overlays off. Local x, y, heading and upward drag in pixels were (1574,1947,323,38), (1570,1966,311,59) and (1579,1981,278,50). The capture harness rendered individual frames after loading. Continuous frame rate and physical phones remain untested.

### Street materials, lighting and wet reflections · 2026-12-27

- Added high-quality street-level contact shading and rain reflections, a warm shopfront lighting pass, revised sky and pavement materials, sculpted parked cars and more detailed traffic furniture.
- Built with TypeScript and Vite. All 212 project checks passed. Captured Chromium walk views at Harvard and Beacon in clear weather, overcast and rain using a single-frame harness for software WebGL. Checked a viewport resize and a low-to-high quality switch. No continuous frame-rate or physical device measurements.
- For a continuous-render comparison run `node scripts/check_coolidge.mjs` after building. Optional `CHROMIUM_PATH` selects a system browser. The script checks six views for errors and blank frames. Weather particles and pedestrians vary.

## 2026-12-27 · Harvard and Beacon street level

- Replaced repeated ground-floor bays at the Pierce corner with per-wall treatments. Added blue bank canopies and a glazed entrance, brick arches, named shop signs and neighboring storefronts. Preserved the upper half-timbering and clock detailing.
- Extracted roof estimates from 6,754 classified building returns across six footprints. Added the roof source to the inspector and checked regeneration against the saved JSON.
- Added local asphalt detail, vehicle fittings and variation, tree shading, track hardware, overhead wires, platform edges and two station canopies.
- TypeScript and Vite build passed, 212 project checks passed and node scripts/check_pierce.mjs passed. Inspected pedestrian views in Chromium with software WebGL. Continuous performance and phone rendering remain untested.
- [Sources and limits](COOLIDGE.md). Accurate street photogrammetry still needs a coherent overlapping photo set with permission for reuse. No measured storefront widths or current field survey.

## 2026-12-27 · First-person contributions

- Walk, bike, drive and jet have Inspect (I) and Leave a note (N). A focused editor suspends movement. Notes support local drafts, export, reviewed JPEG copies and an explicit submission to the trusted preview's private inbox.
- Replaced host-specific viewer links in correction exports with feature fragments. Added a local GeoJSON survey queue and field photography guidance.
- Verified build, 212 data checks and Pierce schedule. Exercised four travel modes in Chromium, saved a photo note to a temporary test inbox and checked its map pin. No physical device test.

## 2026-12-27 · Coolidge street pass

- Compared five fixed sidewalk cameras. Updated depth layers, local reflections, trim, active survey names and duplicate suppression. Flagged neighboring assignments for local review.
- Added isolated building comparison to field notes, street-object streaming, a walking passport, optional ambience and locally scheduled C, D and 66 rides. Aligned light rail paths to the visible track after a cockpit test.
- Build and run `npm run verify`, `node scripts/check_pierce.mjs` and `node scripts/check_street.mjs`. Chromium exercised the model preview, saving edits, tile changes, ride controls, exits and walking guidance. No physical mobile test or street survey.

## 2026-12-27 · Interface and Coolidge Corner audit pass

- Interface: compact Atlas tool rail with one drawer, hidden in street modes. One dark HUD palette, short key hints with a "?" legend, fewer place chips kept 16 px inside the screen, and a single-row phone bar. A phone double-tap no longer opens the inspector over the controls.
- Ground: fitted street widths to mapped sidewalks, flush crossings and lane paint, curbside bus posts, tactile pads. Bike and Drive start in the lane on Harvard Street. Placing the bike no longer puts it inside a building, and it can ride out if it is.
- Scene: warmer sun and sky fill, contact shadows, clearcoat cars with recessed lamps, varied clothing and student backpacks. Warm shop interiors, raised signs, woven awnings, Pierce dials with numerals and hands, and a lit theatre marquee.
- Build passed, as did 212 project checks, `verify_coolidge`, `check_pierce`, `check_riders`, `check_street` and `verify_shots`. `check_coolidge` and `test_refinement` passed with hardware WebGL; they time out here with software WebGL.
- Already failing before this pass: `verify_riders_and_fronts` expects 69 walls and 25 names, but the schedule now has 75 and 26. `screenshots` has one pick test whose fixed point lands on a sidewalk.
- No physical phone test.

### Coolidge Corner street review following an earlier review pass

- Reworked window depth, displays, glass, awnings and theatre trim. Extended near-view shading and balanced warm afternoon sun with cooler shade. Varied tree silhouettes, road repairs and parked vehicles, and fitted rails to pavement.
- Grounded pedestrians, stroller, bicycles and cars. Framed the Pierce tower from the crossing and the Harvard approach from Bike and Drive. Drive opens at driver eye height. V toggles the chase view.
- Reviewed ten paired Chromium frames and two additional afternoon views at full resolution. The fixed theatre view is partly obscured, so the extra view faces the marquee. Software WebGL used stepped animation for capture. The FPS overlay is not a playback benchmark. Phone emulation covered pinch and double-tap. No physical device test or new external rating.

### Coolidge Corner facade, street and phone refinement

- Added deeper timber and stone window surrounds, transoms, shop entrances and reflected street light. The close Atlas view now shows the full Pierce clock and the previously obscured theatre marquee and vertical sign.
- Framed Walk along the Beacon sidewalk and Bike and Drive toward the crossing. Reworked the junction surface, curb parking, vehicle contact shadows, tree profiles, pedestrian spacing, bench and mailbox. Consolidated desktop inspection actions and enlarged phone controls.
- Reviewed all ten audit views at full resolution in Chromium, plus the default afternoon walk. Used a separate stepped software WebGL harness because the sandbox denied the normal Chromium launch. Checked pinch and double-tap in 390 × 844 emulation. Live GPU performance and physical phone behavior remain untested. No new external rating.

## 2026-12-28 · C Branch trolleys

- Replaced the stopped Green Line scenery with animated MBTA Green Line C and D trolleys driven by the baked timetable: one articulated two-section car per train, silver/gray body with the MBTA green stripe, bellows joint, pantograph, amber destination signs, headlights and taillights that glow at dusk/night/rain/snow, lit cabin windows at night, and contact shadows. Sections follow the track tangent and grade; trains dwell 12 s at stops and stop 1.5 m short of the stop point.
- Cars yield to crossing trains and drop any car that still overlaps a train; the rider is blocked by train boxes; opposing trains that would clip at a terminal are suppressed. Trimmed the track side of the Coolidge inbound canopy and hid street-mode trees within 1.7 m of a surface track.
- Added articulated two-section trolleys with bellows joints, pantographs, destination signs and night lighting, plus an illustrative Route 66 bus model with the MBTA yellow stripe and amber signs.
- Added live MBTA V3 vehicle positions for Green Line C and Route 66 when the viewer shows the current Eastern date and time, with a Now button that follows Eastern time; the baked schedule is the fallback when the feed is stale or the viewer is set to another date or time.
- Added `scripts/check_trolleys.mjs` (track adherence, no overlaps, 12 s dwell, peak speed). Build, `npm run verify`, `check_street` and `check_trolleys` passed. `screenshots` could not run here because the Playwright Chromium binary is not installed; no browser check or physical phone test.

## 2026-12-29 · Blender trolley asset

- Added `scripts/build_trolley_glb.py` and the lean `public/models/blender/trolley.glb` asset: one articulated half-car `Section` and a `Joint` with ribbed bellows, centre bogie and diamond pantograph. The runtime keeps the procedural geometry as the immediate fallback, then atomically swaps in the GLB geometries and maps `_GLOW` to `aGlow`.
- Added `scripts/check_trolley_glb.mjs` for GLB structure, triangle budgets, bounds, attributes, external-URI checks and forbidden-string checks. The asset stays within the lean size and triangle budgets; build, `npm run verify`, `check_trolleys`, `check_street` and `check_trolley_glb` pass.
- Refined the trolley asset and validation: front glazing, destination sign and lamps sit clear of the nose; upper lamps are raised 20 mm clear of the destination sign; the bellows has a continuous recessed core spanning ±0.86 m for sharp Green-D bends; roof end-cap winding and smooth normals are corrected; Blender 5.2.6 uses selective smooth shading and weighted normals without bevel inflation; and `_GLOW` is exported as float32 scalar for 4-byte alignment. Validation checks attribute counts and alignment, primitive modes, roof normals, front visibility and bellows coverage, while the runtime loader rejects out-of-range vertex indices.

## 2026-12-29 · Route 66 and street lanes

- Unified fitted lane widths, per-side parking, dedicated bike space, road markings and driving assistance. Scheduled and live buses, their onboard view and through traffic use the same directed curves.
- Added `scripts/check_bus_lanes.mjs` to `npm run verify`. It samples both Route 66 directions every 0.25 m, plus vertices, stops, edge transitions and regression points. It checks the full bus footprint, street mesh attributes, synthetic live reports, scheduled dwell and a deterministic traffic replay.
- Both directions passed 19,101 samples with no lane violations, jumps, wrong-way matches or bus–car overlaps. The smallest sampled separations from double-yellow paint or reserved space were 0.0497 m northbound and 0.0177 m southbound. These are illustrative geometry checks, not surveyed clearances.

## 2026-12-29 · Transit doors and boarding

- Extracted shared GLB normalization into `src/vehicleModel.ts`; trolley loading now swaps `Section`, `Joint` and child `DoorLeaf`, and Route 66 loads `BusBody`, `FrontDoorLeaf` and `RearDoorLeaf`, keeping procedural fallbacks until validation succeeds.
- Added deterministic timetable-driven door timing, curbside trolley leaf instancing and front/rear bus leaf instancing. Trolley sections emit both doorways with the platform side selected per leading/trailing section; buses always open on curbside `-X`.
- Added one merged instanced articulated passenger mesh with vertex-coloured body parts, shader-driven hip and shoulder gait and one shared contact-shadow batch. Boarding approaches the front door and alighting leaves the rear door; scheduled state is derived from absolute simulation time.
- Riders now walk at 1.1 m/s, and bus queues set off as the bus pulls in.
- Added `scripts/check_transit_boarding.mjs` and included it with both GLB checks in `npm run verify`.
- Fixed normal camera visibility, travel-right platform selection, independent section transforms, graded sill heights, rider transitions and GLB material cleanup. Live C and 66 exchanges follow each vehicle’s reported stop state.
- Expanded boarding checks to cover both Coolidge directions, elevated slopes, distinct section poses, gait attributes and simulated live reports without scheduled runs.
- Set the northbound Route 66 berth at Harvard and Beacon back 8.5 m so both doors face the sidewalk. The boarding check now tests the drawn sidewalk and crosswalk and checks that riders clear nearby trees.

## 2026-12-30 · Shopfront evidence and houses of worship

- Shopfront buildings fell from 1,157 to 986. The bake removed 178 unsupported classifications and added seven mapped businesses. The remaining sources are 595 survey, 67 OpenStreetMap, 89 same-parcel row estimates and 235 commercial-code estimates. Scheduled frontages remain independent.
- Added worship evidence for 23 buildings, including eight estimated gables and one dome located from 2025 aerial imagery. Inspector notes distinguish observed evidence from illustrative heights and finishes.
- Fitted all 22 worship entrances below their eaves and moved the doors and transoms clear of projecting sills. The shortest door leaf measures 2.30 m. The drum windows now glow faintly at night.

## 2026-12-30 · News Owl

Added the feed refresh, catalog integration, offline matching and flight tests, a procedural barred owl, roof and snag perches, the headline card and optional follow camera. The first snapshot contains eight stories. The published snapshot still needs a post-merge check.

The first visual review led to offset roof perches, sign and crown clearance checks, articulated ridge toes, forward climb-outs, tangent approaches, and revised phone and aerial overlays. The browser checks now compare rendered frames with and without the owl and check minimap spacing.

The second review led to projected owl bounds for HTML label placement, tangent circle entries in both directions, longer short-leg climbs and speed matching across all four flight transitions. Browser checks cover label overlap in the local captures, including the jet view.
