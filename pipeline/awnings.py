"""Find awnings and parasols over the terraces, which must not shade them (a guest can fold them, or sits beside them).

classify.py removes what is lower than 3.5 m beside a facade. Higher ones cannot be told from kiosks and sheds by
their shape, so here the terraces decide: a solid cell goes if it is lower than 6 m, stands 0.5 to 8 m outside
a building footprint and lies within 6 m of a terrace point.

Order: classify, venues, awnings, then horizon and tiles. The result is a list of cells (row, col), and
apply() clears them, so that dsm.npy and cls.npy stay as they are for venues.py.
"""
import json

import numpy as np
from scipy import ndimage as ndi

from . import config as C

TOP = 6.0           # metres above ground; higher things are buildings
OUT = (0.5, 8.0)    # distance from the footprint, metres
REACH = 6.0         # distance from the terrace point, metres


def find(points_xy, dsm, dtm, cls, fp, grid):
    """Cells [n, 2] of awnings around the points. fp = footprint mask."""
    res = grid["res"]
    k = int(np.ceil((REACH + OUT[1]) / res)) + 1              # the window also shows footprints 8 m further out
    mark = np.zeros(cls.shape, bool)
    for x, y in np.asarray(points_xy, float).reshape(-1, 2):
        c, r = (x - grid["x0"]) / res - .5, (grid["y1"] - y) / res - .5      # in cell centres
        r0, c0 = max(int(r) - k, 0), max(int(c) - k, 0)
        w = np.s_[r0:int(r) + k + 1, c0:int(c) + k + 1]
        rr, cc = np.ogrid[w]
        a = (cls[w] == 1) & (dsm[w] - dtm[w] < TOP) & (np.hypot(rr - r, cc - c) * res <= REACH)
        if a.any() and fp[w].any():
            d = ndi.distance_transform_edt(~fp[w]) * res
            mark[w] |= a & (d > OUT[0]) & (d < OUT[1])
    return np.argwhere(mark)


def apply(dsm, dtm, cls):
    """Clear the awnings in dsm and cls (in place)."""
    if not C.AWNINGS.exists() or C.AWNINGS.stat().st_mtime < max(f.stat().st_mtime for f in (C.CLS, C.VENUE_POINTS)):
        raise SystemExit("awnings.npy is missing or older than its input: run python -m pipeline.awnings")
    r, c = np.load(C.AWNINGS).T
    dsm[r, c] = dtm[r, c]
    cls[r, c] = 0


def main():
    from .classify import footprints
    grid = json.loads(C.GRID.read_text())
    pts = [v["points"] for v in json.loads(C.VENUE_POINTS.read_text())]
    dsm, dtm, cls = (np.load(f, mmap_mode="r") for f in (C.DSM, C.DTM, C.CLS))
    cells = find(pts, dsm, dtm, cls, footprints(cls.shape, grid), grid)
    np.save(C.AWNINGS, cells)
    print(f"{len(cells)} cells = {len(cells) * C.RES ** 2:.0f} m2 of awnings removed around the terraces")


if __name__ == "__main__":
    main()
