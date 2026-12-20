# Walk the Map

Walk through a real place in first person, built in 3D from OpenStreetMap data. It opens on the UIUC Main Quad with no setup. You can also search for any address and walk a ~1 km² area around it.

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
| [src/scene/world.js](src/scene/world.js) | Extrudes footprints (courtyards become holes) into **one merged mesh**. Ground layers (grass, water, roads, paths) are flat meshes drawn in a fixed order with depth testing off, so they never z-fight. The whole Quad is 12 draw calls. |
| [src/collision.js](src/collision.js) | 2D collision: the player is a circle and walls are footprint edges in a spatial grid. Movement is broken into small steps so sprinting can't pass through walls. Also finds open ground to spawn on and a viewpoint for each building. |
| [src/controls/player.js](src/controls/player.js) | First-person movement: pointer lock (drag-to-look if the lock is refused), keyboard, touch joystick, sprint and fly mode. |
| [src/hud/](src/hud/) | Minimap (north-up, click it to zoom) and the building name label (raycast from the crosshair or the mouse). |
| [src/data/source.js](src/data/source.js) | Loads preloaded places, geocodes (rate-limited to 1 request/s) and fetches from Overpass with fallback between servers. Results are cached in IndexedDB. |

### Area data format

Coordinates are in meters: `x` is east, `z` is south. Rings are flat `[x0, z0, x1, z1, …]` arrays.

```js
{
  name, center: { lat, lon }, size, spawn: { x, z, yaw },
  buildings: [{ id: 'way/123', name, h, min?, canopy?, outer: [...], holes?: [[...]] }],
  areas:     [{ kind: 'grass' | 'shrub' | 'pitch' | 'paved' | 'water', outer, holes? }],
  lines:     [{ kind: 'road' | 'service' | 'path' | 'cycle' | 'steps', w, pts: [...] }],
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
| Quad payload | 208 KB (budget is 5 MB) |
| ≥ 90% of Quad buildings with a footprint and plausible height | Met. But 74% use the 10.5 m default because OSM has no height or levels tags for them. |
| 60 fps desktop / 30 fps mobile | **Not measured on real hardware yet.** Press `` ` `` to show FPS. |
| Live load under 10 s | **Not met with public servers.** Overpass took 20–50 s in testing (Dec 2026). Repeat visits load from cache. |

## Known limitations and next steps

- **Live load speed** depends on the free public Overpass servers. To hit the 10 s goal: put a small caching proxy in front of Overpass, self-host Overpass, or move to vector tiles (M4).
- **Heights are approximate.** Most campus buildings use the default. The Altgeld Hall override is an estimate, and its bell tower isn't modeled. Overrides in the place file are the way to fix specific buildings.
- **Flat ground only.** Terrain is an M4 item.
- Debug handle: open the page with `?debug` to get `window.__app`, which the automated checks use.

## Data and license

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the [ODbL](https://opendatacommons.org/licenses/odbl/). The credit is shown on screen at all times. Geocoding is by [Nominatim](https://operations.osmfoundation.org/policies/nominatim/), used lightly and cached. Map data queries go through the [Overpass API](https://overpass-api.de/).
