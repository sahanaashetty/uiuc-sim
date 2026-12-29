# Walk the Map

Walk around the University of Illinois campus (UIUC) in 3D, in your browser: **[open it here](https://sahanaashetty.github.io/uiuc-sim/)**. It's built from OpenStreetMap data, so you can also search for any other address and walk around there.

## Run it yourself

You need [Node.js](https://nodejs.org/) 22.12 or newer.

```sh
npm install
npm run dev
```

Then open the address it prints, usually http://localhost:5173.

## Controls

| Key | What it does |
| --- | --- |
| `W` `A` `S` `D` | Walk |
| Mouse or arrow keys | Look around |
| `Shift` / `Space` | Run / jump |
| `F` | Fly (`Space` goes up, `C` goes down) |
| `M` or `Esc` | Open the map: click a building to go there, or change the look, time, weather and speed |
| `/` | Search for a building or address |
| `1` `2` `3` | Change the look |
| `N` | Day, golden hour or night |
| `R` | Clear or live weather |

On a phone, walk with the left stick, drag anywhere else to look, and tap the small map to open it.

## What's in it

- **The campus:** the Main Quad, the Engineering campus, Green Street, the Armory, the ARC gym and the Ikenberry residence halls. About 65 buildings are drawn from photos of the real ones.
- **Passages:** where a path goes through a building, so can you.
- **Three looks:** Realistic, Painterly (a hand-painted fall day with drifting leaves; pick spring for petals, or a summer night for fireflies) and Life-sim (a cheerful dollhouse).
- **Weather:** rain, storms, snow and fog, or whatever it's doing there right now.

Not everything is exact: you can't go inside buildings, the ground is flat, and [some details are made up](places/README.md#whats-approximate-or-made-up) where the map has gaps.

## How it works

A script turns map data into a small file of buildings, paths and trees, and [Three.js](https://threejs.org/) builds the scene from that file in your browser. There are no ready-made 3D models or photos: everything is drawn by code.

To add a place or change how a building looks, see [places/README.md](places/README.md).

## Put it online

Every push to `main` is tested, built and put on GitHub Pages by [deploy.yml](.github/workflows/deploy.yml). Turn that on once, in the repository's Settings → Pages, by setting Source to GitHub Actions.

For any other web host, `npm run build` makes a static site in `dist/`. `npm test` runs the tests.

## Credits

- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), under the [ODbL](https://opendatacommons.org/licenses/odbl/)
- Address search by [Nominatim](https://nominatim.org/), and map downloads by the [Overpass API](https://overpass-api.de/)
- Live weather by [Open-Meteo](https://open-meteo.com/) ([CC BY 4.0](https://open-meteo.com/en/licence))
- Building heights from the 2020 LiDAR survey of the Illinois Height Modernization Program, Illinois State Geological Survey, Prairie Research Institute
- Building looks from the photos and pages listed in [places/README.md](places/README.md#sources), used only as reference
