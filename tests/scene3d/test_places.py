"""Opens 120 places: no errors, no torn mesh, time to build."""
import random

import common as C

random.seed(7)
with C.page(400, 500) as p:
    ids = random.sample(range(p.evaluate("model.n")), 120)
    r = p.evaluate("""async (ids) => { const out = []; for (const i of ids) { try { const t = performance.now(), s = await open3d(i, '2027-06-21', 900); const v = scene.view;
      out.push([i, Math.round(performance.now() - t), s.ms, s.triangles, scene.gl.getError(), v.pitch, Math.round(v.distance), +scene._hidden(scene._camera(v).eye).toFixed(2)]); } catch (e) { out.push([i, String(e)]); } window.scene?.destroy(); } return out; }""", ids)
    bad = [x for x in r if len(x) < 8 or x[4]]
    ms = sorted(x[1] for x in r if len(x) == 8)
    print(f"{len(r)} places, bad {bad}; open median {ms[len(ms) // 2]} ms, max {ms[-1]} ms; triangles max {max(x[3] for x in r)}")
    print("terrace partly hidden at the start (houses are cut there):", sum(x[7] > 0.5 for x in r), "| pitch raised:", sum(x[5] > 40 for x in r))
    logs = [x for x in p.logs if "404" not in x]
    print(logs[:5])
    assert not bad and not logs
