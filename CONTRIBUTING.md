# Contributing to Open Brookline

Thank you for helping get Brookline right. You do not need to write code to make a real difference.

There are two paths:

- **[I noticed something wrong or missing](#for-everyone-point-out-a-mistake)**: no coding needed.
- **[I want to change data or code](#for-developers)**: correction files, new layers, the viewer.

Ground rules for everyone:

1. **Every change needs a date and a source.** Valid sources include a photo you took, a site visit, a building permit, an assessor record, a historic atlas or a published article. "I live across the street" is valid local knowledge too; say so.
2. **Never invent measurements.** If you estimated something (for example, counting storeys from the sidewalk), say it is an estimate.
3. **Respect privacy.** Do not add people's names to homes, and do not add photos showing identifiable people or licence plates.

---

## For everyone: point out a mistake

1. Run the viewer (see the README), or use a published copy when one exists.
2. Find the place: search the address or street, or click the building, tree, street, parcel or MBTA stop.
3. Press **Suggest a correction** in the inspector. You get two things:
   - **Issue text**: a short form pre-filled with the feature's id, coordinates and current values.
   - **Correction JSON**: the same information, in the format the project merges.
4. Fill in what is wrong, what it should be, **when** you saw it and **how you know**. Attach a photo if you have one.
5. Send it:
   - Open an issue on the project repository with the "Correction" template, pasting the text.
   - Or email or hand it to a maintainer. Someone will turn it into a correction file.

Good first contributions:

- Buildings marked **Estimated height** (amber in *Colour by → Source*). Count the storeys, or find the height in a permit.
- Storefronts: is the business still there?
- Trees with an **unusually large DBH** flag (listed in `BASELINE.md`). Measure the trunk at 4.5 ft and report the diameter in inches.
- Bike lanes and crosswalks that exist on the street but not in the model, or the other way round.

## For developers

### Setup

```bash
npm install
npm run dev        # http://127.0.0.1:5173/
npm run verify     # data integrity checks; must pass before a PR
npm run build      # type-check + production build; must pass before a PR
```

### Write a correction file

Correction files live in `corrections/*.json` and are applied on top of the public baseline by `npm run bake`. See [`corrections/README.md`](corrections/README.md) for the editable fields of every layer and the full rules. A minimal example:

```json
{
  "corrections": [
    {
      "id": "c-20270115-1842-beacon-height",
      "target": "bldg-a2871fc7",
      "set": { "height_m": 16.8, "stories": 4 },
      "method": "measurement",
      "source": "Laser rangefinder from the opposite curb, three readings averaged",
      "date": "2027-01-15",
      "photo": "evidence/2027-01-15-1842-beacon.jpg",
      "contributor": "your-handle",
      "note": "Parapet included."
    }
  ]
}
```

Steps:

1. Click the feature in the viewer and copy its JSON from **Suggest a correction**. The `target` id is filled in for you.
2. Keep only the fields you are correcting in `set`. Delete the `_context` block.
3. Save it in a new file such as `corrections/2027-01-15-beacon-st.json`. One file per contribution keeps reviews simple.
4. If you have a photo or document, add an evidence record or image in `evidence/`, following [`evidence/README.md`](evidence/README.md).
5. Run `npm run bake && npm run verify`. The verifier checks that:
   - the target exists;
   - every field is editable and has the right type;
   - the date is valid;
   - any evidence file exists;
   - the merged feature is flagged `verified` with its baseline value preserved.
6. Open a pull request. Include the `public/data/` changes produced by the bake.

When a correction is applied:

- the corrected properties replace the baseline values;
- the original values are kept in the feature's `baseline` object;
- the feature gets `verified: true` and a `corrections[]` record;
- the viewer shows a **Community-verified** badge, and the building turns green in *Colour by → Source*.

### Refresh the public baseline

```bash
npm run fetch -- --refresh   # re-download every source into data/raw/
npm run bake                 # rebuild public/data/ and layers/catalog.json
npm run verify
```

If a source's record count changes a lot, check why before committing. Then update the snapshot numbers in `README.md`, `BASELINE.md` and `DATA_SOURCES.md`.

### Add a new layer

1. **Find a public source.** Confirm it is reachable, has a licence or public-record status, and has a sensible record count.
2. **Fetch it** in `scripts/fetch_all.mjs`. Use `arcgisLayer()` for ArcGIS REST, `overpass()` for OSM or `cachedJSON()` otherwise. Request only the fields you need, and never personal data.
3. **Bake it** in `scripts/build_layers.mjs`:
   - project with `project(lon, lat)`;
   - give every feature a stable, prefixed `id`;
   - record provenance for every derived value;
   - write `public/data/<layer>.json`;
   - add a complete `catalog.push({...})` entry (source, sourceUrl, license, snapshot, featureCount, provenance, gaps).
4. **Verify it**: add checks to `scripts/check_project.mjs`, covering minimum count, schema, and features inside Brookline.
5. **Render it**: add a module in `src/`, a toggle in the layer list, and an inspector renderer in `src/inspector.ts` with provenance badges.
6. **Make it correctable** (optional): add its editable fields to `EDITABLE` in `scripts/lib/corrections.mjs`, and an id prefix to `layerForId`.
7. **Document it** in `DATA_SOURCES.md` and `BASELINE.md`.

### Code style

- TypeScript strict mode. Run `npm run build` to type-check.
- Keep the viewer offline at runtime: no network calls except for `public/data/` and the public MBTA V3 API for live Green Line C and Route 66 vehicle positions when the viewer is showing the current Eastern date and time (the baked schedule is used otherwise).
- Performance: merge geometry per spatial chunk, use instancing for repeated objects, and avoid per-feature meshes.
- Design: light, warm, editorial palette with clear legends. Avoid neon or dark-glass styling.

### Screenshots and browser check

```bash
npm run build && npm run screenshots
```

This serves `dist/` and opens it in headless Chromium, which lives in `node_modules`. If it is missing, install it with `PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium`. The run fails on any console error, page error or WebGL warning. It writes `screenshots/*.png` and `screenshots/verification.json`.
