# Baseline: what is measured, what is estimated, what is illustrative

Open Brookline separates three kinds of information. The inspector badges, the **Source** building colour mode and `layers/catalog.json` all use these terms:

| Term | Meaning | Badge |
|---|---|---|
| **Measured** | A value read directly from a public dataset: Town of Brookline GIS, MassGIS, MBTA, OpenStreetMap or USGS. "Measured" means *recorded in a public record*. It does not mean Open Brookline surveyed it. We did not fly LiDAR or visit sites. | blue |
| **Estimated** | A value derived by rule from other public data. The rule is stated on every feature. | amber |
| **Community-verified** | A value set by a dated correction in `corrections/`, with a cited source. | green |
| **Illustrative** | Drawn only so the scene reads well, with no claim of accuracy. | grey |

## Baseline snapshot: 2026-12-26

### Buildings: 13,703 footprints (Town of Brookline GIS)

- **Footprint polygon: measured** (Town GIS `BuildingFootprint`). 5 slivers smaller than 4 m² were dropped. For multipart footprints, the largest part is kept.
- **Height** has a provenance and a source sentence on every building (`hProv`, `hSource`):

  | Rule (first that applies) | Buildings | Provenance |
  |---|---:|---|
  | Town `BLDGHEIGHT` > 0 (feet → metres) | 10,389 | measured |
  | OSM `height=*` | 0 | measured |
  | Town `NUMSTORIES` × 3.96 m | 1,512 | estimated |
  | OSM `building:levels` × 3.96 m | 4 | estimated |
  | MassGIS assessor `STORIES` × 3.96 m (via parcel) | 682 | estimated |
  | Type default: 7.9 m main building, 3.5 m outbuilding, 4 m walkway | 1,116 | estimated |

  The factor **3.96 m per storey** is not an assumption. It is the median of `BLDGHEIGHT ÷ NUMSTORIES` across the 10,389 Town footprints that have both. By storey count the medians are 1 → 4.0 m, 2 → 7.9 m, 3 → 10.9 m and 4 → 15.8 m.
- The Town layer also has elevation fields (`BASE_ELEV`, `ELEV_SL`, `TOP_SL`, `ELEV_GL`, `TOP_GL`). Their differences disagree with `BLDGHEIGHT` for many records (e.g. `BLDGHEIGHT` 39 ft but `TOP_SL − ELEV_SL` 0.78). **We do not use them.**
- **Base elevation: estimated.** Sampled from the 10 m terrain grid at the footprint vertices; walls start just below the lowest sample.
- **Roof form: estimated (v0.2).** In the realistic look, roofs are gabled, hipped or flat. 129 roof shapes come from OSM `roof:shape`. Except for the worship forms below, estimates use the building family, year built, storeys and footprint. Ordinary estimated pitched roofs require one ring, at most 420 m² and fewer than four storeys. Their ridge stays at the recorded height and the eaves sit lower. Flat roofs get a parapet. Thematic views use the same roof forms but hide porches, chimneys and rooftop units.
- **Roof colour: derived from imagery (v0.2).** 12,616 buildings use the median colour of the 2025 MassGIS aerial imagery inside the footprint (at least 12 samples, at least 40% close to the median). The other 1,087 use an estimated colour.
- **Facades: estimated illustration (v0.2).** Wall material, wall colour, windows, doors, trim, cornices, shopfronts and porches are drawn by the rules in `scripts/lib/facades.mjs` from the assessor style, year built, storeys, use, MHC style, OSM building tags and the Storefront Survey. No open dataset records what the walls look like. Porch levels follow the recorded storey count, with one estimated rule (v0.3): a triple-decker recorded with fewer than 3 storeys but with an eave at least 8.4 m above its base gets 3 porch levels, because 8.4 m fits three ~2.8 m floors. Porch floor height is the eave height divided by the number of levels. Porch slabs and roofs have closed undersides. Chimneys are placed only where the chimney position lies inside the building's own footprint; if no such spot exists, the chimney is skipped. Chimneys, rooftop units, interior rooms seen through windows and which windows are lit at night are illustrative. Each building stores the basis of its family, material and roof shape, and the inspector shows it.
- **Joined attributes: measured**, with the join method noted:
  - Parcel by centroid-in-polygon → Town parcel class and value → MassGIS L3 by `LOC_ID`: year built, style, units, zoning.
  - MACRIS historic inventory by point-in-footprint, falling back to street-address match within 120 m.
  - OSM building tags by centre-in-footprint.
  - Storefront survey points inside the footprint.

### Ground-floor shops

The bake assigns one source to each shopfront building in priority order (`scripts/lib/shopfronts.mjs`). The source describes the evidence for a shop. The wall layout, glazing, signs and awnings are illustrative.

1. A community `storefront_name` correction wins (`verified`). Next come the Town Storefront Survey (`survey`), including vacant units and all other statuses with geometry except a trimmed, case-insensitive `OMIT`, then corrected OpenStreetMap business points (`osm`). These sources qualify at any use code, size or building type.
2. A point belongs to the footprint containing it in its outer ring. An outside point goes only to the nearest footprint by edge distance, only within 6 m, only for type `BLDG` and only when the code does not start with 1. There is no second choice. The inspector still lists only the original inside survey records.
3. On codes 013, 031 and 039, an additional `BLDG` can qualify as an estimated continuation of a row (`row`). A survey or business point already assigned on the same parcel must be within 25 m of its edge for buildings up to 8.5 m high, or 12 m for taller ones. Inferred shops cannot extend the row again.
4. The codes that qualify on their own (`code`) are 316, 324, 325, 326, 329, 330, 332, 334, 335, 338, 340, 341, 342, 345, 355 and 374. Both estimates exclude outbuildings and require at most three storeys or a non-modern family with more than 60 m² of footprint. This uses the original family and the recorded storeys or the usual height-based estimate. All comparisons use exact three-character codes. Missing codes, lodging, hotels, utilities, vacant commercial land and exempt property require direct evidence.

Only non-party exterior walls facing a street (alignment over 0.55) or the selected front receive ground-floor glazing. An inferred row's selected front needs alignment over 0.3. Scheduled walls retain their own treatments. Other signs require a qualifying shop. The data can miss a mixed-use shop absent from both sources. The 235 buildings qualifying by code alone can include offices and warehouses.

A previously commercial building without a shop is reclassified as multifamily for codes starting with 1 and for 013, 017 and 019. Styles starting with APT become apartments, or modern buildings from 1960 onward. Older garden apartments use estimated brick in their existing colours. The original roof shape, pitch and source stay in place. Other classes retain their original architectural family.

### Houses of worship

Only main buildings (`BLDG`) qualify. The first match in `scripts/lib/worship.mjs` supplies the inspector source.

- An OpenStreetMap worship point inside a footprint on code 960, 091 or 093.
- Code 960 and assessor style REL-CHURCH with an MHC inventory use of church (excluding church hall), synagogue or chapel.
- On a parcel without either match, the largest code 960 REL-CHURCH building of at least 200 m².

The kind comes from OSM religion or building tags, then MHC use with synagogue taking priority over church or chapel. Other cases remain unspecified. House forms retain their original appearance. Buildings from 1960 onward or with International or Modern inventory style receive an illustrative entrance only. The remaining halls, gables and dome use tall arched windows, piers and an entrance at the selected street wall. The steps start at the local approach elevation. No religious symbols, towers or steeples are inferred.

Illustrative entrances fit below the eave, including any pediment. Door leaves are at least 2.1 m high. Entrances under 3.5 m use one step and a thinner lintel and cap, or a plain canopy for modern buildings. Where less than 3 m separates the approach and the eave, only the doors and step are drawn. A wall without room for a 2.1 m door and a step gets no entrance.

A church with a single ring filling at least 60% of its minimum-area oriented rectangle, at most 33 m wide, gets an estimated 45° gable unless a roof tag or correction takes precedence. Rise is half the width, capped at 8.5 m and rounded to 0.1 m. Halls retain their prior roofs. Recorded Town heights on these buildings often equal 13, 26 or 39 ft, consistent with 13 ft per storey. We treat them as wall heights for the new gables and dome. All added vertical dimensions are illustrative. The recorded heights and provenance stay unchanged.

The public-domain MassGIS 2025 aerial imagery shows the dome of `bldg-c4e35a04` at approximately (2146, 2120) local metres, radius 12 m, with sampled colour `#6a7879`. The octagonal base, 3.2 m drum, 9.5 m dome rise and lantern are illustrative. The adjoining western hall shares the temple's estimated stone and colour.

Corrections and OSM material tags precede material estimates. Gothic and Romanesque styles and the dome use stone. Shingle, Greek Revival and existing shingle forms use wood. Other estimates use a parcel hash to choose brick below 0.6 and stone otherwise. The parcel also seeds the colour palette. Trim, doors, glass and window counts are illustrative.

### Parcels: 8,510 (Town GIS + MassGIS L3)

- Polygons and assessor attributes are **measured** (public assessor records). They are not legal surveys.
- Year built is the earliest `YEAR_BUILT` among the MassGIS records sharing the parcel's `LOC_ID`. Condominium parcels have many records.
- Owner names are not included (see `DATA_SOURCES.md → Privacy choices`).

### Trees: 16,346 Town inventory + 143 OSM-only

- **Location, species, DBH, condition, planting year: measured** (Town of Brookline Tree Inventory).
- **Crown size, crown shape and tree height in 3D: illustrative.** They come from DBH with a generic rule (`height = 3.5 + 0.48·DBH`, `crown radius = 1.1 + 0.13·DBH`, clamped). They are not canopy measurements. The inspector shows "Crown shape illustrative".
- **Data-quality flags:** 11 inventory records list DBH > 80 inches. Four of them (455, 1,518, 1,721 and 332 inches) are almost certainly typing errors. These keep their recorded value, are flagged `dbhSuspect`, are drawn at default size, and are good first corrections: `tree-2481`, `tree-2887`, `tree-8769`, `tree-16025`, `tree-15914`, `tree-16551`, `tree-17791`, `tree-14746`, `tree-15767`, `tree-17215`, `tree-19548`.
- Private-yard trees are not in the inventory. Woodland appears only as OSM woods polygons.

### Streets, sidewalks, crosswalks, paths, bike facilities (OSM)

- **Centrelines and classification: measured** (OpenStreetMap, contributor-mapped).
- **Drawn widths: estimated.** They are derived from highway class and lane count, unless OSM has a plausible `width=*`. 172 ways carry `width` values too large for their class (more than 25 m on streets or 12 m on paths). The values range from 12.2 to 76.2 m and are mostly round figures in feet (e.g. 51.8 m = 170 ft, 61 m = 200 ft). They look like right-of-way widths, not carriageway widths, so they are kept as `osmWidthSuspect` and not used.
- **Widths fitted to sidewalks: estimated.** Smaller tags can also be right-of-way widths: Harvard Street is tagged 24.4 m, which put asphalt under the sidewalks. The viewer (`src/roadFit.ts`) samples each surface street about every 5 m and measures the gap to parallel mapped sidewalks on each side. It uses the narrower side's median, with a floor of 2.8 m per lane. It only narrows, never widens. Bridges, tunnels, service roads and community-verified widths are left alone. Short unmapped links inherit the fit of the same-named street they join. The inspector marks a fitted width as estimated and shows the original. Public data files are unchanged, and corrections still quote the original width.
- **Illustrative bicycle facilities.** Dedicated lanes are 1.5 m wide, buffered lanes 2.1 m and tracks 1.8 m. Place them 0.2 m inside the fitted curb or the inner edge of parking on that side. Shared markings reserve no exclusive space. Side and direction come from OSM where available.
- **Estimated sidewalks.** On surface primary, secondary, tertiary, residential, unclassified and living streets, test both sides at intervals of at most 3 m. Skip parallel mapped walks within half the road width plus 4.5 m, footprints and intersecting carriageways. Use 2 m on the first three classes and 1.6 m elsewhere, with 8 cm overlap at the edge. Both mapped and estimated walks have illustrative granite curbs 10 cm above asphalt.
- **Illustrative rail heights.** Light rail sits 33 cm above terrain, other rail 38 cm, and roads 30 cm. Crossings and bike lanes are painted flush on the asphalt they cover. Bridges add 60 cm. Bicycle contact sampling includes the track ribbons and uses the road lift as a minimum between them. Bikes can mount the curb and traverse gaps toward another parallel carriageway within 22 m.

### Parking and curb use

- The four local Town of Brookline Parking GIS extracts supply on-street lines, off-street polygons, meter locations and public lot boundaries. Preserve source regulations and inventories. Classify mixed text by permit, metered, timed, loading or reserved use, then no parking. Keep private, general public and other records separate. A permit mention does not imply an unconditional permit requirement.
- OSM side tags use projected road geometry with a 25 cm inset from the estimated edge. Explicit side tags override both-side tags. Reverse sides on reversed ways. Lane, street-side and yes tags identify unmarked parking only. No tags indicating prohibition are treated as permission. Orientation is retained in the inspector.
- **Illustrative occupancy.** Sample parallel slots every 6.3 m or near meters, 1.2 m inside the curb. Reserve 2.2 m independently on each side. A projected curb candidate is an estimate. Omit the illustrative reservation and slot if the fitted pavement and dedicated bike facility leave less than 2.82 m for one through lane. Keep the original regulation, meter and inventory records. Only place slots whose full length fits outside junctions. Public lot rows use a 6.3 by 5.2 m grid inside polygon boundaries, capped by inventory. Reject footprint conflicts, mapped sidewalks, restricted curbs and slots within 9.6 m of a street junction or crossing edge to keep the vehicle itself at least 7 m clear. Reserve empty spaces before applying deterministic 69% occupancy. Signs, paint, parked vehicles and meter models are illustrative. The snapshot does not establish current availability or current legal restrictions.

### Parks, open space, water (OSM)

- Polygons: **measured**. They are painted onto the terrain texture. Features in the surrounding bounding box are included for context.

### Transit

- Green Line stop positions and accessibility: **measured** (MBTA V3 API).
- C/D route lines: **measured** (MBTA GTFS shapes).
- Track geometry: **measured** (OSM `railway=light_rail`).
- Bus stop positions: **measured** (MBTA). When a point falls inside a drawn carriageway, its post is **drawn at the nearest curb**. The record is unchanged.
- Bus route lines: **measured** (OSM route relations, one direction drawn); they may lag MBTA service changes.
- Station marker poles are **illustrative** symbols.

### Terrain

- **Measured:** USGS 3DEP via AWS Terrain Tiles, ~7 m/pixel at z14, resampled to a 10 m grid. The range in the model area is 0.4–109.5 m. It is a bare-earth model: retaining walls, small knolls and embankments are smoothed.

### Neighbourhoods and landmarks

- Neighbourhood names are **OSM label points, not boundaries**. Brookline does not publish official neighbourhood polygons. The assessor's neighbourhood codes appear on parcels as "Assessor nbhd.".
- Tour camera framings are editorial choices. Each tour stop is anchored to a named feature in the data (see `public/data/tour.json → anchoredTo`).

### Lighting and shadows

- Sun position is **computed** with the NOAA solar position algorithm for Brookline's latitude and longitude, for any month, day and time. Clock time uses EDT from 8 March to 31 October and EST otherwise, an approximation of the real switch dates (second Sunday in March, first Sunday in November), since the viewer has no year. Presets cover 21 June, 20 March and 21 December. Shadows are cast from the modelled buildings and illustrative trees, so they are only as accurate as those heights. Shadows are only meaningful in clear weather; the other weather presets dim the sun.
- Weather is a **simulation**, not a forecast or a record. The ground texture is leaf-off spring 2025 imagery whatever month is chosen; snow and wet surfaces are drawn on top of it.
- Streetlight pools at night are **illustrative**: lamp positions are not mapped data.

### Traffic (v0.2, matching revised in v0.3)

- **AADT: MassDOT.** 1,151 OSM street ways carry a MassDOT 2024 AADT matched by geometry and direction, with name as a tie-break (rules in `DATA_SOURCES.md` §7). MassDOT's own derivation code is kept: in Brookline 5 of the 1,988 source segments are actual counts, and 5 OSM ways take their volume from one of them. The rest are grown, pulled back from HPMS or modeled by MassDOT.
- **Road-class defaults: estimated.** The other 1,242 ways (mostly service roads) use a default AADT by OSM highway class.
- **Hour, weekday and month profiles: estimated.** A typical urban pattern, normalised so the average day equals AADT.
- **Vehicles: illustrative.** Cars are placed at the density those volumes imply near the camera (capped by the quality setting), and follow each other on the street graph. There are no signals or turns based on counts.
- **Transit vehicle bodies and doors: illustrative.** The Green Line Type 8/9 and Route 66 bodies are generated GLB meshes with two-section articulation and curbside sliding leaves. Doorway centres, widths and sill heights are authored constants rather than surveyed dimensions. Scheduled doors use 12 s rail and 6 s bus dwells. Live C and 66 vehicles use their own MBTA STOPPED_AT reports, associated with the nearest stop along the directed route. One illustrative passenger exchange starts on observation and doors stay open until the status changes. Trolley platform side is estimated from the nearest mapped platform edge within 22 m, defaulting to travel-right. Bus doors always open travel-right.
- **Boarding and alighting riders: illustrative.** Deterministic low-poly passengers walk between sidewalk/platform height and the vehicle threshold. Their identities, counts, clothing tints, stride phase and path lengths are seeded from route, run, stop and ordinal rather than observed passenger records. Terrain, street, sidewalk, track and platform meshes supply the rendered surface height.

### Construction signs (v0.3)

- **Status: from public records, dated 2026-12-26.** Every sign's label comes from the research record's status and its dated sources (`data/construction/`). "Under construction" needs a dated source reporting work underway. "Building permit issued" means only that the permit portal showed the permit as Issued.
- **Description: quoted or summarised from the sources.** No storeys, units or dates are invented; if the sources say nothing, the card says so.
- **Position: estimated** (parcel centroid or address point).
- **Sign size and height: illustrative.** Signs are deliberately oversized and float above roofs so they can be read from far away.

## Community corrections in this snapshot

Two worked examples, both `method: documentary`. Neither changes a measured value.

| Correction | Feature | Change | Source |
|---|---|---|---|
| `c-20261226-jfk-birthplace-note` | `bldg-2eb31757` (83 Beals Street) | adds a historic note | NPS John Fitzgerald Kennedy National Historic Site; MACRIS BKL.2562 |
| `c-20261226-coolidge-theatre-name` | `bldg-d075d258` (290 Harvard Street) | names the footprint | Coolidge Corner Theatre's published address; MACRIS BKL.2518 |

### Street objects and people

The 2026-12-26 bake records 812 in-town OSM features. A measured record retains its OSM ID and uses the projected node or, for geometry, the centre of its reported bounds (17 representative points). These are map locations. No model dimensions, appearance, orientation, pole locations or signal indications are surveyed. A bench faces the nearest path or street, other furniture generally faces a road, and racks run parallel to it. Signal heads sit above the source point. A mast is drawn to one side, searching for clear ground out to 26 m and falling back to half the nearby street width plus 1 m. Existing MBTA stop IDs still drive transit signs.

The following illustrations are deterministic. See `scripts/lib/street_objects.mjs` for the exact sampling and exclusions.

- On non-bridge, non-tunnel sidewalks, pedestrian ways and paths, sample every 6 m with a way-specific start and up to 25 cm lateral variation. Consider all samples within 45 m of a Town storefront or MBTA bus stop, and one in eight elsewhere using a hash of way and sample number. This includes paths through parks. Figures are generic, static and faceless. Neither density nor appearance describes real people.
- On nearby shopping or bus-stop sidewalks only, sample 17 m from the start and every 34 m thereafter, offset up to 70 cm toward one edge. This matches the existing night shader's sidewalk pool phase. Skip lamps within 20 m of another lamp. The shader remains illustrative even where there is no post.
- Reject people and extra lamps outside town, at building footprints (including four 40 cm probes), within 60 cm of modelled road, cycleway, crossing or rail edges, or within 1.25 m of trees, stops or other placements (2 m for shelters). These bake-time tests use the original street widths, before the viewer fits them.
- Show one parked bike beside each rack and up to three at each bike-share station, checking footprint clearance at centre and wheels. The count is unrelated to capacity or availability. Contact heights use the rendered terrain and street triangles, with a level illustrative footing at the highest surface sampled across each dock or rack, including the wheel rows.

### Street-level rendering details (illustrative)

- The existing DBH rule sets the scale of the tree. Rendered leaf sprays clear the walking camera, with tapered trunks, close-range forks and wind motion. Species tint, bark, branches and leaf positions are illustrative.
- The existing facade style, floor height, bay spacing and shop flags drive nearby projecting trim, sign panels, canopies, displays and glazing. Colours, reflected silhouettes, window lights and door positions are procedural. Display textures are illustrative and carry no shop text. Fascia names use community corrections, Town survey records and OpenStreetMap business points. Scheduled walls also use documented lettering. Placement is illustrative. We select the nearest non-party exterior wall facing a non-service street within 35 m (normal alignment above 0.55, wall at least 2.5 m long and 3 m high). We use the containing footprint, or a wall within 16 m for outside points. Shared walls are divided into bays in POI order. Wall bays continue above and beyond adjoining volumes, with hidden parts occluded by the other building. Long shared stucco or concrete returns use an illustrative masonry finish.
- In street modes, trunks within 38 cm of a road, bike lane, shoulder or crossing triangle are omitted from the local mesh. Atlas instances and source coordinates remain unchanged. Nearby sidewalk trees get a framed mulch patch sized to the available width and aligned to the sidewalk slope. Town trees on verges 0.52–3 m from a path triangle can also receive a frame aligned with the terrain.
- Parallel sidewalks within 4.8 m of a road edge get illustrative asphalt infill toward the road, below the road markings. The inferred shoulder does not change drivable widths. Clouds, reflected streets and contact shading are procedural.
- Road wear, utility covers, grates, granite edging, brick treatment of crossing ribbons, track materials and slab joints are illustrative. They do not indicate surveyed pavement conditions or utility locations. The street view replaces transit route overlays with rendered track beds. The atlas retains route overlays.
- **Estimated motor lanes.** From the fitted curb, take the nearer of the inner parking edge and the inner dedicated bicycle edge on each side. On two-way streets reserve 0.19 m on each side of the centre for paint. One-way traffic uses the whole remaining interval. Use directional counts when available, otherwise halve two-way totals and round down, leaving an odd lane unassigned as a through lane. Default to one lane per permitted direction. Cap parallel through lanes at the number of 2.82 m lanes that fit, retaining a single narrower lane for cars only when at least 2.32 m remains. Subdivide the available interval equally from the driver's right. Road paint, traffic, bus placement and driving assistance use these same boundaries and centres.
- **Estimated junctions.** At a branch, stop paint, bike ribbons and parking where the intersecting road widths meet, allowing 3 m extra and up to 18 m for skew crossings. Include side roads ending within 2 m of a simplified through road. Join adjoining asphalt ends with bevels between the existing corners.
- **Illustrative bus paths.** Match each timetable direction to a connected sequence of legal road edges using distance, heading and road class at approximately 2 m intervals. Exclude service roads, tunnels and incompatible levels. Project stops in order and interpolate timetable distance between them. Use the outermost feasible lane and smooth its centre with a triangular filter of radius 9 m on bends, 12 m at lane changes and up to 18 m at sharp turns. Begin narrowing or delay widening by 7 m for offset changes over 0.3 m. Cars on that through lane use the same curve. The 2.82 m lane minimum allows 0.10 m per side around a straight 2.62 m bus. During a turn the bumpers can pass closer. Check the entire 12 m by 2.62 m envelope against pavement, double-yellow paint, parking and dedicated bicycle space. Cars yield to buses and drop out of the simulation if their footprints still overlap.
- **Bus berth: estimated.** The northbound Route 66 berth at Harvard and Beacon is set back 8.5 m along the lane from the MBTA stop point, so both doors face the mapped sidewalk clear of the crosswalk. The stop record and post are unchanged.
- **Live placement.** Project MBTA positions onto the original timetable path. Use the same matched positions and headings for live buses, scheduled buses and the onboard camera. Hold the bus on a backward GPS correction and bound forward catch-up at 20 m/s of timetable distance.
- One in three traffic paint indices uses a taller crossover profile. Route 66 buses are animated from the baked timetable (`rides.json`) on the right side of the road, separate from the moving traffic count. Each bus is an illustrative silver/white model with the MBTA yellow stripe, dark windows, amber destination signs and lamps that glow at dusk, night, rain and snow. Bus dwell is 6 s at each stop (illustrative).
- Green Line C and D trolleys are animated from the baked timetable (`rides.json`) once it loads: positions are simulated from the published stop times. Each train is one articulated two-section car, 2.30 m wide (narrowed from the real ~2.64 m to fit the mapped 2.5 m track spacing and the Coolidge shelter), with a 12 s dwell at each stop (illustrative). The silver and green livery, destination signs, lit cabin windows, lamps, pantograph and contact shadows are illustrative. Trains stop 1.5 m short of the stop point, follow the track grade, and a train that would overlap another is suppressed. Cars yield to crossing trains. Street-mode trees within 1.7 m of a surface light-rail track are hidden. The Green-D destination rows are blank because `rides.json` carries no headsigns and the D destination names were not verified against GTFS.
- When the viewer is showing the current Eastern date and time (the Now button follows it), Green Line C and Route 66 vehicle positions are fetched from the public MBTA V3 `/vehicles` API and snapped to the baked route paths; positions are illustrative of the feed, not a prediction. Vehicles whose `updated_at` is more than 180 s old are ignored, and if no fresh vehicles remain the viewer falls back to the schedule. Green Line D and all other routes always use the schedule. Otherwise the schedule is used for every route.

## Progressive preview geometry

`npm run coarse` derives two temporary display representations from the existing baked layers. They inherit the sources, snapshot and limitations of buildings and roads. Neither is a separate survey.

- Each building uses the longest outer wall as its axis, rounded to 0.01 radians modulo π. The projected outer-ring extrema define a bounding rectangle. The centre, sides, original base and height are rounded to 0.1 m. These approximate blocks can cover courtyards and gaps between wings. Colours are illustrative by building type.
- Road ribbons use the recorded or estimated width of non-tunnel motorway, trunk, primary, secondary, tertiary, unclassified and residential roads and their links. Widths and vertices round to 0.5 m. Interior points closer than 6 m to the last retained point are skipped. The preview samples the terrain at about 20 m spacing.
- Detailed records replace the preview for inspection and collision. Low quality reduces atlas foliage subdivisions while retaining inventory positions and detailed street-level foliage. Temporary people silhouettes use the existing illustrative placements.

### Harvard Street photo pilot

The riders copy uses a hand-checked schedule in `src/frontageSchedule.ts`. Each key selects a Town footprint and a zero-based edge of its original exterior ring. We normalize the winding to face outward and place the listed OSM nodes in sidewalk order. The lettering comes from the local places snapshot. Nodes can be inside the building or offset from the entrance. For example, the theatre uses the Town entrance footprint at 290 Harvard. At 282 Harvard we omit the 3.94 m return over 280. Unlisted tenants get no invented names.

Local Wikimedia Commons crops illustrate upper walls and theatre lobby posters on the two blocks. They are reused across adjacent walls and do not establish present-day appearances or lease boundaries. The renderer levels the cornice using image coordinates, crops to each panel's aspect, and sets it outside the Town wall. Bay widths, finishes, illumination, marquee, awnings, display contents and assignments are illustrative. Shop displays use six procedural atlas tiles. Canvas stripes continue onto the valances, and returns use the townwide awning rules. The Pierce clock turret, including its dimensions and fixed dial, is illustrative and does not change recorded heights. Trees 13940 and 10406 use compact illustrative crowns and shorter trunks to keep the marquee visible. Their source locations and DBH are unchanged. The original photographs and license terms are identified in `public/textures/photos/ATTRIBUTION.json`. The adapted Pierce imagery is CC BY-SA 3.0.

### S.S. Pierce corner detail

At Harvard and Beacon, the scheduled Pierce walls now use modeled bays in place of the repeated photo crop. The gables, timberwork, sashes, additional Beacon-facing dial, fascia patterns and narrower awning stripes interpret the Ddogas 2014 photograph credited in `public/textures/photos/ATTRIBUTION.json`. All dimensions, repetition and placement are illustrative. Bay counts use the nearest whole number of 7.6 m spans on each edge with at least one span. Gables appear on spans wider than 4.3 m outside the corner polygon bldg-369ba636, which is kept clear of the clock. Window reflections approximate a skyline and the blinds use a deterministic pattern. They do not show real interiors or actual views. The public footprint, height and provenance fields are unchanged.

### Street lighting and materials

High quality in realistic mode below 12 m above terrain uses the scene depth buffer for screen-space ambient occlusion. In rain the same pass approximates reflections on upward-facing surfaces within 48 m of the camera. It can only reflect visible geometry, so edges and occluded objects can show gaps. Medium and low quality omit the pass. Clouds, light from shopfronts, interior occupancy, paint aging, aggregate, lane paint wear and pavement repairs are illustrative. The crossing finish and paint do not record surveyed pavement conditions.

Parked vehicles use tapered body sections and instanced fittings at the existing positions. Parking overlays are subdued outside X-ray. Signal heads use a fixed illustrative red aspect, with no live timing or connection to simulated traffic. The mast, braces and hoods remain illustrative. No public inventory, footprint, parking assignment, traffic rule or simulation collision envelope changed.

## Coolidge Corner visual estimates, 2026-12-27

See [COOLIDGE.md](COOLIDGE.md) for address references and reproducible methods. The visual tower uses the highest classified building return above nearby median ground and the median location of the highest eight returns. Adjacent visual ridges use the 90th percentile. These estimates use a 2021 USGS LiDAR subset. Public heights and footprints are preserved. Shelter bodies render at 3.5 m to match the lower base, with illustrative roofs. The viewer uses the local CC0 Asphalt 02 texture. Shop assignments, finishes, reflected streetscape, station details, overhead wires, tree shading and vehicle variations are illustrative. Published addresses do not verify the exact openings or bay widths.

## Street notes, 2026-12-27

The field pin is a virtual observation. Use the center ray up to 800 metres, otherwise use the camera position. Inspector notes use the selected feature center. Direction is the virtual camera bearing. Neither device GPS nor an uploaded image's EXIF is used. No field note changes the model automatically. See [survey priorities](SURVEY.md) for the illustrative ranking, comparison-only Overture records and private review process.

## Street rendering and exploration, 2026-12-27

- Named corner treatments follow COOLIDGE.md. Retain the authored sign locations for Burdick and Booksmith when survey points fall in adjacent footprints. Flag both pairs in the local survey queue. Elsewhere a single active Town name can supply a sign on the longest available street edge when no matching OSM point exists. Preserve point ordering for multiple businesses only where normalized active names agree. Missing active records leave surveyed vacancies unsigned. These are estimated placements. The survey is a snapshot.
- The close-up windows combine illustrative layered displays with a 384 px per face local cube capture on medium and high quality near Coolidge Corner. Refresh over six frames after 10 m or a lighting change. Low quality uses an estimated sky reflection. Arch trim, lighting, furniture and sign designs are illustrative.
- Yellow tactile pads at crossings near Harvard and Beacon, clothing colours, backpacks, soft contact shadows, sign lamps, brackets, awning weave and theatre lighting are illustrative. The Pierce dials show a fixed time and do not keep time. Pads do not record surveyed curb ramps.
- A building note may include a model height, sign text and colour. Preview scales a copy of one building span and overlays a single unambiguous board. The sample below the preview covers ambiguous or absent signs. Review proposals alongside photos before issuing any correction.
- Street objects are grouped into 384 m tiles at build time with a 200 m fetch margin. Keep the complete local file for fallback. Building geometry and collision indices remain town-wide.
- Transit data provided by the Massachusetts Bay Transportation Authority. [Static GTFS](https://cdn.mbta.com/MBTA_GTFS.zip), Winter 2027 version D dated 2026-12-24. Same MassDOT Developers License Agreement and OSM attribution as the transit layer. Regenerate with `python scripts/bake_service.py MBTA_GTFS.zip 2027-01-04` after baking transit. The most common Brookline stop sequence per direction yields 2,701 trips over seven service days. No branches outside the selected patterns, live disruptions, holiday adjustments outside that week or service beyond the local stops. Track positions use nearby OSM light rail segments where available. Bus offsets, six-second bus dwells, twelve-second light-rail dwells, smooth acceleration, tie interpolation, vehicles and doors are illustrative. No dispatch or collision simulation. The passport uses straight-line bearings and a 55 m walking radius. Audio is opt-in, synthesized locally, with spoken stops only when a local English voice exists.

### Coolidge Corner street presentation

- The initial equinox light is set to 4:30 pm. Saved times and user selections take precedence. The interior displays, finishes, foliage, road repairs, parked bicycles and people are illustrative. A bicycle without its rider reuses the local rider model. Pedestrians and stroller wheels follow the rendered walking surface.
- Suppress duplicate Upper Crust and CVS signs on adjacent OSM frontages only while the corresponding Town survey name is active. Keep both underlying POIs searchable. The assignment to a particular bay remains an estimate.
- Within 215 m of local (1550, 1980), parked cars use detailed bodies and sample pavement near four wheels for pitch, roll and elevation. Two-way streets use the curb side to choose direction. Near the camera (125 m per axis), overlapping simulated vehicle footprints retire the later vehicle. These are visual approximations.
- At Coolidge Corner, sample rail heads and flangeways at intervals of at most 1.25 m along the mapped alignment. Their centers follow the higher of terrain plus 0.348 m and road surface plus 0.022 m. These offsets are illustrative.

### Coolidge Corner close views

- Divided sash, projecting trim, roof flashing, shop thresholds, reflective skylines, displays, paving infill and contact darkening are illustrative. The infill closes the visual gap from mapped paving to the Pierce storefronts. The street renderer omits trunks inside building footprints. Atlas retains the inventory.
- Up to eleven illustrative pedestrians follow the sidewalk on OSM way 1157544690, with offsets to separate walkers and avoid furniture. The bench and mailbox on the Pierce sidewalk are illustrative placements.
- On Beacon Street within 180 m of local (1550, 1980), use a same-side sidewalk within the road half-width plus 4 m when the absolute tangent dot product exceeds 0.996 and the projection is clear of segment ends. Allow 1.32 m from sidewalk edge to car center, clamped between road half-width minus 1.2 m and half-width plus 1.1 m. Where the road sample misses at the curb, use terrain plus 0.245 m. Body styles and wheel shadows are illustrative.

## News Owl

Publisher titles, links and Eastern publication dates come from RSS. Locations are **estimated** against the local search index, building centroids, tour anchors, construction sites and road segments. Scores are 100 for an address, 95 for intersecting streets within 25 m, 90 for an alias, 85 for a named building or landmark, 65 for transit, 60 for a neighbourhood and 55 for a short street. Summary matches lose 10 points. Scores below 50 and points more than 50 m outside town are excluded. Ambiguous distant summary matches are dropped. A residential address is generalized to the nearest point on the street. Sensitive headlines and reader replies are skipped.

The snapshot keeps up to 24 stories, 10 per publisher and two per place. The 45-day window expands to 90 days when fewer than six qualify. Duplicate links and titles with token Jaccard similarity of at least 0.8 keep the earliest version. A failed feed retains eligible previous items. A total outage preserves the snapshot.

The barred owl, its plumage, its flight and its perches are **illustrative**. Its nominal height is 0.50 m and wingspan 1.10 m. For visibility the model scales uniformly about its soles by camera distance divided by 55 m, limited to 2.4–7 times life size. Cruise follows a smoothed path at least 30 m above terrain and 14 m above nearby roof envelopes. Roof choices use estimated ridges or street-facing edges, avoiding roof equipment, storefront signs and illustrative crowns. Parapet feet sit 0.15 m inside the 0.24 m coping, with toe length capped at close-view scale. Ridge toes follow the two roof slopes. A 6 m wooden snag marks a fallback perch where no suitable roof is available. Snags require 1.5 m of clearance beyond the folded bird and an open 20 m viewing corridor. These positions do not identify wildlife observations or exact event sites.
