"""Estimate the sun position (grid azimuth, elevation) from the photo shadows, two free parameters, no clock.
Then compare with the astronomical sun track of the flight date (pvlib)."""
import json, sys
import numpy as np, pandas as pd, pvlib
from areas import AREAS, OUT, SIZE
from ground import crop, feats, load, M
from shadow import grid_offset, horizon_tan, lonlat
from vintages import VINTAGES

def label(area, tag, mask):
    """Photo label per 0.5 m pixel: 1 light, 0 dark, -1 ambiguous. Uses only the photo.
    Score = log luminance - log(blue/red): shadows are darker and bluer (sky light)."""
    l, b = feats(area, tag)
    s = l - b
    v = s[mask]
    h, e = np.histogram(v, 400, range=np.percentile(v, [.2, 99.8]))
    c = (e[1:] + e[:-1]) / 2
    w = np.cumsum(h); mu = np.cumsum(h * c)
    with np.errstate(all="ignore"):
        T = c[np.nanargmax((mu[-1] * w / w[-1] - mu) ** 2 / np.where((w > 0) & (w < w[-1]), w * (w[-1] - w), np.nan))]          # Otsu
    lo, hi = np.median(v[v < T]), np.median(v[v >= T])
    band = 0.15 * (hi - lo)
    out = np.full(s.shape, -1, np.int8)
    out[s < T - band] = 0
    out[s > T + band] = 1
    return out

def bacc(lit, lab):
    return 0.5 * (lit[lab == 1].mean() + (~lit[lab == 0]).mean())

def sample(area, tag, n=40000, dmin=3.0, seed=0):
    g = load(area)
    m = crop(g["low"]) & (crop(g["dist"]) > dmin)
    lab = label(area, tag, m)
    r, c = np.nonzero(m & (lab >= 0))
    k = np.random.default_rng(seed).choice(r.size, min(n, r.size), replace=False)
    r, c = r[k], c[k]
    return g, r + M, c + M, lab[r, c]

NEAREST = True
def fit(samples, azs, els):
    best = []
    tl = np.tan(np.deg2rad(els))
    for az in azs:
        lit_t, lab = [], []
        for g, r, c, lb in samples:
            z = g["dtm"][r, c]
            lit_t.append(horizon_tan(g["dsm"], .5, r.astype("f8"), c.astype("f8"), z.astype("f8"), az, .7, 300., float(g["dsm"].max()), NEAREST))
            lab.append(lb)
        h, lab = np.concatenate(lit_t), np.concatenate(lab)
        s1, s0 = np.sort(h[lab == 1]), np.sort(h[lab == 0])
        best.append(.5 * (np.searchsorted(s1, tl) / s1.size + 1 - np.searchsorted(s0, tl) / s0.size))
    return np.array(best)

def fit2(samples):
    A, E = np.arange(80, 281, 4.), np.arange(15, 66, 1.)
    b = fit(samples, A, E); i, j = np.unravel_index(b.argmax(), b.shape)
    A, E = A[i] + np.arange(-5, 5.1, .25), E[j] + np.arange(-3, 3.1, .1)
    b = fit(samples, A, E); i, j = np.unravel_index(b.argmax(), b.shape)
    # sub-grid peak by a quadratic through the top of the score
    p = np.polyfit(A[max(0,i-6):i+7], b[max(0,i-6):i+7, j], 2); az = -p[1] / (2 * p[0])
    p = np.polyfit(E[max(0,j-6):j+7], b[i, max(0,j-6):j+7], 2); el = -p[1] / (2 * p[0])
    return az, el, b.max()

def track(date, x, y):
    lon, lat = lonlat(x, y)
    t = pd.date_range(date + " 06:00", date + " 18:00", freq="30s", tz="UTC")
    s = pvlib.solarposition.get_solarposition(t, lat, lon, altitude=60)
    return t, s["azimuth"].values, s["apparent_elevation"].values

def nearest(date, x, y, az_true, el):
    t, a, e = track(date, x, y)
    d = np.hypot((a - az_true) * np.cos(np.deg2rad(el)), e - el)
    i = d.argmin()
    return t[i], a[i], e[i], d[i]

if __name__ == "__main__":
    tags = sys.argv[1:] or list(VINTAGES)
    res = {}
    for tag in tags:
        sets = {a: [sample(a, tag)] for a in AREAS}
        sets["FIT"] = [s for a in AREAS if AREAS[a][2] == "fit" for s in sets[a]]
        for name, s in sets.items():
            az, el, b = fit2(s)
            x, y, _ = AREAS.get(name, AREAS["oberkampf"])
            off = grid_offset(x + 500, y + 500)
            date = VINTAGES[tag][1]
            t, a, e, d = nearest(date, x, y, az - off, el)
            res[f"{tag}/{name}"] = dict(az_grid=az, el=el, bacc=b, off=off, az_true=az - off, utc=str(t)[:19], az_astro=a, el_astro=e, miss=d)
            print(f"{tag:5}{name:13} grid az {az:7.2f} el {el:5.2f} bacc {b:.4f} | true az {az-off:7.2f} | sun {str(t)[:16]}Z az {a:7.2f} el {e:5.2f} miss {d:.2f} deg", flush=True)
    (OUT / f"fit_{'_'.join(tags)}.json").write_text(json.dumps(res, indent=1))
