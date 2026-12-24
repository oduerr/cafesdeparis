"""Horizon profile of each terrace point: how high the surroundings stand in each direction.

For each direction a ray runs over the surface raster, from the eye of a seated guest to the distance where
even the highest thing in the raster could not stand higher than what the ray has already met.
Result per point: N_AZ elevation angles for `solid` (buildings, terrain) and `all` (also trees).
"""
import json
import math
import time

import numpy as np
from numba import njit, prange

from . import config as C
from . import awnings

START = 1.0        # the ray starts here, metres: noise right at the seat does not count, the facade does
STEP0 = 0.25       # first step, metres (half a cell)
GROWTH = 0.004     # the step is at least this share of the distance (0.8 m at 200 m)
SUBRAYS = 5        # rays per direction bin, evenly spread; the bin gets their median, see bin_value()
MOVE_MAX = 3.0     # a point inside a building moves to open ground at most this far


@njit(fastmath=True)
def _ray(px, py, eye, sx, sy, dsm, dtm, cls, res, hmax):
    """Largest tangent along one ray for (solid, all). px, py in cells, (sx, sy) = unit vector east, north."""
    rows, cols = dsm.shape
    ts = ta = 0.0
    d = START
    while True:
        c = int(math.floor(px + sx * d / res))
        r = int(math.floor(py - sy * d / res))
        if r < 0 or c < 0 or r >= rows or c >= cols or eye + ts * d > hmax:
            return ts, ta
        t = (dsm[r, c] - eye) / d
        if t > ta:
            ta = t
        if cls[r, c] == 2:
            t = (dtm[r, c] - eye) / d
        if t > ts:
            ts = t
        d += max(STEP0, GROWTH * d)


@njit(parallel=True)
def _march(cx, cy, eyes, az, dsm, dtm, cls, res, hmax):
    """Tangents [point, direction] for grid azimuths az [point, direction] in radians."""
    n, m = az.shape
    solid, all_ = np.zeros((n, m), np.float32), np.zeros((n, m), np.float32)
    for i in prange(n):
        for k in range(m):
            solid[i, k], all_[i, k] = _ray(cx[i], cy[i], eyes[i], math.sin(az[i, k]), math.cos(az[i, k]),
                                           dsm, dtm, cls, res, hmax)
    return solid, all_


def convergence(points_xy):
    """Meridian convergence in degrees (grid north minus true north, clockwise): about -0.45 in Paris."""
    from pyproj import Proj, Transformer
    lon, lat = Transformer.from_crs(C.CRS, "EPSG:4326", always_xy=True).transform(*np.asarray(points_xy).T)
    return np.asarray(Proj(C.CRS).get_factors(lon, lat).meridian_convergence)


def to_open_ground(points_xy, cls, grid, max_move=MOVE_MAX):
    """Move points that lie in, or touch, a solid cell to the nearest cell that is free all around.

    Without a free cell in reach: the nearest cell that is not solid; else the point stays.
    Returns (points, distance moved, state) with state 0 kept, 1 only moved off the wall, 2 was inside, 3 stuck.
    """
    res, k = grid["res"], int(math.ceil(max_move / grid["res"])) + 1
    pts = np.array(points_xy, float)
    moved, state = np.zeros(len(pts)), np.zeros(len(pts), int)
    dr, dc = np.mgrid[-k:k + 1, -k:k + 1]
    for i, (x, y) in enumerate(pts):
        c, r = int((x - grid["x0"]) // res), int((grid["y1"] - y) // res)
        r0, c0 = r - k - 1, c - k - 1
        if min(r0, c0) < 0 or r + k + 2 > cls.shape[0] or c + k + 2 > cls.shape[1]:
            raise ValueError(f"point {i} ({x}, {y}) is outside the raster")
        solid = cls[r0:r + k + 2, c0:c + k + 2] == 1
        open_ = ~solid[1:-1, 1:-1]
        touch = np.zeros_like(solid)
        for a in (-1, 0, 1):
            for b in (-1, 0, 1):
                touch |= np.roll(solid, (a, b), (0, 1))
        free = ~touch[1:-1, 1:-1]
        if free[k, k]:
            continue
        inside = not open_[k, k]
        cxs, cys = grid["x0"] + (c + dc + .5) * res, grid["y1"] - (r + dr + .5) * res
        dist = np.hypot(cxs - x, cys - y)
        for ok in (free, open_):
            j = np.argmin(np.where(ok, dist, np.inf))
            if ok.flat[j] and dist.flat[j] <= max_move:
                if ok is open_ and not inside:
                    break                                # narrow place, but not inside: leave it
                pts[i] = cxs.flat[j], cys.flat[j]
                moved[i], state[i] = dist.flat[j], 2 if inside else 1
                break
        else:
            state[i] = 3 if inside else 0
    return pts, moved, state


def bin_value(t):
    """One value from the sub-rays (last axis) of a bin.

    The median says "blocked" if the sun is blocked over more than half of the bin. The maximum would let one
    chimney or one house corner block the whole 2 degrees (8 minutes of sun), the centre ray alone is noisier.
    """
    return np.median(t, axis=-1)


def compute_horizons(points_xy, dsm, dtm, cls, grid, eye_height=C.EYE_HEIGHT, conv=None, subrays=SUBRAYS,
                     az=None, step=C.AZ_STEP):
    """Return (solid, all_): elevation angles in degrees, float32 [n_points, N_AZ], never below 0.

    points_xy: EPSG:2154. conv: meridian convergence in degrees (None = compute it). az: bin centres from TRUE north.
    The points are used as they are: call to_open_ground() first.
    """
    pts = np.asarray(points_xy, float).reshape(-1, 2)
    az = C.AZ0 + C.AZ_STEP * np.arange(C.N_AZ) if az is None else np.asarray(az, float)
    conv = convergence(pts) if conv is None else np.broadcast_to(conv, len(pts))
    offs = ((np.arange(subrays) + .5) / subrays - .5) * step
    true = (az[:, None] + offs).ravel()
    grid_az = np.radians(true[None, :] - conv[:, None])
    cx, cy = (pts[:, 0] - grid["x0"]) / grid["res"], (grid["y1"] - pts[:, 1]) / grid["res"]
    eyes = dtm[np.floor(cy).astype(int), np.floor(cx).astype(int)].astype(float) + eye_height
    tans = _march(cx, cy, eyes, grid_az, np.asarray(dsm), np.asarray(dtm), np.asarray(cls), float(grid["res"]),
                  float(dsm.max()))
    return tuple(np.degrees(np.arctan(bin_value(t.reshape(len(pts), len(az), subrays)))).astype("f4") for t in tans)


def load_rasters():
    """(dsm, dtm, cls, grid), without the awnings over the terraces."""
    dsm, dtm, cls = np.load(C.DSM), np.load(C.DTM), np.load(C.CLS)
    awnings.apply(dsm, dtm, cls)
    return dsm, dtm, cls, json.loads(C.GRID.read_text())


def id_hash(ids):
    """FNV-1a (32 bit) of the ordered venue ids. docs/js/model.js has the same function."""
    h = 0x811C9DC5
    for b in "\n".join(ids).encode():
        h = (h ^ b) * 0x01000193 & 0xFFFFFFFF
    return f"{h:08x}"


def encode(angles):
    """Degrees to the uint8 of horizon.bin."""
    return np.clip(np.round(angles / C.ELEV_QUANT), 0, 255).astype("u1")


def main():
    venues = json.loads(C.VENUE_POINTS.read_text())
    pts = np.array([v["points"] for v in venues], float)
    if pts.shape != (len(venues), C.N_POINTS, 2):
        raise SystemExit(f"wrong shape of venues_points.json: {pts.shape}")
    dsm, dtm, cls, grid = load_rasters()
    t0 = time.time()
    lo = np.array([grid["x0"], grid["y1"] - grid["height"] * grid["res"]]) + 10
    hi = np.array([grid["x0"] + grid["width"] * grid["res"], grid["y1"]]) - 10
    ok = ((pts > lo) & (pts < hi)).all((1, 2))
    if not ok.all():
        raise SystemExit(f"outside the raster, nothing written: {[v['id'] for v, k in zip(venues, ok) if not k]}")
    p, moved, state = to_open_ground(pts.reshape(-1, 2), cls, grid)
    solid, all_ = compute_horizons(p, dsm, dtm, cls, grid)
    out = encode(np.stack([solid, all_], 1)).reshape(len(venues), C.N_POINTS, 2, C.N_AZ)
    C.DOCS_DATA.joinpath("horizon.bin").write_bytes(out.tobytes())
    C.DOCS_DATA.joinpath("horizon.json").write_text(json.dumps(dict(
        az0=C.AZ0, azStep=C.AZ_STEP, nAz=C.N_AZ, nPoints=C.N_POINTS, quant=C.ELEV_QUANT,
        layers=["solid", "all"], n=len(venues), ids=id_hash(v["id"] for v in venues))))
    print(f"{len(venues)} venues, {len(p)} points, {time.time() - t0:.1f} s, {out.nbytes / 1e6:.1f} MB")
    print(f"points kept {np.mean(state == 0):.1%}, moved off a wall {np.mean(state == 1):.1%}, "
          f"moved out of a building {np.mean(state == 2):.1%} (median {np.median(moved[state == 2]) if (state == 2).any() else 0:.1f} m), "
          f"stuck inside {np.mean(state == 3):.1%}")
    stuck = (state == 3).reshape(-1, C.N_POINTS).sum(1)
    print("venues with 3 or more stuck points:", [v["id"] for v, s in zip(venues, stuck) if s >= 3][:40])


if __name__ == "__main__":
    main()
