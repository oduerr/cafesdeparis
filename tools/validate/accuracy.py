"""Agreement of computed and photographed shadows. The clock time of each flight strip is fitted on the "fit" areas
(one parameter: minutes on the known flight date); the "test" areas only choose between these times per 125 m block."""
import json, sys
import numpy as np
from shapely.geometry import shape
from areas import AREAS, MARGIN, OUT, ROOT, SIZE, buildings
from fit_sun import label, sample, track
from ground import M, SHIFT, crop, load
from shadow import grid_offset, horizon_tan, prism_horizon_tan
from vintages import VINTAGES

def sun(date, minute, x, y):
    t, a, e = track(date, x, y)
    i = int(round((minute - 360) * 2))
    return a[i], e[i]                       # true azimuth, apparent elevation

def shade(dsm, z, r, c, az_grid, el, nearest=True):
    h = horizon_tan(dsm, .5, r.astype("f8"), c.astype("f8"), z.astype("f8"), az_grid, .7, 300., float(dsm.max()), nearest)
    return h > np.tan(np.deg2rad(el))

def ba(sh, lab):
    return .5 * (sh[lab == 0].mean() + (~sh[lab == 1]).mean())

def strip_times(tag):
    """Minutes UTC of the flight strips seen in the fit areas."""
    date, found = VINTAGES[tag][1], []
    for a, (x, y, role) in AREAS.items():
        if role != "fit": continue
        off = grid_offset(x + 500, y + 500)
        g, r, c, lab = sample(a, tag, n=120000)
        for i in range(4):
            for j in range(4):
                k = ((r - M) // 500 == i) & ((c - M) // 500 == j)
                if min((lab[k] == 0).sum(), (lab[k] == 1).sum()) < 800: continue
                def sc(m):
                    az, el = sun(date, m, x, y)
                    return ba(shade(g["dsm"], g["dtm"][r[k], c[k]], r[k], c[k], az + off, el), lab[k])
                ms = np.arange(540, 840, 5); s = [sc(m) for m in ms]; m0 = ms[int(np.argmax(s))]
                ms = np.arange(m0 - 6, m0 + 7, 1); s = [sc(m) for m in ms]
                if max(s) > .92: found.append(int(ms[int(np.argmax(s))]))
    found.sort()
    groups = [[found[0]]]
    for f in found[1:]:
        if f - groups[-1][-1] > 6: groups.append([])
        groups[-1].append(f)
    return [float(np.median(g)) for g in groups if len(g) >= 2], groups

def edges(g, lab, sh, m, az_grid):
    """Displacement (m) of the photographed shadow tip against the computed one, along the sun direction.
    Positive: the real shadow is longer."""
    a = np.deg2rad(az_grid); dr, dc = np.cos(a), -np.sin(a)            # away from the sun, in rows/cols
    S = np.full(m.shape, -1, np.int8); S[m] = sh[m]
    r, c = np.nonzero(m & (S == 1))
    t = np.arange(-8, 8.01, .25)                                        # metres
    ok = (r > 20) & (r < m.shape[0] - 20) & (c > 20) & (c < m.shape[1] - 20); r, c = r[ok], c[ok]
    n1 = S[np.rint(r + dr * 2).astype(int), np.rint(c + dc * 2).astype(int)]
    r, c = r[n1 == 0], c[n1 == 0]                                       # lit one metre further
    R = np.rint(r[:, None] + dr * t * 2).astype(int); C = np.rint(c[:, None] + dc * t * 2).astype(int)
    P, Q = S[R, C], lab[R, C]
    # one clean computed edge near 0 and a photo that is known everywhere on the profile
    good = (P >= 0).all(1) & (P[:, t < -1] == 1).all(1) & (P[:, t > 1.5] == 0).all(1) & ((Q >= 0).mean(1) > .8)
    P, Q = P[good], Q[good]
    pos0 = (P == 1).sum(1) * .25 - 8
    d = np.where(Q == 0, 1, np.where(Q == 1, -1, 0))                    # dark +1, light -1
    cum = np.concatenate([np.zeros((len(d), 1)), np.cumsum(d, 1)], 1)
    k = cum.argmax(1); wrong = 1 - (cum.max(1) - np.minimum(cum[:, -1], 0) * 0 + (cum.max(1) - cum[:, -1])) / np.maximum((d != 0).sum(1), 1)
    pos = k * .25 - 8
    keep = (wrong < .12) & (k > 4) & (k < t.size - 4)
    return (pos - pos0)[keep], len(good), int(good.sum()), int(keep.sum())

def conf(sh, lab, sel):
    s, l = sh[sel], lab[sel]
    k = l >= 0; s, l = s[k], l[k]
    return dict(n=int(l.size), shade_dark=int((s & (l == 0)).sum()), shade_light=int((s & (l == 1)).sum()),
                sun_dark=int((~s & (l == 0)).sum()), sun_light=int((~s & (l == 1)).sum()),
                agree=float((s == (l == 0)).mean()), bacc=float(ba(s, l)))

def pipeline_layers(area):
    x, y, _ = AREAS[area]; G = json.loads((ROOT / "data/build/grid.json").read_text())
    r0, c0 = int((G["y1"] - (y + SIZE + MARGIN)) * 2), int((x - MARGIN - G["x0"]) * 2); n = (SIZE + 2 * MARGIN) * 2
    if r0 < 0 or c0 < 0 or r0 + n > G["height"] or c0 + n > G["width"]: return None
    return [np.array(np.load(ROOT / f"data/build/{k}.npy", mmap_mode="r")[r0:r0+n, c0:c0+n]) for k in ("dsm", "dtm", "cls")]

def run(tag):
    date = VINTAGES[tag][1]
    times, groups = strip_times(tag)
    print(tag, date, "strip times from the fit areas (UTC):", [f"{int(t)//60}:{int(t)%60:02d}" for t in times], groups, flush=True)
    res = dict(tag=tag, date=date, times=times, groups=groups, areas={})
    for a, (x, y, role) in AREAS.items():
        off = grid_offset(x + 500, y + 500); g = load(a)
        low, dist = crop(g["low"]), crop(g["dist"])
        lab = label(a, tag, low & (dist > 3))
        m = low & (dist > 1)
        r, c = np.nonzero(m); R, C = r + M, c + M; z = g["dtm"][R, C]
        cand = np.stack([shade(g["dsm"], z, R, C, sun(date, t, x, y)[0] + off, sun(date, t, x, y)[1]) for t in times])
        L = lab[r, c]; blk = (r // 250) * 8 + c // 250; pick = np.zeros(64, int)
        for b in range(64):
            k = blk == b
            if min((L[k] == 0).sum(), (L[k] == 1).sum()) > 100: pick[b] = int(np.argmax([ba(s[k], L[k]) for s in cand]))
            elif b: pick[b] = pick[b - 1]
        p = pick[blk]
        def comp(fn):
            out = np.zeros(r.size, bool)
            for q, t in enumerate(times):
                k = p == q
                if k.any():
                    az, el = sun(date, t, x, y); out[k] = fn(k, az + off, el, t)
            return out
        sh = cand[p, np.arange(r.size)]
        solid = comp(lambda k, az, el, t: shade(g["solid"], z[k], R[k], C[k], az, el))
        far = dist[r, c] > 3
        o = dict(pick=pick.tolist(), role=role, blocks_per_time=np.bincount(pick, minlength=len(times)).tolist(), ambiguous=float((L < 0).mean()),
                 main=conf(sh, L, far), wall_1_3m=conf(sh, L, ~far), solid_only=conf(solid, L, far),
                 tree_pixels=conf(sh, L, far & sh & ~solid), one_time=[conf(s, L, far)["agree"] for s in cand],
                 bilinear=conf(comp(lambda k, az, el, t: shade(g["dsm"], z[k], R[k], C[k], az, el, False)), L, far))
        for dm in (-60, -20, 20, 60):
            o[f"clock{dm:+d}min"] = conf(comp(lambda k, az, el, t: shade(g["dsm"], z[k], R[k], C[k], sun(date, t + dm, x, y)[0] + off, sun(date, t + dm, x, y)[1])), L, far)["agree"]
        o["azimuth_mirrored"] = conf(comp(lambda k, az, el, t: shade(g["dsm"], z[k], R[k], C[k], 360 - az, el)), L, far)["agree"]
        PL = pipeline_layers(a)
        if PL:
            o["pipeline_dsm"] = conf(comp(lambda k, az, el, t: shade(PL[0], PL[1][R[k], C[k]], R[k], C[k], az, el)), L, far)
            o["dsm_changed_share"] = float((np.abs(PL[0] - g["dsm"]) > .05).mean())
        # second reference: BD TOPO footprints extruded to altitude_minimale_toit / hauteur
        polys, tops = [], []
        for f in buildings(a):
            h = f["properties"].get("hauteur")
            if not h: continue
            s = shape(f["geometry"]); q = s.representative_point()
            rr, cc = int((y + SIZE + MARGIN + SHIFT - q.y) * 2), int((q.x - x + MARGIN + SHIFT) * 2)
            if 0 <= rr < g["dtm"].shape[0] and 0 <= cc < g["dtm"].shape[1]:
                polys.append(s); tops.append(g["dtm"][rr, cc] + h)
        i = np.random.default_rng(1).choice(np.flatnonzero(far), 20000, replace=False)
        xy = np.stack([x - MARGIN - SHIFT + (C[i] + .5) * .5, y + SIZE + MARGIN + SHIFT - (R[i] + .5) * .5], 1)
        pr = np.zeros(i.size, bool)
        for q, t in enumerate(times):
            k = p[i] == q
            if k.any():
                az, el = sun(date, t, x, y)
                pr[k] = prism_horizon_tan(polys, tops, xy[k], z[i][k], az + off) > np.tan(np.deg2rad(el))
        o["prisms"] = conf(pr, L[i], slice(None)); o["prism_vs_solid_raster"] = float((pr == solid[i]).mean())
        full = np.zeros(m.shape, bool); full[r, c] = sh; e = []
        far2 = m & (dist > 1)
        for q, t in enumerate(times):
            mm = far2.copy(); mm[r, c] &= p == q
            d, *cnt = edges(g, lab, full, mm, sun(date, t, x, y)[0] + off); e.append(d)
        e = np.concatenate(e)
        o["edge_m"] = dict(n=int(e.size), median=float(np.median(e)), mean=float(e.mean()), q=np.percentile(e, [5, 25, 75, 95]).tolist(), mad=float(np.median(np.abs(e))), within1m=float((np.abs(e) <= 1).mean()))
        res["areas"][a] = o
        np.savez_compressed(OUT / f"masks_{tag}_{a}.npz", shade=full, solid=np.bincount(r * m.shape[1] + c, weights=solid, minlength=m.size).reshape(m.shape) > 0, ground=m, label=lab)
        c0 = o["main"]
        print(f"{tag:5}{a:13}{role:5} agree {c0['agree']:.3f} bacc {c0['bacc']:.3f} [shade/dark {c0['shade_dark']} shade/light {c0['shade_light']} sun/dark {c0['sun_dark']} sun/light {c0['sun_light']}] amb {o['ambiguous']:.2f} | wall1-3m {o['wall_1_3m']['agree']:.3f} | solid only {o['solid_only']['agree']:.3f} tree px n={o['tree_pixels']['n']} dark {o['tree_pixels']['agree']:.2f} | bilinear {o['bilinear']['agree']:.3f} | pipeline {o.get('pipeline_dsm',{}).get('agree',0):.3f} chg {o.get('dsm_changed_share',-1):.4f}\n"
              f"      prisms {o['prisms']['agree']:.3f} (=raster {o['prism_vs_solid_raster']:.3f}) | clock -60/-20/+20/+60 {o['clock-60min']:.3f} {o['clock-20min']:.3f} {o['clock+20min']:.3f} {o['clock+60min']:.3f} mirrored {o['azimuth_mirrored']:.3f} | single times {np.round(o['one_time'],3).tolist()} blocks {o['blocks_per_time']} | edge m n={e.size} med {np.median(e):+.2f} IQR {o['edge_m']['q'][1]:+.2f}..{o['edge_m']['q'][2]:+.2f} 5-95 {o['edge_m']['q'][0]:+.2f}..{o['edge_m']['q'][3]:+.2f} <=1m {o['edge_m']['within1m']:.2f}", flush=True)
    (OUT / f"accuracy_{tag}.json").write_text(json.dumps(res, indent=1))

if __name__ == "__main__":
    run(sys.argv[1])
