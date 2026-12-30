# Houston cycling simulator

Ride a bike through inner Houston at real scale in the browser: Buffalo Bayou, Downtown, Montrose, Midtown, the Museum District and Hermann Park. Vite, TypeScript and Three.js, with custom bicycle physics. One unit is one metre, centred on 29.7580, -95.3820.

## Run

```sh
npm install
npm run dev        # http://localhost:5173
npm run build      # type-check, then bundle to dist/
npm run preview    # serve the build
```

Needs Node 20.19 or newer and a browser with WebGL 2. The map data is already in `public/data/houston.json`.

## Controls

| Key              | Action                                                     |
| ---------------- | ---------------------------------------------------------- |
| W / Up           | Pedal                                                      |
| S / Down         | Brake, then paddle backwards                               |
| A D / Left Right | Steer and lean                                             |
| Shift            | Sprint, while stamina lasts                                |
| Space            | Bunny hop, clears a kerb                                   |
| C                | First person / chase camera                                |
| B                | Bell                                                       |
| R                | Rainstorm                                                  |
| 1 2 3 4          | Buffalo Bayou Trail, Main Street, Westheimer, Hermann Park |
| X                | Back to the nearest path                                   |
| M / H            | Mute / key list                                            |

The heat index is simulated from a typical summer evening. Click the badge to use Houston's current temperature and humidity from Open-Meteo; nothing is requested until you do.

## Map data

`scripts/fetch-houston.mjs` rebuilds `public/data/houston.json`. Run it from this folder:

```sh
npm run fetch-data                          # Overpass, then Overture, then fallback
npm run fetch-data -- --source=overpass     # live OpenStreetMap
npm run fetch-data -- --source=overture     # Overture Maps on S3
npm run fetch-data -- --source=fallback     # offline
npm run fetch-data -- --out=public/data/test.json   # then open /?data=data/test.json
```

- **Overpass** queries buildings with `height` and `building:levels`, roads, cycleways and trails, waterways, parks and trees. It tries three public servers in turn. A busy server answers 429 or 504; wait a few minutes and run it again.
- **Overture** reads the same area from the Overture Maps release, which is built from OpenStreetMap and fills in more building heights. Only the needed parts of the files are downloaded.
- **Fallback** needs no network. Towers, main roads, bayous and trails use real coordinates; the side streets and ordinary buildings between them are generated. It has no light rail. With no `--source`, it is used only when both downloads fail and there is no data file yet, so a failed refresh never replaces real data.

**The committed file came from Overture release 2026-12-16.0.** The machine that built it could not reach any Overpass server, so the Overpass path is covered by a unit test on a sample response but has not been run against a live server.

Many OpenStreetMap buildings have no height. Those get a plausible one from their type and footprint. Ground relief is modelled too: the land is flat apart from carved bayou banks, underpasses and ramps.

Map data © OpenStreetMap contributors, [ODbL](https://www.openstreetmap.org/copyright), and Overture Maps Foundation. Keep the credit in the corner if you publish this.

## Checks

```sh
npm test                                    # data parsers
npm i --no-save playwright && npx playwright install chromium
npm run build && npm run verify -- --shots=shots
```

`verify` rides the built app in headless Chromium with real key presses. It checks speed, sprint, steering, hops, collisions, presets, rain and four full trails, and fails on any console error.

Add `?debug` to the URL to get `window.sim` in the console. `?scale=0.75` lowers the render resolution on slow GPUs; it also adapts by itself.

## Code

| Path                                | Contents                                       |
| ----------------------------------- | ---------------------------------------------- |
| `scripts/lib/`                      | Map sources, parsers and the compact encoder   |
| `src/network.ts`, `roadmesh.ts`     | Street graph, bridges and ramps, road surfaces |
| `src/ground.ts`, `heightfield.ts`   | Terrain and the carved bayou                   |
| `src/buildings.ts`, `landmarks.ts`  | City blocks and the hand-built towers          |
| `src/scatter.ts`                    | Instanced live oaks, street lights and signals |
| `src/materials.ts`, `atmosphere.ts` | Shaders, sky, haze, rain and reflections       |
| `src/bike.ts`                       | Physics, 120 steps a second                    |
| `src/places.ts`                     | Neighbourhoods and teleport points             |
