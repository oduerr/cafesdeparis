"""Shadow length and direction on synthetic tiles against the analytic answer.

.venv/bin/python tests/shadow/test_accuracy.py
"""
import base64
import math
import sys

import numpy as np

import synthetic as syn
from common import OUT, chrome, open_page, server

W = 1100                       # window that is read back, texels
X0, Y0 = 720, 720
TOLERANCE = 0.12               # m, the shader ignores obstacles lower than this over the receiver


def read(page, x0=X0, y0=Y0, w=W, h=W):
    r = page.evaluate("([x,y,w,h]) => readShadow(x,y,w,h)", [syn.TX * 512 + x0, syn.TY * 512 + y0, w, h])
    return tuple(np.frombuffer(base64.b64decode(r[k]), np.uint8).reshape(h, w) / 255.0 for k in ("solid", "tree"))


def profile(field, px, py, dx, dy, n=1200):
    """Shadow along a ray that starts at (px, py) in texels (bilinear, quarter steps)."""
    t = np.arange(0, n, 0.25)
    x, y = px + dx * t - X0 - 0.5, py + dy * t - Y0 - 0.5
    ok = (x >= 0) & (y >= 0) & (x < W - 1) & (y < W - 1)
    t, x, y = t[ok], x[ok], y[ok]
    i, j = x.astype(int), y.astype(int)
    f, g = x - i, y - j
    v = (field[j, i] * (1 - f) + field[j, i + 1] * f) * (1 - g) + (field[j + 1, i] * (1 - f) + field[j + 1, i + 1] * f) * g
    return t, v


def main():
    syn.write()
    bad = 0
    x0, y0, x1, y1, H = syn.BOX
    lng, lat = syn.lnglat(1280, 1280)
    with server() as base, chrome(1100, 1100) as page:
        # MapLibre zoom z shows a z16 512 px tile at 512 CSS px for z = 16.
        ok = open_page(page, base, base="blank", tiles="/tests/shadow/out/tiles/", lng=lng, lat=lat, zoom=15.8)
        print("settled", ok, "|", page.evaluate(
            "(()=>{const g=map.painter.context.gl,e=g.getExtension('WEBGL_debug_renderer_info');return g.getParameter(e?e.UNMASKED_RENDERER_WEBGL:g.RENDERER)})()"))
        print(f"\nbox {H} m on flat ground, texel {syn.TEXEL:.3f} m")
        print("  az   el  analytic m  measured m  error m  direction error  start gap m")
        for az, el in [(180, 60), (180, 30), (135, 45), (225, 20), (90, 15), (270, 10), (110, 7), (300, 5), (200, 3.5)]:
            page.evaluate("([a,e]) => { shadows.setSun(a,e); return settled(); }", [az, el])
            solid, _ = read(page)
            # The shadow of the box centre line, away from the sun.
            dx, dy = -math.sin(math.radians(az)), math.cos(math.radians(az))
            cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
            exit_ = min(20 / abs(dx) if abs(dx) > 1e-9 else 1e9, 20 / abs(dy) if abs(dy) > 1e-9 else 1e9)
            t, v = profile(solid, cx, cy, dx, dy)
            out = t > exit_ + 0.75
            t, v = t[out], v[out]
            dark = np.flatnonzero(v >= 0.5)
            start = (t[dark[0]] - exit_) * syn.TEXEL
            end_t = t[dark[-1]]
            # Shadow edge: roof edge on the far side of the centre line + H / tan(el).
            want = H / math.tan(math.radians(el)) + 0.0
            got = (end_t - exit_) * syn.TEXEL
            # Direction: the two edges parallel to the sun, half way out, must be symmetric.
            mid = (exit_ + (end_t - exit_) * 0.5)
            yy, xx = np.mgrid[0:W, 0:W] + 0.5
            along = (xx + X0 - cx) * dx + (yy + Y0 - cy) * dy
            across = (xx + X0 - cx) * -dy + (yy + Y0 - cy) * dx
            band = (np.abs(along - mid) < 6) & (np.abs(across) < 60)
            off = (across * solid)[band].sum() / solid[band].sum()
            derr = math.degrees(math.atan2(off, mid))
            reach_px = W - 40
            clipped = want / syn.TEXEL + exit_ > min(500 / max(abs(dx), abs(dy)), reach_px)
            if clipped:
                print(f"{az:4} {el:5}  {want:9.1f}  (longer than the window: {got:.1f} m are dark) dir {derr:+.2f} deg")
                continue
            fail = abs(got - want) > 1.0 + TOLERANCE / math.tan(math.radians(el)) or abs(derr) > 0.2 or start > 1.7
            bad += fail
            print(f"{az:4} {el:5}  {want:9.2f}  {got:10.2f}  {got - want:+7.2f}  {derr:+13.2f} deg  {start:8.2f} {'FAIL' if fail else ''}")

        print("\ntree 12 m, radius 8 texels; box on a 10 % slope")
        for az, el in [(180, 40), (240, 25), (120, 20)]:
            page.evaluate("([a,e]) => { shadows.setSun(a,e); return settled(); }", [az, el])
            solid, tree = read(page)
            dx, dy = -math.sin(math.radians(az)), math.cos(math.radians(az))
            tx, ty, r, h = syn.TREE
            t, v = profile(tree, tx, ty, dx, dy)
            got = (t[np.flatnonzero(v >= 0.5)[-1]] - r) * syn.TEXEL
            want = h / math.tan(math.radians(el))
            leak = solid[int(ty - Y0 - 30):int(ty - Y0 + 30), int(tx - X0 - 30):int(tx - X0 + 30)].max()
            f1 = abs(got - want) > 1.5 or leak > 0.02
            sx0, sy0, sx1, sy1, sh = syn.SLOPE_BOX
            cx, cy = (sx0 + sx1) / 2, (sy0 + sy1) / 2
            ex = min(15 / abs(dx) if abs(dx) > 1e-9 else 1e9, 15 / abs(dy) if abs(dy) > 1e-9 else 1e9)
            t, v = profile(solid, cx, cy, dx, dy, 160)
            keep = t > ex + 0.75
            gots = (t[keep][np.flatnonzero(v[keep] >= 0.5)[-1]] - ex) * syn.TEXEL
            # Roof = ground + 15 m, and the ground rises 10 % to the west (dx < 0): from the
            # roof edge at distance ex the ray falls tan(el) per m, the ground changes 0.1 * -dx.
            wants = sh / (math.tan(math.radians(el)) + 0.1 * -dx)
            f2 = abs(gots - wants) > 1.5
            bad += f1 + f2
            print(f"{az:4} {el:3}  tree {got:6.2f} (analytic {want:6.2f}), solid under tree {leak:.2f} {'FAIL' if f1 else ''}"
                  f" | slope {gots:6.2f} (analytic {wants:6.2f}) {'FAIL' if f2 else ''}")

        page.evaluate("shadows.setSun(225,20); settled()")
        page.screenshot(path=str(OUT / "synthetic.png"))
        print("\nerrors:", page.evaluate("errors"), [l for l in page.logs if not l.startswith("log")][:8])
    print("FAILED" if bad else "ok", bad)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
