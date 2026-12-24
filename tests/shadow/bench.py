"""Frame times of a time drag and of a pan, real tiles, basemap on.

.venv/bin/python tests/shadow/bench.py [cpu slowdown]
"""
import sys

from common import chrome, open_page, server
from screens import sun

VIEWS = {
    "phone 412x915 @2.6, z16.5": (412, 915, 2.625, 16.5),
    "phone 412x915 @2.6, z15": (412, 915, 2.625, 15),
    "iPad 1024x1366 @2, z16": (1024, 1366, 2, 16),
    "iPad 1024x1366 @2, z14.6": (1024, 1366, 2, 14.6),
    "desktop 1920x1080 @1, z15.5": (1920, 1080, 1, 15.5),
}
RUN = """async ([suns, pan]) => {
  const T = timing; T.on = true; T.cpu = []; T.gpu = []; T.blocks = [];
  const gaps = []; let last = 0, drafts = 0;
  await new Promise((done) => {
    let i = 0;
    const step = (t) => {
      if (last) gaps.push(t - last);
      last = t;
      if (i >= suns.length) return done();
      if (pan) map.panBy([9, 5], { animate: false }); else shadows.setSun(...suns[i]);
      drafts += shadows.stats.draft; i++;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  T.on = false;
  const gpu = await gpuTimes();
  const q = (a) => { a = a.slice().sort((x, y) => x - y); return a.length ? [a[a.length >> 1], a[Math.floor(a.length * 0.95)], a[a.length - 1]].map((v) => +v.toFixed(2)) : null; };
  const of = (a, n) => q(a.filter((e) => e[0] === n).map((e) => e[1]));
  return { walkGpu: of(gpu, '_prerender'), drawGpu: of(gpu, '_render'), walkCpu: of(T.cpu, '_prerender'), drawCpu: of(T.cpu, '_render'),
    frame: q(gaps), blocks: q(T.blocks), drafts };
}"""

if __name__ == "__main__":
    slow = float(sys.argv[1]) if len(sys.argv) > 1 else 1
    day = [sun(f"2026-06-21 {h:02d}:{m:02d}") for h in range(17, 21) for m in range(0, 60, 2)]
    print("median / 95 % / max in ms; walk = compute shadows, draw = put them on the map")
    with server() as host:
        for name, (w, h, dpr, zoom) in VIEWS.items():
            with chrome(w, h, dpr) as page:
                open_page(page, host, timeout=30000, lng=2.385, lat=48.861, zoom=zoom, az=day[-1][0], el=day[-1][1])
                if slow > 1:
                    page.context.new_cdp_session(page).send("Emulation.setCPUThrottlingRate", {"rate": slow})
                page.evaluate(RUN, [day[:20], False])
                page.evaluate("settled()")
                for label, pan in (("drag", False), ("pan", True)):
                    r = page.evaluate(RUN, [day, pan])
                    print(f"{name:28} {label}: " + "  ".join(f"{k} {v}" for k, v in r.items()), flush=True)
                    page.evaluate("settled()")
                print(" " * 28, page.evaluate("JSON.stringify(shadows.stats) + ' cache MB ' + (shadows._bytes/1e6).toFixed(0)"))
