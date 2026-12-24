"""Height tiles for the shadow layer of the web map (format: CONTRACT.md, docs/tiles).

Each tile pixel takes the nearest raster cell. Averaging would invent heights between roof and street.
Pixels outside the raster get the terrain height of the nearest edge cell and no buildings.
"""
import json
import math
import shutil
import time
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from PIL import Image
from pyproj import Transformer

from . import config as C
from . import awnings

Z, SIZE = 16, 512
WORLD = 2 * math.pi * 6378137.0
_r = {}


def _init():
    """Open the rasters once per process ("c": the awnings are cleared in memory, the files do not change)."""
    dsm, dtm, cls = (np.load(f, "c") for f in (C.DSM, C.DTM, C.CLS))
    awnings.apply(dsm, dtm, cls)
    _r.update(dsm=dsm, dtm=dtm, cls=cls, g=json.loads(C.GRID.read_text()), to=Transformer.from_crs("EPSG:3857", C.CRS, always_xy=True))


def encode(dsm, dtm, veg):
    """RGB picture: R*256+G = vegetation bit + surface in 0.1 m, B = height above ground in 0.5 m."""
    v = np.clip(np.round(dsm * 10), 0, 0x7FFF).astype("u2") | (veg.astype("u2") << 15)
    b = np.clip(np.round((dsm - dtm) * 2), 0, 255).astype("u1")
    return np.dstack([(v >> 8).astype("u1"), (v & 255).astype("u1"), b])


def decode(rgb):
    """(surface, height above ground, vegetation) of an RGB picture."""
    v = rgb[..., 0].astype(int) * 256 + rgb[..., 1]
    return (v & 0x7FFF) / 10, rgb[..., 2] / 2, v >> 15 == 1


def tile_centres(tx, ty):
    """Web-Mercator x (per column) and y (per row) of the pixel centres."""
    s, i = WORLD / 2 ** Z, (np.arange(SIZE) + .5) / SIZE
    return (tx + i) * s - WORLD / 2, WORLD / 2 - (ty + i) * s


def cells(tx, ty):
    """Raster (row, col) under each tile pixel, and whether it lies inside the raster."""
    mx, my = np.meshgrid(*tile_centres(tx, ty))
    x, y = _r["to"].transform(mx, my)
    g = _r["g"]
    c, r = np.floor((x - g["x0"]) / g["res"]).astype(int), np.floor((g["y1"] - y) / g["res"]).astype(int)
    inside = (c >= 0) & (r >= 0) & (c < g["width"]) & (r < g["height"])
    return r.clip(0, g["height"] - 1), c.clip(0, g["width"] - 1), inside


def make(txy):
    """Write one tile. Returns (name, bytes, lowest, highest surface), or None without raster cells."""
    tx, ty = txy
    r, c, inside = cells(tx, ty)
    if not inside.any():
        return None
    dtm = _r["dtm"][r, c]
    dsm = np.where(inside, _r["dsm"][r, c], dtm)
    im = Image.fromarray(encode(dsm, dtm, inside & (_r["cls"][r, c] == 2)))
    f = C.TILES / str(Z) / str(tx) / f"{ty}.png"
    f.parent.mkdir(parents=True, exist_ok=True)
    im.save(f, optimize=True)
    return f"{tx}/{ty}", f.stat().st_size, float(dsm.min()), float(dsm.max())


def check(names, n=200_000, seed=0):
    """Decode the written tiles at random pixels and compare with the raster."""
    rng, errs = np.random.default_rng(seed), []
    for name in rng.permutation(names)[:40]:
        tx, ty = map(int, name.split("/"))
        s, b, veg = decode(np.asarray(Image.open(C.TILES / str(Z) / f"{name}.png")))
        r, c, inside = cells(tx, ty)
        k = rng.choice(np.flatnonzero(inside), min(n // 40, inside.sum()), replace=False)
        r, c = r.flat[k], c.flat[k]
        dsm, dtm = _r["dsm"][r, c], _r["dtm"][r, c]
        errs.append((np.abs(s.flat[k] - dsm).max(), np.abs(b.flat[k] - (dsm - dtm).clip(0)).max(),
                     (veg.flat[k] != (_r["cls"][r, c] == 2)).sum()))
    e = np.array(errs)
    print(f"check: largest error surface {e[:, 0].max():.3f} m, above ground {e[:, 1].max():.3f} m, "
          f"wrong vegetation bits {int(e[:, 2].sum())}")
    assert e[:, 0].max() < .051 and e[:, 1].max() < .251 and e[:, 2].sum() == 0


def main():
    t0 = time.time()
    _init()
    g = _r["g"]
    xs, ys = g["x0"] + np.linspace(0, g["width"], 50) * g["res"], g["y1"] - np.linspace(0, g["height"], 50) * g["res"]
    mx, my = _r["to"].transform(*map(np.ravel, np.meshgrid(xs, ys)), direction="INVERSE")
    s = WORLD / 2 ** Z
    tx, ty = np.floor((mx + WORLD / 2) / s).astype(int), np.floor((WORLD / 2 - my) / s).astype(int)
    shutil.rmtree(C.TILES / str(Z), ignore_errors=True)
    todo = [(x, y) for x in range(tx.min(), tx.max() + 1) for y in range(ty.min(), ty.max() + 1)]
    with ProcessPoolExecutor(6, initializer=_init) as ex:
        done = [d for d in ex.map(make, todo, chunksize=4) if d]
    names = [d[0] for d in done]
    meta = dict(z=Z, size=SIZE, xmin=int(tx.min()), xmax=int(tx.max()), ymin=int(ty.min()), ymax=int(ty.max()),
                tiles=names, minHeight=round(min(d[2] for d in done), 1), maxHeight=round(max(d[3] for d in done), 1))
    (C.TILES / "meta.json").write_text(json.dumps(meta))
    print(f"{len(done)} tiles, {sum(d[1] for d in done) / 1e6:.1f} MB, {time.time() - t0:.0f} s")
    check(names)


if __name__ == "__main__":
    main()
