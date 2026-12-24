"""How much do two simplifications matter for the terraces?
A: awnings / parasols above 3.5 m that stay solid. B: trees that are solid down to the ground.
Sun every 10 minutes on the 21st of March to October (elevation > 5 deg, 9:00 to 20:00 clock time)."""
import json, sys
import numpy as np, pandas as pd, pvlib
from numba import njit, prange
from scipy import ndimage as ndi
from areas import OUT, ROOT
from shadow import grid_offset
sys.path.insert(0, str(ROOT))
from pipeline.classify import footprints
from pipeline.horizon import to_open_ground
S = OUT / "snap"
V = json.loads((S / "venues.json").read_text())["venues"]; G = json.loads((S / "grid.json").read_text())
dsm, dtm, cls = (np.load(S / f"{k}.npy") for k in ("dsm", "dtm", "cls"))
P = to_open_ground(np.array([v["points"] for v in json.loads((S / "venues_points.json").read_text())], float).reshape(-1, 2), cls, G)[0]
C, R = (P[:, 0] - G["x0"]) * 2, (G["y1"] - P[:, 1]) * 2
Z = dtm[R.astype(int), C.astype(int)].astype("f8") + 1.2
t = pd.DatetimeIndex(np.concatenate([pd.date_range(f"2027-{m:02d}-21 09:00", f"2027-{m:02d}-21 20:00", freq="10min", tz="Europe/Paris") for m in range(3, 11)]))
s = pvlib.solarposition.get_solarposition(t, 48.862, 2.388); k = s.apparent_elevation.values > 5
az, el = s.azimuth.values[k], s.apparent_elevation.values[k]; off = grid_offset(*P.mean(0))

@njit(parallel=True, cache=True)
def states(R, C, Z, az, el, dsm, dtm, cls, clear, frac, hmax):
    """0 lit, 1 tree, 2 solid. clear: tree crowns begin at max(clear metres, frac * height) above ground (0,0 = solid trees)."""
    out = np.zeros((R.size, az.size), np.uint8)
    for i in prange(R.size):
        for q in range(az.size):
            sx, sy, te = np.sin(az[q]), np.cos(az[q]), np.tan(el[q]); d = 1.0; st = 0
            while Z[i] + d * te < hmax:
                r, c = int(R[i] - sy * d * 2), int(C[i] + sx * d * 2)
                if r < 0 or c < 0 or r >= dsm.shape[0] or c >= dsm.shape[1]: break
                h = Z[i] + d * te
                if cls[r, c] == 2:
                    g = dtm[r, c]
                    if g > h: st = 2; break
                    if dsm[r, c] >= h and h >= g + (0. if clear == 0 else max(clear, frac * (dsm[r, c] - g))): st = 1
                elif dsm[r, c] >= h: st = 2; break
                d += max(.25, .004 * d)
            out[i, q] = st
    return out
A = np.radians(az + off); E = np.radians(el); hm = float(dsm.max())
base = states(R, C, Z, A, E, dsm, dtm, cls, 0., 0., hm)
def venue(st): return (st == 0).reshape(len(V), 5, -1).sum(1) >= 3
def report(name, st):
    a, b = venue(base), venue(st); gain = (b.sum(1) - a.sum(1)) / 48                     # hours per day (8 days, 6 steps/h)
    print(f"{name}: sunny venue-times {a.mean():.4f} -> {b.mean():.4f}; changed {np.mean(a != b):.4f}; venues that gain > 10 min/day {np.sum(gain > 1/6)}, > 30 min {np.sum(gain > .5)}, > 1 h {np.sum(gain > 1)}, > 2 h {np.sum(gain > 2)}; median gain of those > 10 min {np.median(gain[gain > 1/6]) if (gain > 1/6).any() else 0:.2f} h")
    return gain
fp = footprints(dsm.shape, G); H = dsm - dtm
near = ndi.distance_transform_edt(~fp) * .5; solid = cls == 1
print("solid points of base:", np.bincount(base.ravel(), minlength=3) / base.size)
for top in (4.5, 5., 6., 8.):
    for edge in (.5, 1.):
        x = solid & (near > edge) & (near < 8) & (H < top)
        d2, c2 = dsm.copy(), cls.copy(); d2[x] = dtm[x]; c2[x] = 0
        g = report(f"A remove solid outside footprints, > {edge} m from them, below {top} m ({x.sum()/4:.0f} m2)", states(R, C, Z, A, E, d2, dtm, c2, 0., 0., hm))
        if top == 6. and edge == .5:
            for i in np.argsort(-g)[:15]: print("     ", V[i]["id"], V[i]["name"], V[i].get("addr"), f"+{g[i]:.1f} h/day")
            print("      named:", [(v["name"], round(float(g[i]), 1)) for i, v in enumerate(V) if any(n in v["name"].lower() for n in ("falstaff", "chacha", "vin & mar", "vin et mar"))])
            rr, cc = R.astype(int), C.astype(int); d = ndi.distance_transform_edt(~x[max(0, rr.min()-40):, :]) * .5
            dd = d[rr - max(0, rr.min()-40), cc].reshape(len(V), 5); print("      venues with such a cell within 1.5 m of >= 3 points:", int(((dd < 1.5).sum(1) >= 3).sum()))
for clear, frac in ((2.5, 0.), (3., .3), (4., .4)):
    st = states(R, C, Z, A, E, dsm, dtm, cls, clear, frac, hm); report(f"B crowns from max({clear} m, {frac} h)", st)
    tr = base == 1; print("     tree-shaded points that become lit, by sun elevation:", {f"{a}-{b}": f"{np.mean(st[:, (el >= a) & (el < b)][tr[:, (el >= a) & (el < b)]] == 0):.2f} of {tr[:, (el >= a) & (el < b)].mean():.3f}" for a, b in ((5, 15), (15, 25), (25, 40), (40, 70))})
