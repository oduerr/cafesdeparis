"""End to end: what the site says for the terraces at the moment of the flight, against the photo at the same points."""
import json, os, sys
import numpy as np
from areas import AREAS, OUT, ROOT, SIZE
from ground import SHIFT
from vintages import VINTAGES
from accuracy import sun
sys.path.insert(0, str(ROOT))
from pipeline.horizon import to_open_ground
S = OUT / os.environ.get("SNAP", "snap")
vp = json.loads((S / "venues_points.json").read_text()); P = np.array([v["points"] for v in vp], float)
H = np.fromfile(S / "horizon.bin", "u1").reshape(len(vp), 5, 2, 133); cls = np.load(S / "cls.npy"); G = json.loads((S / "grid.json").read_text())
if (S / "awnings.npy").exists(): cls[tuple(np.load(S / "awnings.npy").T)] = 0
FA = [v.get("facing") for v in json.loads((S / "venues.json").read_text())["venues"]]
for tag in ("hr", "2021", "2018", "2014"):
    acc = json.loads((OUT / f"accuracy_{tag}.json").read_text()); tot = np.zeros((3, 2), int); frac = []; rows = []
    for a, (x, y, role) in AREAS.items():
        lab = np.load(OUT / f"masks_{tag}_{a}.npz")["label"]; pick = acc["areas"][a]["pick"]
        for i in np.flatnonzero((P[:, 2, 0] > x + 5) & (P[:, 2, 0] < x + SIZE - 5) & (P[:, 2, 1] > y + 5) & (P[:, 2, 1] < y + SIZE - 5)):
            q = to_open_ground(P[i], cls, G)[0]
            c, r = ((q[:, 0] - x + SHIFT) * 2).astype(int), ((y + SIZE + SHIFT - q[:, 1]) * 2).astype(int)
            if min(r.min(), c.min()) < 2 or max(r.max(), c.max()) > 1997: continue
            b = (r[2] // 250) * 8 + c[2] // 250; az, el = sun(VINTAGES[tag][1], acc["times"][pick[b]], x, y)
            u = (az - 48) / 2; k = int(u); h = (H[i, :, :, k] + (H[i, :, :, k + 1].astype(float) - H[i, :, :, k]) * (u - k)) * .25
            st = np.where(el <= h[:, 0], 2, np.where(el <= h[:, 1], 1, 0))
            L = np.array([lab[rr-1:rr+2, cc-1:cc+2] for rr, cc in zip(r, c)]).reshape(5, 9)
            li, da = (L == 1).sum(1), (L == 0).sum(1); ok = np.maximum(li, da) >= 6
            for s_, l_ in zip(st[ok], (li > da)[ok]): tot[s_, int(l_)] += 1
            if FA[i] is not None: rows += [(FA[i], abs((FA[i] - az + 180) % 360 - 180), s_, l_) for s_, l_ in zip(st[ok], (li > da)[ok])]
            if ok.sum() >= 4: frac.append(((st[ok] == 0).mean(), (li > da)[ok].mean()))
    f = np.array(frac); n = tot.sum()
    print(f"{tag}: points n={n} | site sun: photo light {tot[0,1]} dark {tot[0,0]} | site tree shade: light {tot[1,1]} dark {tot[1,0]} | site building shade: light {tot[2,1]} dark {tot[2,0]} | agreement {(tot[0,1]+tot[1,0]+tot[2,0])/n:.3f}, without tree points {(tot[0,1]+tot[2,0])/(tot[0].sum()+tot[2].sum()):.3f}; terraces n={len(f)} majority agrees {np.mean((f[:,0]>.5)==(f[:,1]>.5)):.3f}")
    # The own facade stands between point and sun when the terrace faces away from it: shade is certain there.
    # A light pixel at such a point is not the ground but the roof or wall of the leaning building.
    R = np.array(rows, float); Q = ((R[:, 0] + 45) // 90) % 4
    k = (R[:, 1] > 100) & (R[:, 2] == 2); print(f"   facing away from the sun (> 100 deg), own facade shades it: n={k.sum()}, photo light all the same: {R[k, 3].mean():.2f}; by facing N/E/S/W:",
        [f"{R[k & (Q == q), 3].mean():.2f}" if (k & (Q == q)).sum() > 20 else "-" for q in range(4)])
    k = (R[:, 1] <= 80) & (R[:, 2] != 1); print(f"   facing the sun (< 80 deg), no tree: n={k.sum()}, agreement {np.mean((R[k, 2] == 0) == (R[k, 3] == 1)):.3f}, site shade/photo light {np.mean((R[k, 2] == 2) & (R[k, 3] == 1)):.3f}, site sun/photo dark {np.mean((R[k, 2] == 0) & (R[k, 3] == 0)):.3f}")
