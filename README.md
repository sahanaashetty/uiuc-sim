# Walk the Map

Walk through a real place in first person, built in 3D from OpenStreetMap data. It opens on the UIUC Main Quad with no setup. You can also search for any address and walk a ~1 km² area around it.

Everything is generated from the map data, so it works for any place:
- **Buildings:** facades with windows lined up to floors, chosen by material and use. They have a stone base, a cornice and parapet, and doors at mapped entrances. Roofs follow `roof:shape` (hipped, pyramidal, domes) and have textured shingles or membranes and rooftop units. Windows light up at night.
- **Trees:** each OSM tree point gets a trunk, limbs and leaf clusters, with its shape and color based on the genus (oaks spread, conifers are conical).
- **Ground:** painted lawns with mowing stripes; asphalt, concrete and paver textures; curbs, lane lines, crosswalks and sidewalk joints.
- **Street furniture:** benches, lamps, bins, bike racks, bus stops, hydrants, signals and flagpoles, plus hedges, walls and fences.
- **Sky and light:** a sky with drifting clouds, and stars at night. The sun casts real shadows near you and baked shadows in the distance. Haze matches the horizon.

Three.js, plain JavaScript and Vite. Everything runs in the browser.

## Quick start

```sh
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (Node's built-in runner)
npm run build      # static site in dist/
```

## Controls

| Desktop | Touch |
| --- | --- |
| `W` `A` `S` `D` walk, `Shift` sprint | Left stick walks; push it all the way to run |
| Mouse looks (click the view to capture the pointer); arrow keys also turn and look | Drag anywhere else to look |
| `F` fly/overview, then `Space`/`E` up and `C`/`Q` down | Fly button, then ▲ ▼ |
| `N` day/night, `/` search, `Esc` menu, `` ` `` FPS counter | Toolbar buttons |

Search finds a building in the current area first, and you land facing it (try "Altgeld"). If nothing matches, it geocodes the text as a place or address and loads that area. **Copy link** shares your exact spot and heading.

## How it works

```
search text ─▶ Nominatim (lat/lon) ─▶ Overpass (OSM ways in a 1 km bbox) ─┐
                                                                          ├─▶ process.js ─▶ area JSON ─▶ three.js scene
preloaded place ─▶ public/data/<id>.json (baked by scripts/bake.mjs) ─────┘
```

| File | What it does |
| --- | --- |
| [src/osm/process.js](src/osm/process.js) | The shared pipeline. Builds the Overpass query, projects lat/lon to local meters (equirectangular around the center), joins multipolygon rings, simplifies shapes (Douglas–Peucker) and drops slivers. Picks heights: `height`, then `building:levels` × 3.5 m, then a default of 3 levels. The bake script and live search both use it. |
| [src/scene/world.js](src/scene/world.js) | Builds the scene for an area from the modules below. Everything is merged into a few meshes per material, so the whole Quad is about 25 draw calls. |
| [src/scene/buildings.js](src/scene/buildings.js) | Banded walls with facade textures repeated a whole number of times per wall, so windows line up with floors. Roofs, doors and rooftop units. Simple 3D Buildings parts (towers, domes) are drawn over their outlines. Also builds an invisible extrusion used to pick building names. |
| [src/scene/ground.js](src/scene/ground.js) | One plane with a canvas-painted texture of every mapped area. A shader adds real-scale grain per surface (grass, asphalt, concrete, pavers) and baked shadows. Roads and paths are crisp geometry on top. Ground layers draw in a fixed order with depth testing off, so they never z-fight. |
| [src/scene/trees.js](src/scene/trees.js) | Bark-textured trunks and limbs, plus leaf clusters as camera-facing, alpha-tested cards. The same trick runs in the shadow pass, so crowns cast leafy shadows. |
| [src/scene/props.js](src/scene/props.js) | Street furniture turned to face the nearest path or road, plus hedges, walls and fences. Lamps glow at night. |
| [src/scene/sky.js](src/scene/sky.js) | The sky shader, fog, sun and hemisphere light. The shadow map only re-renders when you've moved a few meters, snapped to whole texels. |
| [src/scene/textures.js](src/scene/textures.js), [geo.js](src/scene/geo.js) | Textures drawn on canvas at load time, so the app ships no image files. A small geometry toolkit: polygon offsets, insets for roofs, and tubes. |
| [src/collision.js](src/collision.js) | 2D collision: the player is a circle. Walls (footprint edges, benches, fences, hedges) are segments and tree trunks and poles are circles, all in a spatial grid. Movement is broken into small steps so sprinting can't pass through walls. Also finds open ground to spawn on and a viewpoint for each building. |
| [src/controls/player.js](src/controls/player.js) | First-person movement: pointer lock (drag-to-look if the lock is refused), keyboard, touch joystick, sprint and fly mode. |
| [src/hud/](src/hud/) | Minimap (north-up, click it to zoom) and the building name label (raycast from the crosshair or the mouse). |
| [src/data/source.js](src/data/source.js) | Loads preloaded places, geocodes (rate-limited to 1 request/s) and fetches from Overpass with fallback between servers. Results are cached in IndexedDB. |

### Area data format

Coordinates are in meters: `x` is east, `z` is south. Rings are flat `[x0, z0, x1, z1, …]` arrays.

```js
{
  version: 2, name, center: { lat, lon }, size, spawn: { x, z, yaw },
  buildings: [{ id: 'way/123', name, h, min?, canopy?, outer: [...], holes?: [[...]],
                use?, mat?, col?, roof?, roofCol?, roofMat?, roofH?, floors?, hasParts? }],
  parts:     [/* building:part shapes, same fields, plus over? (drawn over a visible outline) or roofOnly? */],
  areas:     [{ kind: 'grass' | 'pitch' | 'shrub' | 'wood' | 'farmland' | 'sand' | 'dirt' | 'parking' | 'paved' | 'water', outer, holes?, surface? }],
  lines:     [{ kind: 'road' | 'service' | 'path' | 'cycle' | 'steps' | 'crossing', w, pts: [...], cls?, oneway?, lanes?, style? }],
  trees:     [[x, z, form, height, crownRadius, tint]],   // forms: oval, spreading, vase, columnar, small, conical
  props:     [[x, z, kind, yaw, extra]],                   // kind indexes PROP_KINDS in process.js
  doors:     [[x, z, nx, nz, main]],                       // on the wall, facing out
  barriers:  [{ kind: 'hedge' | 'wall' | 'fence' | 'retaining_wall', h, pts }],  // gaps cut where paths cross
}
```

## Adding a preloaded place

1. Copy [places/uiuc-quad.json](places/uiuc-quad.json). Set the center, a spawn point with a `lookAt`, and any height `overrides` (keyed by OSM name or `way/<id>`).
2. Run `node scripts/bake.mjs places/<id>.json`. It prints stats such as how many heights came from tags and how many from the default.
3. Add the place to `PRELOADED` in [src/data/source.js](src/data/source.js) and add a button in [index.html](index.html).

## Deploying

`npm run build` produces a static site with relative paths, so `dist/` works on GitHub Pages, Netlify or Vercel, including from a subfolder. Live search calls Nominatim and Overpass directly from the browser. A sandboxed page (such as a Claude artifact) can't make those calls, but the preloaded Quad still works there.

## Status against the PRD

| | Status |
| --- | --- |
| M1: baked Quad, extrusion, WASD, collision | Done |
| M2: labels, minimap, mobile joystick, day/night, attribution | Done |
| M3: live search with caching | Works, but slow (see below) |
| F10 shareable links | Done (`#place=…&at=lat,lon,heading`) |
| Quad payload | 277 KB (budget is 5 MB) |
| ≥ 90% of Quad buildings with a footprint and plausible height | Met. But 74% use the 10.5 m default because OSM has no height or levels tags for them. |
| 60 fps desktop / 30 fps mobile | **Not measured on real hardware yet.** Press `` ` `` to show FPS. |
| Live load under 10 s | **Not met with public servers.** Overpass took 20–50 s in testing (Dec 2026). Repeat visits load from cache. |

## Known limitations and next steps

- **Live load speed** depends on the free public Overpass servers. To hit the 10 s goal: put a small caching proxy in front of Overpass, self-host Overpass, or move to vector tiles (M4).
- **Heights are approximate.** Most campus buildings use the default. The Altgeld Hall override is an estimate; its chime tower comes from OSM. Overrides in the place file are the way to fix specific buildings.
- **Facades are generic.** Styles are picked from tags and a stable random choice, not from photos, so buildings look plausible but not exact. Complex footprints get flatter hipped roofs, because the roof is made by insetting the outline.
- **Phones** get smaller textures and shadow maps, fewer leaf cards, no anti-aliasing and a wider field of view.
- **Flat ground only.** Terrain is an M4 item.
- Debug handle: open the page with `?debug` to get `window.__app`, which the automated checks use.

## Data and license

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the [ODbL](https://opendatacommons.org/licenses/odbl/). The credit is shown on screen at all times. Geocoding is by [Nominatim](https://operations.osmfoundation.org/policies/nominatim/), used lightly and cached. Map data queries go through the [Overpass API](https://overpass-api.de/).
