"""Cost of a frame, for two versions: compare.py <folder of the site's repository> [metal|swiftshader] [place]
Same course as the critic's ab.py (412 x 923 at 3x), plus triangles and draw calls. SwiftShader = slow
graphics without a tile memory: good for relations, not for the milliseconds of a phone."""
import functools
import http.server
import pathlib
import sys
import threading

from playwright.sync_api import sync_playwright

ROOT, KIND = pathlib.Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else "metal"
PLACE = int(sys.argv[3]) if len(sys.argv) > 3 else 84
COUNT = """() => { const P = WebGL2RenderingContext.prototype; window.C = { calls: 0, tri: 0 };
  const add = (mode, n, k = 1) => { C.calls++; if (mode >= 4) C.tri += (mode === 4 ? n / 3 : n - 2) * k; };
  for (const [name, f] of [['drawArrays', (m, a, n) => add(m, n)], ['drawElements', (m, n) => add(m, n)], ['drawArraysInstanced', (m, a, n, k) => add(m, n, k)], ['drawElementsInstanced', (m, n, t, o, k) => add(m, n, k)]]) {
    const old = P[name]; P[name] = function (...a) { f(...a); return old.apply(this, a); }; } }"""
RUN = """async ([mode, n, level]) => { const s = scene, A = new ArrayBuffer(640000), B = new ArrayBuffer(640000), gl = s.gl, px = new Uint8Array(4); s._stopFlight(); s._time = () => {}; s.level = level;
  const sync = () => { gl.bindFramebuffer(gl.FRAMEBUFFER, s.frame.fbo); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
  const run = (n, q0) => { const a = performance.now(); for (let q = 0; q < n; q++) {
      if (mode === 'sun') s.setSun({ az: 100 + (q + q0) % 40 * 4, el: 12 + (q + q0) % 30, state: 'sun' }); else s.setView({ bearing: (q + q0) * 12 % 360 });
      if (s._put && mode === 'sun') { s._put({ id: 0, k: 1, tops: A, light: B, sun: s.sun, version: s._version }); (s._free.get ? s._free.get(1) : s._free[1]).pop(); }
      cancelAnimationFrame(s._raf); s._raf = 0; s._pass = 0; s._draw(performance.now()); } sync(); return (performance.now() - a) / n; };
  run(4, 0); C.calls = C.tri = 0; run(1, 3); const c = { ...C };
  const r = []; for (let i = 0; i < 5; i++) { r.push(run(n, 0)); await new Promise((f) => setTimeout(f, 5)); }
  r.sort((a, b) => a - b); return `${r[2].toFixed(1)} ms, ${c.calls} calls, ${Math.round(c.tri / 1000)}k tri`; }"""


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT)))
threading.Thread(target=s.serve_forever, daemon=True).start()
sw = KIND != "metal"
with sync_playwright() as p:
    b = p.chromium.launch(channel="chrome", args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] if sw else ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"])
    pg = b.new_page(viewport={"width": 412, "height": 923}, device_scale_factor=3)
    pg.on("pageerror", lambda e: print("ERR", e))
    pg.goto(f"http://127.0.0.1:{s.server_port}/tests/scene3d/page.html")
    pg.wait_for_function("window.ready")
    pg.evaluate(COUNT)
    st = pg.evaluate("i => open3d(i, '2027-03-21', 875)", PLACE)
    print(KIND, "place", PLACE, st)
    for mode in ("view", "sun"):
        for level in range(4):
            print(f"  {mode:4} level {level}: ", pg.evaluate(RUN, [mode, 2 if sw else 30, level]), flush=True)
    b.close()
s.shutdown()
