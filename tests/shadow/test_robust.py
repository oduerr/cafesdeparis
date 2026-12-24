"""Lifecycle and edge cases on synthetic tiles: context loss, setStyle, remove, dusk, zoom levels,
missing tiles, pitch. Also: the map itself must look the same after the layer has gone.

.venv/bin/python tests/shadow/test_robust.py
"""
import io
import sys

import numpy as np
from PIL import Image

import synthetic as syn
from common import OUT, chrome, open_page, server

bad = 0


def check(name, ok, info=""):
    global bad
    bad += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {name} {info}")


def shot(page, name=None):
    data = page.screenshot()
    if name:
        (OUT / name).write_bytes(data)
    return np.asarray(Image.open(io.BytesIO(data)).convert("RGB")).astype(int)


def main():
    syn.write(OUT / "tiles")
    syn.write(OUT / "tiles_gap", skip={(3, 2)})
    lng, lat = syn.lnglat(1280, 1280)
    q = dict(base="blank", lng=lng, lat=lat, az=225, el=20)
    with server() as host, chrome(700, 700) as page:
        check("settles", open_page(page, host, tiles="/tests/shadow/out/tiles/", zoom=16, **q))
        ref = shot(page)
        dark = (ref.sum(2) < 740).sum()
        check("shadows visible", dark > 2000, dark)

        page.evaluate("""async () => {
          const e = map.painter.context.gl.getExtension('WEBGL_lose_context');
          e.loseContext(); await new Promise(r => setTimeout(r, 300));
          e.restoreContext(); await new Promise(r => setTimeout(r, 500)); await settled(); }""")
        check("context loss: same picture", np.abs(shot(page) - ref).max() <= 1)

        page.evaluate("async () => { map.setStyle({version:8,sources:{},layers:[{id:'x',type:'background',paint:{'background-color':'#fff'}}]}); await new Promise(r => setTimeout(r, 300)); await settled(); }")
        check("setStyle: same picture", np.abs(shot(page) - ref).max() <= 1)

        page.evaluate("async () => { shadows.setVisible(false); await new Promise(r => map.once('idle', r)); }")
        check("setVisible(false)", shot(page).min() == 255)
        page.evaluate("shadows.setVisible(true); settled()")
        check("setVisible(true)", np.abs(shot(page) - ref).max() <= 1)

        page.evaluate("async () => { shadows.remove(); await new Promise(r => map.once('idle', r)); }")
        check("remove()", shot(page).min() == 255 and page.evaluate("!map.getLayer('sun-shadows')"))
        page.evaluate("shadows.remove(); shadows.addTo(map); settled()")
        check("addTo() again", np.abs(shot(page) - ref).max() <= 1)

        page.evaluate("(c) => { map.jumpTo({center: c}); return settled(); }", syn.lnglat(1600, 1280))
        a = shot(page)
        page.evaluate("shadows.setTreeStrength(0); settled()")
        d = (np.abs(shot(page) - a).max(2) > 3).sum()
        check("tree strength 0: only the tree shadow goes", 500 < d < 1500, d)
        page.evaluate("(c) => { shadows.setTreeStrength(0.75); map.jumpTo({center: c}); return settled(); }", [lng, lat])

        for el in (0, -5):
            page.evaluate("async (e) => { shadows.setSun(240, e); await new Promise(r => map.once('idle', r)); }", el)
            a = shot(page)
            check(f"dusk at elevation {el}: uniform", a.reshape(-1, 3).std(0).max() == 0 and a.max() < 250, a[0, 0])
        page.evaluate("shadows.setSun(NaN, 10)")
        page.evaluate("shadows.setSun(225, 20); settled()")
        check("back to day", np.abs(shot(page) - ref).max() <= 1)

        # Zoom levels: the shadow of the box keeps its size on the ground.
        for z in (17.4, 16, 15, 14.3):
            ok = page.evaluate("async (z) => { map.jumpTo({zoom: z}); return settled(); }", z)
            a = shot(page)
            k = 2 ** (z - 16)
            c = 350
            r = int(120 * k)
            area = (255 - a[c - r:c + r, c - r:c + r, 0]).sum() / (255 - a[..., 0]).max() / k ** 2
            print(f"     zoom {z}: lod {page.evaluate('shadows.stats.lod')} settled {ok}, box shadow {area:.0f} texels")
            ref_area = area if z == 17.4 else ref_area
            check(f"zoom {z}: shadow area within 8 %", abs(area / ref_area - 1) < 0.08)
        page.evaluate("async () => { map.jumpTo({zoom: 13}); await new Promise(r => map.once('idle', r)); }")
        check("zoom 13: hidden", shot(page).min() == 255)

        page.evaluate("async () => { map.jumpTo({zoom: 16.5, pitch: 60, bearing: 30}); return settled(); }")
        a = shot(page, "pitch.png")
        check("pitch 60, bearing 30", (a.sum(2) < 740).sum() > 1500)
        page.evaluate("async () => { map.setProjection({type:'globe'}); map.jumpTo({zoom: 16, pitch:0, bearing:0}); await new Promise(r=>setTimeout(r,200)); return settled(); }")
        d = np.abs(shot(page) - ref)
        check("globe projection: same picture", (d.max(2) > 12).mean() < 0.002, f"{(d.max(2) > 12).mean():.4f}")
        errs = [l for l in page.logs if l.startswith(("error", "pageerror"))]
        check("no errors in the console", len([e for e in errs if "404" not in e]) == 0, errs[:5])

        open_page(page, host, tiles="/tests/shadow/out/tiles_gap/", zoom=15, **{**q, "el": 3})
        page.evaluate("settled()")
        shot(page, "gap.png")
        check("map with a missing tile settles", page.evaluate("shadows.stats.ready"))
        gl_err = page.evaluate("map.painter.context.gl.getError()")
        check("no WebGL error", gl_err == 0, gl_err)
        open_page(page, host, tiles="/nowhere/", zoom=15, **q)
        check("no meta.json: blank map, no exception", shot(page).min() == 255 and not [l for l in page.logs if "pageerror" in l])
    print("FAILED" if bad else "ok", bad)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
