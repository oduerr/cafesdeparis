"""Slow graphics: the scene must step down, settle, and never go up again. Also: every way to fail must
reject openScene and leave nothing behind. ENGINE=webkit|firefox"""
import io
import os

from PIL import Image

import common as C

SRC = (C.ROOT / "docs/js/scene3d.js").read_text()
E = os.environ.get("ENGINE", "chromium")
bad = 0


def ok(name, cond, info=""):
    global bad
    bad += not cond
    print("ok  " if cond else "FAIL", name, info, flush=True)


def burden(n):
    """n more steps of work in each pixel of houses, ground and trees."""
    a = "vec3 finish(vec3 color, vec3 p) {\n"
    assert a in SRC
    return SRC.replace(a, a + f"  float z = p.x; for (int i = 0; i < {n}; i++) z = sin(z * 1.01 + p.y); color += z * 1e-7;\n") if n else SRC


DRAG = """(ms) => new Promise((ok) => { const t0 = performance.now(), log = []; let last = 0, k = 0;
  const f = (t) => { if (last) log.push([Math.round(t - t0), +(t - last).toFixed(1), scene.stats.level]); last = t;
    if (performance.now() - t0 > ms) return ok(log);
    scene.setSun({ az: 120 + (k++ % 120), el: 35, state: 'sun' }); requestAnimationFrame(f); };
  requestAnimationFrame(f); })"""


def run(p, text, name, more=""):
    p.unroute("**/js/scene3d.js")
    p.route("**/js/scene3d.js", lambda r: r.fulfill(body=text, content_type="text/javascript"))
    p.add_init_script(more) if more else None
    p.goto(p.url.split("?")[0])
    p.wait_for_function("window.ready")


with C.page(834, 1000, 2) as p:
    for n in [0, 150, 400, 1200, 4000]:
        run(p, burden(n), "x")
        p.evaluate("open3d(84,'2027-03-21',875,{reducedMotion:false})")
        first = p.evaluate("scene.stats.level")
        p.wait_for_timeout(2900)
        fly = p.evaluate("scene.stats.level")
        log = p.evaluate(DRAG, 5000)
        lv = [x[2] for x in log]
        end = sorted(x[1] for x in log[-20:])
        begin = sorted(x[1] for x in log[3:15])
        p.evaluate("still()")
        s = p.evaluate("[scene.stats.steps, scene.radius, scene._doubts]")
        ok(f"{E} burden {n}: only down, settled", lv == sorted(lv) and len(set(lv[-len(lv) // 3:])) == 1,
           f"level {first} -> {fly} after the opening move -> {lv[-1]}; frame {begin[len(begin) // 2]} -> {end[len(end) // 2]} ms; steps [level, ms] {s[0]}, radius {s[1]:.0f} m")
        if n == 0:
            ok("fast graphics keep the best quality", lv[-1] == first)
        p.screenshot(path=str(C.OUT / f"slow_{E}_{n}.png"))
        p.evaluate("scene.destroy()")

    # A browser that only gives 25 frames a second is not a slow GPU.
    run(p, SRC, "x")
    p.evaluate("""() => { const raf = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = (f) => setTimeout(() => raf(f), 34); }""")
    p.evaluate("open3d(84,'2027-03-21',875)")
    log = p.evaluate(DRAG, 4000)
    ok("a capped frame rate changes nothing", log[-1][2] == log[0][2], (log[-1], p.evaluate("scene._doubts")))
    p.evaluate("scene.destroy()")

    # The levels side by side, moving and at rest.
    run(p, SRC, "x")
    p.set_viewport_size({"width": 412, "height": 860})
    p.evaluate("open3d(84,'2027-03-21',875)")
    sheet = Image.new("RGB", (4 * 412, 2 * 860))
    for lv in range(4):
        p.evaluate("(l) => { scene.level = l; scene.radius = 150 * [1,1,1,.76][l]; scene._bakeDirty = true; scene._dirty(); }", lv)
        p.evaluate("still()")
        sheet.paste(Image.open(io.BytesIO(p.screenshot())).convert("RGB").resize((412, 860)), (lv * 412, 860))
        p.evaluate("() => new Promise((ok) => { scene._bakeDirty = true; scene._pass = 0; scene._schedule = () => {}; cancelAnimationFrame(scene._raf); scene._raf = 0; scene._draw(performance.now()); delete scene._schedule; requestAnimationFrame(() => requestAnimationFrame(ok)); })")
        sheet.paste(Image.open(io.BytesIO(p.screenshot())).convert("RGB").resize((412, 860)), (lv * 412, 0))
    sheet.save(C.OUT / f"levels_{E}.png")
    p.evaluate("scene.destroy()")

    # Ways to fail.
    TRY = """async (o) => { try { await open3d(84, '2027-03-21', 875, o || {}); const s = window.scene; s.destroy(); return 'opened'; }
      catch (e) { return [String(e).slice(0, 90), document.getElementById('box').children.length]; } }"""
    cases = {
        "no WebGL2": "HTMLCanvasElement.prototype.getContext = () => null",
        "out of memory in the model": "WebGL2RenderingContext.prototype.getError = () => 1285",
        "context lost while building": "{ const f = WebGL2RenderingContext.prototype.bufferData; let n = 0; WebGL2RenderingContext.prototype.bufferData = function (...a) { f.apply(this, a); if (++n === 3) this.getExtension('WEBGL_lose_context').loseContext(); } }",
        "shader fails": "{ const f = WebGL2RenderingContext.prototype.shaderSource; WebGL2RenderingContext.prototype.shaderSource = function (s, t) { f.call(this, s, t + ' oops'); } }",
        "allocation throws": "Float32Array.from = () => { throw new RangeError('Array buffer allocation failed'); }",
        "worker blocked": "window.Worker = class { constructor() { setTimeout(() => this.onerror?.({ message: 'blocked' }), 20); } postMessage() {} terminate() {} }",
    }
    for name, js in cases.items():
        run(p, SRC, "x")
        p.evaluate("() => { " + js + " }")
        r = p.evaluate(TRY)
        ok(f"{name}: rejected, container empty", r != "opened" and r[1] == 0, r)
    run(p, SRC, "x")
    ok("tiles missing", (lambda r: r != "opened" and r[1] == 0)(p.evaluate(TRY, {"tilesUrl": "/nothing/"})), "")
    ok("place outside of the data", (lambda r: r != "opened" and r[1] == 0)(p.evaluate(TRY, {"lat": 48.5, "lon": 2.0})), "")
    ok("and it still opens afterwards", p.evaluate(TRY) == "opened")
print("failed:", bad)
raise SystemExit(bad > 0)
