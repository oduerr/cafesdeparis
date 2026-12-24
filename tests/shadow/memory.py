"""Bytes at the start view and memory after a pan over the whole area, in the real app.

.venv/bin/python tests/shadow/memory.py [webkit|chromium|firefox] [phone|ipad] [folder of the site] [--off]
In WebKit the inspector adds about 1.4 times the bytes loaded: see memory_plain.py.
--off = without the shadow layer. --set='{...}' = options for the layer.
"""
import subprocess
import sys
import time

from playwright.sync_api import sync_playwright

from common import server

VIEWS = {"phone": (412, 860, 2.625), "ipad": (1024, 1366, 2)}
AREA = (2.362, 48.846, 2.412, 48.877)
MOVE = "([c, z]) => { const m = window.__app.map; m.jumpTo({ center: c, zoom: z }); return new Promise((r) => { const t = setTimeout(r, 4000); m.once('idle', () => { clearTimeout(t); setTimeout(r, 60); }); }); }"


def processes():
    out = subprocess.run(["ps", "-axo", "pid=,rss=,command="], capture_output=True, text=True).stdout
    rows = {}
    for line in out.splitlines():
        pid, rss, cmd = line.split(None, 2)
        rows[int(pid)] = (int(rss) / 1024, cmd)
    return rows


def page_process(old):
    """The process of the page: the largest one that is new since the launch. Looked up once, right
    after the start, so that browsers of other programs that start later do not count."""
    new = {p: v for p, v in processes().items() if p not in old and any(k in v[1] for k in ("ms-playwright", "WebKit", "Chrome"))}
    pages = {p: v for p, v in new.items() if "WebContent" in v[1] or "--type=renderer" in v[1] or "-contentproc" in v[1]} or new
    return max(pages, key=lambda p: pages[p][0])


def memory(pid):
    out = subprocess.run(["footprint", "-f", "bytes", "-p", str(pid)], capture_output=True, text=True).stdout
    foot = next((int(l.split("Footprint:")[1].split()[0]) / 1e6 for l in out.splitlines() if "Footprint:" in l), 0)
    return f"page process {processes()[pid][0]:5.0f} MB resident, footprint {foot:5.0f} MB"


def main(engine="webkit", view="phone", app="docs", off=False, options=""):
    w, h, dpr = VIEWS[view]
    old = processes()
    with server() as host, sync_playwright() as p:
        b = getattr(p, engine).launch(**({"channel": "chrome", "args": ["--use-angle=metal"]} if engine == "chromium" else {}))
        ctx = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=dpr,
                            **({} if engine == "firefox" else {"is_mobile": True, "has_touch": True}))
        page = ctx.new_page()
        page.clock.set_fixed_time("2026-12-24T12:30:00+01:00")     # the same sun in every run
        sizes, logs = [], []
        page.on("response", lambda r: sizes.append((r.url, int(r.headers.get("content-length") or 0))))
        page.on("console", lambda m: m.type == "error" and logs.append(m.text))
        page.on("pageerror", lambda e: logs.append(str(e)))
        if off:
            page.add_init_script("localStorage.setItem('shadows', '0'); try { localStorage.setItem('cdp.shadows', '0') } catch {}")
        page.route("**/shadow-layer.js", lambda r: r.abort()) if off else None
        page.goto(f"{host}/{app}/index.html")
        page.wait_for_function("window.__app && window.__app.map && window.__app.map.loaded()", timeout=30000)
        time.sleep(3)
        old = page_process(old)
        if options:
            page.evaluate(f"Object.assign(window.__shadow.options, {options})")
        t = [s for u, s in sizes if "/tiles/1" in u and host in u]
        mine = [s for u, s in sizes if host in u]
        print(f"{engine} {view} {'without shadows' if off else 'with shadows'}\n  start: height tiles {len(t)} = {sum(t) / 1e6:.2f} MB, own files {sum(mine) / 1e6:.2f} MB; "
              f"zoom {page.evaluate('window.__app.map.getZoom()'):.1f}\n  {memory(old)}")
        x0, y0, x1, y1 = AREA
        for zoom, n in ((14.6, 3), (16, 6), (16.8, 7)):
            for j in range(n):
                for i in range(n):
                    page.evaluate(MOVE, [[x0 + (x1 - x0) * (i if j % 2 == 0 else n - 1 - i) / (n - 1), y0 + (y1 - y0) * j / (n - 1)], zoom])
            print(f"  after pan at zoom {zoom}: {memory(old)}", flush=True)
        if "--detail" in sys.argv:
            out = subprocess.run(["footprint", "-p", str(old)], capture_output=True, text=True).stdout.splitlines()
            print("\n".join(l for l in out if " MB " in l))
        print("  height tiles in total", len([1 for u, s in sizes if "/tiles/1" in u and host in u]), "errors", logs[:4])
        b.close()


if __name__ == "__main__":
    a = [x for x in sys.argv[1:] if not x.startswith("--")]
    main(*a, off="--off" in sys.argv, options=next((x[6:] for x in sys.argv if x.startswith("--set=")), ""))
