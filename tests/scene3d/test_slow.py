"""Slow graphics: the scene must step down and settle; no refinement while somebody drags. Also: every way to fail must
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
        s = p.evaluate("[scene.stats.steps, scene.radius]")
        e = end[len(end) // 2]
        ok(f"{E} burden {n}: settled, fast enough or on the last level", len(set(lv[-len(lv) // 3:])) == 1 and (e < 22 or lv[-1] == 3) and len(s[0]) < 7,
           f"level {first} -> {fly} after the opening move -> {lv[-1]}; frame {begin[len(begin) // 2]} -> {e} ms; steps [level, ms] {s[0]}, radius {s[1]:.0f} m")
        if n == 0:
            ok("fast graphics keep the best quality", lv[-1] == first)
        p.screenshot(path=str(C.OUT / f"slow_{E}_{n}.png"))
        p.evaluate("scene.destroy()")

    # The rules alone, with made-up times: [level at the start, [[motions, ms per frame or per level], ...]] -> levels after each part.
    run(p, SRC, "x")
    p.evaluate("open3d(84,'2027-03-21',875)")
    p.evaluate("still()")
    RULES = """([level, parts]) => { const s = scene, out = []; s._schedule = () => {}; Object.assign(s, { _best: 0, _cap: 0, _trial: null, _tried: false, _tick: 1e3, _calm: 0, _times: [], _slow: 0, lock: false });
      s._setLevel(level);
      for (const [motions, ms, frames = 60] of parts) { for (let m = 0; m < motions; m++) { s._begin(); for (let k = 0; k < frames; k++) s._time(Array.isArray(ms) ? ms[s.level] : ms); } out.push(s.level); }
      delete s._schedule; s._late = s._stuck = 0; s._setLevel(0); s._dirty(); return out; }"""
    for name, arg, want in [
        ("60 Hz without load: stays", [0, [[9, 16.7]]], [0]),
        ("a phone at the middle level with reserve goes up", [1, [[1, 8.3], [5, 8.3]]], [1, 0]),
        ("goes up, too slow, comes back and stays", [1, [[8, [30, 8.3, 8.3, 8.3]], [20, [30, 8.3, 8.3, 8.3]]]], [1, 1]),
        ("too slow: down to the level that is fast enough", [1, [[1, [60, 40, 15, 9]], [9, [60, 40, 15, 9]]]], [2, 2]),
        ("very slow: last level", [0, [[2, [200, 120, 80, 60]]]], [3]),
        ("becomes hot later", [1, [[5, [16, 14, 9, 8]], [2, [40, 30, 16, 12]]]], [0, 2]),
        ("30 frames a second whatever the level: back to the start", [1, [[3, 33.3], [9, 33.3]]], [1, 1]),
        ("... and still reacts when it gets worse", [1, [[3, 33.3], [2, [90, 70, 50, 30]]]], [1, 3]),
        ("one bad moment in a motion", [0, [[1, 16.7], [1, 50, 5], [4, 16.7]]], [0, 0, 0]),
    ]:
        got = p.evaluate(RULES, arg)
        ok(f"rule: {name}", got == want, (got, "wanted", want) if got != want else "")

    # Quality from outside.
    p.evaluate("scene.setQuality({ level: 2, lock: true })")
    ok("setQuality keeps its level", p.evaluate("(() => { for (let k = 0; k < 60; k++) scene._time(80); return [scene.level, scene.stats.level]; })()") == [2, 2])
    p.evaluate("scene.destroy()")
    p.evaluate("open3d(84,'2027-03-21',875,{level:3,lock:true})")
    ok("options level and lock", p.evaluate("[scene.level, scene.stats.level, scene.lock]") == [3, 3, True])
    p.evaluate("scene.destroy()")

    # Refinement: never during a drag, however slow; only after 0.2 s.
    p.evaluate("open3d(84,'2027-03-21',875)")
    p.evaluate("still()")
    p.evaluate("() => { window.log = []; const d = scene._draw, b = scene._put; scene._draw = function (t) { d.call(this, t); log.push([Math.round(performance.now()), this._pass]); }; scene._put = function (f) { b.call(this, f); if (f.k > 1) log.push(['fine']); }; }")
    p.evaluate("(async () => { for (let k = 0; k < 12; k++) { scene.setSun({ az: 200 + k, el: 35, state: 'sun' }); await new Promise((ok) => setTimeout(ok, 120)); } })()")
    log = p.evaluate("log.splice(0)")
    ok("slow drag of the sun: only pictures in motion, one for each step", [x[1] if len(x) > 1 else x for x in log] == [0] * 12, log if len(log) != 12 else "")
    p.mouse.move(300, 300); p.mouse.down(); p.evaluate("log.splice(0)"); p.mouse.move(320, 300); p.wait_for_timeout(700)
    log = p.evaluate("log.splice(0)")
    ok("finger held still: no refinement", all(len(x) > 1 and x[1] == 0 for x in log) and 0 < len(log) < 4, log)
    p.mouse.up(); p.evaluate("still()")
    log = p.evaluate("log.splice(0)")
    ok("then the picture is refined", len(log) >= 12 and log[-1][1] == 12, len(log))
    p.evaluate("scene.destroy()")

    # A GPU that needs far too long, and one that hangs: made up by fences that answer late. d: ms per level, or [ms, how many].
    LATE = """(d) => { const P = WebGL2RenderingContext.prototype; window.old ||= P.clientWaitSync; const born = new Map(); let last = 0, n = 0;
      P.clientWaitSync = function (s, a, b) { const now = performance.now(); if (!born.has(s)) { n++; last = Math.max(last, now) + (n < 3 ? 0 : d.once ? (n - 3 < d.count ? d.once : 0) : d[scene ? scene.level : 0]); born.set(s, last); }
        return now >= born.get(s) ? old.call(this, s, a, b) : this.TIMEOUT_EXPIRED; }; window.lost = null; }"""
    for name, d, want in [("900 ms per picture at the best level, 40 at the last: goes there at once", [900, 600, 400, 40], (None, 3)),
                          ("300 ms per picture at each level: ends", [300, 300, 300, 300], ("too slow", 3)),
                          ("one hang of 3 s: goes on", {"once": 3000, "count": 1}, (None, None)),
                          ("hangs of 2.5 s: ends", {"once": 2500, "count": 9}, ("too slow", None))]:
        p.evaluate(LATE, d)
        p.evaluate("open3d(84,'2027-03-21',875)")
        p.evaluate("scene.onError((e) => { window.lost = e; })")
        t = p.evaluate("(ms) => new Promise((ok) => { const t0 = performance.now(); let k = 0; const f = () => { if (lost || performance.now() - t0 > ms) return ok(Math.round(performance.now() - t0)); scene.setSun({ az: 120 + (k++ % 120), el: 35, state: 'sun' }); requestAnimationFrame(f); }; f(); })", 7000)
        got = p.evaluate("[lost, scene.level]")
        ok(f"GPU: {name}", got[0] == want[0] and want[1] in (None, got[1]), (got, f"{t} ms", p.evaluate("scene.stats.steps")))
        p.evaluate("scene.destroy()")
    p.evaluate("() => { WebGL2RenderingContext.prototype.clientWaitSync = window.old; }")

    # A browser that only gives 25 frames a second: the levels bring nothing, so the best one comes back.
    p.evaluate("""() => { const raf = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = (f) => setTimeout(() => raf(f), 34); }""")
    p.evaluate("open3d(84,'2027-03-21',875)")
    log = p.evaluate(DRAG, 5000)
    ok("a capped frame rate does not cost quality", log[-1][2] == 0, (log[-1], p.evaluate("scene.stats.steps")))
    p.evaluate("scene.destroy()")

    # The levels side by side, moving and at rest.
    run(p, SRC, "x")
    p.set_viewport_size({"width": 412, "height": 860})
    p.evaluate("open3d(84,'2027-03-21',875)")
    sheet = Image.new("RGB", (4 * 412, 2 * 860))
    for lv in range(4):
        p.evaluate("(l) => { scene.setQuality({ level: l, lock: true }); scene.radius = 150 * [1,1,.9,.76][l]; }", lv)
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
