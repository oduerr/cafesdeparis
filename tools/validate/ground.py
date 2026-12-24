"""Ground pixels and photo features on the 0.5 m height grid of one area."""
import numpy as np
from PIL import Image
from rasterio import features
from rasterio.transform import from_origin
from scipy import ndimage as ndi
from shapely.geometry import shape
from areas import AREAS, MARGIN, SIZE, OUT, RAW, buildings, height, photo

M = MARGIN * 2       # margin in pixels
# IGN's native 0.5 m cells are centred on multiples of 0.5 m. A WMS request with a box on whole metres is
# answered by nearest neighbour, so each value belongs 0.25 m west and 0.25 m north of the requested cell centre.
SHIFT = 0.25
def load(area):
    f = RAW / f"ground_{area}.npz"
    if f.exists():
        return dict(np.load(f))
    x, y, _ = AREAS[area]
    dsm, dtm = height(area), height(area, "MNT")
    tr = from_origin(x - MARGIN - SHIFT, y + SIZE + MARGIN + SHIFT, 0.5, 0.5)
    geo = [shape(b["geometry"]) for b in buildings(area)]
    foot = features.rasterize(geo, dsm.shape, transform=tr, all_touched=True).astype(bool)
    dist = ndi.distance_transform_edt(~foot).astype("f4") * 0.5           # metres to the next footprint
    low = (dsm - dtm) < 0.3
    low = ndi.binary_erosion(low, iterations=2)                           # 1 m away from cars, trees, walls
    # solid surface: height only where a footprint is (+1 m), otherwise terrain -> trees removed
    solid = np.where(dist <= 1.0, dsm, dtm)
    d = dict(dsm=dsm, dtm=dtm, solid=solid.astype("f4"), foot=foot, dist=dist, low=low)
    np.savez(f, **d)
    return d

def feats(area, tag):
    """(log luminance, log blue/red) at 0.5 m over the 1 km square."""
    p = np.pad(photo(area, tag=tag), ((5, 5), (5, 5), (0, 0)), "edge")
    o = 5 - SHIFT / 0.2
    a = np.asarray(Image.fromarray(p).resize((SIZE*2, SIZE*2), Image.BOX, box=(o, o, o + 5000, o + 5000)), "f4") + 1
    return np.log(a @ np.array([.3, .59, .11], "f4")), np.log(a[..., 2] / a[..., 0])

def crop(m):
    return m[M:-M, M:-M]
