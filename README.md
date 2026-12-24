# cafesdeparis

Which café terraces and squares in Paris are in the sun, now or at any other time? Live: **https://oduerr.github.io/cafesdeparis/**

First area: 11th and 20th arrondissement. Interface in German, French and English.

## How it works
1. The surface model of the IGN laser scan (LiDAR HD, 0.5 m) contains buildings with their roofs, trees and the slope of the hills.
2. For five points on every terrace, `pipeline/horizon.py` computes how high the surroundings stand in each direction (every 2°), once with and once without trees.
3. The browser computes the position of the sun and compares. This works for every date without a server. The weather forecast comes from Open-Meteo.

The shadows on the map are computed in the browser from the same heights (`docs/js/shadow-layer.js`, WebGL2).

Optional **3D view** of a place (`docs/js/view3d.js`): from above with real roofs, trees, shadows and the run of the sun (`scene3d.js`, own WebGL2), or from the terrace chair (`chair.js`, 2D canvas). Nothing of it is loaded before the tap on "3D". Windows and façades are decoration; the state always comes from the list.

**Your own position** (`docs/js/here.js`): after a tap on the location button the list says how long the sun stays where you stand, with the same 3D view. The browser computes the horizon profiles from the height tiles; the position does not leave the device. For a try from elsewhere: `?at=48.8665,2.3835`.

**AR test**, only with `?ar=1` (`docs/js/ar.js`): the run of the sun over the camera picture, for a place or for your position. Outside of the covered area it shows only the run of the sun. The head of the file says how to remove it.

`?perf=1` measures the page on a real device, `?perf=gpu` the 3D scene.

## Limits
- The position of a terrace is estimated from the permit and the façade. A permit does not prove that the terrace is set up today.
- Awnings, parasols and buildings newer than the laser scan are not known.
- Trees count as solid from the ground to the crown.

## Files
- `docs/`: the site (no build step). `docs/data/`: venues and horizon profiles. `docs/tiles/`: height tiles.
- `pipeline/`: Python code that builds the data. `CONTRACT.md`: file formats and conventions.
- `tests/`, `tools/`: tests, screenshots, validation.

## Rebuild
```
uv sync
for m in fetch_heights fetch_buildings classify fetch_venues venues awnings tiles horizon; do .venv/bin/python -m pipeline.$m; done
.venv/bin/python -m pytest tests && node --test tests/js
python3 -m http.server -d docs 8000
```
More districts: change `ARRONDISSEMENTS` in `pipeline/config.py` and rebuild.

## Data and licences
- IGN LiDAR HD and BD TOPO: Licence Ouverte / Etalab 2.0
- Ville de Paris, terrace permits and street plan: ODbL
- © OpenStreetMap contributors: ODbL. `docs/data/venues.json` is derived from these databases and is therefore also under the ODbL.
- Company register: API Recherche d'entreprises (data.gouv.fr)
- Weather: Open-Meteo, CC BY 4.0. Basemap: OpenFreeMap, OpenMapTiles.
