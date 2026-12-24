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
    RULES = """([level, parts]) => { const s = scene, out = []; s._schedule = () => {}; Object.assign(s, { _best: 0, _cap: 0, _trial: null, _tried: false, _tick: 1e3, _calm: 0, _times: [], _slow: [], lock: false });
      s._setLevel(level);
      for (const [motions, ms, frames = 60, gpu = true] of parts) { for (let m = 0; m < motions; m++) { s._begin(); for (let k = 0; k < frames; k++) s._time(Array.isArray(ms) ? ms[s.level] : ms, gpu); } out.push(s.level); }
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
        ("each motion starts with 6 slow pictures, then fast: stays", [0, [[1, 16.7], [1, 33.3, 6], [1, 16.7], [1, 33.3, 6], [1, 16.7]]], [0] * 5),
        ("33 ms at the best level, 17 at the next: one down", [0, [[1, [33.3, 16.7, 16.7, 16.7], 40]]], [1]),
        ("late because of the page or the worker: stays", [0, [[3, 22.2, 60, False], [3, 33.3, 60, False], [2, 90, 60, False]]], [0, 0, 0]),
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

    # A GPU that needs far too long, and one that hangs: made up by fences that answer late, after the scene is open.
    # d: ms per level, or {open: ms for each fence while it opens}, or {once: ms, at: [pictures]}, or {rest: ms, count}: only refining, the first ones.
    LATE = """(d) => { const P = WebGL2RenderingContext.prototype; window.old ||= [P.clientWaitSync, P.fenceSync]; const born = new WeakMap(); let last = 0, n = 0, r = 0;
      window.scene = null; window.lost = null;
      P.fenceSync = function (...a) { const s = old[1].apply(this, a), now = performance.now(), on = window.scene, rest = on && on._pass > 0; if (on) n++; if (rest) r++;
        last = Math.max(last, now) + (!on ? d.open || 0 : n < 3 ? 0 : d.once ? (d.at.includes(n) ? d.once : 0) : d.rest ? (rest && r <= d.count ? d.rest : 0) : d[on.level] || 0); if (s) born.set(s, last); return s; };
      P.clientWaitSync = function (s, a, b) { return performance.now() >= (born.get(s) || 0) ? old[0].call(this, s, a, b) : this.TIMEOUT_EXPIRED; }; }"""
    NORMAL = "() => { [WebGL2RenderingContext.prototype.clientWaitSync, WebGL2RenderingContext.prototype.fenceSync] = window.old; }"
    MOVE = "(ms) => new Promise((ok) => { const t0 = performance.now(); let k = 0; const f = () => { if (lost || performance.now() - t0 > ms) return ok(Math.round(performance.now() - t0)); scene.setSun({ az: 120 + (k++ % 120), el: 35, state: 'sun' }); requestAnimationFrame(f); }; f(); })"
    LISTEN = "scene.onError((e) => { window.lost = e; })"
    for name, d, want in [("900 ms per picture at the best level, 40 at the last: goes there at once", [900, 600, 400, 40], (None, 3)),
                          ("300 ms per picture at each level: ends", [300] * 4, ("too slow", 3)),
                          ("190 ms at each level: ends", [190] * 4, ("too slow", 3)),
                          ("100 ms at each level: ends", [100] * 4, ("too slow", 3)),
                          ("60 ms at each level: stays on the last one", [60] * 4, (None, 3)),
                          ("one hang of 3 s: goes on", {"once": 3000, "at": [3]}, (None, None)),
                          ("two hangs of 1.6 s, 100 pictures between them: goes on", {"once": 1600, "at": [20, 130]}, (None, None)),
                          ("hangs of 2.5 s one after the other: ends", {"once": 2500, "at": list(range(3, 12))}, ("too slow", None))]:
        p.evaluate(LATE, d)
        p.evaluate("open3d(84,'2027-03-21',875)")
        p.evaluate(LISTEN)
        t = p.evaluate(MOVE, 9000)
        got = p.evaluate("[lost, scene.level]")
        ok(f"GPU: {name}", got[0] == want[0] and want[1] in (None, got[1]), (got, f"{t} ms", p.evaluate("scene.stats.steps")))
        p.evaluate("scene.destroy()")

    # Refining: one slow picture does not count, two in a row do, until the level changes.
    for name, d, want in [("the first one takes 1.7 s, then fast: all passes stay", {"rest": 1700, "count": 1}, 12),
                          ("each takes 0.3 s: one pass", {"rest": 300, "count": 999}, 1)]:
        p.evaluate(LATE, d)
        p.evaluate("open3d(84,'2027-03-21',875)")
        p.evaluate(LISTEN)
        for _ in range(3):
            p.evaluate("scene.setSun({ az: 130 + Math.random() * 90, el: 35, state: 'sun' })"); p.evaluate("still()")
        got = p.evaluate("[scene._passes(), lost, scene.level]")
        ok(f"refining: {name}", got == [want, None, 0], got)
        if want == 1:
            p.evaluate("scene.setQuality({ level: 1 })")
            ok("refining: another level starts again", p.evaluate("scene._passes()") == 12)
        p.evaluate("scene.destroy()")
    p.evaluate(NORMAL)

    # The page hangs, not the GPU; and a page that is hidden while a picture is on its way.
    p.evaluate("open3d(84,'2027-03-21',875)")
    p.evaluate("lost = null; " + LISTEN)
    for _ in range(3):
        p.evaluate(MOVE, 300)
        p.evaluate("() => { scene.setView({ bearing: Math.random() * 360 }); return new Promise((ok) => requestAnimationFrame(() => setTimeout(() => { const t = performance.now(); while (performance.now() - t < 1700); ok(); }, 0))); }")
    p.evaluate(MOVE, 500)
    got = p.evaluate("[lost, scene.level]")
    ok("three hangs of the page of 1.7 s: goes on, same level", got == [None, 0], got)
    HIDE = """(ms) => new Promise((ok) => { const raf = window.requestAnimationFrame, wait = []; let hidden = true; const tell = () => document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      scene.setView({ bearing: Math.random() * 360 }); window.requestAnimationFrame = (f) => (wait.push(f), 0); tell();
      setTimeout(() => { hidden = false; window.requestAnimationFrame = raf; delete document.hidden; tell(); wait.forEach((f) => raf(f)); ok(); }, ms); })"""
    p.evaluate(LATE.replace("window.scene = null;", ""), {"once": 2500, "at": [3, 9, 15]})
    for _ in range(3):
        p.evaluate(MOVE, 200); p.evaluate(HIDE, 2600)
    p.evaluate(MOVE, 500)
    got = p.evaluate("[lost, scene.level]")
    ok("page hidden three times for 2.6 s: goes on, same level", got == [None, 0], got)
    p.evaluate(NORMAL)

    # Nobody looks: no picture and no question to the worker; then the newest sun.
    p.evaluate("still()")
    p.evaluate("""() => { window.n = [0, 0]; const d = scene._draw, w = scene._sunWorker, q = w.postMessage; scene._draw = function (t) { n[0]++; d.call(this, t); }; w.postMessage = function (...a) { n[1]++; q.apply(this, a); }; }""")
    for name, off, on in [("pause", "scene.pause()", "scene.resume()"), ("container hidden", "document.getElementById('box').style.display = 'none'", "document.getElementById('box').style.display = ''")]:
        p.evaluate("scene.setSun({ az: 140, el: 30, state: 'sun' })")
        p.wait_for_timeout(240)
        p.evaluate(off); p.wait_for_timeout(150); p.evaluate("n.fill(0)")
        for k in range(5):
            p.evaluate("(k) => { scene.setSun({ az: 150 + k, el: 31, state: 'tree' }); scene.setView({ bearing: k * 9 }); }", k); p.wait_for_timeout(60)
        p.evaluate("scene.setPath(path(84, '2027-06-21'))"); p.wait_for_timeout(400)
        quiet = p.evaluate("n.slice()")
        p.evaluate(on); p.wait_for_timeout(100); p.evaluate("still()")
        got = p.evaluate("[scene.lit.az, scene.lit.state, scene.baked.version === scene._version, scene.baked.k, scene.level, lost]")
        ok(f"{name}: nothing is drawn or asked, then the newest sun", quiet == [0, 0] and got == [154, "tree", True, 2, 0, None], (quiet, got))

    # Marker, ray and light belong to the shadows in the picture, also with a slow worker.
    p.evaluate("""() => { window.pairs = []; window.asked = {}; const w = scene._sunWorker, q = w.postMessage, on = w.onmessage, d = scene._draw;
      w.postMessage = function (m, b) { asked[m.id] = m.az; q.call(this, m, b); }; w.onmessage = (e) => setTimeout(() => on.call(w, e), 150);
      scene._draw = function (t) { d.call(this, t); pairs.push([asked[this.baked.version], this.lit.az]); }; }""")
    p.evaluate(MOVE, 1500); p.evaluate("still()")
    got = p.evaluate("[pairs.length, pairs.filter(([a, b]) => a !== undefined && a !== b).length, scene.lit.az === scene.sun.az]")
    ok("slow worker: marker and shadows belong together", got[0] > 6 and got[1:] == [0, True], got)
    p.evaluate("scene.destroy()")

    # A shadow worker that says nothing: a new one; if that is silent too, the end.
    for name, count, want in [("once", 1, None), ("always", 99, "worker")]:
        p.evaluate("open3d(84,'2027-03-21',875)"); p.evaluate("still()")
        p.evaluate("lost = null; " + LISTEN)
        p.evaluate("""(count) => { const O = window.Real ||= window.Worker; let made = 1; scene._sunWorker.postMessage = () => {};
          window.Worker = class extends O { constructor(...a) { super(...a); if (made++ < count) this.postMessage = () => {}; } }; }""", count)
        p.evaluate("scene.setSun({ az: 201, el: 33, state: 'sun' })")
        p.wait_for_timeout(4200 if count == 1 else 7600)
        got = p.evaluate("[lost, scene.lit && scene.lit.az]")
        ok(f"shadow worker silent {name}", got[0] == want and (want or got[1] == 201), got)
        p.evaluate("() => { window.Worker = window.Real; scene.destroy(); }")

    # A phone starts at the middle level, unless the GPU is fast at the best one.
    run(p, SRC, "x")
    p.evaluate("""() => { const m = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('coarse') ? { matches: true } : m(q)); Object.defineProperty(window, 'devicePixelRatio', { value: 2.4 });
      window.LAG = 0; const P = WebGL2RenderingContext.prototype, old = P.clientWaitSync, born = new WeakMap();
      P.clientWaitSync = function (s, a, b) { const now = performance.now(); if (!born.has(s)) born.set(s, now); return now - born.get(s) >= LAG ? old.call(this, s, a, b) : this.TIMEOUT_EXPIRED; }; }""")
    for lag, options, want in [(0, {}, 0), (14, {}, 1), (300, {}, 1), (0, {"level": 1}, 1)]:
        p.evaluate("(l) => { LAG = l; }", lag)
        p.evaluate("(o) => open3d(84,'2027-03-21',875,o)", options)
        got = p.evaluate("scene.level")
        slow = got == 1 and want == 0 and p.evaluate("scene.stats.open.picture") >= 9
        ok(f"phone, picture + {lag} ms, options {options}: level {want}", got == want or slow, (got, p.evaluate("scene.stats.open")))
        p.evaluate("scene.destroy()")

    # 60, 90 and 120 Hz: a page that is busy and a slow shadow worker do not cost quality, a slow GPU does.
    p.evaluate("() => { LAG = 0; delete window.devicePixelRatio; }")
    for hz in (60, 90, 120):
        run(p, SRC, "x")
        p.evaluate("""(hz) => { let q = [], id = 1, next = performance.now(); const c = new MessageChannel(), T = 1000 / hz; window.lost = null;
          c.port1.onmessage = () => { const n = performance.now(); if (n >= next) { next = Math.max(next + T, n); const r = q; q = []; for (const [, f] of r) f(n); } c.port2.postMessage(0); }; c.port2.postMessage(0);
          window.requestAnimationFrame = (f) => { q.push([++id, f]); return id; }; window.cancelAnimationFrame = (i) => { q = q.filter((x) => x[0] !== i); }; }""", hz)
        UNEVEN = """(ms) => new Promise((ok) => { const t0 = performance.now(); let k = 0; const f = () => { const t = performance.now(); if (t - t0 > ms) return ok(); while (k % 2 && performance.now() - t < 24); if (k % 90 > 60) scene.setView({ bearing: k * 2 }); else scene.setSun({ az: 120 + (k % 120), el: 35, state: 'sun' }); k++; requestAnimationFrame(f); }; f(); })"""
        p.evaluate(LATE, [6] * 4)
        p.evaluate("open3d(84,'2027-03-21',875)"); p.evaluate(LISTEN)
        p.evaluate("() => { const w = scene._sunWorker, on = w.onmessage; w.onmessage = (e) => setTimeout(() => on.call(w, e), 14); }")
        p.evaluate(UNEVEN, 4000)
        got = p.evaluate("[scene.level, scene.stats.steps, lost]")
        ok(f"{hz} Hz, GPU 6 ms, page and worker late: stays", got[0] == 0, got)
        p.evaluate("scene.destroy()")
        p.evaluate(LATE, [45, 30, 8, 5])
        p.evaluate("open3d(84,'2027-03-21',875)"); p.evaluate(LISTEN)
        p.evaluate("(ms) => new Promise((ok) => { const t0 = performance.now(); let k = 0; const f = () => { if (performance.now() - t0 > ms) return ok(); scene.setView({ bearing: k++ }); requestAnimationFrame(f); }; f(); })", 3000)
        got = p.evaluate("[scene.level, scene.stats.steps, lost]")
        ok(f"{hz} Hz, GPU 45, 30, 8, 5 ms: goes to level 2", got[0] == 2, got)
        p.evaluate("scene.destroy()"); p.evaluate(NORMAL)
    run(p, SRC, "x")

    # Opening never holds the page for long, although the GPU is slow with each fence.
    p.evaluate(LATE, {"open": 40, "once": 1, "at": []})
    got = p.evaluate("""async () => { let last = performance.now(), most = 0, on = true; const c = new MessageChannel(); c.port1.onmessage = () => { const n = performance.now(); most = Math.max(most, n - last); last = n; if (on) c.port2.postMessage(0); }; c.port2.postMessage(0);
      await open3d(84, '2027-03-21', 875); on = false; return Math.round(most); }""")
    ok("opening: longest block of the page below 50 ms", got < 50, f"{got} ms")
    p.evaluate("scene.destroy()")

    # Every combination of program, layout, topology, blending and target has been drawn before the scene is shown.
    p.evaluate("""() => { const P = WebGL2RenderingContext.prototype, all = window.combos = new Set(); let prog, vao, fbo, blend = false; const lay = new WeakMap();
      const w = (n, f) => { const o = P[n]; P[n] = function (...a) { f.call(this, a); return o.apply(this, a); }; };
      w('useProgram', (a) => { prog = a[0]; }); w('bindVertexArray', (a) => { vao = a[0]; }); w('bindFramebuffer', function (a) { fbo = !a[1] ? 'canvas' : 'other'; });
      w('enable', function (a) { if (a[0] === this.BLEND) blend = true; }); w('disable', function (a) { if (a[0] === this.BLEND) blend = false; });
      w('vertexAttribPointer', (a) => { if (vao) lay.set(vao, (lay.get(vao) || '') + a.slice(0, 5)); });
      for (const n of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) w(n, (a) => all.add([prog.__name, vao && lay.get(vao), a[0], blend, fbo].join('|'))); }""")
    p.evaluate("open3d(84,'2027-03-21',875,{reducedMotion:false})")
    n = p.evaluate("combos.size")
    p.wait_for_timeout(2500)
    for lv in range(4):
        p.evaluate("(l) => scene.setQuality({ level: l, lock: true })", lv)
        for k in range(12):
            p.evaluate("(k) => scene.setView({ bearing: k * 30, pitch: k % 2 ? 70 : 40 })", k); p.wait_for_timeout(40)
        p.evaluate("still()")
    m = p.evaluate("combos.size")
    ok("no new combination for the GPU after the opening", m == n, (n, m, p.evaluate("[...combos]")[n:]))
    print("    opening, ms", p.evaluate("scene.stats.open"))
    p.evaluate("scene.destroy()")

    p.evaluate(NORMAL)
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
        p.evaluate("(l) => scene.setQuality({ level: l, lock: true })", lv)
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
