# AGENTS.md: guide for humans and coding agents

## What this is
Open Brookline: a local-first 3D civic model of Brookline, MA. It is a Vite + TypeScript + three.js viewer (`src/`) over data baked from public sources (`scripts/` → `public/data/`).

## Golden rules
1. **Never fabricate data.** Every value is one of three kinds:
   - *measured*: read from a public record;
   - *estimated*: derived by a documented rule, stored in `hSource`, `wSrc` and similar fields;
   - *community-verified*: from a correction in `corrections/`.

   Anything else is *illustrative* and must be labelled as such. Update `BASELINE.md` if you change a rule.
2. **No personal data.** Do not request parcel owner names or addresses, or contact details. `npm run verify` checks parcels.
3. **The viewer is offline at runtime, with one live exception.** It fetches `public/data/*`; when the viewer is showing the current Eastern date and time, it also fetches live Green Line C and Route 66 vehicle positions from the public MBTA V3 API. Otherwise the baked schedule is used.
4. **Keep the provenance chain intact.** Every catalog entry needs source, sourceUrl, license, snapshot, featureCount, provenance and gaps.

## Commands
```bash
npm run dev            # http://127.0.0.1:5173/
npm run build          # tsc --noEmit + vite build (must be clean)
npm run verify         # scripts/check_project.mjs (must pass)
npm run fetch          # cached downloads → data/raw/ (add -- --refresh to force)
npm run bake           # data/raw + corrections → public/data + layers/catalog.json
npm run screenshots    # after build: headless Chromium, fails on console/WebGL errors
```
Playwright's Chromium lives in `node_modules` (`PLAYWRIGHT_BROWSERS_PATH=0`).

## Map of the code
- `scripts/lib/fetchers.mjs`: cache-first HTTP, ArcGIS paging with count validation, Overpass.
- `scripts/lib/geo.mjs`: bbox, OSM relation, local projection (`project`/`unproject`), geometry helpers.
- `scripts/lib/corrections.mjs`: correction schema, editable fields (`EDITABLE`), apply/validate.
- `scripts/build_layers.mjs`: all joins and provenance rules; writes every layer plus the catalog.
- `scripts/check_project.mjs`: integrity checks; add one for every new layer.
- `src/main.ts`: scene, modes (atlas / walk / xray), layers, sun, search, picking, tour, `window.ob` test API.
- `src/buildings.ts`: chunked merged extrusions, colour modes, face→building picking.
- `src/terrain.ts`: heightfield mesh, painted land-cover + hillshade texture, ray–ground picking.
- `src/linear.ts`: draped ribbons (streets, bike, rails, Green Line), parcel lines, stops.
- `src/trees.ts`: instanced trees (crowns are illustrative).
- `src/inspector.ts`: inspector HTML, provenance badges, correction template.
- `src/roadFit.ts`: narrows drawn streets to the gap between mapped sidewalks (estimated; see `BASELINE.md`).
- `src/shopFinish.ts`: shared sign, cut-letter and awning-canvas finishes for storefronts.
- `src/contact.ts`: soft contact shadow decals for people, bikes and cars.
- `src/hud.css`: HUD colour tokens, Atlas tool rail and phone layout; loads after the other stylesheets.
- `src/walk.ts`: first-person walking with building collision.
- `src/sun.ts`: NOAA solar position.

## Conventions
- Data coordinates are local metres `[x east, y north]`. three.js position is `(x, elevation, -y)`.
- Feature id prefixes: `bldg-`, `parcel-`, `tree-`, `osm-way-`, `osm-node-`, `osm-relation-`, `stop-`, `mhc-`.
- Generated files (`public/data/*`, `layers/catalog.json`) are committed. Regenerate them with `npm run bake`; never hand-edit them.
- Update `PROGRESS.md` when you finish a stage.

## Build and serve

Use the commands above. For a production build, run `npm run build`, then `npm run preview` and open http://127.0.0.1:4173/.

Projects and posts that inspired Open Brookline are listed in [SOURCES.md](SOURCES.md).

## News Owl

- Run `npm run news -- --report` to refresh and inspect publisher matches. Keep feed descriptions in memory only. Fix matching rules in `scripts/lib/news.mjs` and regenerate the snapshot and both catalogs together.
- Keep `loadNews()` independent of town loading and publisher requests out of the viewer. Preserve the offline fallback and the street controls while reading.
- `npm run verify` includes offline feed and flight checks. After building, run `node scripts/verify_owl.mjs` for browser and performance checks. Keep review captures local.
