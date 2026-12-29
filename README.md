# Walk the Map

Walk through a real place in first person, built in 3D from OpenStreetMap data. It opens on the UIUC Main Quad with no setup, and from there you can walk to the Engineering campus, along Campustown's Green Street, to the Armory, the ARC and the Ikenberry residence halls. You can also search for any address and walk a ~1 km² area around it.

Everything is generated from the map data, so it works for any place:
- **Buildings:** facades with windows lined up to floors, chosen by material and use. They have a stone base, a cornice and parapet, and doors at mapped entrances. Roofs follow `roof:shape` (hipped, pyramidal, domes) and have textured shingles or membranes and rooftop units. Windows light up at night. At UIUC, most heights are measured from the state's LiDAR survey.
- **Walk-through passages:** where a path runs through a building, the ground floor is open there and you can walk through, with the floors above still overhead. The four Ikenberry halls (Hopkins, Snyder, Scott and Weston) stand on columns with open passages into their courtyards, which have lawns, trees and windows on every side.
- **Landmarks:** a place file can describe what specific buildings really look like. At UIUC, about 60 buildings have a look researched from photos and Wikipedia: wall style, roof shape and material, dormers, chimneys, and features such as Foellinger Auditorium's dome and portico, Altgeld Hall's chime tower and turret, and the Illini Union's cupola. More than 40 of them also have their walls drawn floor by floor from photos: the real window shapes and groupings (round-arched triples, paired sashes, three-light bays), stone or brick arches over them, rough stone ground floors, terra cotta panels and sill courses. Their entrances are modelled too: Noyes Laboratory's rusticated arch with its inscription panel and round shafts, Altgeld Hall's arched doorway under its gable, Foellinger's three arched doors behind the columns, and the Natural History Building's gabled end pavilions on Green Street and limestone gable on Mathews Avenue. On the Engineering campus, Grainger Engineering Library has its two pavilions (diamond-pattern brick, three arches, lunette windows, steep metal roofs, chimneys) and curved middle wing with porch and skylight, and the Campus Instructional Facility has its brick piers, glass base and curtain walls, black steel columns and thin roof slab. West of the Quad, the Armory's drill hall is a true curved vault 29.5 m high inside its two-story brick base, The Tower at Third is a ten-sided, 20-story tower on a podium, the ARC has its white barrel canopy on two round columns, and the Ikenberry halls have their bands of windows between dark brick stair towers.
- **Creeks:** open waterways are cut into the ground as channels with stepped limestone terraces and grass ledges, concrete walls with steel struts, or grassy banks. They have rippling water, culvert mouths where the creek goes underground, and footbridges with railings. Boneyard Creek uses the terraces on the Engineering campus and concrete in Urbana.
- **Storefronts:** mapped shops, cafés and restaurants get a glass shopfront, a coloured awning and a name sign on the wall facing the street. You can see a room behind the glass, and it lights up at night. Sidewalks along shopping streets are paved out to the storefronts, as on Green Street, where the bake also fills in what OSM leaves out: unnamed storefronts, glass bus shelters, trees in grates, lamps with banners, meters, planters and news boxes.
- **Trees:** each OSM tree point gets a trunk, limbs and leaf clusters, with its shape and color based on the genus (oaks spread, conifers are conical).
- **Ground:** painted lawns with mowing stripes; asphalt, concrete and paver textures; curbs with ramps, lane lines, turn lanes, stop bars at signals, bike lanes, crosswalks (including the diagonal one at Green and Wright) and sidewalk joints.
- **Street furniture:** benches, lamps, bins, bike racks, bus stops, hydrants, signals and flagpoles, plus hedges, walls and fences.
- **Sky and light:** a sky with drifting clouds, and stars at night. The sun casts real shadows near you and baked shadows in the distance. Haze matches the horizon. Press `N` to go from day to golden hour (a low, warm sun with long shadows) to night.
- **Render styles:** three looks, switched instantly with `1` `2` `3` or the buttons under the minimap. The choice is remembered.
  - **Realistic:** the detailed look, with photo-like textures. Its tone curve keeps the colour of brick and slate in shade (a gentler version of Khronos PBR Neutral), and roofs pick up the sky's colour at grazing angles, as slate does.
  - **Painterly:** a hand-painted storybook campus. It opens on a clear fall morning whatever the date, and has a season control of its own in the menu (Fall, Summer or Spring); leaving it brings back the time and weather you had. Trees are crowns of pointed leaves lit as one round mass, with a sunny side, a cool shady side, and leaves that glow with the sun behind them. The lawns drift between four greens, with swaying grass of uneven height and beds of flowers. Sculpted clouds sit low around the horizon, and cloud shadows drift over the ground. Brick and stone are laid in broad brushed patches, earthier near the ground and sun-faded at the top, with worn light corners. Shade always has a colour: teal and blue by day, lavender at golden hour. At night, lamps light the ground, walls and leaves around them, and lit windows glow amber.
  - **Life-sim:** a clean, cheerful dollhouse look. It has pastel colours, soft shading in corners and along edges, gentle shadows, rounded tree canopies, planters by doors, puffy rain and big fluffy snowflakes.
  - In both painted styles, trees have seasons (fresh greens and blossom in spring, orange and red in fall) and darken in rain. Life-sim goes by the date, Painterly by its season control. In Painterly, broadleaf trees go bare under snow.
- **Weather:** Clear by default. **Live** mirrors the real current weather at the place (falling snow, snow on roofs and lawns, rain and wet ground, overcast, fog, thunderstorms with lightning). Presets let you try each one. Press `R` to switch between Clear and Live.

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
| `W` `A` `S` `D` walk, `Shift` run, `Space` jump | Left stick walks; push it all the way to run. Jump button |
| Mouse looks (click the view to capture the pointer); arrow keys also turn and look | Drag anywhere else to look |
| `F` fly/overview, then `Space`/`E` up and `C`/`Q` down | Fly button, then ▲ ▼ |
| `1` `2` `3` render style (`V` cycles), `N` day, golden hour, night, `R` weather (Clear or Live), `/` search, `Esc` menu, `` ` `` FPS counter | Style buttons under the map, toolbar buttons |

Walking is 3.5 m/s, running 25 m/s, and flying 35 m/s (300 m/s with `Shift`). A jump clears about 1.1 m, enough for benches and low walls. **Move speed** in the `Esc` menu scales all of them from 0.5× to 20× and is remembered.

### Weather

The **Weather** choices in the `Esc` menu are Clear (the default), Live, and presets: Cloudy, Rain, Storm, Snow and Fog. The choice is remembered.

**Live** asks [Open-Meteo](https://open-meteo.com/) (free, no key) for the current weather at the area's center, and refreshes every 10 minutes while the app is open, or when you come back to the tab. The place name shows what it found, such as "Live: Light snow, 28°F", and the on-screen credits add Open-Meteo. Falling snow only settles on the ground when it's near or below freezing; snow already on the ground shows whatever the temperature. If the weather service can't be reached, it falls back to Clear and says so.

Weather changes the sky, light, fog and every surface: snow on roofs, lawns and treetops (roads and paths are plowed), darker wet ground that reflects the sky in rain, and leaves that sway more in wind. Each render style has its own sky colours for each kind of weather. **Reduce motion** hides falling rain and snow, but the ground and sky still show the weather.

Search finds a building in the current area first, and you land facing it (try "Altgeld"). If nothing matches, it geocodes the text as a place or address and loads that area. **Copy link** shares your exact spot and heading.

## How it works

```
search text ─▶ Nominatim (lat/lon) ─▶ Overpass (OSM ways in a 1 km bbox) ─┐
                                                                          ├─▶ process.js ─▶ area JSON ─▶ three.js scene
preloaded place ─▶ public/data/<id>.json (baked by scripts/bake.mjs) ─────┘
```

| File | What it does |
| --- | --- |
| [src/osm/process.js](src/osm/process.js) | The shared pipeline. Builds the Overpass query (a square, or a preloaded place's `bbox` or `extend` strips), projects lat/lon to local meters (equirectangular around the center), joins multipolygon rings, simplifies shapes (Douglas–Peucker) and drops slivers. Picks heights: `height`, then a LiDAR measurement (preloaded places only), then `building:levels` × 3.5 m, then a typical count for the building type or 3 levels. Halls mapped twice, each on its own and as one group, are drawn once. Bus shelters mapped as small buildings become the stop's glass shelter. A shop, café or bar mapped on its own building gets a storefront on the side facing the nearest street (not an alley). Places a place file's signs on their walls. The bake script and live search both use it. |
| [src/osm/passages.js](src/osm/passages.js) | The shape of a passage through a building: which stretches of wall it opens, its side walls, floor and columns. The bake, the renderer and the collider all use it, so what looks open is what you can walk through, and nothing else is. |
| [src/osm/streets.js](src/osm/streets.js) | Street detail worked out at bake time: bike lanes from cycleway tags, crosswalks trimmed to the curbs, storefronts that fill a wall, and curb furniture on the streets a place file lists. [hash.js](src/osm/hash.js) makes every choice depend only on position, so a re-bake gives the same street. |
| [scripts/heights.mjs](scripts/heights.mjs) | Measures building heights from airborne LiDAR: median roof height, eave, ridge and roof slope inside each footprint, and the separate blocks of a podium and tower. Mapped `building:part`s are measured on their own, and a part that is nearly all under another is left to its floor count. |
| [scripts/visibility.mjs](scripts/visibility.mjs) | Walks a place's `routes` and ranks buildings by how much of the view they fill, to show which plain ones to research next. |
| [src/scene/world.js](src/scene/world.js) | Builds the scene for an area from the modules below. Everything is merged by material, and the bigger layers are split into 160 m tiles so tiles out of view are skipped. Drops trees, props and fence pieces that fall inside a creek. |
| [src/scene/buildings.js](src/scene/buildings.js) | Banded walls with facade textures repeated a whole number of times per wall, so windows line up with floors. A researched facade (`facade`, below) gets its own texture, stretched once from the plinth to the cornice. Hipped, gabled, mansard and pyramidal roofs, vaults and domes, with a sky sheen at grazing angles in Realistic; dormers, chimneys, belt courses, quoins, eaves, doors and rooftop units. A building's `look` (see below) overrides the generic choices. Simple 3D Buildings parts (towers, domes) are drawn over their outlines. Passages are cut out of the ground floor and get side walls, a lit ceiling, paving and columns. Also builds an invisible extrusion used to pick building names. |
| [src/scene/features.js](src/scene/features.js) | Architectural features placed from place files: porticos (Ionic, Doric, Corinthian or square columns, pediments, balustrades), towers with belfries, pinnacles and corner shafts, turrets, cupolas, gables (optionally on a projecting front with its own facade), arched entrances (in plain stone or textured masonry, with voussoirs, an inscription panel and shafts), lunette windows, arcades, roof skylights, freestanding columns, lamp pylons, bands, steel portal frames round an entrance, roof-deck pergolas, stacks of balconies, flat canopies, round columns and steps. Each attaches to the wall facing a compass side, nearest a given point. |
| [src/scene/vault.js](src/scene/vault.js) | Curved roofs swept along a building's long axis, built from true arcs with smooth normals, raised ribs and closed gable ends (optionally with a big arched window), and gabled roofs. |
| [src/scene/water.js](src/scene/water.js) | Creek channels: plans each open waterway (centerline, water width from the mapped water area, bank profiles, opening outline, bridge decks, collision walls), then builds it. The ground is a flat plane that writes no depth, so the channel's below-ground faces keep only pixels whose line of sight reaches ground level inside the opening, using a small mask texture per channel. |
| [src/scene/shops.js](src/scene/shops.js) | Storefronts: glass, bulkheads, mullions, awnings and signs painted into one text atlas. Colours are picked from the name, not copied from brands. Also a place file's researched signs (panels, boxes, cut-out letters, shields, round signs, blade signs that stick out from the wall), painted into a second atlas and lit at night. |
| [src/scene/styles.js](src/scene/styles.js), [post.js](src/scene/post.js) | Render styles, and Realistic's tone curve. Each style has a palette that tints the ground, buildings, trees and lamps, and a shading patch for every material: banded light, brushed colour from world-space noise, and haze that loses saturation with distance. It also sets one full-screen pass, which adds a rim light where an edge meets the sky, soft occlusion and edge highlights from the depth buffer, bloom, colour grading with a pastel lift, a vignette and tilt-shift. Realistic skips the pass. |
| [src/scene/painterly.js](src/scene/painterly.js) | What Painterly's shaders share: the season's four lawn colours (used by the grass and the ground alike, so they always match), the light and shade on leaves, drifting cloud shadows, the painted variation on brick and stone, and lamplight. Each 4 m square of ground lists the four lamps that light it best, so hundreds of lamps cost no more than four. The other styles skip all of it. |
| [src/scene/crowns.js](src/scene/crowns.js) | Painterly's tree crowns: cards of leaves scattered over each crown and shaded as if every leaf sat on one ball. Distant crowns draw fewer, larger cards. |
| [src/scene/clouds.js](src/scene/clouds.js) | Painterly's clouds, sculpted from thousands of overlapping spheres into a panorama that stores which way each surface faces, so one texture works for any sun. A [worker](src/scene/clouds.worker.js) builds it, so switching style doesn't freeze. |
| [src/scene/grass.js](src/scene/grass.js) | Painterly's grass field: square chunks of blades around you, drawn only where they are in view and thinner with distance. Each blade's position, height and sway come from a hash of its world cell, on the GPU, and its colour from the ground under it. Blades grow only on lawns, lie down under snow and lean with the wind. |
| [src/scene/ground.js](src/scene/ground.js) | One plane over the area's bounds with a canvas-painted texture of every mapped area. A shader adds real-scale grain per surface (grass, asphalt, concrete, pavers) and baked shadows. Roads and paths are crisp geometry on top. Ground layers draw in a fixed order with depth testing off, so they never z-fight. |
| [src/scene/trees.js](src/scene/trees.js) | Bark-textured trunks and limbs, plus leaf clusters as camera-facing, alpha-tested cards. The same trick runs in the shadow pass, so crowns cast leafy shadows. In Life-sim, crowns are instead lumpy, swaying foliage blobs, and in Painterly the leafy crowns of crowns.js; in both, conifers are stacked cones. They are grouped into one instanced mesh per 160 m tile, so tiles out of view are skipped. |
| [src/scene/props.js](src/scene/props.js) | Street furniture turned to face the nearest path or road, plus hedges, walls and fences. Lamps glow at night. Life-sim adds a planter on each side of every mapped door. |
| [src/scene/sky.js](src/scene/sky.js) | The sky shader, fog, sun and hemisphere light, for each style at day, golden hour and night. The shadow map only re-renders when you've moved a few meters, snapped to whole texels. Weather moves the sky and clouds toward the style's colours for that weather, dims the sun and shadows, thickens the fog and flashes lightning. A new sun direction (golden hour) re-bakes the ground's distant shadows. |
| [src/scene/weather.js](src/scene/weather.js) | Weather states (presets and Open-Meteo's current weather mapped from WMO codes), a few shared shader uniforms that every material reads (snow cover, wetness, overcast, wind), and rain and snow: a few thousand streaks and flakes in a box that follows the camera, moved entirely on the GPU. |
| [src/scene/textures.js](src/scene/textures.js), [geo.js](src/scene/geo.js) | Textures drawn on canvas at load time, so the app ships no image files. Includes five historic facade styles drawn from photos of the Quad, one-off facades for Grainger and the CIF, and the drawing of researched facades (`facade` recipes) from a place file. A small geometry toolkit: polygon offsets, insets for roofs, and tubes. |
| [src/collision.js](src/collision.js) | 2D collision: the player is a circle. Walls (footprint edges, benches, fences, hedges) are segments and tree trunks and poles are circles, all in a spatial grid. A passage leaves a gap in the footprint's edges and adds its own side walls and columns. Movement is broken into small steps so sprinting can't pass through walls. Also finds open ground to spawn on and a viewpoint for each building. |
| [src/controls/player.js](src/controls/player.js) | First-person movement: pointer lock (drag-to-look if the lock is refused), keyboard, touch joystick, sprint and fly mode. |
| [src/hud/](src/hud/) | Minimap (north-up, click it to zoom) and the building name label (raycast from the crosshair or the mouse). |
| [src/data/source.js](src/data/source.js) | Loads preloaded places, geocodes (rate-limited to 1 request/s) and fetches from Overpass with fallback between servers. Results are cached in IndexedDB. |

### Area data format

Coordinates are in meters: `x` is east, `z` is south. Rings are flat `[x0, z0, x1, z1, …]` arrays.

```js
{
  version: 2, name, center: { lat, lon }, size, bbox?, extend?, bounds: [minX, minZ, maxX, maxZ], spawn: { x, z, yaw },
  buildings: [{ id: 'way/123', name, h, min?, canopy?, outer: [...], holes?: [[...]],
                use?, mat?, col?, roof?, roofCol?, roofMat?, roofH?, eave?, floors?, hasParts?, look?,
                hFrom?,                                    // 'default' when the height is a guess
                passages?: [{ a, b, w, h, pa?, pb?, col?, rows?, jamb?, back? }] }], // openings from a: [x, z] to b, w wide, h high; pa, pb: [width, depth] porches; col, rows: columns; jamb: plain wall beside it; back: a niche's back wall
  parts:     [/* building:part shapes, same fields, plus over? (drawn over a visible outline) or roofOnly? */],
  areas:     [{ kind: 'grass' | 'pitch' | 'shrub' | 'wood' | 'farmland' | 'sand' | 'dirt' | 'parking' | 'paved' | 'water', outer, holes?, surface? }],
  lines:     [{ kind: 'road' | 'service' | 'path' | 'cycle' | 'steps' | 'crossing', w, pts: [...], cls?, oneway?, lanes?, style?, surface?,
                bike?: [left, right], ramps? }],           // bike: 1 a painted lane, 2 shared; ramps: [x, z, dx, dz, …] at a crosswalk's ends
  trees:     [[x, z, form, height, crownRadius, tint]],   // forms: oval, spreading, vase, columnar, small, conical
  props:     [[x, z, kind, yaw, extra]],                   // kind indexes PROP_KINDS in process.js
  doors:     [[x, z, nx, nz, main]],                       // on the wall, facing out; main: 1 with a canopy, 2 double doors inside a passage
  barriers:  [{ kind: 'hedge' | 'wall' | 'fence' | 'retaining_wall', h, pts }],  // gaps cut where paths cross
  waterways: [{ kind: 'stream' | 'river' | 'canal' | 'ditch' | 'drain', pts, tunnel?, name?, width?, channel? }],
  bridges:   [{ outer }],                                  // man_made=bridge outlines
  shops:     [[x, z, nx, nz, width, name, kind, top]],     // storefront on the wall facing the street; kind: food | bar | bank | shop; name '' for an unnamed one; top: the wall's height
  signs:     [{ p: [x, z], n: [nx, nz], y, w, h, d, text, shape?, bg?, fg?, accent?, font?, sizes?, emblem?, two? }],  // from place files; y is the bottom
}
```

## Adding a preloaded place

1. Copy [places/uiuc-quad.json](places/uiuc-quad.json). Set the center and a spawn point with a `lookAt`. To map something other than the square, set `bbox`: `[south, west, north, east]` in degrees. The center stays the origin, so moving the edges never moves anything already placed. (`extend` adds strips to the square instead: rectangles `[minX, minZ, maxX, maxZ]` in local meters.)
2. Optionally add `defaults` (a look for every building of an OSM `building=*` type) and `overrides` (keyed by OSM name or `way/<id>`) to fix heights and describe landmarks. See below.
3. Run `node scripts/bake.mjs places/<id>.json`. It prints stats such as how many heights came from tags and how many from the default. `--save-raw <file>` keeps the Overpass answer, and `--raw <file>` bakes from it without asking the servers again.
   - In Illinois' Champaign County, run `node scripts/heights.mjs places/<id>.json --raw <file>` first to measure heights from LiDAR into `places/<id>.heights.json`, which the bake reads.
4. Optionally list walking `routes` (`{ "name", "pts": [[x, z], …] }`) and run `node scripts/visibility.mjs places/<id>.json` to see which buildings without a look fill the most view.
5. Add the place to `PRELOADED` in [src/data/source.js](src/data/source.js) and add a button in [index.html](index.html).

Two more optional keys add what OSM leaves out. Mark anything you make up with a `note`.

- `streets`: curb furniture and unnamed storefronts along the streets in `names`, inside the rectangle `within`. `fronts` is the rectangle where storefronts fill the walls, `shelters` puts a glass shelter at every mapped bus stop, and `width` is the street's width in meters, curb to curb, where the mapped lanes give a different one along it.
- `extra`: single things in local meters. `areas` `{ kind, outer, surface }`, `lines` `{ kind, w, pts }`, `barriers` `{ kind, h, pts }`, `trees` `[x, z, form, height, crownRadius, tint]`, `props` `[x, z, kind, yaw°]` (leave out the yaw to face the nearest path) and `entrances` `[x, z, main]`.

### Building looks

An override can set `levels`, `height`, `min` (height of the underside), `name`, `outline` (a list of `[x, z]` that replaces the outer ring; courtyards stay), `doors: false` (leaves out its mapped entrances) or `skip`, plus any look key. Key it by OSM `name` or by id (`way/<id>`, `relation/<id>`); a building that only has an address has to use its id. It can also add `parts`: a list of `{ "outer": [[x, z], …], "height", "min" }` plus look keys, which replace the outline, for buildings whose wings differ (Grainger's pavilions and middle wing). A waterway's override can set `channel` to `terraced`, `concrete` or `natural`. Before giving a building a height, check whether OSM already maps it with taller `building:part`s: a part lower than its outline's new height is dropped as hidden. Parts may touch or run into each other, but two walls facing the same way in one plane flicker (a test on the baked map checks for that). Coordinates are local meters (`x` east, `z` south); to find a spot, open the page with `?debug`, stand there, and type `__app.player.pos` in the browser console. A mapped `building:material` tag beats a type default, and an override beats both.

```jsonc
"Foellinger Auditorium": {
  "height": 16.5, "wall": "classical", "floors": 2, "plinth": 1.6, "belts": [11.4],
  "features": [
    { "type": "portico", "side": "N", "columns": 6, "order": "ionic", "width": 19, "height": 9.6, "antae": 2.2 }
  ]
}
```

| Key | What it sets |
| --- | --- |
| `wall` | Facade style: `brick`, `buff`, `stone`, `concrete`, `glass`, `housing`, `industrial`, the historic `georgian`, `classical`, `romanesque`, `victorian`, `rubble`, or the one-off `diaper`, `graingerBase`, `grainger` (Grainger) and `brickPier`, `curtain` (CIF) |
| `facade` | The building's walls described floor by floor from photos, in place of `wall` (see below) |
| `sides` | A different wall style per side, e.g. `{ "N": "brickPier", "S": "brickPier" }`, or a `facade` recipe for that side |
| `tint`, `trim` | Wall tint and trim color |
| `wallTop`, `floors` | Height where the walls stop and the roof starts; floors drawn on the walls |
| `plinth`, `plinthColor`, `base` | Stone plinth height; a ground storey in another style, e.g. `{ "h": 4.6, "wall": "rubble" }` |
| `belts`, `quoins`, `cornice`, `eave` | Stone belt courses at given heights, corner quoins, a cornice band, or an overhanging eave `{ "overhang", "h", "color", "band" }` (`band`: height of the frieze under it, 0 for none) |
| `roof`, `roofH`, `run`, `roofColor`, `roofMaterial`, `roofSimplify` | Roof shape (`hipped`, `gabled`, `mansard`, `pyramidal`, `dome`, `vault`, `flat`), height, how far the slope runs in from the eave, color or material (`slate`, `grey-slate`, `green-slate`, `red-tile`, `copper` or hex), `metal` for a standing-seam roof, and how much to straighten small jogs in the outline first |
| `parapet` | `false` for walls that stop flush, with no parapet |
| `dormers`, `chimneys`, `dome` | Dormers `{ "spacing", "w", "h", "align" }` (`align` puts one over each whole bay); chimneys `{ "count" }` or `{ "at": [[x, z], …], "w", "d", "h", "pots" }` (`"pots": 0` for a brick penthouse); dome `{ "ribs", "ring", "lantern" }` |
| `features` | A list of `portico`, `tower`, `turret`, `cupola`, `gable`, `arch`, `chimneys`, `lunette`, `arcade`, `skylight`, `posts`, `pylons`, `band`, `portal` (a steel frame round an entrance: `width`, `height`, `size`, `out`), `pergola` (`at`, `w`, `d`, `h`, `base`, `spacing`), `balconies` (`w`, `d`, `y0`, `every`, `n`, `color`, `rail`), `canopy` (`w`, `d`, `y`, `h`), `columns` (`at`: a list of points, `r`, `h`) or `steps` (`w`, `d`, `h`, `stepWidth`, `rails`; higher than 1.2 m they block the way, because the ground is flat). Each takes `side` (`N`, `E`, `S`, `W`) and/or `at: [x, z]`; see [features.js](src/scene/features.js) for each type's options |
| `vault` | With `"roof": "vault"`: `rise`, `ribs` (their spacing), `endWalls` (`gable`, `hip` or `open` for a canopy), `endWindow` (`inset`, `sill`, `depth`, `bays`), `overhang`, `across`, and colors. Fits outlines close to a rectangle |
| `courtyard` | A `facade` recipe for the walls around a courtyard, or one per side, like `sides` |
| `passages` | Openings you can walk through (see below) |
| `signs` | Signs on the building: `text` (lines split by `\n`, relative line sizes in `sizes`), `shape` (`panel`, `box`, `letters`, `shield` or `round`), `y` (bottom), `w`, `h`, `d`, colors `bg`, `fg`, `accent`, `font` (`sans`, `serif`, `slab`, `condensed`) and, on a shield, `emblem: "lion"`. A sign goes on the wall facing `side` nearest `at`, `out` m in front of it. `blade: true` turns it to stick out from the wall; `free: true` stands it exactly at `at`, facing `facing`: a side, or a compass bearing in degrees |
| `shop` | `false` turns off the automatic storefront for a shop mapped on the building itself, so its `signs` can stand in |

Any key named `note` is ignored, so place files can say where a value came from.

#### Passages

Where OSM maps a path or road straight through a building as `tunnel=building_passage`, the bake opens the ground floor along it, using the way's `width` and `maxheight` if it has them (otherwise 3 m wide and high, or 4.5 by 3.6 m for a road). The wall above carries on, the opening gets side walls, paving and a ceiling with lamps, and trees and furniture are cleared from its mouths. The collider lets you through the opening but not through the wall beside it.

A place file's `passages` replace the ones OSM maps on that building. Hopkins Hall's east entrance is a porch on columns that narrows to a passage into the courtyard. Its north side is glazed and set back behind a row of columns, which is a passage with a `back`:

```jsonc
"passages": [
  { "from": [-867.15, 685.2], "to": [-880.4, 685.2], "width": 11.15, "height": 2.7, "porch": { "width": 20.9, "depth": 5 },
    "columns": 3.556, "rows": [[0.71, 5], [5.28, 3], [8.48, 3], [12.03, 3]] },
  { "from": [-899.2, 663.3], "to": [-899.2, 664.4], "width": 60.4, "height": 2.7, "columns": 3.556, "rows": [[0.3, 16]], "back": { /* a facade recipe */ } }
]
```

| Key | What it sets |
| --- | --- |
| `from`, `to` | The middle of the opening in the outside wall and in the courtyard (or far) wall. It runs a little past both, so walls at an angle open fully |
| `width`, `height` | Clear size in meters; height is 3 unless set |
| `porch`, `porchTo` | A wider porch at the `from` or `to` end: `{ "width", "depth" }` |
| `columns` | Spacing of the round columns across each end, leaving the middle clear |
| `rows` | Where the columns stand instead: `[u, n]` for each row, `n` columns `u` m in from `from` |
| `jamb` | Width of the bare wall on both sides of the opening, over any windows there |
| `back` | A `facade` recipe for a wall at `to`: a set-back ground floor rather than a way through |

#### Researched facades

A `facade` recipe draws one building's walls from photos of it. `bay` is the window spacing in meters. `floors` run from the bottom up and are scaled to fit between the plinth and the cornice. Each wall gets a whole number of bays, so window groups never get cut off at a corner. The Main Library's east front:

```jsonc
"facade": {
  "bay": 6.4, "wall": "flemish", "color": "#9b5d4c", "stone": "#e3dccd", "frame": "#f3f1eb",
  "floors": [
    { "h": 5.0, "win": "rect", "w": 1.7, "wh": 2.5, "sill": 1.3, "panes": [3, 4], "head": "keystone", "band": 0.35 },
    { "h": 8.0, "win": "arch", "w": 2.2, "wh": 5.4, "sill": 1.3, "panes": [4, 6], "head": "voussoir" },
    { "h": 2.5, "win": "none" }
  ]
}
```

| Key | What it sets |
| --- | --- |
| `wall`, `color` | Finish: `brick`, `flemish` (Flemish bond), `common` (multi-tone brick), `rough` (rock-faced stone), `ashlar`, `terracotta`, `block` (split-face concrete block), `plain`, `siding` (lap siding), `metal` (ribbed panels), `patch` (patchwork panels in the colors listed in `colors`) or `timber` (stucco with dark timbers in `accent`), and its color. A floor can change both |
| `stone`, `frame` | Trim color (heads, sills, bands) and window frame color |
| `bays` | Bays in the texture, 4 unless set. Use 1 for a one-off front, such as a gable's entrance pavilion |
| `ends`, `shortest` | Keeps the bays at their true width, with at least `ends` m of bare wall at both ends of each wall, and leaves walls shorter than `shortest` m bare, e.g. brick stair towers |
| `h`, `win` | Floor height; window kind `rect`, `arch` (round head), `seg` (segmental head) or `none` |
| `n`, `w`, `wh`, `gap`, `sill` | Windows per bay, their width and height, the gap between them, and the sill height above the floor |
| `head` | `keystone`, `stone`, `brick`, `cornice`, `surround`, `hood`, `voussoir`, `brickArch` or `none` |
| `panes`, `lights` | Panes across and down; or uneven panes, row by row from the top: `[{ "h", "w": [0.45, 1.5, 0.45], "screens": [0] }]`, where `screens` lists the panes with insect screens |
| `tint`, `blinds` | Glass color; a color for closed blinds behind it |
| `lit` | The share of the windows with a light on at night, 0.38 unless set. Use 1 for a glazed entrance hall |
| `hood`, `spandrel`, `pilasters` | A relieving arch over each window group; a panel from the window heads up to the next floor's sills (`spandrelUp`, m); piers between bays |
| `band`, `sillBand`, `panel` | A belt course at the floor's top (its height in m) or at its sills; on a `none` floor, a recessed panel `[w, h]` |
| `groups` | Several window groups in each bay instead of one, each with its own keys and an `offset` (m) from the bay's middle. `only` lists the bays of the texture a group is in, e.g. `[0, 2]` |
| `units` | Boxes that stand out of the wall in each bay, such as window air conditioners: `offset`, `sill`, `w`, `h`, `d`, `color`, `grille`, `only` |
| `strips` | Vertical strips of another finish up each bay: `offset`, `w`, `wall`, `color` or `colors`, and an `edge` color, e.g. The Rive's bays of green panels on grey siding |

A gable's `facade` gives a projecting front (`proud` > 0.2) its own recipe. With `"wall": "front"` the gable itself is built of that recipe's masonry. An `arch` with `"proud"` stands on such a front.

## Deploying

`npm run build` produces a static site with relative paths, so `dist/` works on GitHub Pages, Netlify or Vercel, including from a subfolder. Live search calls Nominatim and Overpass directly from the browser. A sandboxed page (such as a Claude artifact) can't make those calls, but the preloaded Quad still works there.

## Status against the PRD

| | Status |
| --- | --- |
| M1: baked Quad, extrusion, WASD, collision | Done |
| M2: labels, minimap, mobile joystick, day/night, attribution | Done |
| M3: live search with caching | Works, but slow (see below) |
| F10 shareable links | Done (`#place=…&at=lat,lon,heading`) |
| Area payload (1.7 × 1.6 km: the Quad, Engineering campus, Campustown, Armory, ARC and Ikenberry halls) | 880 KB, 196 KB gzipped (budget is 5 MB) |
| ≥ 90% of Quad buildings with a footprint and plausible height | Met. 87% of the 687 buildings have a height measured from LiDAR, 10% from tags, floor counts or the place file, and 3% (23) use the default. |
| 60 fps desktop / 30 fps mobile | **Not measured on real hardware yet.** Press `` ` `` to show FPS. |
| Live load under 10 s | **Not met with public servers.** Overpass took 20–50 s in testing (Dec 2026). Repeat visits load from cache. |

## Known limitations and next steps

- **Live load speed** depends on the free public Overpass servers. To hit the 10 s goal: put a small caching proxy in front of Overpass, self-host Overpass, or move to vector tiles (M4).
- **Heights are from 2020.** UIUC's LiDAR survey is from that year, so anything built since uses its floor count or a default. A place without LiDAR uses tags and defaults, so its heights are rougher. Some landmark heights are estimates from photos and published figures, such as Altgeld Hall's 132 ft tower.
- **Passages** are straight, with a flat ceiling. The Ikenberry halls follow University Housing's floor plans, but the four steps up and down in their middle passages are left out, because the ground is flat. You can't go inside buildings.
- **Buildings without a look are generic.** Their style comes from tags and a stable random choice, so they look plausible but not exact. Complex footprints get flatter hipped roofs, because the roof is made by insetting the outline.
- **Landmark looks are simplified.** A researched facade repeats one bay pattern around the whole building, so a side that really differs (a blank wall, a wing of another date) only changes if its side is described separately. Carvings and inscriptions are plain panels, and buildings without a recipe still use their style's shared windows. The sculpture on the Bardeen Quad lawn isn't modeled. Memorial Stadium is a simple terraced shape, there so the view south from the ARC is right.
- **Creeks are approximate.** The terrace widths vary smoothly rather than following the real walls, and the creek's walkways and steps down to the water aren't modeled. You can't walk into a channel.
- **Storefronts** are placed from shop points and shops mapped on their buildings, so a shop mapped far from its building, or inside a mall, gets no storefront. Sign colours are generic, except the researched signs on Green Street (KAMS, the Red Lion, nuEra, Park Place Tower, 112 Green, the post office). The Red Lion's lion is a simple silhouette, not its real logo.
- **Campustown west of Fourth Street** is researched only along Green Street: the Red Lion, KAMS and its neighbours, The Rive, Park Place Tower, 112 Green, the post office, The Tower at Third, Healey Place and 101 E Green. Other buildings there have the right shape and height but a generic look, as do the Ikenberry halls other than Hopkins, Snyder, Scott and Weston. On Green Street, unnamed storefronts, meters, planters, news boxes, banners and some trees are invented to fill gaps in OSM, and so are the bus shelters at Fourth and Sixth, the rooms behind the shop windows and the shelters' route map. Green has one width from First to Wright, because OSM maps its lanes but not its curbs. Park Place Tower's curved wings and the KAMS roof deck's furniture aren't modeled.
- **Weather is a mood, not a forecast.** Live weather comes from a weather model for the area's center, not a local station. Snow depth isn't modeled: lying snow is either there or not. Wet paving gets a soft sheen of the sky colour, not true reflections. Trees keep their leaves in winter, except Painterly's broadleaf trees under snow.
- **Render styles are shading, not new models.** Life-sim's rounded, bevelled look comes from soft occlusion and edge highlights, not bevelled geometry. The rim light and occlusion work from the depth buffer, so they can shimmer slightly at the screen edges. Grass grows within 34 m of you (18 m on phones). Planters don't block you. Life-sim's seasons follow the device's date. The painted styles draw about twice as many triangles as Realistic: roughly 0.8–0.9 M versus 0.43 M per frame on the Quad.
- **Phones** get smaller textures and shadow maps, fewer leaf cards and raindrops, no anti-aliasing and a wider field of view.
- **Flat ground only.** Terrain is an M4 item.
- Debug handle: open the page with `?debug` to get `window.__app`, which the automated checks use.

## Data and license

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the [ODbL](https://opendatacommons.org/licenses/odbl/). The credit is shown on screen at all times. Geocoding is by [Nominatim](https://operations.osmfoundation.org/policies/nominatim/), used lightly and cached. Map data queries go through the [Overpass API](https://overpass-api.de/). Live weather is from [Open-Meteo](https://open-meteo.com/) ([CC BY 4.0](https://open-meteo.com/en/licence)).

UIUC building heights come from the 2020 LiDAR survey of the Illinois Height Modernization Program (ILHMP), Illinois State Geological Survey, Prairie Research Institute.

Building looks were researched from Wikipedia, Wikidata and photos on Wikimedia Commons, used as reference only. The app ships no photos. The CIF also draws on [SOM's project page](https://www.som.com/?p=27409) and the Grainger College of Engineering's [CIF tour page](https://grainger.illinois.edu/about/self-guided-tour/campus-instructional-facility), and the Campustown towers on [SKYDB](https://www.skydb.net/building/589168950/illini-tower-champaign/), [SkyscraperPage](https://skyscraperpage.com/b170302) and [MSA](https://www.msa-ps.com/our-experience/skyline-tower/). The Green Street bars were drawn from photos in [The Daily Illini](https://dailyillini.com/news-stories/2022/08/11/red-lion-champaign/) ([KAMS](https://dailyillini.com/news-stories/champaign-urbana/local-bussiness/2024/10/28/kams-lion-upgrades/)) and [nuEra's store page](https://nueracannabis.com/champaign/), and The Rive from its [listing photos](https://en.uhomes.com/us/urbana-champaign/detail-apartments-1427244). Green Street's lamps, planters, bins and bike racks follow photos of the [Campustown streetscape](https://landscapearchitect.com/landscape-articles/campustown-streetscape-champaign-illinois), and the shelters the [ones built for MTD](https://www.masstransitmag.com/bus/infrastructure/press-release/21142030/tolar-manufacturing-company-inc-tolar-delivers-bus-shelters-installed-throughout-university-of-illinois-as-part-of-multimodal-corridor-enhancement-project).

The Ikenberry halls are drawn from University Housing's floor plans and photos of [Hopkins](https://housing.illinois.edu/living-communities/halls/hopkins), [Snyder](https://housing.illinois.edu/living-communities/halls/snyder), [Scott](https://housing.illinois.edu/living-communities/halls/scott) and [Weston](https://housing.illinois.edu/living-communities/halls/weston). The Tower at Third draws on [SKYDB](https://www.skydb.net/building/798633427/the-tower-on-third-champaign) and photos, and the ARC on [Campus Recreation](https://www.campusrec.illinois.edu/facilities/arc) and [Metal Architecture](https://www.metalarchitecture.com/articles/illuminating-recreation/).
