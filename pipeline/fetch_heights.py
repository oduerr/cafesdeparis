"""Download IGN LiDAR HD rasters (surface, terrain, class picture) and write one mosaic each.

The service answers with the nearest cell for the surface. With a box on whole metres all values would lie
0.25 m too far east and south, so every request is moved by C.SHIFT: then our cells are IGN's cells. The terrain
(bilinear) and the class picture (other grid, nearest) are sampled at the same places by the same request.
"""
import io
import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import requests
from PIL import Image

from . import config as C

URL = "https://data.geopf.fr/wms-r/wms"
LAYERS = {
    "dsm": "IGNF_LIDAR-HD_MNS_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93",
    "dtm": "IGNF_LIDAR-HD_MNT_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93",
    "class": "IGNF_LIDAR-HD_CLASS",      # coloured picture of the LiDAR point classes
}
TILE_M = 1000
DSM_RAW = C.BUILD / "dsm_raw.npy"      # classify.py repairs it and writes dsm.npy
CLASS_RGB = C.BUILD / "class_rgb.npy"


def get(kind, xmin, ymin, xmax, ymax, res=C.RES, tries=5):
    """One WMS picture: float32 [row, col] for heights, uint8 [row, col, 3] for the classes."""
    w, h = round((xmax - xmin) / res), round((ymax - ymin) / res)
    fmt = "image/png" if kind == "class" else "image/x-bil;bits=32"
    q = dict(SERVICE="WMS", VERSION="1.3.0", REQUEST="GetMap", LAYERS=LAYERS[kind], STYLES="", CRS=C.CRS,
             BBOX=f"{xmin},{ymin},{xmax},{ymax}", WIDTH=w, HEIGHT=h, FORMAT=fmt)
    for k in range(tries):
        try:
            r = requests.get(URL, params=q, timeout=90)
            r.raise_for_status()
            if kind == "class":
                return np.asarray(Image.open(io.BytesIO(r.content)).convert("RGB"))
            a = np.frombuffer(r.content, "<f4")
            if a.size != w * h:
                raise ValueError(f"{a.size} values, expected {w * h}: {r.content[:200]!r}")
            return a.reshape(h, w).astype("f4")
        except (requests.RequestException, ValueError, OSError) as e:
            if k == tries - 1:
                raise
            print(f"  retry {kind} {xmin},{ymin}: {e}", file=sys.stderr)
            time.sleep(2 ** k)


def tile(kind, xmin, ymin, x1, y1):
    """One tile, cut at the extent, from the cache or from IGN. The request is moved by C.SHIFT."""
    xmax, ymax = min(xmin + TILE_M, x1), min(ymin + TILE_M, y1)
    dx, dy = C.SHIFT
    box = xmin + dx, ymin + dy, xmax + dx, ymax + dy
    f = C.RAW / "lidar" / f"{kind}_{'_'.join(map(str, box))}.npy"
    if not f.exists():
        a = get(kind, *box)
        tmp = f.with_suffix(".tmp")
        with open(tmp, "wb") as fh:
            np.save(fh, a)
        tmp.replace(f)
    return np.load(f), xmin, ymax


def main():
    (C.RAW / "lidar").mkdir(exist_ok=True)
    x0, y0, x1, y1 = C.extent()
    w, h = round((x1 - x0) / C.RES), round((y1 - y0) / C.RES)
    t0 = time.time()
    origins = [(x, y) for y in range(y0, y1, TILE_M) for x in range(x0, x1, TILE_M)]
    with ThreadPoolExecutor(5) as ex:
        jobs = {k: [ex.submit(tile, k, x, y, x1, y1) for x, y in origins] for k in LAYERS}
        for kind, futures in jobs.items():
            m = np.zeros((h, w, 3), "u1") if kind == "class" else np.full((h, w), np.nan, "f4")
            for fu in futures:
                a, x, y = fu.result()
                r, c = round((y1 - y) / C.RES), round((x - x0) / C.RES)
                m[r:r + a.shape[0], c:c + a.shape[1]] = a
            if kind != "class":
                bad = ~np.isfinite(m) | (m < 0) | (m > 500)
                ok = m[~bad]
                print(f"{kind}: {bad.sum()} nodata cells, range {ok.min():.1f} to {ok.max():.1f} m")
                if bad.any():
                    fill_gaps(m, bad)
            np.save({"dsm": DSM_RAW, "dtm": C.DTM, "class": CLASS_RGB}[kind], m)
            print(f"{kind}: {m.shape} written, {time.time() - t0:.0f} s")
    C.GRID.write_text(json.dumps(dict(x0=x0 + C.SHIFT[0], y1=y1 + C.SHIFT[1], res=C.RES, width=w, height=h)))


def fill_gaps(m, bad):
    """Give every nodata cell the value of the nearest valid cell (in place)."""
    from scipy.ndimage import distance_transform_edt
    i = distance_transform_edt(bad, return_distances=False, return_indices=True)
    m[bad] = m[tuple(i)][bad]


if __name__ == "__main__":
    main()
