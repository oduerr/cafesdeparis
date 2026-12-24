"""Writes synthetic height tiles: flat ground at 50 m with boxes, a tree and a slope.

All positions in global pixels of the z16/512 grid, relative to ORIGIN (corner of tile TX, TY).
"""
import json
import math

import sys

import numpy as np

from common import OUT, ROOT

sys.path.insert(0, str(ROOT))
from pipeline import tiles  # noqa: E402

TX, TY = 33199, 22541          # 2.37 E, 48.86 N
N = 5                          # tiles per side
S = 512
LAT = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (TY + N / 2) / 65536))))
TEXEL = 40075016.686 * math.cos(math.radians(LAT)) / 65536 / S
GROUND = 50.0
BOX = (1260, 1260, 1300, 1300, 20.0)       # x0, y0, x1, y1, height; 40 texels wide
TREE = (1700, 1280, 8, 12.0)               # centre, radius in texels, height
SLOPE = (600, 1000, 1000, 1500, 0.10)      # rises 10 % to the west
SLOPE_BOX = (800, 1240, 830, 1270, 15.0)


def build():
    n = N * S
    ground = np.full((n, n), GROUND)
    x = np.arange(n) + 0.5
    x0, y0, x1, y1, grade = SLOPE
    ground[y0:y1, x0:x1] += (x1 - x[x0:x1]) * TEXEL * grade
    above = np.zeros((n, n))
    above[[0, -1]] = above[:, [0, -1]] = 2.5     # marks where the data ends, see extent() in the worker
    veg = np.zeros((n, n), bool)
    for bx0, by0, bx1, by1, h in (BOX, SLOPE_BOX):
        above[by0:by1, bx0:bx1] = h
    yy, xx = np.mgrid[0:n, 0:n] + 0.5
    cx, cy, r, h = TREE
    m = np.hypot(xx - cx, yy - cy) <= r
    above[m], veg[m] = h, True
    return ground, above, veg


def write(folder=OUT / "tiles", skip=()):
    """All levels, with the functions of the pipeline."""
    ground, above, veg = build()

    def get(x, y):
        i, j = x - TX, y - TY
        if not (0 <= i < N and 0 <= j < N) or (i, j) in skip:
            return None
        k = np.s_[j * S:(j + 1) * S, i * S:(i + 1) * S]
        return (ground + above)[k], ground[k], veg[k]

    parents = {((TX + i) >> 2, (TY + j) >> 2) for i in range(N) for j in range(N)}
    (folder / "meta.json").parent.mkdir(parents=True, exist_ok=True)
    (folder / "meta.json").write_text(json.dumps(tiles.describe([tiles.pyramid(*p, get, folder) for p in sorted(parents)])))
    return ground, above, veg


def lnglat(px, py):
    x, y = (TX + px / S) / 65536, (TY + py / S) / 65536
    return x * 360 - 180, math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y))))


if __name__ == "__main__":
    write()
    print("lat", LAT, "texel", TEXEL)
