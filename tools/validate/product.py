"""The finished product (docs/data + docs/js, run in node) against own ray marching for random venues and times.
Sun: pvlib. Zone: zoneinfo. Rays: exact sun azimuth, no bins, no quantisation."""
import datetime as dt, json, os, subprocess, sys
from zoneinfo import ZoneInfo
import numpy as np, pandas as pd, pvlib
from areas import OUT, ROOT
from shadow import grid_offset, horizon_tan, lonlat
sys.path.insert(0, str(ROOT))

NV, NT = int(sys.argv[1]) if len(sys.argv) > 1 else 200, 20
rng = np.random.default_rng(2024)
B = D = OUT / os.environ.get("SNAP", "snap")                                          # made by snapshot.sh
venues = json.loads((D / "venues.json").read_text())["venues"]
vp = json.loads((B / "venues_points.json").read_text()); meta = json.loads((D / "horizon.json").read_text())
assert [v["id"] for v in venues] == [v["id"] for v in vp], "order of venues_points.json differs from venues.json"
assert (D / "horizon.bin").stat().st_size == len(venues) * meta["nPoints"] * 2 * meta["nAz"], "size of horizon.bin"
G = json.loads((B / "grid.json").read_text()); raw = np.array([v["points"] for v in vp], float)
inside = ((raw > [G["x0"] + 10, G["y1"] - G["height"] * .5 + 10]) & (raw < [G["x0"] + G["width"] * .5 - 10, G["y1"] - 10])).all((1, 2))
print("venues outside the raster:", [v["id"] for v, k in zip(vp, inside) if not k])
Q = []
for i in rng.choice(np.flatnonzero(inside), NV, replace=False):
    n = 0
    while n < NT:                                              # daytime only, 5-minute grid, any day of 2027
        day = dt.date(2027, 1, 1) + dt.timedelta(int(rng.integers(365))); mi = int(rng.integers(60, 276)) * 5
        t = dt.datetime(day.year, day.month, day.day, mi // 60, mi % 60, tzinfo=ZoneInfo("Europe/Paris"))
        Q.append((int(i), str(day), mi, t.timestamp())); n += 1
(OUT / "queries.json").write_text(json.dumps([q[:3] for q in Q]))
subprocess.run(["node", str(ROOT / "tools/validate/product.mjs")], check=True)
A = pd.DataFrame(json.loads((OUT / "answers.json").read_text()))
s = pvlib.solarposition.get_solarposition(pd.to_datetime([q[3] for q in Q], unit="s", utc=True), 48.862, 2.388, altitude=60)
az, el = s["azimuth"].values, s["apparent_elevation"].values
print("clock: largest difference JS - zoneinfo (s):", np.abs(A.ms / 1000 - [q[3] for q in Q]).max())
up = el > .5
print(f"sun: largest difference JS - pvlib, sun up: azimuth {np.abs((A.az - az + 180) % 360 - 180)[up].max():.4f}, elevation {np.abs(A.el - el)[up].max():.4f} deg; up flag differs {int((A.up.values != up).sum())}")

dsm, dtm, cls = (np.load(B / f"{k}.npy") for k in ("dsm", "dtm", "cls"))
if (B / "awnings.npy").exists():                               # the engine ignores the awnings over the terraces
    r, c = np.load(B / "awnings.npy").T; dsm[r, c] = dtm[r, c]; cls[r, c] = 0
HMAX = float(dsm.max())
nt = np.where(cls == 2, dtm, dsm)                              # without vegetation
from pipeline.horizon import to_open_ground                    # only to know where the engine put its points
moved = raw.copy(); p, dist, state = to_open_ground(raw[inside].reshape(-1, 2), cls, G); moved[inside] = p.reshape(-1, 5, 2)
print("engine moves points: kept, off a wall, out of a building, stuck:", (np.bincount(state, minlength=4) / state.size).round(3).tolist(), "| median/95%/max move m", np.percentile(dist[dist > 0], [50, 95, 100]).round(1).tolist())
vi = np.array([q[0] for q in Q])
def mine(P):
    """Point states [query, point]: 0 lit, 1 only trees, 2 buildings."""
    pts = P[vi][up].reshape(-1, 2); a = np.repeat(az[up], 5); e = np.repeat(el[up], 5)
    r, c = (G["y1"] - pts[:, 1]) / .5 - .5, (pts[:, 0] - G["x0"]) / .5 - .5
    z = dtm[np.rint(r).astype(int), np.rint(c).astype(int)].astype("f8") + 1.2
    off = grid_offset(*pts.mean(0)); h = np.zeros((2, len(a)), "f4")
    order = np.argsort(a); u = np.round((a + off) * 5) / 5        # rays in 0.2 degree groups
    for g in np.unique(u):
        k = u == g
        for j, S in enumerate((nt, dsm)):
            h[j, k] = horizon_tan(S, .5, r[k], c[k], z[k], g, 1.0, 1500., HMAX, True)
    te = np.tan(np.deg2rad(e))
    return np.where(h[0] >= te, 2, np.where(h[1] >= te, 1, 0)).reshape(-1, 5), np.degrees(np.arctan(h)).reshape(2, -1, 5)
J = A[up].reset_index(drop=True); js = np.stack([J.sun, J.tree, J.shade], 1)
res = {}
for name, P in (("points as the engine uses them", moved), ("points of venues_points.json", raw)):
    st, h = mine(P); me = np.stack([(st == k).mean(1) for k in range(3)], 1)
    res[name] = st, h, me
    cl = lambda f: np.where(f[:, 0] >= .6, 0, np.where(f[:, 0] + f[:, 1] >= .6, 1, 2))
    a, b = cl(js), cl(me)
    print(f"\n{name}: n={len(a)} venue-times with the sun up")
    print(f"  same fractions exactly {np.all(np.abs(js - me) < .01, 1).mean():.3f} | mean abs difference of the sunny share {np.abs(js[:, 0] - me[:, 0]).mean():.4f}, bias {(js[:, 0] - me[:, 0]).mean():+.4f} | same main state {(a == b).mean():.4f}")
    print("  rows site, columns own (sun, tree, shade):\n", pd.crosstab(pd.Series(a), pd.Series(b)).to_string())
st, h, me = res["points as the engine uses them"]
marg = np.abs(h[1] - el[up][:, None]).min(1); big = np.abs(js[:, 0] - me[:, 0]) >= .59
print(f"\nlarge differences (>= 3 points): {big.sum()} of {len(big)}; the sun is within 1 deg of an edge in {np.mean(marg[big] < 1) if big.any() else 0:.2f} of them")
# deliberate errors: which would fit the site better than the correct computation?
def score(daz=0., del_=0., mirror=False):
    global az, el
    a0, e0 = az, el; az = (360 - a0 if mirror else a0) + daz; el = e0 + del_
    r = np.abs(js[:, 0] - np.stack([(mine(moved)[0] == 0).mean(1)], 1)[:, 0]).mean(); az, el = a0, e0
    return r
print("mean difference of the sunny share if my own computation is wrong on purpose:")
for k, a in dict(correct={}, az_minus1=dict(daz=-1.), az_plus1=dict(daz=1.), az_plus045=dict(daz=.45), az_minus045=dict(daz=-.45), az_minus090=dict(daz=-.9), el_plus05=dict(del_=.5), el_minus05=dict(del_=-.5), mirrored=dict(mirror=True)).items():
    print(f"  {k:12} {score(**a):.4f}")
w = np.argsort(-np.abs(js[:, 0] - me[:, 0]))[:12]; qi = np.flatnonzero(up)[w]
for x, q in zip(w, qi):
    print(f"  {venues[Q[q][0]]['id']:22} {Q[q][1]} {Q[q][2]//60:02d}:{Q[q][2]%60:02d} az {az[q]:.1f} el {el[q]:.1f} site {js[x].round(1).tolist()} own {me[x].round(1).tolist()} horizon own all {h[1][x].round(1).tolist()}")
