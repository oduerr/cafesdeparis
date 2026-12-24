"""Screenshots of the site. Starts and stops its own web server.

.venv/bin/python tools/shots.py OUTDIR [--only NAME] [--browser chrome|webkit|firefox]
"""
import argparse
import functools
import http.server
import json
import threading
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

DOCS = Path(__file__).parent.parent / "docs"
a = argparse.ArgumentParser()
a.add_argument("out", type=Path)
a.add_argument("--only", default="")
a.add_argument("--browser", default="chrome")
a.add_argument("--stub", action="store_true", help="stand-in for the 3D scene")
A = a.parse_args()
STUB = A.stub or not (DOCS / "js/scene3d.js").exists()
A.out.mkdir(parents=True, exist_ok=True)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        if STUB and self.path.split("?")[0].endswith("/js/scene3d.js"):
            data = (Path(__file__).parent / "scene3d_stub.js").read_bytes()
            self.send_response(200); self.send_header("Content-Type", "text/javascript"); self.send_header("Content-Length", str(len(data))); self.end_headers()
            return self.wfile.write(data)
        super().do_GET()


srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(DOCS)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{srv.server_port}/"

SUMMER, WINTER = "#d=2026-06-15&t=17:00", "#d=2026-12-24&t=13:00"
# name, (w, h, dpr), language, hash, steps
def view3d(mode="top", nth=0, name=""):
    def step(p):
        if name:  # a certain place
            p.evaluate("(n)=>{location.hash=`#v=${__app.M.venues.find(v=>v.name.toLowerCase().includes(n)).id}&d=${__app.S.day}&t=${String(Math.floor(__app.S.min/60)).padStart(2,'0')}:${String(__app.S.min%60).padStart(2,'0')}`}", name)
        else:
            p.click(f"#list .row >> nth={nth}")
        p.wait_for_selector("#open3d"); p.wait_for_timeout(700)
        p.click("#open3d"); p.wait_for_selector("#v3mode")
        if mode == "chair":
            p.click("[data-m=chair]")
        p.wait_for_timeout(2500)
    return step


CH = view3d("chair", name="charbon")
SHOTS = [
    ("v3-detail", (390, 660, 2), "de-DE", WINTER, lambda p: p.click("#list .row >> nth=0")),
    ("v3-top-390", (390, 660, 2), "de-DE", SUMMER, view3d(name="charbon")),
    ("v3-top-1440", (1440, 900, 1), "de-DE", SUMMER, view3d(name="charbon")),
    ("v3-top-834", (834, 1194, 2), "fr-FR", SUMMER, view3d(name="charbon")),
    ("v3-top-412", (412, 860, 2), "de-DE", "#d=2026-09-23&t=14:00", view3d(name="charbon")),
    ("v3-chair-390", (390, 660, 2), "de-DE", SUMMER, CH),
    ("v3-chair-412", (412, 860, 2), "fr-FR", "#d=2026-09-23&t=14:00", CH),
    ("v3-chair-834", (834, 1194, 2), "en-GB", SUMMER, CH),
    ("v3-chair-1440", (1440, 900, 1), "de-DE", SUMMER, CH),
    ("v3-winter-390", (390, 660, 2), "de-DE", WINTER, CH),
    ("v3-winter-1440", (1440, 900, 1), "en-GB", WINTER, view3d("chair")),
    ("v3-winter-sun", (412, 860, 2), "de-DE", WINTER, view3d("chair")),
    ("v3-evening", (412, 860, 2), "de-DE", "#d=2026-06-15&t=21:15", view3d("chair")),
    ("v3-park", (390, 660, 2), "de-DE", "#d=2026-11-25&t=13:00", view3d("chair", name="lachaise")),
    ("v3-land", (844, 390, 2), "fr-FR", SUMMER, CH),
    ("phone-summer", (390, 844, 2), "de-DE", SUMMER, None),
    ("phone-winter", (390, 844, 2), "de-DE", WINTER, None),
    ("phone-days", (390, 844, 2), "de-DE", WINTER, lambda p: p.click("#day")),
    ("phone-now", (390, 844, 2), "de-DE", "", None),
    ("phone-detail", (390, 844, 2), "de-DE", SUMMER, lambda p: p.click("#list .row >> nth=0")),
    ("phone-detail-full", (390, 844, 2), "fr-FR", SUMMER, lambda p: (p.click("#list .row >> nth=2"), p.wait_for_timeout(500), p.click("#grip"))),
    ("phone-full", (390, 844, 2), "de-DE", SUMMER, lambda p: p.click("#grip")),
    ("phone-cloudy", (390, 844, 2), "en-GB", "#d=2026-12-25&t=11:00", None),
    ("small-fr", (360, 640, 2), "fr-FR", WINTER, None),
    ("small-fr-list", (360, 640, 2), "fr-FR", SUMMER, lambda p: (p.click("#grip"), p.wait_for_timeout(400), p.click("#grip"))),
    ("small-about", (360, 640, 2), "de-DE", SUMMER, lambda p: p.click("#about-btn")),
    ("small-search", (360, 640, 2), "de-DE", SUMMER, lambda p: p.fill("#q", "menil")),
    ("desk-summer", (1440, 900, 1), "en-GB", SUMMER, None),
    ("desk-winter-detail", (1440, 900, 1), "de-DE", WINTER, lambda p: p.click("#list .row >> nth=0")),
    ("desk-close", (1440, 900, 1), "fr-FR", SUMMER, lambda p: (p.evaluate("__app.map.jumpTo({center:[2.3795,48.8655],zoom:16.8})"), p.wait_for_timeout(1500))),
    ("desk-night", (1440, 900, 1), "en-GB", "#d=2026-06-15&t=22:00", None),
    ("safari", (390, 660, 3), "de-DE", WINTER, None),
    ("safari-fr", (390, 660, 3), "fr-FR", SUMMER, None),
    ("pixel", (412, 860, 2.6), "de-DE", WINTER, None),
    ("pixel-detail", (412, 860, 2.6), "de-DE", WINTER, lambda p: p.click("#list .row >> nth=0")),
    ("tablet", (820, 1180, 2), "de-DE", WINTER, None),
    ("land-detail", (844, 390, 2), "de-DE", SUMMER, lambda p: p.click("#list .row >> nth=0")),
    ("land", (844, 390, 2), "de-DE", SUMMER, None),
]
log = {}
with sync_playwright() as pw:
    b = pw.chromium.launch(channel="chrome", args=["--use-angle=metal", "--enable-gpu"]) if A.browser == "chrome" else getattr(pw, A.browser).launch()
    for name, (w, h, dpr), lang, hash_, step in SHOTS:
        if A.only and A.only not in name:
            continue
        cx = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=dpr, locale=lang, timezone_id="America/New_York", has_touch=w < 900, **({} if A.browser == "firefox" else {"is_mobile": w < 900}))
        p = cx.new_page()
        err = []
        p.on("console", lambda m: err.append(f"{m.type}: {m.text[:200]}") if m.type in ("error", "warning") else None)
        p.on("pageerror", lambda e: err.append(f"pageerror: {e}"))
        p.on("requestfailed", lambda r: err.append(f"failed: {r.url[:120]}"))
        t = time.time()
        p.goto(BASE + hash_)
        try:
            p.wait_for_function("window.__app && __app.codes", timeout=25000)
            ready = time.time() - t
            p.wait_for_timeout(1200)
            if step:
                step(p)
            p.wait_for_timeout(1500)
        except Exception as e:  # keep going, the log shows it
            err.append(f"step: {e}"[:300])
            ready = None
        p.screenshot(path=A.out / f"{name}.png")
        cut = p.evaluate("""() => { const bad=[]; const W=innerWidth;
          for (const e of document.querySelectorAll('#top *,#sheet *,#dock *,dialog[open] *')) {
            if (!e.childNodes.length || ![...e.childNodes].some(n=>n.nodeType===3&&n.data.trim())) continue;
            const r=e.getBoundingClientRect(); if(!r.width) continue; const s=getComputedStyle(e);
            if (r.right>W+1||r.left<-1||(e.scrollWidth>e.clientWidth+1&&e.clientWidth&&s.overflow!=='visible')) bad.push(e.tagName+'.'+e.className+':'+e.textContent.slice(0,40)); }
          if (document.documentElement.scrollWidth>W) bad.push('page scrolls sideways'); return bad; }""")
        log[name] = {"ready_s": ready and round(ready, 2), "errors": sorted(set(err)), "cut": cut[:6]}
        cx.close()
    b.close()
srv.shutdown()
print(json.dumps(log, indent=1, ensure_ascii=False))
