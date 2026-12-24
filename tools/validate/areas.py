"""Test areas (1 km x 1 km, EPSG:2154, lower-left corner) and download helpers."""
import io, json, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "data/build/validate"
RAW = OUT / "raw"
Image.MAX_IMAGE_PIXELS = None
# 4 areas; "fit" is used to estimate the sun position, "test" never is.
AREAS = {
    "oberkampf": (653800, 6862400, "fit"),
    "gambetta": (655700, 6862700, "fit"),
    "charonne": (654600, 6861200, "test"),
    "menilmontant": (654700, 6863000, "test"),
}
SIZE = 1000
MARGIN = 300          # height data around the photo, for casters outside
WMS = "https://data.geopf.fr/wms-r/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&STYLES=&CRS=EPSG:2154"

def curl(url, path):
    if path.exists() and path.stat().st_size > 1000:
        return path
    r = subprocess.run(["curl", "-sf", "--retry", "4", "--max-time", "120", "-o", str(path), url])
    if r.returncode:
        raise RuntimeError(url)
    return path

def photo(area, layer="HR.ORTHOIMAGERY.ORTHOPHOTOS", tag="hr", res=0.2):
    """RGB uint8 array, row 0 = north, at `res` metres."""
    x, y, _ = AREAS[area]
    npy = RAW / f"photo_{tag}_{area}.npy"
    if npy.exists():
        return np.load(npy)
    n = int(SIZE / res)
    f = curl(f"{WMS}&LAYERS={layer}&BBOX={x},{y},{x+SIZE},{y+SIZE}&WIDTH={n}&HEIGHT={n}&FORMAT=image/jpeg",
             RAW / f"photo_{tag}_{area}.jpg")
    a = np.asarray(Image.open(f).convert("RGB"))
    np.save(npy, a)
    return a

def height(area, kind="MNS"):
    """float32 heights at 0.5 m for the area plus MARGIN; from IGN directly, independent of the pipeline."""
    x, y, _ = AREAS[area]
    npy = RAW / f"{kind}_{area}.npy"
    if npy.exists():
        return np.load(npy)
    x0, y0, x1, y1 = x - MARGIN, y - MARGIN, x + SIZE + MARGIN, y + SIZE + MARGIN
    n = int((x1 - x0) / 0.5)
    half = n // 2
    out = np.empty((n, n), "f4")
    for r in range(2):
        for c in range(2):
            bx0 = x0 + c * half * 0.5
            by1 = y1 - r * half * 0.5
            f = curl(f"{WMS}&LAYERS=IGNF_LIDAR-HD_{kind}_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93"
                     f"&BBOX={bx0},{by1-half*.5},{bx0+half*.5},{by1}&WIDTH={half}&HEIGHT={half}"
                     "&FORMAT=image/x-bil;bits=32", RAW / f"{kind}_{area}_{r}{c}.bil")
            out[r*half:(r+1)*half, c*half:(c+1)*half] = np.fromfile(f, "<f4").reshape(half, half)
    np.save(npy, out)
    return out

def buildings(area):
    """BD TOPO buildings (GeoJSON features) for the area plus MARGIN."""
    x, y, _ = AREAS[area]
    p = RAW / f"bati_{area}.json"
    if p.exists():
        return json.loads(p.read_text())
    feats, start = [], 0
    bb = f"{x-MARGIN},{y-MARGIN},{x+SIZE+MARGIN},{y+SIZE+MARGIN},urn:ogc:def:crs:EPSG::2154"
    while True:
        f = RAW / f"bati_{area}_{start}.json"
        curl("https://data.geopf.fr/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=BDTOPO_V3:batiment"
             f"&OUTPUTFORMAT=application/json&SRSNAME=EPSG:2154&COUNT=5000&STARTINDEX={start}&BBOX={bb}", f)
        d = json.loads(f.read_text())["features"]
        feats += d
        if len(d) < 5000:
            break
        start += 5000
    p.write_text(json.dumps(feats))
    return feats

if __name__ == "__main__":
    RAW.mkdir(parents=True, exist_ok=True)
    jobs = [(photo, a) for a in AREAS] + [(height, a) for a in AREAS] + [(buildings, a) for a in AREAS]
    with ThreadPoolExecutor(6) as ex:
        fs = [(f.__name__, a, ex.submit(f, a)) for f, a in jobs] + [("mnt", a, ex.submit(height, a, "MNT")) for a in AREAS]
        for n, a, r in fs:
            v = r.result()
            print(n, a, getattr(v, "shape", len(v)), (float(np.min(v)), float(np.max(v))) if n in ("height", "mnt") else "")
