"""Sheets of 8 places: before_after.py <repository folder> <name>: <name>_rest.png and <name>_move.png (level 1), 412 x 860 at 2.5x"""
import functools
import http.server
import io
import pathlib
import sys
import threading

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT, NAME = pathlib.Path(sys.argv[1]).resolve(), sys.argv[2]
OUT = pathlib.Path(__file__).parent / "out"
SHOTS = [(84, "2027-03-21", 875), (419, "2027-06-21", 1020), (1343, "2027-06-21", 1000), (1498, "2027-06-21", 1020), (2, "2027-03-21", 1000), (1430, "2027-06-21", 1020), (1476, "2027-12-24", 790), (84, "2027-12-24", 790)]


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT)))
threading.Thread(target=s.serve_forever, daemon=True).start()
MOVE = """async () => { const s = scene; s.level = 1; s._time = () => {}; s._bakeDirty = true; s._pass = 0; const old = s._schedule; s._schedule = () => {}; cancelAnimationFrame(s._raf); s._raf = 0;
  s._draw(performance.now()); await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))); }"""
with sync_playwright() as p:
    b = p.chromium.launch(channel="chrome", args=["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"])
    pg = b.new_page(viewport={"width": 412, "height": 860}, device_scale_factor=2.5)
    pg.on("pageerror", lambda e: print("ERR", e))
    pg.on("console", lambda m: m.type in ("error", "warning") and "404" not in m.text and print(m.text[:300]))
    pg.goto(f"http://127.0.0.1:{s.server_port}/tests/scene3d/page.html")
    pg.wait_for_function("window.ready")
    sheets = [Image.new("RGB", (4 * 412, 2 * 860)) for _ in range(2)]
    full = pathlib.Path(OUT / NAME)
    full.mkdir(exist_ok=True)
    for k, (i, day, m) in enumerate(SHOTS):
        pg.evaluate("([i, d, m]) => open3d(i, d, m)", [i, day, m])
        pg.evaluate("still()")
        for q, js in enumerate((None, MOVE)):
            if js:
                pg.evaluate(js)
            im = Image.open(io.BytesIO(pg.screenshot())).convert("RGB")
            im.save(full / f"{k}_{'move' if q else 'rest'}.png")
            sheets[q].paste(im.resize((412, 860), Image.LANCZOS), (k % 4 * 412, k // 4 * 860))
        pg.evaluate("scene.destroy()")
    for q, n in enumerate(("rest", "move")):
        sheets[q].save(OUT / f"{NAME}_{n}.png")
    b.close()
s.shutdown()
