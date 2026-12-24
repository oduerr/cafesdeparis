"""Fit the sun position per 250 m tile: the photo is a mosaic of flight strips taken at different times."""
import json, sys
import numpy as np
from areas import AREAS, OUT
from fit_sun import fit2, sample, nearest
from ground import M
from shadow import grid_offset
from vintages import VINTAGES
B = 250
if __name__ == "__main__":
    tag = sys.argv[1]; out = []
    for a, (x, y, _) in AREAS.items():
        g, r, c, lab = sample(a, tag, n=250000)
        off = grid_offset(x + 500, y + 500)
        print(tag, a)
        for i in range(4):
            line = []
            for j in range(4):
                k = ((r - M) // 500 == i) & ((c - M) // 500 == j)
                n0, n1 = (lab[k] == 0).sum(), (lab[k] == 1).sum()
                if min(n0, n1) < 800: line.append("      --       "); continue
                az, el, b = fit2([(g, r[k], c[k], lab[k])])
                t, _, e, d = nearest(VINTAGES[tag][1], x, y, az - off, el)
                out.append(dict(area=a, i=i, j=j, az=az - off, el=el, bacc=b, utc=str(t)[11:16], el_astro=e, miss=d, n0=int(n0), n1=int(n1)))
                line.append(f"{az-off:5.1f}/{el:4.1f} {str(t)[11:16]} {el-e:+4.1f} {b:.2f}")
            print("  " + " | ".join(line), flush=True)
    (OUT / f"strips_{tag}.json").write_text(json.dumps(out))
