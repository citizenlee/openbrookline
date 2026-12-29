# Harvard Street and Beacon Street

This is a visual overlay on the existing Town and OpenStreetMap data. The address and photo review was made on 2026-12-27. The viewer contains no copies of the reference photos. It works without contacting the sources below.

## Ground floor

The lookup in src/frontageSchedule.ts uses exterior-ring edges of the Town buildings. Each shop key selects a design in src/cornerShops.ts. The underlying places are unchanged. A replacement label suppresses the older automatic sign. Unassigned returns have no business name. Address evidence does not establish storefront boundaries. Openings, dimensions, finishes, lettering, doors, lighting, reflections and interiors are illustrative. Shops can change between imagery dates. This is not photogrammetry.

- [Beacon Bank, 1324 Beacon](https://www.beaconbank.com/about-us/locations/1324-beacon-street-brookline-ma-branch) and a [September 2026 exterior reference](https://www.bizjournals.com/rhodeisland/news/2026/09/21/beacon-bank-appoints-new-ceo-previous-consulting.html) informed the blue canopies and bank frontage. The older Brookline Bank label is suppressed.
- [L.A. Burdick](https://www.burdickchocolate.com/pages/location/brookline) lists 1330 Beacon. The sign placement near the 1332 record is approximate. [Opening reference](https://www.thebostoncalendar.com/events/l-a-burdick-chocolates-new-location-opening-in-brookline).
- [Taco Bell](https://locations.tacobell.com/ma/brookline/276-harvard-st.html) and [Paris Crêperie](https://www.pariscreperie.com/) inform the 276 and 278 Harvard sequence. [Earlier restaurant photo](https://www.wgbh.org/lifestyle/food/restaurant-guides/2018-02-09/the-very-best-crepes-in-brookline-sil-vous-plait). The separate [278A listing](https://www.barlunette.com/) does not establish a second door position.
- [Brookline Booksmith](https://brooklinebooksmith.com/contact-us-form) and nearby storefronts use the existing places and wall schedule. The individual signs are approximations. Verify in the field before relying on this for a tenant inventory.

## Heights

Run `python scripts/pierce_roofs.py` with numpy, pyproj, matplotlib and laspy[lazrs]. This fetches 20 selected nodes of the [USGS 2021 Central Eastern Massachusetts point cloud](https://usgs-lidar-public.s3.amazonaws.com/MA_CentralEastern_1_2021/ept.json) into data/raw/pierce. The checked-in result is src/pierceRoofs.json. The six exterior rings contain 6,754 class 6 returns in this subset. Subtract the median class 2 elevation within 30 m of each centroid. Use the 90th percentile for adjoining roof heights, the highest return for the tower and the median horizontal position of its eight highest returns for the apex. Rounding is for reproducibility. It does not imply centimetre accuracy. Sampling, classification, sloping ground, overhang and footprint changes can affect these estimates. Roof pitches, windows, trim and dormers remain illustrative. The inspector retains the original height alongside the visual estimate.

## Surfaces and transit

[Asphalt 02 by Rob Tuytel](https://polyhaven.com/a/asphalt_02) from Poly Haven, CC0. The local [1K diffuse map](https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/asphalt_02/asphalt_02_diff_1k.jpg) supplies aggregate contrast and relief at two scales. It is a general material sample. Pavement wear and paint are illustrative.

The rails follow OSM ways 832397804 and 832397805. Shelter colors and trim use an [area photo](https://www.bostonrealtyweb.com/boston-neighborhoods/brookline-ma/) as a visual reference. The platforms, supports, contact wires, rail fittings, vehicles and vegetation are illustrative. No surveyed catenary, timetable or vehicle position is implied. The track side of the inbound canopy roof, ribs, eave beam and end beams is trimmed back so its edge sits about 1.23 m from the track centreline, clear of the trolley envelope and in line with the shelter walls.

## Checking changes

Run `npm run build`, `npm run verify` and `node scripts/check_pierce.mjs` (Node 24). For a repeatable street view select clear weather, equinox at 10:15, objects on, construction and moving traffic off. Use `ob.walkAt(1574,1947,323)` at 1360 by 860 and drag up 38 pixels. For Harvard use `ob.walkAt(1579,1981,278)` and drag up 50 pixels. Pedestrians may vary.
