"""Decide for every raster cell: 0 ground/low, 1 solid (building, wall, bridge), 2 vegetation.

The main source is IGN's picture of the LiDAR point classes: it separates buildings and trees very well.
The BD TOPO footprints only settle the cells that the picture leaves open. The step also repairs dsm.npy:

- The surface raster is interpolated where the laser saw nothing. Next to a high facade this gives a false
  ramp from the roof edge down to the street. Such cells outside the buildings go back to terrain height.
- Voids inside a building (dark or glass roofs) get the height of the nearest measured roof cell.
- Awnings and glazed terraces (below 3.5 m, next to a facade, outside the footprint) are removed.
- Lone lamp posts disappear, small "building" specks in a tree become tree.
- Masts and other needles on or beside buildings are cut down to the surface around them.

Input: dsm_raw.npy (as downloaded). Output: dsm.npy (repaired) and cls.npy.
"""
import json

import numpy as np
from scipy import ndimage as ndi

from . import config as C
from .fetch_heights import CLASS_RGB, DSM_RAW

LOW = 2.0            # lower things are "ground/low", metres
AWNING_H = 3.5       # awnings and glazed terraces are lower than this
AWNING_REACH = 4.0   # and end within this distance of the building footprint
NEEDLE_H = 6.0       # a thin thing that stands higher than this above its surroundings is a mast
SPECK_M2, SPECK_H = 15.0, 5.0    # smaller and higher than this, without a building: lamp post or bit of a tree

COLOURS = {"building": [0xB41414], "bridge": [0xF0F000], "ground": [0xCF9646, 0x288C8C],
           "veg": [0x46963C, 0x5A6E28, 0x507172, 0x556189]}


def footprints(shape_, grid):
    """Mask of the BD TOPO buildings."""
    from rasterio.features import rasterize
    from rasterio.transform import from_origin
    from shapely.geometry import shape
    geoms = [shape(f["geometry"]) for f in json.loads(C.BUILDINGS.read_text())["features"]]
    return rasterize(geoms, out_shape=shape_, dtype="u1",
                     transform=from_origin(grid["x0"], grid["y1"], grid["res"], grid["res"])).astype(bool)


def disk(r):
    y, x = np.mgrid[-r:r + 1, -r:r + 1]
    return x * x + y * y <= r * r + r * 0.5


def classify(dsm, dtm, rgb, fp):
    """Return (cls, repaired dsm, counts). rgb = colours of IGNF_LIDAR-HD_CLASS, fp = footprint mask."""
    key = (rgb[..., 0].astype("u4") << 16) | (rgb[..., 1].astype("u4") << 8) | rgb[..., 2]
    is_ = {k: np.isin(key, v) for k, v in COLOURS.items()}
    del key
    built = is_["building"] | is_["bridge"]
    veg, ground = is_["veg"], is_["ground"]
    dsm, n = dsm.copy(), {}
    high = dsm - dtm > LOW

    # Nearest cell with a sure label. Its class and height settle the open cells.
    ir, ic = ndi.distance_transform_edt(~(built | veg), return_distances=False, return_indices=True)
    near_veg = veg[ir, ic]
    open_ = high & ~built & ~veg
    closed = ndi.binary_closing(built, disk(3))        # small gaps in a roof
    solid = built | (open_ & (closed | (fp & ~near_veg & ~ground)))

    # Voids inside a building: use the nearest measured roof
    void = fp & ~built & ~veg & ~ground
    lab, k = ndi.label(void)
    void &= (np.bincount(lab.ravel(), minlength=k + 1) > 40)[lab]     # > 10 m2
    del lab
    void &= built[ir, ic]
    roof = dsm[ir, ic]
    void &= roof > dsm + 2
    dsm[void] = roof[void]
    solid |= void
    n["void_roof_filled"] = int(void.sum())

    # Roof gardens: "vegetation" well inside a footprint that is not much higher than the roof beside it
    inner = ndi.binary_erosion(fp, disk(3))
    ir, ic = ndi.distance_transform_edt(~built, return_distances=False, return_indices=True)
    garden = veg & inner & high & (dsm <= dsm[ir, ic] + 3)
    solid |= garden
    n["roof_garden"] = int(garden.sum())
    del ir, ic, roof, inner

    # False ramps beside buildings
    ramp = open_ & ~solid & ~near_veg
    dsm[ramp] = dtm[ramp]
    n["ramp_removed"] = int(ramp.sum())

    # Awnings, glazed terraces
    near_fp = ndi.binary_dilation(fp, disk(round(AWNING_REACH / C.RES)))
    awning = solid & ~fp & near_fp & ~is_["bridge"] & high & (dsm - dtm < AWNING_H)
    dsm[awning] = dtm[awning]
    n["awning_removed"] = int(awning.sum())

    # Masts: higher than the opened surface (window 2.5 m) by NEEDLE_H
    opened = ndi.grey_opening(dsm, size=(5, 5))
    needle = solid & (dsm - opened > NEEDLE_H) & ~ndi.binary_dilation(~(solid | veg), disk(2))
    dsm[needle] = opened[needle]
    n["needle_cut"] = int(needle.sum())

    cls = np.zeros(dsm.shape, "u1")
    high = dsm - dtm > LOW
    cls[high & ~solid] = 2
    cls[high & solid] = 1

    # Specks: small, tall, away from any building. Inside a tree they are part of it, alone they are lamp posts
    lab, k = ndi.label(cls == 1, np.ones((3, 3)))
    ids = np.arange(k + 1)
    small = np.bincount(lab.ravel(), minlength=k + 1) < SPECK_M2 / C.RES ** 2
    tall = ndi.maximum(dsm - dtm, lab, ids) > SPECK_H
    alone = ndi.maximum(near_fp, lab, ids) == 0
    in_tree = ndi.maximum(ndi.binary_dilation(cls == 2, disk(1)), lab, ids) > 0
    speck = small & tall & alone
    speck[0] = False
    tree, post = (speck & in_tree)[lab], (speck & ~in_tree)[lab]
    cls[tree] = 2
    cls[post] = 0
    dsm[post] = dtm[post]
    n["speck_to_tree"], n["speck_removed"] = int(tree.sum()), int(post.sum())
    return cls, dsm, n


def main():
    grid = json.loads(C.GRID.read_text())
    dsm, dtm, rgb = np.load(DSM_RAW), np.load(C.DTM), np.load(CLASS_RGB)
    cls, fixed, n = classify(dsm, dtm, rgb, footprints(dsm.shape, grid))
    np.save(C.CLS, cls)
    np.save(C.DSM, fixed)
    a = C.RES ** 2 / 1e4
    print({k: f"{v} cells = {v * a:.2f} ha" for k, v in n.items()})
    print("share ground/solid/vegetation:", (np.bincount(cls.ravel(), minlength=3) / cls.size).round(3))


if __name__ == "__main__":
    main()
