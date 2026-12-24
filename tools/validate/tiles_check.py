"""Height tiles against raw IGN heights that were fetched separately: position, scale, vegetation bit."""
import json, math
import numpy as np
from PIL import Image
from pyproj import Transformer
from areas import AREAS, MARGIN, ROOT, SIZE
from ground import SHIFT, load
T = Transformer.from_crs(2154, 3857, always_xy=True); W = 2 * math.pi * 6378137.0
rng = np.random.default_rng(0)
for a, (x, y, _) in AREAS.items():
    g = load(a); r, c = rng.integers(400, 2800, (2, 60000)); cache = {}
    def tile(dx, dy):
        px, py = T.transform(x - MARGIN - SHIFT + (c + .5) * .5 + dx, y + SIZE + MARGIN + SHIFT - (r + .5) * .5 + dy)
        u, v = (px + W/2) / W * 2**16, (W/2 - py) / W * 2**16; tx, ty = u.astype(int), v.astype(int)
        i, j = ((v - ty) * 512).astype(int), ((u - tx) * 512).astype(int); out = np.zeros((r.size, 3), int)
        for k in {*zip(tx.tolist(), ty.tolist())}:
            if k not in cache: cache[k] = np.asarray(Image.open(ROOT / f"docs/tiles/16/{k[0]}/{k[1]}.png")).astype(int)
            m = (tx == k[0]) & (ty == k[1]); out[m] = cache[k][i[m], j[m], :3]
        return out
    t = tile(0, 0); s = ((t[:, 0] * 256 + t[:, 1]) & 0x7fff) / 10; gr = s - t[:, 2] / 2
    best = min(((np.abs((lambda q: ((q[:, 0]*256+q[:, 1]) & 0x7fff) / 10)(tile(dx, dy)) - g["dsm"][r, c]) > 1).mean(), dx, dy) for dx in np.arange(-1, 1.1, .25) for dy in np.arange(-1, 1.1, .25))
    print(f"{a:13} median |surface diff| {np.median(np.abs(s - g['dsm'][r, c])):.2f} m, share > 1 m {np.mean(np.abs(s - g['dsm'][r, c]) > 1):.3f}; ground diff median {np.median(gr - g['dtm'][r, c]):+.2f}; best offset of the tiles (m east, north) {best[1:]} with {best[0]:.3f}")
