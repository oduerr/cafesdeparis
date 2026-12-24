"""Memory of the scene on an iPad screen (1024 x 1366, 2x) and what stays after 10 x open and close.
memory.py webkit|chromium. Counts the page process and the GPU process of the browser started here."""
import importlib.util
import os
import subprocess
import sys
import time

from playwright.sync_api import sync_playwright

import common as C

spec = importlib.util.spec_from_file_location("shadow_memory", C.ROOT / "tests/shadow/memory.py")
sys.path.insert(0, str(C.ROOT / "tests/shadow"))
sys.modules.pop("common")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
engine = sys.argv[1]                         # --empty: an empty WebGL2 context instead of the scene
KEYS = {"webkit": ("WebContent", "WebKit.GPU"), "chromium": ("--type=renderer", "--type=gpu-process")}[engine]


def mb(pid):
    return float(m.memory(pid).split("footprint")[1].split()[0])


old = m.processes()
with C.server() as host, sync_playwright() as p:
    b = getattr(p, engine).launch(**({"channel": "chrome", "args": ["--use-angle=metal"]} if engine == "chromium" else {}))
    page = b.new_page(viewport={"width": 1024, "height": 1366}, device_scale_factor=2)
    page.goto(f"{host}/tests/scene3d/page.html")
    page.wait_for_function("window.ready")
    page.evaluate("day('2027-03-21')")
    time.sleep(3)
    mine = {os.getpid()}
    if engine == "chromium":                    # only the children of this script: other browsers may run
        tree = [tuple(map(int, l.split())) for l in subprocess.run(["ps", "-axo", "pid=,ppid="], capture_output=True, text=True).stdout.splitlines()]
        for _ in range(6):
            mine |= {q for q, parent in tree if parent in mine}
    new = {q: v for q, v in m.processes().items() if q not in old and ("ms-playwright" in v[1] or q in mine)}
    pids = [max((q for q in new if k in new[q][1]), key=lambda q: new[q][0]) for k in KEYS]

    def show(name):
        v = [mb(q) for q in pids]
        print(f"{engine} {name:28} page {v[0]:5.0f} MB  gpu {v[1]:5.0f} MB  sum {sum(v):5.0f}", flush=True)
        return sum(v)

    show("before")
    if "--empty" in sys.argv:                  # the same with a context that only clears its canvas
        page.evaluate('''() => { window.open3d = async () => { const c = document.createElement('canvas'); c.width = 1193; c.height = 1592; c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
          document.getElementById('box').append(c); const gl = c.getContext('webgl2', { alpha: false, antialias: false, depth: false });
          const draw = () => { gl.clearColor(Math.random(), 1, 1, 1); gl.clear(gl.COLOR_BUFFER_BIT); }; draw();
          window.scene = { stats: { still: true }, setSun: draw, destroy() { gl.getExtension('WEBGL_lose_context').loseContext(); c.width = c.height = 1; c.remove(); } }; }; }''')
    for k in range(10):
        page.evaluate("i => open3d(i, '2027-03-21', 875)", [84, 1343, 2, 1498, 419][k % 5])
        page.evaluate("still()")
        for q in range(20):
            page.evaluate("q => scene.setSun({az: 120 + q * 6, el: 30, state: 'sun'})", q)
        page.evaluate("still()")
        if k in (0, 9):
            time.sleep(0.6)
            show(f"open, number {k + 1}")
            time.sleep(1.5)
            show("  at rest")
        page.evaluate("scene.destroy(); window.scene = null")
        if k in (0, 4, 9):
            time.sleep(2.5)
            show(f"closed, number {k + 1}")
    time.sleep(12)
    show("closed, 12 s later")
    b.close()
