"""Shared settings of the pipeline. To add districts, change ARRONDISSEMENTS only."""
import json
from pathlib import Path

ARRONDISSEMENTS = ["75111", "75120"]  # INSEE codes
BUFFER_M = 800          # margin around the districts, so that obstacles outside still count
RES = 0.5               # raster cell, metres
SHIFT = (-0.25, 0.25)   # IGN's own cells are centred on multiples of 0.5 m, so the raster starts a quarter metre further north-west
AZ0, AZ_STEP, N_AZ = 48.0, 2.0, 133   # bin centres 48, 50 ... 312 degrees from true north
EYE_HEIGHT = 1.2        # head of a seated guest above the ground, metres
N_POINTS = 5            # sample points per terrace
ELEV_QUANT = 0.25       # degrees per step in horizon.bin

CRS = "EPSG:2154"

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
BUILD = ROOT / "data" / "build"
DOCS = ROOT / "docs"
DOCS_DATA = DOCS / "data"
TILES = DOCS / "tiles"

DSM, DTM, CLS = BUILD / "dsm.npy", BUILD / "dtm.npy", BUILD / "cls.npy"
GRID = BUILD / "grid.json"
AWNINGS = BUILD / "awnings.npy"
BUILDINGS = RAW / "buildings.geojson"
DISTRICTS = RAW / "arrondissements.geojson"   # WGS84, as downloaded
VENUE_POINTS = BUILD / "venues_points.json"

for _d in (RAW, BUILD, DOCS_DATA, TILES):
    _d.mkdir(parents=True, exist_ok=True)

_DISTRICTS_URL = ("https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/"
                  "arrondissements/exports/geojson")


def districts():
    """{INSEE code: shapely polygon in EPSG:2154} for the configured districts."""
    from pyproj import Transformer
    from shapely import transform
    from shapely.geometry import shape
    if not DISTRICTS.exists():
        import requests
        r = requests.get(_DISTRICTS_URL, timeout=60)
        r.raise_for_status()
        tmp = DISTRICTS.with_suffix(".tmp")
        tmp.write_bytes(r.content)
        tmp.replace(DISTRICTS)
    to_l93 = Transformer.from_crs("EPSG:4326", CRS, always_xy=True).transform
    out = {}
    for f in json.loads(DISTRICTS.read_text())["features"]:
        code = str(f["properties"]["c_arinsee"])
        if code in ARRONDISSEMENTS:
            out[code] = transform(shape(f["geometry"]), to_l93, interleaved=False)
    missing = set(ARRONDISSEMENTS) - set(out)
    if missing:
        raise ValueError(f"unknown district codes: {missing}")
    return out


def extent():
    """(xmin, ymin, xmax, ymax): districts + buffer, snapped outwards to 100 m. The rasters lie SHIFT beside it."""
    b = [p.bounds for p in districts().values()]
    lo = [int((min(v[i] for v in b) - BUFFER_M) // 100 * 100) for i in (0, 1)]
    hi = [int(-(-(max(v[i] for v in b) + BUFFER_M) // 100) * 100) for i in (2, 3)]
    return (*lo, *hi)


if __name__ == "__main__":
    x0, y0, x1, y1 = extent()
    print("extent", (x0, y0, x1, y1), f"{(x1 - x0) / 1000} x {(y1 - y0) / 1000} km")
