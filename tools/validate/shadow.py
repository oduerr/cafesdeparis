"""Independent shadow computation: ray marching on the height raster, and footprint prisms.
Shares no code with pipeline/ or docs/js."""
import numpy as np
from numba import njit, prange
from pyproj import Transformer

_to_ll = Transformer.from_crs(2154, 4326, always_xy=True)
_to_l93 = Transformer.from_crs(4326, 2154, always_xy=True)

def lonlat(x, y):
    return _to_ll.transform(x, y)

def grid_offset(x, y):
    """grid azimuth minus true azimuth (degrees), measured by walking 100 m to true north."""
    lon, lat = lonlat(x, y)
    x1, y1 = _to_l93.transform(lon, lat + 100 / 111200)
    return float(np.degrees(np.arctan2(x1 - x, y1 - y)))

@njit(parallel=True, fastmath=False, cache=True)
def horizon_tan(dsm, res, rows, cols, z0, az_grid_deg, dmin, dmax, zmax, nearest):
    """Largest tangent of the obstruction angle seen from (rows, cols, z0) towards az (grid degrees).
    nearest: cells are flat-topped boxes (True) or a bilinear surface (False)."""
    a = np.deg2rad(az_grid_deg)
    dc, dr = np.sin(a) / res, -np.cos(a) / res     # per metre
    H, W = dsm.shape
    out = np.zeros(rows.size, np.float32)
    for i in prange(rows.size):
        best, t = 0.0, dmin
        r0, c0, z = rows[i], cols[i], z0[i]
        while t < dmax:
            if best * t > zmax - z:                 # nothing on the raster can be higher
                break
            r, c = r0 + dr * t, c0 + dc * t
            if nearest:
                r, c = np.floor(r + 0.5), np.floor(c + 0.5)
            ir, ic = int(np.floor(r)), int(np.floor(c))
            if ir < 0 or ic < 0 or ir >= H - 1 or ic >= W - 1:
                break
            fr, fc = r - ir, c - ic
            h = ((1-fr)*((1-fc)*dsm[ir, ic] + fc*dsm[ir, ic+1]) + fr*((1-fc)*dsm[ir+1, ic] + fc*dsm[ir+1, ic+1]))
            v = (h - z) / t
            if v > best:
                best = v
            t += 0.5 * res
        out[i] = best
    return out

def prism_horizon_tan(polys, tops, xy, z0, az_grid_deg, dmax=400.0):
    """Same quantity from extruded footprints (shapely), one ray per point."""
    import shapely
    from shapely import STRtree
    a = np.deg2rad(az_grid_deg)
    d = np.array([np.sin(a), np.cos(a)])
    rays = shapely.linestrings(np.stack([xy + 0.05 * d, xy + dmax * d], 1))
    tree = STRtree(polys)
    i, j = tree.query(rays, predicate="intersects")
    dist = shapely.distance(shapely.points(xy[i]), shapely.intersection(rays[i], np.asarray(polys, object)[j]))
    v = (np.asarray(tops)[j] - z0[i]) / np.maximum(dist, 0.05)
    out = np.zeros(len(xy))
    np.maximum.at(out, i, v)
    return out
