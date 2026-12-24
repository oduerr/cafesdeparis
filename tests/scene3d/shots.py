"""Pictures: shots.py <prefix> <place index,…> <day> <minute,…> [width height dpr] [bearing pitch distance]"""
import sys
import time

import common as C

a = sys.argv[1:]
pre, places, day, mins = a[0], [int(x) for x in a[1].split(",")], a[2], [int(x) for x in a[3].split(",")]
w, h, dpr = [float(x) for x in a[4:7]] if len(a) > 6 else (1000, 800, 1)
view = [float(x) for x in a[7:10]] if len(a) > 9 else None
with C.page(int(w), int(h), dpr) as p:
    for i in places:
        t = time.time()
        s = p.evaluate("([i,d,m]) => open3d(i,d,m)", [i, day, mins[0]])
        print(i, p.evaluate("i => model.venues[i].name", i), s, f"{time.time() - t:.2f}s")
        if view:
            p.evaluate("([bearing,pitch,distance]) => scene.setView({bearing,pitch,distance})", view)
        for m in mins:
            print(m, p.evaluate("([i,d,m]) => { const s = at(i,d,m); scene.setSun(s); return [s.state, s.az|0, s.el|0, scene.light(s.az,s.el).join()]; }", [i, day, m]))
            p.evaluate("still()")
            p.screenshot(path=str(C.OUT / f"{pre}_{i}_{m}.png"))
        print(p.evaluate("[scene.getView(), scene.stats, scene.arcRadius]"))
        p.evaluate("scene.destroy()")
    print("\n".join(p.logs))
