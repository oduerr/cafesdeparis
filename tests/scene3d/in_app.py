"""The 3D view inside the app on a phone screen: in_app.py <repository folder> [cpu slowdown]
Times from the tap to the first picture and to the still one, frames while the time or the camera moves, and
how often the hidden map is drawn."""
import functools
import http.server
import json
import pathlib
import sys
import threading
from urllib.parse import quote

from playwright.sync_api import sync_playwright

ROOT, CPU = pathlib.Path(sys.argv[1]).resolve(), float(sys.argv[2]) if len(sys.argv) > 2 else 1


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT)))
threading.Thread(target=s.serve_forever, daemon=True).start()
SRC = (ROOT / "docs/js/scene3d.js").read_text()
HEAD = "  _draw(now) {\n"
assert HEAD in SRC
SRC = SRC.replace(HEAD, "  _draw(now) { this._draw0(now); const t = performance.now(); (window.F ||= []).push([t, this._pass, this.level, !!this._flight, t - now]); }\n  _draw0(now) {\n")
COURSE = """async () => { const A = __app, s = A.view.scene, out = {}, wait = (ms) => new Promise((f) => setTimeout(f, ms)); let r = 0, bakes = 0;
  A.map.on('render', () => r++); const b = s._bake; s._bake = function (f) { if (f) bakes++; b.call(this, f); };
  const go = async (name, step, n, gap, what) => { await wait(700); r = bakes = 0; F.length = 0; const t0 = performance.now();
    for (let i = 0; i < n; i++) { what ? what(i) : A.setTime(600 + (i * step) % 540, false); await new Promise((f) => (gap ? setTimeout(f, gap) : requestAnimationFrame(f))); }
    const cpu = F.map((f) => f[4]).sort((a, c) => a - c);
    out[name] = { steps: n, frame: +((performance.now() - t0) / n).toFixed(1), drawCpu: +cpu[cpu.length >> 1].toFixed(2), pictures: F.length, refining: F.filter((f) => f[1] > 0).length, fineBakes: bakes, mapRenders: r }; };
  await go('fast drag of the time', 5, 90, 0); await go('slow drag, 50 ms', 1, 40, 50); await go('slower drag, 120 ms', 5, 25, 120);
  await go('turning', 0, 90, 0, (i) => s.setView({ bearing: i * 3 })); return out; }"""
with sync_playwright() as p:
    b = p.chromium.launch(channel="chrome", args=["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"])
    pg = b.new_page(viewport={"width": 412, "height": 923}, device_scale_factor=3, has_touch=True, is_mobile=True)
    pg.on("pageerror", lambda e: print("ERR", e))
    pg.on("console", lambda m: m.type in ("error", "warning") and "ReadPixels" not in m.text and print("log", m.text[:160]))
    pg.route("**/scene3d.js*", lambda r: r.fulfill(body=SRC, content_type="text/javascript"))
    host = f"http://127.0.0.1:{s.server_port}/docs/"
    pg.goto(host)
    pg.wait_for_function("window.__app&&__app.M&&__app.M.venues")
    venue = pg.evaluate("__app.M.venues[84].id")
    cdp = pg.context.new_cdp_session(pg)
    first, still = [], []
    for k in range(3):
        pg.goto("about:blank")
        pg.goto(f"{host}#v={quote(venue, safe='/')}&d=2027-03-21&t=1435")
        pg.wait_for_function("window.__app&&__app.S.sel>=0")
        pg.wait_for_timeout(2500)
        cdp.send("Emulation.setCPUThrottlingRate", {"rate": CPU})
        pg.evaluate("() => { window.F = []; window.tap = performance.now(); document.querySelector('#open3d').click(); }")
        pg.wait_for_function("window.F.length", timeout=30000)
        first.append(pg.evaluate("F[0][0] - tap"))
        pg.wait_for_function("__app.view?.scene?.stats.still", timeout=60000)
        still.append(pg.evaluate("F.at(-1)[0] - tap"))
    fly = pg.evaluate("() => { const m = F.filter((f) => f[3]).map((f) => f[0]), d = m.slice(1).map((v, i) => v - m[i]).sort((a, b) => a - b); return [m.length, d[d.length >> 1], d[Math.floor(d.length * 0.95)]].map((v) => +v.toFixed(1)); }")
    print(ROOT.name, f"cpu x{CPU:g}: tap to picture {sorted(first)[1]:.0f} ms, still picture {sorted(still)[1]:.0f} ms, opening move [frames, median ms, p95 ms] {fly}")
    print("  level", pg.evaluate("[__app.view.scene.level, __app.view.scene.stats.steps]"), "model", pg.evaluate("__app.view.scene.stats.ms"), "ms")
    for k, v in pg.evaluate(COURSE).items():
        print("  ", k, json.dumps(v))
    b.close()
s.shutdown()
