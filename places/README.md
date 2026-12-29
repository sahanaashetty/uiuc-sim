# Place files

A place file tells the map what OpenStreetMap (OSM) doesn't know about a place: what its buildings really look like, and what to fill in where the data has gaps.

- [uiuc-quad.json](uiuc-quad.json) is the campus, edited by hand.
- [uiuc-quad.heights.json](uiuc-quad.heights.json) holds its measured building heights, written by a script.

On this page: [Add a place](#add-a-place) · [Fill gaps in the map](#fill-gaps-in-the-map) · [Change a building](#change-a-building) · [Passages](#passages) · [Walls drawn from photos](#walls-drawn-from-photos) · [Area data format](#area-data-format) · [What's approximate or made up](#whats-approximate-or-made-up) · [Sources](#sources)

## Add a place

1. Copy [uiuc-quad.json](uiuc-quad.json). Set the `center` and a `spawn` point with a `lookAt`. The map covers a 1 km square unless you set `bbox`: `[south, west, north, east]` in degrees. The center stays the origin, so moving the edges never moves anything already placed. (`extend` adds strips to the square instead: rectangles `[minX, minZ, maxX, maxZ]` in local meters.)
2. Optionally add `defaults` (a look for every building of an OSM `building=*` type) and `overrides` (looks for single buildings, [below](#change-a-building)).
3. Run `node scripts/bake.mjs places/<id>.json`. It downloads the map data and writes `public/data/<id>.json`. `--save-raw <file>` keeps the download, and `--raw <file>` bakes from it without asking the servers again.
4. In Champaign County, run `node scripts/heights.mjs places/<id>.json --raw <file>` before the bake to measure building heights from LiDAR.
5. Add the place to `PRELOADED` in [src/data/source.js](../src/data/source.js). You can then find it by name in the search box, or open it with `#place=<id>` at the end of the address.

To see which plain-looking buildings matter most, list walking `routes` (`{ "name", "pts": [[x, z], …] }`) and run `node scripts/visibility.mjs places/<id>.json`. It ranks them by how much of the view they fill.

Coordinates are local meters: `x` is east and `z` is south of the center. To find a spot, open the page with `?debug`, stand there, and type `__app.player.pos` in the browser console.

## Fill gaps in the map

Any key named `note` is ignored, so use it to say where a value came from, and to mark anything you made up.

- `streets`: curb furniture and unnamed storefronts along the streets in `names`, inside the rectangle `within`. `fronts` is the rectangle where storefronts fill the walls, `shelters` puts a glass shelter at every mapped bus stop, and `width` is the street's width from curb to curb, in meters.
- `extra`: single things. `areas` `{ kind, outer, surface }`, `lines` `{ kind, w, pts }`, `barriers` `{ kind, h, pts }`, `trees` `[x, z, form, height, crownRadius, tint]`, `props` `[x, z, kind, yaw°]` (leave out the yaw to face the nearest path) and `entrances` `[x, z, main]`.

## Change a building

Add it to `overrides`, under its OSM `name` or its id (`way/<id>`, `relation/<id>`). A building that only has an address has to use its id.

```jsonc
"Foellinger Auditorium": {
  "height": 16.5, "wall": "classical", "floors": 2, "plinth": 1.6, "belts": [11.4],
  "features": [
    { "type": "portico", "side": "N", "columns": 6, "order": "ionic", "width": 19, "height": 9.6, "antae": 2.2 }
  ]
}
```

These keys set its shape:

| Key | What it sets |
| --- | --- |
| `height`, `levels`, `min` | Height in meters, or a number of floors; height of the underside |
| `name` | The name shown on screen |
| `outline` | A list of `[x, z]` that replaces the outer wall; courtyards stay |
| `parts` | For buildings whose wings differ: a list of `{ "outer": [[x, z], …], "height", "min" }`, each with its own look keys, drawn in place of the outline |
| `doors`, `skip` | `"doors": false` leaves out its mapped entrances; `"skip": true` leaves out the building |
| `channel` | For a waterway: `terraced`, `concrete` or `natural` |

And these set its look. An override beats a mapped `building:material` tag, which beats a type default.

| Key | What it sets |
| --- | --- |
| `wall` | Facade style: `brick`, `buff`, `stone`, `concrete`, `glass`, `housing`, `industrial`, the historic `georgian`, `classical`, `romanesque`, `victorian`, `rubble`, or the one-off `diaper`, `graingerBase`, `grainger` (Grainger) and `brickPier`, `curtain` (CIF) |
| `facade` | The walls described floor by floor from photos, in place of `wall` ([below](#walls-drawn-from-photos)) |
| `sides` | A different wall style per side, e.g. `{ "N": "brickPier", "S": "brickPier" }`, or a `facade` recipe for that side |
| `courtyard` | A `facade` recipe for the walls around a courtyard, or one per side, like `sides` |
| `tint`, `trim` | Wall tint and trim color |
| `wallTop`, `floors` | Height where the walls stop and the roof starts; floors drawn on the walls |
| `plinth`, `plinthColor`, `base` | Stone plinth height and color; a ground storey in another style, e.g. `{ "h": 4.6, "wall": "rubble" }` |
| `belts`, `quoins`, `cornice`, `eave` | Stone belt courses at given heights, corner quoins, a cornice band, or an overhanging eave `{ "overhang", "h", "color", "band" }` (`band`: height of the frieze under it, 0 for none) |
| `roof`, `roofH`, `run` | Roof shape (`hipped`, `gabled`, `mansard`, `pyramidal`, `dome`, `vault`, `flat`), its height, and how far the slope runs in from the eave |
| `roofColor`, `roofMaterial`, `roofSimplify` | Roof color or material (`slate`, `grey-slate`, `green-slate`, `red-tile`, `copper` or hex), `metal` for a standing-seam roof, and how much to straighten small jogs in the outline first |
| `vault` | With `"roof": "vault"`: `rise`, `ribs` (their spacing), `endWalls` (`gable`, `hip` or `open` for a canopy), `endWindow` (`inset`, `sill`, `depth`, `bays`), `overhang`, `across`, and colors. Fits outlines close to a rectangle |
| `parapet` | `false` for walls that stop flush, with no parapet |
| `thin` | `true` for an open roof whose edge is as thin as `height` minus `min` (otherwise it is at least 1 m deep) |
| `dormers`, `chimneys`, `dome` | Dormers `{ "spacing", "w", "h", "align" }` (`align` puts one over each whole bay); chimneys `{ "count" }` or `{ "at": [[x, z], …], "w", "d", "h", "pots" }` (`"pots": 0` for a brick penthouse); dome `{ "ribs", "ring", "lantern" }` |
| `features` | A list of `portico`, `tower`, `turret`, `cupola`, `gable`, `arch`, `chimneys`, `lunette`, `arcade`, `skylight`, `posts`, `pylons` (`torch: true` for flaming torches), `cornerTower` (an eight-sided brick tower with a pointed roof: `radius`, `face`, `brickTop`, `height`, `roofH`), `patioWall` (`pts`, `gate`), `band`, `portal` (a steel frame round an entrance: `width`, `height`, `size`, `out`), `pergola` (`at`, `w`, `d`, `h`, `base`, `spacing`), `balconies` (`w`, `d`, `y0`, `every`, `n`, `color`, `rail`), `canopy` (`w`, `d`, `y`, `h`), `columns` (`at`: a list of points, `r`, `h`) or `steps` (`w`, `d`, `h`, `stepWidth`, `rails`; higher than 1.2 m they block the way). Each takes `side` (`N`, `E`, `S`, `W`) and/or `at: [x, z]`; see [features.js](../src/scene/features.js) for each type's options |
| `passages` | Openings you can walk through ([below](#passages)) |
| `signs` | Signs on the building: `text` (lines split by `\n`, relative line sizes in `sizes`), `shape` (`panel`, `box`, `letters`, `shield` or `round`), `y` (bottom), `w`, `h`, `d`, colors `bg`, `fg`, `accent`, `font` (`sans`, `serif`, `slab`, `condensed`) and, on a shield, `emblem: "lion"`. A sign goes on the wall facing `side` nearest `at`, `out` m in front of it. `blade: true` turns it to stick out from the wall; `free: true` stands it exactly at `at`, facing `facing`: a side, or a compass bearing in degrees |
| `shop` | `false` turns off the automatic storefront for a shop mapped on the building itself, so its `signs` can stand in |

Two things to watch for:

- **Heights.** Before giving a building a height, check whether OSM already maps it with taller `building:part`s. A part lower than its outline's new height is dropped as hidden.
- **Flicker.** Parts may touch or run into each other, but two walls facing the same way in one plane flicker. A test on the baked map checks for that.

## Passages

Where OSM maps a path or road through a building as `tunnel=building_passage`, the bake opens the ground floor along it, using the way's `width` and `maxheight` if it has them (otherwise 3 m wide and high, or 4.5 by 3.6 m for a road). You can walk through the opening, but not through the wall beside it.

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

## Walls drawn from photos

A `facade` recipe draws one building's walls from photos of it. `bay` is the window spacing in meters. `floors` run from the bottom up and are scaled to fit between the plinth and the cornice. Each wall gets a whole number of bays, so a corner never cuts through a window. The Main Library's east front:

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

## Area data format

What the bake writes to `public/data/<id>.json`, and what a live search builds in the browser. Rings are flat `[x0, z0, x1, z1, …]` arrays.

```js
{
  version: 2, name, center: { lat, lon }, size, bbox?, extend?, bounds: [minX, minZ, maxX, maxZ], spawn: { x, z, yaw },
  buildings: [{ id: 'way/123', name, h, min?, canopy?, outer: [...], holes?: [[...]],
                use?, mat?, col?, roof?, roofCol?, roofMat?, roofH?, eave?, floors?, hasParts?, look?,
                hFrom?,                                    // 'default' when the height is a guess
                known?,                                    // 1 when it's on Wikipedia or Wikidata: named first on the map
                passages?: [{ a, b, w, h, pa?, pb?, col?, rows?, jamb?, back? }] }], // openings from a: [x, z] to b, w wide, h high; pa, pb: [width, depth] porches; col, rows: columns; jamb: plain wall beside it; back: a niche's back wall
  parts:     [/* building:part shapes, same fields, plus over? (drawn over a visible outline) or roofOnly? */],
  areas:     [{ kind: 'grass' | 'pitch' | 'shrub' | 'wood' | 'farmland' | 'sand' | 'dirt' | 'parking' | 'paved' | 'water', outer, holes?, surface?, name? }],
  lines:     [{ kind: 'road' | 'service' | 'path' | 'cycle' | 'steps' | 'crossing', w, pts: [...], cls?, oneway?, lanes?, style?, surface?, name?,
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

A building's height comes from the first of these that exists: the place file, OSM's `height`, a LiDAR measurement, its floor count × 3.5 m, or a typical height for its type.

## What's approximate or made up

- **Heights are from 2020**, the year of the LiDAR survey. Newer buildings use published figures or heights measured from 2026 aerial photos where we found them, and otherwise their floor count or a typical height. Some landmark heights are estimates from photos and published figures.
- **Buildings nobody researched look generic.** Their style comes from map tags and a stable random choice. West of Fourth Street that is most of Campustown away from Green Street, and the Ikenberry halls other than Hopkins, Snyder, Scott, Weston, Van Doren and Nugent. Memorial Stadium is a simple terraced shape.
- **Researched buildings are simplified.** One bay pattern repeats around the whole building unless a side is described separately. Carvings and inscriptions are plain panels.
- **Green Street is partly invented** to fill gaps in OSM: unnamed storefronts, meters, planters, news boxes, banners, some trees, the bus shelters at Fourth and Sixth, the traffic signals at Sixth and Wright, the rooms behind the shop windows and the shelters' route map. It has one width from First to Wright, because OSM maps its lanes but not its curbs. Most sign colors are generic, and the Red Lion's lion is not its real logo. The Red Lion's heights and its patio wall and roofs are judged from photos.
- **The ground is flat**, so the four steps up and down in the Ikenberry passages are left out.
- **Creek terraces are approximate**, and the walkways and steps down to the water are left out.

## Sources

Used as reference only. The app ships no photos.

- **Most buildings:** Wikipedia, Wikidata and photos on Wikimedia Commons
- **Heights:** the 2020 LiDAR survey of the Illinois Height Modernization Program (ILHMP), Illinois State Geological Survey, Prairie Research Institute. For newer buildings, the City of Champaign's [2026 aerial photos](https://gisportal.champaignil.gov/is/rest/services/Aerial_Imagery/COC2026_CCGISC_3IN/ImageServer) and [SkyscraperPage](https://skyscraperpage.com/b170303)
- **Ikenberry halls:** University Housing's floor plans and photos of [Hopkins](https://housing.illinois.edu/living-communities/halls/hopkins), [Snyder](https://housing.illinois.edu/living-communities/halls/snyder), [Scott](https://housing.illinois.edu/living-communities/halls/scott) and [Weston](https://housing.illinois.edu/living-communities/halls/weston)
- **ARC:** [Campus Recreation](https://www.campusrec.illinois.edu/facilities/arc) and [Metal Architecture](https://www.metalarchitecture.com/articles/illuminating-recreation/)
- **The Tower at Third:** [SKYDB](https://www.skydb.net/building/798633427/the-tower-on-third-champaign) and photos
- **Campus Instructional Facility:** [SOM's project page](https://www.som.com/?p=27409) and the Grainger College of Engineering's [tour page](https://grainger.illinois.edu/about/self-guided-tour/campus-instructional-facility)
- **Campustown towers:** [SKYDB](https://www.skydb.net/building/589168950/illini-tower-champaign/), [SkyscraperPage](https://skyscraperpage.com/b170302) and [MSA](https://www.msa-ps.com/our-experience/skyline-tower/)
- **Green Street bars and shops:** The Daily Illini on [the Red Lion](https://dailyillini.com/news-stories/2022/08/11/red-lion-champaign/) (with Smile Politely on [its history](https://www.smilepolitely.com/music/the_red_lion_inn_50_years_of_a_campustown_rock_icon/) and [its move](https://www.smilepolitely.com/splog/red_lion_is_changing_locations/)) and [KAMS](https://dailyillini.com/news-stories/champaign-urbana/local-bussiness/2024/10/28/kams-lion-upgrades/), [nuEra's store page](https://nueracannabis.com/champaign/), and [listing photos of The Rive](https://en.uhomes.com/us/urbana-champaign/detail-apartments-1427244)
- **Green Street's lamps, planters and shelters:** photos of the [Campustown streetscape](https://landscapearchitect.com/landscape-articles/campustown-streetscape-champaign-illinois), and the [shelters built for MTD](https://www.masstransitmag.com/bus/infrastructure/press-release/21142030/tolar-manufacturing-company-inc-tolar-delivers-bus-shelters-installed-throughout-university-of-illinois-as-part-of-multimodal-corridor-enhancement-project)
