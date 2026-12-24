"""Real tasks, keyboard, failures and speed in Chrome. .venv/bin/python tools/check_tasks.py OUTDIR"""
import functools
import http.server
import sys
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

DOCS = Path(__file__).parent.parent / "docs"
OUT = Path(sys.argv[1])
OUT.mkdir(parents=True, exist_ok=True)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(DOCS)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{srv.server_port}/"
fails = []


def ok(name, cond, info=""):
    print(("ok   " if cond else "FAIL ") + name, info, flush=True)
    if not cond:
        fails.append(name)


def page(b, w=390, h=844, lang="de-DE", hash_="", wait=True, init=None, block=None, **kw):
    cx = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=2 if w < 900 else 1, locale=lang, has_touch=w < 900, is_mobile=w < 900, timezone_id="Asia/Tokyo", **kw)
    cx.set_default_timeout(8000)
    p = cx.new_page()
    p.errs = []
    p.on("console", lambda m: p.errs.append(m.text[:160]) if m.type == "error" else None)
    p.on("pageerror", lambda e: p.errs.append(f"pageerror {e}"))
    if init:
        p.add_init_script(init)
    if block:
        p.route(block, lambda r: r.abort())
    p.goto(BASE + hash_)
    if wait:
        p.wait_for_function("window.__app && __app.codes", timeout=25000)
        p.wait_for_timeout(1300)
    return p


head = "document.querySelector('#head .big').textContent"


def near_menilmontant(b):
    """Sunny café at 17:00 on 15 June near Ménilmontant, all by hand."""
    p = page(b)
    p.click("#day"); p.fill("#date", "2027-06-15"); p.keyboard.press("Escape"); p.wait_for_timeout(300)
    box = p.locator("#bar").bounding_box()
    r = p.evaluate("[__app.D.k0*5, __app.D.k1*5]")
    x = lambda m: box["x"] + 9 + (m - r[0]) / (r[1] - r[0]) * (box["width"] - 18)
    y = box["y"] + 30
    p.mouse.move(x(720), y); p.mouse.down(); p.mouse.move(x(900), y, steps=8); p.mouse.move(x(1020), y, steps=8); p.mouse.up()
    ok("drag to 17:00", p.inner_text("#time") == "17:00", p.inner_text("#time"))
    p.fill("#q", "menilm"); p.keyboard.press("Enter"); p.wait_for_timeout(1300)
    p.click("[data-f=cafe]"); p.wait_for_timeout(500)
    rows = p.locator("#list .row").all_inner_texts()[:4]
    ok("cafés near Ménilmontant", len(rows) > 0 and "bis" in rows[0], [" | ".join(x.split("\n")) for x in rows])
    p.screenshot(path=OUT / "task1.png")
    p.click("#list .row >> nth=0"); p.wait_for_timeout(900)
    ok("address holds place, day, time", all(k in p.url for k in ("#v=", "d=2027-06-15", "t=17:00")), p.url.split("#")[1])
    name = p.inner_text("#dname"); url = p.url
    ok("weather beyond the forecast is said", "noch keine Vorhersage" in p.inner_text("#dwx"), p.inner_text("#dwx"))
    q = p.context.new_page(); q.goto(url); q.wait_for_selector("#dname"); q.wait_for_timeout(600)
    ok("shared link opens the same", q.inner_text("#dname") == name and q.inner_text("#time") == "17:00")
    q.close()
    p.go_back(); p.wait_for_timeout(400)
    ok("Back closes the detail", p.locator("#dname").count() == 0 and p.locator("#list .row").count() > 0)
    ok("no console errors", not p.errs, p.errs[:3])


def tomorrow_noon(b):
    p = page(b)
    p.click("#day"); p.click("#days [data-day] >> nth=1")
    p.focus("#slider"); p.keyboard.press("Home")
    for key, n in (("PageUp", 12), ("ArrowLeft", 12)):
        for _ in range(n):
            tm = p.inner_text("#time")
            if tm == "12:00" or (key == "PageUp" and tm > "12:00"):
                break
            p.keyboard.press(key); p.wait_for_timeout(40)
    p.wait_for_timeout(500)
    ok("tomorrow at noon by keyboard", p.inner_text("#time") == "12:00" and "Morgen" in p.inner_text("#day"), p.inner_text("#head").replace("\n", " / ") + " / " + p.inner_text("#wx"))
    ok("slider speaks", "12:00" in p.get_attribute("#slider", "aria-valuetext"), p.get_attribute("#slider", "aria-valuetext"))
    p.screenshot(path=OUT / "task2.png")
    if p.locator("[data-all]").count():
        p.click("[data-all]"); p.wait_for_timeout(1500)
        ok("whole area", p.evaluate("__app.map.getZoom()") < 13.5, p.evaluate(head)); p.screenshot(path=OUT / "task2b.png")


def filters(b):
    p = page(b, hash_="#d=2026-12-22&t=13:00")
    vis = "__app.codes.filter(c=>c!==9).length"
    n0 = p.evaluate(vis)
    p.click("[data-f=open]"); p.wait_for_function("__app.H.done===__app.M.n"); p.wait_for_timeout(300)
    n1 = p.evaluate(vis)
    ok("open now filters, unknown is named", n1 < n0 and "unbekannt" in p.inner_text("#note"), f"{n0} -> {n1}; {p.inner_text('#note')}")
    p.click("[data-f=long]"); p.wait_for_timeout(300)
    ok("1 h of sun", p.evaluate(vis) < n1)


def keyboard(b):
    p = page(b, 1440, 900, "en-GB", "#d=2026-06-15&t=17:00")
    seen = []
    for _ in range(26):
        p.keyboard.press("Tab")
        seen.append(p.evaluate("(e=>e.id||e.dataset.f||e.className||e.tagName)(document.activeElement)"))
    ok("Tab reaches search, filters, rows", {"q", "locate", "shadows", "about-btn", "open"} <= set(seen) and "row" in seen, seen[:14])
    p.focus("#list .row >> nth=1"); p.keyboard.press("Enter"); p.wait_for_timeout(900)
    ok("Enter opens, the focus is on the name", p.evaluate("document.activeElement.id") == "dname")
    p.keyboard.press("Escape"); p.wait_for_timeout(300)
    ok("Escape closes, the focus is back on the row", "row" in p.evaluate("document.activeElement.className"))
    c = p.evaluate("""(()=>{for (let i=0;i<__app.M.n;i++){ const v=__app.M.venues[i], q=__app.map.project([v.lon,v.lat]);
      if(__app.codes[i]===3&&q.x>600&&q.x<1300&&q.y>100&&q.y<600) return [i,q.x,q.y]; } })()""")
    p.mouse.click(c[1], c[2]); p.wait_for_timeout(500)
    ok("click on a marker opens it", p.evaluate("__app.S.sel") >= 0)
    i = p.evaluate("__app.M.venues.findIndex(v=>v.src==='osm')")
    p.goto(BASE + "#v=" + p.evaluate(f"__app.M.venues[{i}].id")); p.reload(); p.wait_for_selector("#dname")
    ok("place without permit is marked", p.locator("#guess").count() == 1)
    ok("no console errors (desktop)", not p.errs, p.errs[:3])


def failures(b):
    p = page(b, block="**/api.open-meteo.com/**")
    ok("without weather", "ohne Wetter" in p.inner_text("#wx") and p.locator("#list .row").count() > 0, p.inner_text("#wx"))
    p = page(b, block="**/tiles.openfreemap.org/**", wait=False); p.wait_for_timeout(3000)
    ok("without basemap: list works", p.locator("#list .row").count() > 0, p.evaluate(head))
    p.screenshot(path=OUT / "nobase.png")
    p = page(b, block="**/shadow-layer.js"); ok("without shadow layer", p.locator("#list .row").count() > 0)
    p = page(b, wait=False, init="HTMLCanvasElement.prototype.getContext=(o=>function(t,...a){return /webgl/.test(t)?null:o.call(this,t,...a)})(HTMLCanvasElement.prototype.getContext)"); p.wait_for_timeout(2000)
    ok("without WebGL: list works", p.locator("#list .row").count() > 0, p.inner_text("#map")[:60])
    p = page(b, block="**/horizon.bin", wait=False); p.wait_for_timeout(1500)
    ok("data missing: message", "nicht geladen" in p.inner_text("#head"))


def various(b):
    p = page(b, geolocation={"longitude": 2.3835, "latitude": 48.8665}, permissions=["geolocation"]); p.click("#locate"); p.wait_for_timeout(1500)
    row = p.locator("#list .row >> nth=0").inner_text().replace("\n", " | ")
    ok("location gives distances", " m" in row, row)
    sent = []
    p.on("request", lambda r: sent.append(r.url)); p.reload(); p.wait_for_timeout(1500); p.click("#locate"); p.wait_for_timeout(1500)
    ok("the location is not sent", not [u for u in sent if "2.3835" in u or "48.8665" in u], f"{len(sent)} requests")
    p = page(b, reduced_motion="reduce"); p.fill("#q", "gambetta"); p.keyboard.press("Enter"); p.wait_for_timeout(150)
    ok("reduced motion: the map jumps", not p.evaluate("__app.map.isMoving()"))
    p = page(b, hash_="#t=20:00"); p.screenshot(path=OUT / "night.png"); ok("night", "Horizont" in p.evaluate(head), p.inner_text("#head").replace("\n", " | "))
    p = page(b, hash_="#t=16:40"); p.screenshot(path=OUT / "lowsun.png")


def speed(b):
    for thr in (1, 4):
        p = page(b, hash_="#d=2026-06-15&t=12:00")
        p.context.new_cdp_session(p).send("Emulation.setCPUThrottlingRate", {"rate": thr})
        p.evaluate("""() => { const f=window.__f=[]; let l=performance.now(); const s=()=>{const n=performance.now(); f.push(n-l); l=n; requestAnimationFrame(s)}; requestAnimationFrame(s);
          const el=document.getElementById('bar'), r=el.getBoundingClientRect(); el.setPointerCapture=()=>{};
          const ev=(t,x)=>el.dispatchEvent(new PointerEvent(t,{clientX:x,clientY:r.top+20,pointerId:1,bubbles:true,buttons:1}));
          ev('pointerdown',r.left+60); let i=0; const h=()=>{ i++; ev('pointermove', r.left+60+(r.width-120)*(0.5-0.5*Math.cos(i/40))); if(i<200) requestAnimationFrame(h); else ev('pointerup', r.left+200) }; f.length=0; requestAnimationFrame(h) }""")
        p.wait_for_function("__f.length>205", timeout=60000)
        f = sorted(p.evaluate("__f.slice(2,200)"))
        print(f"drag, CPU 1/{thr}: median {f[len(f)//2]:.1f} ms, p95 {f[int(len(f)*.95)]:.1f} ms, max {f[-1]:.1f} ms")
    p = page(b, hash_="#d=2026-06-15&t=12:00")
    print("day table:", p.evaluate("(()=>{const t=performance.now();__app.M.day('2027-05-05');return performance.now()-t})()"), "ms; data ready, map ready:", p.evaluate("['data-ready','map-ready'].map(n=>Math.round(performance.getEntriesByName(n)[0].startTime))"), "ms")


with sync_playwright() as pw:
    b = pw.chromium.launch(channel="chrome", args=["--use-angle=metal", "--enable-gpu"])
    for f in (near_menilmontant, tomorrow_noon, filters, keyboard, failures, various, speed):
        try:
            f(b)
        except Exception as e:  # the other checks still run
            ok(f.__name__, False, str(e)[:400])
        for c in b.contexts:
            c.close()
    b.close()
srv.shutdown()
print("FAILED:", fails if fails else "none")
