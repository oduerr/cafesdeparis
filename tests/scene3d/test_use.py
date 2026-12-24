"""Controls, limits, errors, sizes. ENGINE=webkit|firefox."""
import os

import common as C

E = os.environ.get("ENGINE", "chromium")
bad = 0


def ok(name, cond, info=""):
    global bad
    bad += not cond
    print("ok  " if cond else "FAIL", name, info)


with C.page(412, 860, 2) as p:
    for (w, h) in [(412, 860), (390, 660), (834, 1194), (1440, 900)]:
        p.set_viewport_size({"width": w, "height": h})
        for i, day, minute in [(84, "2027-03-21", 875), (1343, "2027-06-21", 1000), (2, "2027-12-24", 790)]:
            p.evaluate("([i,d,m]) => open3d(i,d,m)", [i, day, minute])
            p.evaluate("still()")
            # the whole arc and the terrace are in the picture
            out = p.evaluate("""() => { const s = scene, m = s._matrix(s.view, [0,0]).mvp, pr = (q) => { const r=[0,1,3].map(k=>m[k]*q[0]+m[4+k]*q[1]+m[8+k]*q[2]+m[12+k]); return [r[0]/r[2],r[1]/r[2]]; };
              const a = s.path.filter(q=>q.el>0).map(q=>pr(s._onArc(q.az,q.el))).concat([pr(s.center)]);
              const labels = [...s.labels.children].filter(e=>e.style.display!=='none').length;
              return [Math.max(...a.map(q=>Math.abs(q[0]))), Math.max(...a.map(q=>Math.abs(q[1]))), s.W, s.H, labels, s._hidden(s._camera(s.view).eye)]; }""")
            ok(f"{w}x{h} place {i}: arc in the picture", out[0] < 1 and out[1] < 1 and out[4] >= 4, [round(x, 2) for x in out])
            if i == 84:
                p.screenshot(path=str(C.OUT / f"use_{E}_{w}x{h}.png"))
            p.evaluate("scene.destroy()")
    p.set_viewport_size({"width": 834, "height": 900})
    p.evaluate("open3d(84,'2027-03-21',875)")
    p.evaluate("still()")
    a = p.evaluate("scene.getView()")
    p.mouse.move(400, 500); p.mouse.down(); p.mouse.move(500, 540, steps=5); p.mouse.up()
    b = p.evaluate("scene.getView()")
    ok("drag turns", abs(b["bearing"] - a["bearing"]) > 20 and b["pitch"] > a["pitch"], (a, b))
    p.mouse.move(400, 500); p.mouse.down(); p.mouse.move(400, -900, steps=8); p.mouse.up()
    lo = p.evaluate("scene.getView()")
    p.mouse.move(400, 500)
    for _ in range(40):
        p.mouse.wheel(0, -400)
    p.wait_for_timeout(150)
    near = p.evaluate("[scene.getView(), scene._camera(scene.view).eye, (e => scene._height(e[0], e[1])[0])(scene._camera(scene.view).eye)]")
    ok("low and near stays over the roofs", lo["pitch"] >= 25 and near[0]["distance"] >= 45 and near[1][2] > near[2] + 5, near)
    for _ in range(80):
        p.mouse.wheel(0, 400)
    p.wait_for_timeout(150)
    ok("far limit", p.evaluate("scene.getView().distance") < 450)
    c = p.evaluate("scene.getView().bearing")
    p.keyboard.press("ArrowRight")
    ok("arrow keys", p.evaluate("scene.getView().bearing") != c)
    ok("setView", p.evaluate("(scene.setView({bearing:-30,pitch:5,distance:9}), scene.getView())")["bearing"] == 330)
    # two fingers
    r = p.evaluate("""() => { const c = scene.canvas, f = (t, id, x, y) => c.dispatchEvent(new PointerEvent(t, {pointerId:id, isPrimary:id===11, clientX:x, clientY:y, pointerType:'touch', bubbles:true}));
      scene.setView({bearing:260,pitch:45,distance:150}); f('pointerdown',11,300,400); f('pointerdown',12,500,400); f('pointermove',11,200,400); f('pointermove',12,600,400);
      const z = scene.getView(); f('pointermove',11,200,460); f('pointermove',12,600,460); f('pointerup',11,0,0); f('pointerup',12,0,0); return [z, scene.view.tx, scene.view.ty]; }""")
    ok("two fingers zoom and move", r[0]["distance"] < 90 and abs(r[1]) + abs(r[2]) > 1, r)
    p.evaluate("still()")
    f0 = p.evaluate("scene.stats.frames"); p.wait_for_timeout(500)
    ok("nothing drawn at rest", p.evaluate("scene.stats.frames") == f0)
    # night and the times around it
    p.evaluate("scene.setSun({az:300,el:-8,state:'night'})"); p.evaluate("still()")
    p.screenshot(path=str(C.OUT / f"night_{E}.png"))
    p.evaluate("scene.setSun({az:NaN,el:1,state:'sun'}); scene.setPath([])"); p.evaluate("still()")
    # context lost -> onError once
    p.evaluate("window.lost=[]; scene.onError((m)=>lost.push(m)); scene.gl.getExtension('WEBGL_lose_context').loseContext()")
    p.wait_for_timeout(300)
    ok("context lost is reported", len(p.evaluate("lost")) == 1, p.evaluate("lost"))
    p.evaluate("scene.destroy(); scene.destroy()")
    ok("destroy cleans the container", p.evaluate("document.getElementById('box').children.length") == 0)
    # opening move, and destroy while it runs
    p.evaluate("open3d(84,'2027-03-21',875,{reducedMotion:false})"); p.wait_for_timeout(300)
    v0 = p.evaluate("scene.getView()"); p.wait_for_timeout(3000); v1 = p.evaluate("scene.getView()")
    ok("opening move", v0 != v1 and p.evaluate("!scene._flight"), (v0, v1))
    p.evaluate("scene.setView({bearing:10}); scene.destroy()")
    print("log:", [x for x in p.logs if "404" not in x and "WebGL warning" not in x and "context was lost" not in x and "scene context lost" not in x])
print("failed:", bad)
raise SystemExit(bad > 0)
