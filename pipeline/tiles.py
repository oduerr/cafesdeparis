"""Height tiles for the shadow layer of the web map (format: CONTRACT.md, docs/tiles).

Three levels: z16 (0.79 m per pixel), z15 and z14 (reduced for the zoomed-out map, one tile covers
4 or 16 tiles of z16). Each z16 pixel takes the nearest raster cell: averaging would invent heights
between roof and street. A reduced pixel is one of its four pixels, the second highest, so that a wall
or a tree one pixel wide stays and buildings do not grow.
Pixels outside the raster get the terrain height of the nearest edge cell and no buildings.

Heights are rounded no finer than the shadow needs, because noise in the last digit is most of the file.
"""
import base64
import json
import math
import shutil
import struct
import time
import zlib
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from PIL import Image
from pyproj import Transformer

from . import config as C
from . import awnings

Z, SIZE = 16, 512
LEVELS = (16, 15, 14)
CELLS = 4                # cells per side of a z16 tile in meta.json, about 100 m each
WORLD = 2 * math.pi * 6378137.0
_r = {}


def _init():
    """Open the rasters once per process ("c": the awnings are cleared in memory, the files do not change)."""
    dsm, dtm, cls = (np.load(f, "c") for f in (C.DSM, C.DTM, C.CLS))
    awnings.apply(dsm, dtm, cls)
    _r.update(dsm=dsm, dtm=dtm, cls=cls, g=json.loads(C.GRID.read_text()), to=Transformer.from_crs("EPSG:3857", C.CRS, always_xy=True))


def quantise(dsm, dtm, veg, z):
    """Rounded surface and height above ground. Steps in metres:
          ground  roofs  crowns | above ground: roofs  crowns
    z16   0.1     0.2    0.5    |               4      0.5
    z15,  0.2     0.5    1      |               4      0.5
    z14
    The height above ground is needed for crowns (the light is tested below them); at roofs it only
    says "at least 2 m"."""
    solid = ~veg & (dsm - dtm >= 2)
    fine = z == Z
    step = np.where(veg, .5 if fine else 1, np.where(solid, .2 if fine else .5, .1 if fine else .2))
    top = np.round(dsm / step) * step
    above = top - dtm
    # Low obstacles below 2 m must not round up to a "roof".
    above = np.where(solid, np.maximum(np.round(above / 4) * 4, 4),
                     np.where(veg, np.round(above * 2) / 2, np.minimum(np.round(above * 2) / 2, 1.5)))
    return top, above.clip(0, 127.5)


def encode(dsm, dtm, veg, z=Z):
    """RGB picture: R*256+G = vegetation bit + surface in 0.1 m, B = height above ground in 0.5 m."""
    top, above = quantise(dsm, dtm, veg, z)
    v = np.clip(np.round(top * 10), 0, 0x7FFF).astype("u2") | (veg.astype("u2") << 15)
    return np.dstack([(v >> 8).astype("u1"), (v & 255).astype("u1"), np.round(above * 2).astype("u1")])


def png(rgb):
    """PNG with one filter for all rows, the best of four: smaller here than a choice per row."""
    h, w, _ = rgb.shape
    row = rgb.reshape(h, -1)
    up = np.vstack([np.zeros_like(row[:1]), row[:-1]])
    left = np.hstack([np.zeros_like(row[:, :3]), row[:, :-3]])
    best = None
    for f, data in enumerate((row, row - left, row - up, row - ((left.astype("u2") + up) >> 1).astype("u1"))):
        c = zlib.compress(np.hstack([np.full((h, 1), f, "u1"), data]).tobytes(), 9)
        best = c if best is None or len(c) < len(best) else best

    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", best) + chunk(b"IEND", b""))


def halve(*layers):
    """Keep of each 2x2 pixels the one with the second highest value in the first layer."""
    four = [np.stack([a[::2, ::2], a[::2, 1::2], a[1::2, ::2], a[1::2, 1::2]]) for a in layers]
    k = np.argsort(four[0], axis=0, kind="stable")[2][None]
    return [np.take_along_axis(a, k, 0)[0] for a in four]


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


def sample(tx, ty):
    """(surface, terrain, vegetation) of a z16 tile, or None without raster cells."""
    r, c, inside = cells(tx, ty)
    if not inside.any():
        return None
    dtm = _r["dtm"][r, c]
    return np.where(inside, _r["dsm"][r, c], dtm), dtm, inside & (_r["cls"][r, c] == 2)


def write(folder, z, x, y, layers):
    f = folder / str(z) / str(x) / f"{y}.png"
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(png(encode(*layers, z)))
    return z, f"{x}/{y}", f.stat().st_size


def pyramid(x, y, get, folder):
    """Write one z14 tile and all tiles below it. get(tx, ty) returns the z16 layers or None.
    Returns (written tiles, {z16 tile: (highest surface, lowest terrain) per cell})."""
    written, cellinfo = [], {}

    def build(z, x, y):
        if z == Z:
            layers = get(x, y)
            if layers is not None:
                written.append(write(folder, z, x, y, layers))
                n = SIZE // CELLS
                box = lambda a: a.reshape(CELLS, n, CELLS, n)
                cellinfo[x, y] = box(layers[0]).max((1, 3)), box(np.minimum(layers[0], layers[1])).min((1, 3))
            return layers
        kids = [[build(z + 1, 2 * x + i, 2 * y + j) for i in (0, 1)] for j in (0, 1)]
        some = next((k for row in kids for k in row if k is not None), None)
        if some is None:
            return None
        # No raster cell at all under a child: flat ground at the lowest height nearby.
        flat = float(some[1].min())
        empty = (np.full((SIZE, SIZE), flat), np.full((SIZE, SIZE), flat), np.zeros((SIZE, SIZE), bool))
        layers = halve(*(np.block([[(k or empty)[q] for k in row] for row in kids]) for q in range(3)))
        written.append(write(folder, z, x, y, layers))
        return layers

    build(LEVELS[-1], x, y)
    return written, cellinfo


def describe(results):
    """meta.json from the results of pyramid()."""
    tiles = {z: sorted((n for w, _ in results for l, n, _ in w if l == z), key=lambda n: tuple(map(int, n.split("/"))))
             for z in LEVELS}
    levels = {}
    for z, names in tiles.items():
        xy = np.array([n.split("/") for n in names], int)
        lo, hi = xy.min(0), xy.max(0)
        levels[str(z)] = dict(xmin=int(lo[0]), xmax=int(hi[0]), ymin=int(lo[1]), ymax=int(hi[1]), tiles=names)
    info = {k: v for _, c in results for k, v in c.items()}
    top = levels[str(Z)]
    w, h = top["xmax"] - top["xmin"] + 1, top["ymax"] - top["ymin"] + 1
    hi, lo = np.zeros((h * CELLS, w * CELLS)), np.full((h * CELLS, w * CELLS), 255.)
    for (x, y), (a, b) in info.items():
        r, c = (y - top["ymin"]) * CELLS, (x - top["xmin"]) * CELLS
        hi[r:r + CELLS, c:c + CELLS], lo[r:r + CELLS, c:c + CELLS] = a, b
    pack = lambda a: base64.b64encode(a.clip(0, 255).astype("u1").tobytes()).decode()
    return dict(z=Z, size=SIZE, **top, minHeight=round(float(lo.min()), 1), maxHeight=round(float(hi.max()), 1), levels=levels,
                cells=dict(perTile=CELLS, width=w * CELLS, height=h * CELLS,
                           max=pack(np.ceil(hi) + 1), min=pack(np.floor(lo) - 1)))


def make(xy):
    return pyramid(*xy, sample, C.TILES)


def check(names, n=200_000, seed=0):
    """Decode the written z16 tiles at random pixels and compare with the raster."""
    rng, errs = np.random.default_rng(seed), []
    for name in rng.permutation(names)[:40]:
        tx, ty = map(int, name.split("/"))
        s, b, veg = decode(np.asarray(Image.open(C.TILES / str(Z) / f"{name}.png")))
        r, c, inside = cells(tx, ty)
        k = rng.choice(np.flatnonzero(inside), min(n // 40, inside.sum()), replace=False)
        r, c = r.flat[k], c.flat[k]
        dsm, dtm, green = _r["dsm"][r, c], _r["dtm"][r, c], _r["cls"][r, c] == 2
        roof = ~green & (dsm - dtm >= 2)
        e = np.abs(s.flat[k] - dsm)
        under = np.abs(s.flat[k] - b.flat[k] - dtm)
        errs.append((e[~green & ~roof].max(initial=0), e[roof].max(initial=0), e[green].max(initial=0),
                     under[green].max(initial=0), (veg.flat[k] != green).sum(), ((b.flat[k] >= 2) != roof)[~green].sum()))
    e = np.array(errs).max(0)
    print(f"check: largest error of ground {e[0]:.2f} m, roofs {e[1]:.2f} m, crowns {e[2]:.2f} m, "
          f"ground below crowns {e[3]:.2f} m, wrong vegetation bits {int(e[4])}, wrong roof marks {int(e[5])}")
    assert e[0] < .06 and e[1] < .11 and e[2] < .26 and e[3] < .26 and not e[4] and not e[5]


def main():
    t0 = time.time()
    _init()
    g = _r["g"]
    xs, ys = g["x0"] + np.linspace(0, g["width"], 50) * g["res"], g["y1"] - np.linspace(0, g["height"], 50) * g["res"]
    mx, my = _r["to"].transform(*map(np.ravel, np.meshgrid(xs, ys)), direction="INVERSE")
    top = LEVELS[-1]
    s = WORLD / 2 ** top
    tx, ty = np.floor((mx + WORLD / 2) / s).astype(int), np.floor((WORLD / 2 - my) / s).astype(int)
    for z in LEVELS:
        shutil.rmtree(C.TILES / str(z), ignore_errors=True)
    todo = [(x, y) for x in range(tx.min(), tx.max() + 1) for y in range(ty.min(), ty.max() + 1)]
    with ProcessPoolExecutor(6, initializer=_init) as ex:
        done = list(ex.map(make, todo))
    meta = describe(done)
    (C.TILES / "meta.json").write_text(json.dumps(meta, separators=(",", ":")))
    size = {z: [b for w, _ in done for l, _, b in w if l == z] for z in LEVELS}
    print(", ".join(f"z{z}: {len(b)} tiles {sum(b) / 1e6:.1f} MB" for z, b in size.items()) + f", {time.time() - t0:.0f} s")
    check(meta["tiles"])


if __name__ == "__main__":
    main()
