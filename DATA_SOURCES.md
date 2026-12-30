# Data sources

Every dataset Open Brookline uses, the exact endpoint it was fetched from, and what we take from it. All fetches are performed by [`scripts/fetch_all.mjs`](scripts/fetch_all.mjs) and cached in `data/raw/` (git-ignored). Feature counts were validated against each server's own `returnCountOnly` total. **Snapshot date for every source in this release: 2026-12-26.** The main OSM database timestamp was `2026-12-26T18:54:53Z`. The street furniture extract used `2026-12-26T22:43:50Z`.

Re-fetch with `npm run fetch -- --refresh`, then `npm run bake` and `npm run verify`.

## 1. Town of Brookline GIS (ArcGIS Online organisation `Town-of-Brookline.MA`)

Base: `https://services1.arcgis.com/Oknk0tvfHOElpgGU/arcgis/rest/services`

| Layer | Endpoint | Records | Fields used |
|---|---|---:|---|
| Building footprints | `/BuildingFootprint/FeatureServer/0` | 13,708 (13,703 kept; 5 < 4 m² slivers dropped) | `TYPE`, `BLDGHEIGHT` (ft), `NUMSTORIES`, `FEATURECOD`, `NAME`, `ADDRESSFUL`, `ZIPCODE`, `FEATUREID`, `GlobalID`, `last_edi_1` |
| Parcels | `/Parcels/FeatureServer/0` | 8,510 | `PARCEL_ID`, `CLASS_CODE(_DESC)`, `N_CODE_DESC`, `PAR_ADD_*`, `TOT_LND_AREA`, `TOT_FIN_AREA`, `LAND/BLDG/TOT_VALUE`, `LOC_ID`. **Owner fields are not requested.** |
| Address points | `/AddressPoint/FeatureServer/1` | 32,424 | `SiteAddress`, `FullAddress`, `PARCEL_ID`, `BUILDING_ID`, `ZONECLASS` |
| Tree inventory | `/Brookline_Tree_Viewer_Web_WFL1/FeatureServer/0` | 16,348 (16,346 kept; 2 stumps excluded) | `ID`, `CommonName`, `ScientificName`, `Genus`, `DBH` (inches), `YR_PLANT`, `CONDITION` (coded 0–4), `LOCATION` (coded), `PARKTREE`, `OV_WIRE`, `STRNUM`, `STREETNAME` |
| Storefront survey | `/Storefront_Survey_View_Layer/FeatureServer/0` | 695 | `BusinessName`, `BusinessType`, `ActiveorVacant`, `CommercialArea`. **Realtor contact fields are not requested.** |
| Commercial areas | `/CommercialAreas/FeatureServer/4` | 10 | cached for future use |

The Town's on-premise server `gisweb.brooklinema.gov` (OpenDataPortal MapServer: parks, precincts, Riverway) timed out from our network on 2026-12-26, so it is not used yet.

## 2. MassGIS (Commonwealth of Massachusetts)

Base: `https://services1.arcgis.com/hGdibHYSPO59RG1h/arcgis/rest/services`

| Layer | Endpoint & filter | Records | Use |
|---|---|---:|---|
| Property Tax Parcels (Level 3) | `/Massachusetts_Property_Tax_Parcels/FeatureServer/0`, `TOWN_ID=46`, attributes only | 18,124 (FY2027) | joined to Town parcels by `LOC_ID` (8,470 of 8,510 match; 8,080 have `YEAR_BUILT`): year built, style, stories, units, zoning |
| MHC Inventory (points) | `/MHC_Inventory_GDB/FeatureServer/0`, `TOWN_NAME='Brookline'` | 3,699 | historic name, construction date, style, architect, use, designation; joined to footprints by point-in-polygon, then by address |

## 3. OpenStreetMap (Overpass API)

Endpoint: `https://overpass-api.de/api/interpreter` (fallback `overpass.kumi.systems`). The Town is OSM relation [2306361](https://www.openstreetmap.org/relation/2306361) (wikidata Q49142); area queries use `area(id:3602306361)`. The context bounding box is `42.288,-71.182,42.358,-71.100`.

| Query (cache file) | Elements | Use |
|---|---:|---|
| `rel(2306361); out geom` (`osm_boundary.json`) | 1 | town boundary (17.68 km²) |
| `node(area)[place]` (`osm_places.json`) | 16 | neighbourhood label points |
| `way(area)[highway]; out geom` (`osm_highways.json`) | 6,922 | streets, sidewalks (`footway=sidewalk`), crosswalks (`footway=crossing`), paths, steps, cycleways, `cycleway*=lane/shared_lane/track` |
| leisure / landuse / natural / waterway in bbox (`osm_green_water.json`) | 1,276 | parks, woods, grass, golf, cemeteries, pitches, playgrounds, water, wetlands, rivers & streams |
| `natural=tree` nodes, `tree_row` ways (`osm_trees.json`) | 237 | 143 trees more than 4 m from any Town inventory tree, plus 10 tree rows |
| `railway=*`, stations, platforms in bbox (`osm_transit.json`) | 593 | Green Line track geometry (355 track ways) |
| `rel(area)[route=bus]` (`osm_bus_routes.json`) | 31 | 13 distinct bus routes (one direction drawn) |
| named amenity/tourism/historic/leisure/shop (`osm_pois.json`) | 567 | landmarks, businesses, search |
| building tags: name/levels/height/roof/material (`osm_building_tags.json`) | 375 | names, roof shape, material; joined by centre-in-footprint |

## 4. MBTA V3 API

Endpoint: `https://api-v3.mbta.com` (no key, low rate limit, so we make only 10 calls).

| Call | Use |
|---|---|
| `/stops?filter[route]=Green-B/C/D/E` | stop names, positions, accessibility: 42 light-rail stops in the bbox, 16 C/D stops in town |
| `/shapes?filter[route]=Green-B/C/D/E` | canonical GTFS route shapes (encoded polylines) |
| `/stops?filter[route_type]=3&filter[latitude]…&filter[radius]=0.05` | 671 bus stops in radius → 105 inside the town boundary |

## 5. Terrain

AWS Open Data Terrain Tiles, terrarium encoding: `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`. We fetched 25 tiles at z14 (x 4952–4956, y 6060–6064). In the United States the underlying data is USGS 3DEP / NED. Elevation = `R·256 + G + B/256 − 32768` metres. Resampled bilinearly to a 10 m grid of 677 × 781 samples, stored as int16 decimetres in `public/data/terrain.bin`.

## 6. MassGIS aerial imagery 2025 (v0.2)

Tile service: `https://tiles.arcgis.com/tiles/hGdibHYSPO59RG1h/arcgis/rest/services/Massachusetts_Aerial_Imagery_2025/MapServer/tile/{z}/{y}/{x}`. Public domain ("No restrictions apply to these data"). Flown 18 March to 23 April 2025, so it is leaf-off: lawns look brown and trees bare.

- We fetched 1,085 tiles at zoom 17 (about 0.88 m per pixel at Brookline's latitude), 0 failures, into `data/raw/ortho/`.
- `scripts/bake_ortho.mjs` (`npm run ortho`) decodes the tiles in Playwright's Chromium (no native image libraries) and writes two things:
  - `public/data/ground_ortho.jpg`: a 4096 × 4096 ground texture resampled from Web Mercator to the local terrain grid, used by the realistic look.
  - `data/raw/ortho_roof_colours.json`: for each building, the median colour of the pixels inside its footprint (inset about 1 m), with the sample count and the share of pixels close to the median. The bake uses that colour as the roof colour when there are at least 12 samples and at least 40% agree (12,616 of 13,703 buildings). The rest get an estimated roof colour. Inspector badge: "Roof colour: 2025 aerial imagery".
- Limits: straight-down imagery cannot see walls; trees, shadows and building lean can tint a sample; roofs and tree crowns also appear on the ground texture under the 3D model.
- Statewide lidar was not used (too large for this release).

## 7. MassDOT traffic volumes (v0.2)

Endpoint: `https://gis.massdot.state.ma.us/arcgis/rest/services/Roads/TrafficInventoryYearEnd/FeatureServer/1`, filter `City=46`, 1,988 segments (Traffic Inventory 2024, year-end). Fields used: `St_Name`, `AADT`, `AADT_Year`, `AADT_Deriv`, `K_Factor`, `D_Factor`, `F_F_Class`, `Num_Lanes`, `Opp_Lanes`, `Facility`.

- **What the AADT values are.** MassDOT's own derivation code says how each value was made. In Brookline: 5 actual counts, 6 grown from a count, 155 pulled back from the HPMS network estimate, 984 grown from the prior-year HPMS network and 838 modeled. So most values are MassDOT estimates, not counts. The inspector shows the code for every street.
- **Matching to OSM** (`scripts/lib/traffic.mjs`, revised in v0.3): each OSM street is sampled every 12 m. Each sample looks at every MassDOT piece in all grid cells within reach (v0.2 looked only in its own cell). Distance is checked first: a piece must be within 14 m, or 18 m when the names agree, and its direction must agree (|cos| ≥ 0.85). Only then does a matching name win a small bonus, so a same-named street farther away no longer beats the right one nearby. Divided boulevards such as Beacon Street are handled separately: MassDOT draws one centreline, but OSM draws each carriageway 25–40 m apart, so a one-way carriageway that is part of a divided road may match a same-named, same-direction MassDOT piece up to 42 m away. The street takes the most common match. 1,151 OSM ways matched (v0.2: 1,102), including 242 divided carriageways. On Beacon Street, 60 of 66 ways now match (v0.2 left 25 divided Beacon ways on defaults). Each carriageway of a divided road gets half the AADT.
- **Actual counts versus matched ways.** Only **5 of the 1,988 MassDOT source segments** are actual counts (derivation code 1). After matching, **5 OSM ways** take their volume from one of those segments (v0.2 reported 6). These are different things: one source segment can be matched by several OSM ways, or by none. The traffic panel and the inspector label both numbers. The highest Brookline value, 43,376, belongs to only 2 source segments on route N2540. Beacon Street's MassDOT centreline in Brookline carries 13,003, so the review's expectation that Beacon should show 43,376 does not match the source data.
- **Defaults** (estimated): the other 1,242 ways, mostly service roads and small residential streets, use a road-class default AADT listed in `public/data/traffic.json` (`classDefaults`).
- **Time of day, weekday and month** (estimated): a typical urban pattern (weekday morning and evening peaks, weekend midday peak, lower winter volume), normalised so the average day of the year equals AADT. MassDOT seasonal factors are divisors (monthly volume = AADT ÷ factor). The factor tables and hourly count data on mass.gov returned HTTP 403, so the month profile is a documented estimate in that form, not MassDOT's table.
- The simulated cars are a picture of volume, not a traffic model: no signals, turning counts or congestion.

## 8. Facade and roof rules (v0.2, estimated)

No open public dataset records what Brookline's walls look like, so the realistic look draws them by rule. `scripts/lib/facades.mjs` combines:

- the assessor building style and year built (MassGIS L3 `STYLE`, `YEAR_BUILT`);
- storeys and use (Town GIS, assessor use class);
- the MHC inventory style where a record joins to the footprint;
- OSM `building:material` and `roof:shape` tags where present (129 roof shapes; these are labelled "OSM");
- the Town Storefront Survey (a survey point inside the footprint means a shopfront).

From these the bake picks a family (triple-decker, Colonial, Victorian, Tudor, brick apartment block, commercial block and others), a wall material, a wall colour from a family palette, and a roof form (pitched only for footprints up to 420 m², under 4 storeys and with a single ring). Each building stores the basis in `fac.b` and `roof.sBasis`, and the inspector shows it. Materials, colours, windows, doors, trim and porches are estimated illustrations; roof colour is the one appearance value taken from imagery. Corrections can set `facade_material`, `facade_colour`, `roof_shape` and `roof_colour`.

The street network for bike and drive modes uses the OSM tags already fetched: `oneway` (with `oneway=-1` reversed and roundabouts treated as one-way), and contraflow cycling from `oneway:bicycle=no` and the `cycleway*` opposite-lane tags.

The OSM bike-lane tags are kept per side (v0.3): `cycleway:left`, `cycleway:right`, `cycleway:both`, their `:oneway` and `:buffer` subtags, plain `cycleway=*` on one-way streets (the right side), and `opposite_lane` (left, against the flow). For `oneway=-1` streets the sides are swapped to match the stored direction. The viewer draws each lane on its tagged side, and bike mode and the HUD use the same lane position (`src/bikelane.ts`).

## 9. Construction and building permits (v0.3)

Copied from the research snapshot into `data/construction/` (`construction_sites.json`, `SOURCES.md`, `los_amigos.md`, `integration_notes.md`); the bake writes `public/data/construction.json`. Snapshot: **2026-12-26**. 133 research records; 132 shown, 1 not shown (Eleven80, 1180 Boylston Street: an occupancy certificate issued in December 2026 covers the building, so the research marks it display off).

- **Sources:** Town of Brookline Accela building permits (record number, type, status and filing date; 146 citations), the Town's Chapter 40B project tracker, Planning highlights, Planning Board and construction-timeline pages, Public Schools of Brookline pages for the Pierce School project, the Waldo–Durgin preliminary filing, and dated news (Brookline.News, Boston.com) for plans and remaining approvals. Each site lists every source with a URL, date and record number when there is one. See `data/construction/SOURCES.md` for the full register and how the research was done.
- **Licence:** most of these pages give no explicit open-data licence. We link to them and summarise facts in our own words; we do not copy documents, photos or drawings.
- **Status words:** *Under construction* only where a dated public source reports work underway (Pierce School and The Bartlett). *Building permit issued* means the permit portal showed the record as Issued on the checked date with no later closeout. It does not prove work is happening. *Proposed, not started* or *Approved, not started* for planning sites.
- **Waldo–Durgin / The Coolidge (behind Los Amigos, 1294 Beacon Street):** the garages are demolished and the site is cleared. The project is a proposal of about 143 apartments, shops and a hotel. As of 2026-12-26 no source confirms building construction. See `data/construction/los_amigos.md`.
- **Positions:** each sign sits on the Town parcel centroid or the address point named in the research record (`locatedBy` on the card). Positions are approximate to the parcel.
- **Not included:** applicant, owner and contractor names, contact details and permit valuations. Storeys, unit counts and dates appear only when a public source states them; otherwise the card says "Details not found in public data".
- **Ageing:** permits close and projects start or stop. The signs are a dated snapshot, not a live feed.

## 10. Local headlines

The refresh reads [Brookline.News](https://brookline.news/feed/) and its [second page](https://brookline.news/feed/?paged=2), [Town News Flash](https://www.brooklinema.gov/RSSFeed.aspx?ModID=1&CID=All), [Public Library of Brookline](https://www.brooklinelibrary.org/feed/) and [Brookline Interactive Group](https://brooklineinteractive.org/feed/). The local snapshot stores only headline, publisher, link, Eastern publication date, identifier and estimated location fields. Feed summaries are discarded after matching. Headlines remain the property of their publishers.

The scheduled workflow runs at 10:17, 16:17 and 22:17 UTC once installed on `main`. It requires permission to write to `main` and `gh-pages` and request a Pages build. Even if the source snapshot is unchanged, it checks the deployed branch. After merge, run the workflow manually and compare the published news file and catalog with the source snapshot.

## Coordinate system

Sources are fetched in WGS84 (`outSR=4326`). The bake projects everything to a local tangent plane in metres around the origin 42.3245° N, 71.1405° W, using an equirectangular projection (error well under 0.1% across Brookline's ~7 km extent). Axes are x = east and y = north. In three.js space, a point `(x, y)` at elevation `e` is `(x, e, −y)`. `src/data.ts → toLonLat()` inverts the projection for display and correction templates.

## Privacy choices

- Parcel owner names, co-owners, owner mailing addresses, sale grantors and storefront realtor contacts are **never requested** from the servers. So they are absent from both the raw cache and the baked data. `npm run verify` checks this for parcels.
- Assessed values are public assessor information and are shown for parcels.

### Street furniture and people

The cached [Overpass API](https://overpass-api.de/api/interpreter) response `data/raw/osm_street_furniture.json` contains 3,239 elements fetched 2026-12-26 for Brookline relation 2306361. The query is in `scripts/fetch_all.mjs` and the cache metadata. © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL 1.0. The bake selects mapped furniture, public transport shelters, signals and lamps and checks the local town boundary. It retains source IDs and geometry anchor types in `public/data/objects.json`. The separate transit layer supplies MBTA bus stop signs, avoiding duplicate OSM posts.

Illustrative placement uses the existing OSM streets and railways, Town public GIS storefronts, buildings and tree inventory, and MBTA stops and Green Line shapes under the MassDOT Developers License Agreement. See [the placement rules](BASELINE.md#street-objects-and-people). No imagery was used to identify people or street objects.

## Inspiration and credits

Projects and posts that inspired Open Brookline are listed in [SOURCES.md](SOURCES.md).
