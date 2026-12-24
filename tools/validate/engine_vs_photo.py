"""Feed ground pixels of the photo to the pipeline's own horizon engine and compare its verdict with the photo.
Eye height 0, because the photo shows the shadow on the ground. Same 2-degree bins, quantisation and
interpolation as the site. Variants show what a known error would cost."""
import json, sys
import numpy as np
from areas import AREAS, MARGIN, OUT, ROOT, SIZE
from accuracy import ba, sun
from ground import M, SHIFT, crop, load
from shadow import grid_offset
from vintages import VINTAGES
sys.path.insert(0, str(ROOT))
from pipeline import horizon as H, config as C

def verdict(ang, az, el):
    q = H.encode(ang).astype(float); x = (az - C.AZ0) / C.AZ_STEP; b = int(x); f = x - b
    return el / C.ELEV_QUANT <= q[:, b] + (q[:, b+1] - q[:, b]) * f

if __name__ == "__main__":
    dsm, dtm, cls, grid = H.load_rasters()
    old = dict(grid, x0=grid["x0"] + .25, y1=grid["y1"] - .25)     # the grid before the correction
    for tag in ("hr", "2021"):
        acc = json.loads((OUT / f"accuracy_{tag}.json").read_text())
        for a, (x, y, role) in AREAS.items():
            if role != "test": continue
            d = np.load(OUT / f"masks_{tag}_{a}.npz"); g = load(a)
            t = acc["times"][0]                               # the strip that covers most of both test areas
            az, el = sun(VINTAGES[tag][1], t, x, y)
            m = d["ground"] & (d["label"] >= 0) & (crop(g["dist"]) > 1)
            m[:, 1500:] = False                               # the other strip begins in the east
            r, c = np.nonzero(m); k = np.random.default_rng(3).choice(r.size, 40000, replace=False); r, c = r[k], c[k]
            lab = d["label"][r, c]
            xy = np.stack([x - SHIFT + (c + .5) * .5, y + SIZE + SHIFT - (r + .5) * .5], 1)
            line = [f"own ray march {ba(d['shade'][r, c], lab):.4f}"]
            for name, kw, gr in (("engine", {}, grid), ("engine, grid 0.25 m too far SE", {}, old),
                                 ("wrong convergence sign", dict(conv=.45), grid), ("eye 1.2 m", dict(eye_height=1.2), grid)):
                _, al = H.compute_horizons(xy, dsm, dtm, cls, gr, **{"eye_height": 0., "az": az + np.array([-2., 0, 2.]) - (az % 2), **kw})
                C0 = az - (az % 2) - 2
                q = H.encode(al).astype(float); f = (az - C0) / 2; b = int(f); f -= b
                sh = el / .25 <= q[:, b] + (q[:, b+1] - q[:, b]) * f
                line.append(f"{name} {ba(sh, lab):.4f}")
            print(tag, a, f"az {az:.1f} el {el:.1f} |", " | ".join(line), flush=True)
