"""Independent check with real data: the layer against a plain ray march through the 0.5 m
surface model in Lambert-93 (data/build), at random points. This also covers the tiles.

.venv/bin/python tests/shadow/test_real.py [--lod=1] [--js=<other module> --tiles=<other tiles>]
--lod=1 or 2: the reduced levels of the zoomed-out map.
"""
import base64
import json
import math
import sys

import numpy as np
import pyproj

from common import ROOT, chrome, open_page, server
from screens import TIMES, sun

PLACES = {"voltaire": (2.3800, 48.8578), "gambetta": (2.3985, 48.8651), "belleville": (2.3850, 48.8705)}
W = 900


def main(lod=0, limit=None, **q):
    lod = int(lod)
    limit = limit or (0.97, 0.95, 0.9)[lod]
    K = 65536 * 512 >> lod                       # pixels of this level across the world
    g = json.loads((ROOT / "data/build/grid.json").read_text())
    dsm = np.load(ROOT / "data/build/dsm.npy", mmap_mode="r")
    dtm = np.load(ROOT / "data/build/dtm.npy", mmap_mode="r")
    cls = np.load(ROOT / "data/build/cls.npy", mmap_mode="r")
    to_l93 = pyproj.Transformer.from_crs(4326, 2154, always_xy=True)
    proj = pyproj.Proj(2154)
    rng = np.random.default_rng(1)
    worst = 1
    with server() as host, chrome(900, 900) as page:
        for place, (lng, lat) in PLACES.items():
            s = math.sin(math.radians(lat))
            cx = int((lng + 180) / 360 * K)
            cy = int((0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * K)
            conv = proj.get_factors(lng, lat).meridian_convergence     # grid north vs true north
            px = cx + rng.integers(-W // 2 + 60, W // 2 - 60, 6000)
            py = cy + rng.integers(-W // 2 + 60, W // 2 - 60, 6000)
            lon = (px + 0.5) / (K) * 360 - 180
            la = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * (py + 0.5) / (K)))))
            X, Y = to_l93.transform(lon, la)

            def at(a, x, y):
                return np.asarray(a[np.floor((g["y1"] - y) / g["res"]).astype(int), np.floor((x - g["x0"]) / g["res"]).astype(int)])

            for i, t in enumerate(TIMES):
                az, el = sun(t)
                if i == 0:
                    open_page(page, host, base="blank", lng=lng, lat=lat, zoom=15.9 - lod, az=az, el=el, **q)
                else:
                    page.evaluate("([a,e]) => { shadows.setSun(a,e); return settled(); }", [az, el])
                r = page.evaluate("([x,y,w]) => readShadow(x,y,w,w)", [cx - W // 2, cy - W // 2, W])
                f = {k: np.frombuffer(base64.b64decode(r[k]), np.uint8).reshape(W, W) / 255 for k in r}
                u, v = px - cx + W // 2, py - cy + W // 2
                a = math.radians(az + conv)
                veg0 = at(cls, X, Y) == 2
                h0 = np.where(veg0, at(dtm, X, Y), at(dsm, X, Y)) + 0.12
                solid = np.zeros(len(X), bool)
                tree = veg0.copy()
                for d in np.arange(0.8, 700, 0.5):
                    x, y = X + d * math.sin(a), Y + d * math.cos(a)
                    hit = at(dsm, x, y) > h0 + d * math.tan(math.radians(el))
                    c = at(cls, x, y) == 2
                    solid |= hit & ~c
                    tree |= hit & c
                got_s, got_t = f["solid"][v, u] > 0.5, f["tree"][v, u] > 0.5
                # Points at a shadow edge (the layer changes within 2 texels) are counted apart.
                sharp = np.zeros(len(X), bool)
                for dx in (-2, 0, 2):
                    for dy in (-2, 0, 2):
                        sharp |= (f["solid"][v + dy, u + dx] > 0.5) != got_s
                agree, inner = (got_s == solid).mean(), (got_s == solid)[~sharp].mean()
                ground = np.asarray(at(cls, X, Y) == 0)
                agree_t = (got_t == tree)[~solid].mean()
                worst = min(worst, inner)
                print(f"{place:10} {t[5:]}  el {el:5.1f}  solid shade {solid.mean():.2f}  agreement {agree:.3f}, "
                      f"on the ground {(got_s == solid)[ground].mean():.3f}, away from edges {inner:.4f}, trees {agree_t:.3f}")
    print("ok" if worst > limit else "FAILED", f"worst {worst:.4f}")
    return 0 if worst > limit else 1


if __name__ == "__main__":
    sys.exit(main(**dict(a[2:].split("=") for a in sys.argv[1:])))
