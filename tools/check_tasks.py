"""Real tasks, keyboard, failures and speed.

.venv/bin/python tools/check_tasks.py OUTDIR [--browser chrome|webkit|firefox] [--stub] [group ...]
Without a group: all groups at the same time as own processes, each with its own folder, then `perf` and `speed` alone.
"""
import functools
import json
import re
import http.server
import subprocess
import sys
import threading
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

DOCS = Path(__file__).parent.parent / "docs"
ARGS = sys.argv[1:]
BROWSER = "chrome"
if "--browser" in ARGS:
    n = ARGS.index("--browser"); BROWSER = ARGS[n + 1]; del ARGS[n:n + 2]
STUB = "--stub" in ARGS or not (DOCS / "js/scene3d.js").exists()  # the 3D scene is replaced by tools/scene3d_stub.js
ARGS = [x for x in ARGS if x != "--stub"]
OUT = Path(ARGS[0])
OUT.mkdir(parents=True, exist_ok=True)


class Quiet(http.server.SimpleHTTPRequestHandler):
    down = False  # the server answers 503 for the height tiles

    def log_message(self, *_):
        pass

    def do_GET(self):
        if Quiet.down and self.path.split("?")[0].endswith(".png") and "/tiles/" in self.path:
            return self.send_error(503)
        if STUB and self.path.split("?")[0].endswith("/js/scene3d.js"):
            data = (Path(__file__).parent / "scene3d_stub.js").read_bytes()
            self.send_response(200); self.send_header("Content-Type", "text/javascript"); self.send_header("Content-Length", str(len(data))); self.end_headers()
            return self.wfile.write(data)
        super().do_GET()


http.server.ThreadingHTTPServer.handle_error = lambda *_: None  # a page closed early
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(DOCS)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{srv.server_port}/"
fails = []


def ok(name, cond, info=""):
    print(("ok   " if cond else "FAIL ") + name, info, flush=True)
    if not cond:
        fails.append(name)


def page(b, w=390, h=844, lang="de-DE", hash_="", wait=True, init=None, block=None, prep=None, **kw):
    cx = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=2 if w < 900 else 1, locale=lang, has_touch=w < 900, **({} if BROWSER == "firefox" else {"is_mobile": w < 900}), timezone_id="Asia/Tokyo", **kw)
    cx.set_default_timeout(8000)
    p = cx.new_page()
    p.errs = []
    p.on("console", lambda m: p.errs.append(m.text[:160]) if m.type == "error" else None)
    p.on("pageerror", lambda e: p.errs.append(f"pageerror {e}"))
    if init:
        p.add_init_script(init)
    if block:
        p.route(block, lambda r: r.abort())
    if prep:
        prep(p)
    p.goto(BASE + hash_)
    if wait:
        p.wait_for_function("window.__app && __app.codes", timeout=25000)
        p.wait_for_timeout(1300)
    return p


head = "document.querySelector('#head .big').textContent"


def weather(sun, cloud):  # a forecast that is the same at every hour
    def prep(p):
        def give(r):
            t0 = 1798000000 // 86400 * 86400
            n = 24 * 12
            h = {"time": [t0 + 3600 * i for i in range(n)], "cloud_cover": [cloud] * n, "sunshine_duration": [sun * 3600] * n, "temperature_2m": [9.0] * n, "direct_radiation": [100] * n}
            r.fulfill(content_type="application/json", headers={"access-control-allow-origin": "*"}, body=json.dumps({"hourly": h}))
        p.route("**/api.open-meteo.com/**", give)
    return prep


sunny, dull = weather(1, 5), weather(0.1, 90)


def near_menilmontant(b):
    """Sunny café at 17:00 on 15 June near Ménilmontant, all by hand."""
    p = page(b)
    p.click("#day"); p.fill("#date", "2027-06-15"); p.keyboard.press("Escape"); p.wait_for_timeout(300)
    box = p.locator("#bar").bounding_box()
    r = p.evaluate("[__app.D.k0*5, __app.D.k1*5]")
    x = lambda m: box["x"] + 9 + (m - r[0]) / (r[1] - r[0]) * (box["width"] - 18)
    y = box["y"] + 30
    p.mouse.move(x(720), y); p.mouse.down(); p.mouse.move(x(900), y, steps=8); p.mouse.move(x(1020), y, steps=8); p.mouse.up(); p.wait_for_timeout(200)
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
    p.focus("#slider"); p.keyboard.press("Home"); p.wait_for_timeout(200)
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
        p.keyboard.press("Alt+Tab" if BROWSER == "webkit" else "Tab")  # Safari: Tab alone skips buttons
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
    ok("location gives distances", "\u00a0m" in row, row)
    sent = []
    p.on("request", lambda r: sent.append(r.url)); p.reload(); p.wait_for_timeout(1500); p.click("#locate"); p.wait_for_timeout(1500)
    ok("the location is not sent", not [u for u in sent if "2.3835" in u or "48.8665" in u], f"{len(sent)} requests")
    p = page(b, reduced_motion="reduce"); p.fill("#q", "gambetta"); p.keyboard.press("Enter"); p.wait_for_timeout(150)
    ok("reduced motion: the map jumps", not p.evaluate("__app.map.isMoving()"))
    p = page(b, hash_="#t=20:00"); p.screenshot(path=OUT / "night.png"); ok("night", "Horizont" in p.evaluate(head), p.inner_text("#head").replace("\n", " | "))
    p = page(b, hash_="#t=16:40"); p.screenshot(path=OUT / "lowsun.png")


def regressions(b):
    """Bugs of the review of 24 December 2026; the numbers are those of the review."""
    # 1, 2
    p = page(b, 360, 640, hash_="#d=2026-12-26&t=12:00")
    p.evaluate("__app.map.jumpTo({center:[2.38891,48.86638],zoom:17.136})"); p.wait_for_timeout(1200)
    loop = p.evaluate("""async () => { let n=0; const f=__app.map.unproject; const o=new MutationObserver(m=>n+=m.length);
      o.observe(document.getElementById('list'),{childList:true}); const c=new MutationObserver(m=>n+=m.length); c.observe(document.documentElement,{attributes:true,attributeFilter:['style']});
      await new Promise(r=>setTimeout(r,2500)); return n }""")
    ok("1 no layout loop at peek", loop < 8, f"{loop} changes in 2.5 s")
    p = page(b, hash_="#d=2026-06-15&t=17:00")
    p.click("#grip"); p.wait_for_timeout(700); p.click("#more"); p.wait_for_timeout(1200)
    ok("2 'Mehr zeigen' stays", p.locator("#list .row").count() == 90, p.locator("#list .row").count())
    ok("23 grip label", p.get_attribute("#grip", "aria-label") == "Liste schließen", p.get_attribute("#grip", "aria-label"))
    # 3
    p = page(b, hash_="#d=2026-12-26&t=20:00")
    p.click("[data-all]") if p.locator("[data-all]").count() else p.evaluate("__app.map.jumpTo({center:[2.389,48.84],zoom:12})")
    p.wait_for_timeout(900); p.click("[data-f=open]"); p.wait_for_function("__app.H.done===__app.M.n"); p.wait_for_timeout(500)
    ok("3 open at 20:00 after sunset", "geschlossen" not in p.inner_text("#list") and "nächsten Tag" in p.inner_text("#note") and "unbekannt" in p.inner_text("#note"), p.inner_text("#note"))
    # 4
    p = page(b, hash_="#d=2026-12-26&t=12:00", prep=sunny)
    a = p.evaluate("getComputedStyle(document.body)&&document.querySelector('#slider').getAttribute('aria-valuetext')")
    p.click("[data-f=long]"); p.wait_for_timeout(500)
    h, v = p.evaluate(head), p.get_attribute("#slider", "aria-valuetext")
    num = lambda s: (re.search(r"Kein|Ein |\d+", s.split(", ")[-1]) or [""])[0]
    ok("4 bar and headline agree with '1 h of sun'", num(h) == num(v) and num(h) != "", f"{a} -> {v} / {h}")
    # 6
    p = page(b, hash_="#d=2026-12-25&t=12:00"); p.click("[data-f=open]"); p.wait_for_function("__app.H.done===__app.M.n"); p.wait_for_timeout(400)
    ok("6 25 December", "Feiertag" in p.inner_text("#note"), p.inner_text("#note"))
    p.screenshot(path=OUT / "holiday.png")
    # 8: the tile server never answers
    p = page(b, wait=False, hash_="#d=2026-06-15&t=17:00", prep=lambda p: p.route("**/tiles.openfreemap.org/**", lambda r: None))
    p.wait_for_timeout(3500)
    ok("8 markers and shadows while the tiles hang", p.evaluate("!!__app.codes && !!window.__shadow && __shadow.stats.ready"), p.evaluate("__shadow?.stats"))
    p.screenshot(path=OUT / "hang.png")
    # 12
    p = page(b, 1440, 900, hash_="#d=2026-12-26&t=22:00")
    p.focus("#head .cta"); p.evaluate("__app.setTime(1310, true)"); p.wait_for_timeout(400)
    ok("12 the button keeps the focus", p.evaluate("document.activeElement.className") == "cta")
    p.keyboard.press("Enter"); p.wait_for_timeout(500)
    ok("12 after it is gone the headline has it", "big" in p.evaluate("document.activeElement.className"), p.evaluate("document.activeElement.outerHTML.slice(0,60)"))
    # 13
    p = page(b, init="navigator.geolocation.getCurrentPosition=(f)=>setTimeout(()=>f({coords:{longitude:2.3835,latitude:48.8665}}),1500)")
    p.click("#locate"); p.click("#list .row >> nth=0"); p.wait_for_timeout(2300)
    ok("13 a late position leaves the place open", p.locator("#dname").count() == 1)
    # 14, 15: first try fails
    seen = {"oh": 0, "meta": 0}

    def once(key):
        def f(r):
            seen[key] += 1
            r.abort() if seen[key] == 1 else r.continue_()
        return f

    p = page(b, hash_="#d=2026-06-15&t=17:00", prep=lambda p: (p.route("**/opening_hours.min.mjs*", once("oh")), p.route("**/tiles/meta.json", once("meta"))))
    p.wait_for_timeout(5500); p.evaluate("document.dispatchEvent(new Event('visibilitychange'))"); p.wait_for_timeout(1500)
    ok("14 opening hours load at the second try", p.evaluate("__app.H.done===__app.M.n") and seen["oh"] >= 2, seen)
    ok("15 shadows load at the second try", p.evaluate("__shadow.stats.ready") and seen["meta"] >= 2)
    # 16
    p = page(b, init="window.__n=0; const r=history.replaceState; history.replaceState=function(...a){ if(++window.__n>100) throw new DOMException('SecurityError'); return r.apply(this,a) }")
    for i in range(160):
        p.evaluate(f"__app.setTime({600 + i % 60 * 5}, true)")
    p.wait_for_timeout(700)
    ok("16 few history writes", p.evaluate("__n") < 40 and not p.errs, f"{p.evaluate('__n')} for 160 changes")
    # 20
    p = page(b, wait=False, hash_="#d=2026-06-15&t=17:00", init="HTMLCanvasElement.prototype.getContext=(o=>function(t,...a){return /webgl/.test(t)?null:o.call(this,t,...a)})(HTMLCanvasElement.prototype.getContext)"); p.wait_for_timeout(1200)
    p.fill("#q", "gambetta"); p.keyboard.press("Enter"); p.wait_for_timeout(500)
    ok("20 without WebGL the search sorts the list", "\u00a0m" in p.locator("#list .row >> nth=0").inner_text(), p.locator("#list .row >> nth=0").inner_text().replace("\n", " | "))
    # 21
    p = page(b, prep=lambda p: p.clock.install(time="2026-12-26T22:58:00Z"), hash_="#d=2026-12-27&t=12:00")
    x = p.inner_text("#day-name"); p.clock.run_for(180000); p.wait_for_timeout(500)
    ok("21 day label after midnight", x == "Morgen" and p.inner_text("#day-name") == "Heute", f"{x} -> {p.inner_text('#day-name')}")
    # 22
    p = page(b, hash_="#d=2026-12-28&t=12:00"); n0 = p.evaluate("history.length")
    for _ in range(4):
        p.click("#list .row >> nth=0"); p.wait_for_timeout(250); p.click("#back"); p.wait_for_timeout(350)
    n1 = p.evaluate("history.length")
    p.click("#list .row >> nth=0"); p.wait_for_timeout(400); p.evaluate("__app.setTime(870, true)"); p.wait_for_timeout(500); p.go_back(); p.wait_for_timeout(600)
    ok("22 one history entry, Back keeps the time", n1 - n0 <= 1 and p.inner_text("#time") == "14:30" and p.locator("#dname").count() == 0 and "t=14:30" in p.url, f"{n0} -> {n1}, {p.url.split('#')[1]}")
    p.go_forward(); p.wait_for_timeout(600); ok("22 Forward opens the place again", p.locator("#dname").count() == 1 and p.inner_text("#time") == "14:30")
    p.keyboard.press("Escape"); p.wait_for_timeout(500); p.evaluate("location.hash='#d=2026-12-29&t=11:00'"); p.wait_for_timeout(600)
    ok("22 an address typed by hand works", p.inner_text("#time") == "11:00")
    p.wait_for_timeout(1000); ok("23 the live region speaks", p.inner_text("#live") != "", p.inner_text("#live"))
    # 5
    p.goto(BASE + "#v=" + p.evaluate("__app.M.venues[0].id") + "&d=" + p.evaluate("new Date(Date.now()+864e5).toISOString().slice(0,10)") + "&t=22:00"); p.wait_for_timeout(900)
    ok("5 no sunshine at night", "Minuten" not in p.inner_text("#dwx"), p.inner_text("#dwx") + " / " + p.inner_text("#wx"))
    ok("no console errors (regressions)", not p.errs, p.errs[:3])
    p = page(b, hash_="#d=2026-12-26&t=22:00"); p.click("[data-f=open]"); p.wait_for_timeout(600)
    print("tomorrow with the opening filter:", p.evaluate("""(()=>{const H=__app.H; H.tables.delete('2027-02-03'); const t=performance.now(); for(let i=0;i<__app.M.n;i++)H.row(i,'2027-02-03'); return Math.round(performance.now()-t)})()"""), "ms for all places")


def new_fields(b):
    """Parks, second kinds and uncertain places, with changed names of kinds in the real data; and data of two builds."""
    d = json.loads((DOCS / "data" / "venues.json").read_text())
    for v in d["venues"]:  # around the start view, so that the list shows them
        v.pop("also", None); v.pop("unsure", None)
        if v["kind"] == "park":
            v["kind"] = "square"
    near = sorted(d["venues"], key=lambda v: abs(v["lat"] - 48.868) + abs(v["lon"] - 2.3812))
    near[0].update(kind="park", terraces=[], src="osm", name="Parc de test"); near[0].pop("hours", None)
    rest = [v for v in near[1:40] if v["kind"] == "restaurant"]
    rest[0]["also"] = ["cafe"]; rest[1]["unsure"] = True

    def give(p):
        p.route("**/data/venues.json", lambda r: r.fulfill(content_type="application/json", body=json.dumps(d)))

    p = page(b, 360, 640, "fr-FR", "#d=2026-06-15&t=13:00", prep=give)
    p.click("#grip"); p.wait_for_timeout(400); p.screenshot(path=OUT / "chips.png")
    vis = "[...__app.codes].map((c,i)=>c===9?-1:i).filter(i=>i>=0).map(i=>__app.M.venues[i])"
    p.click("[data-f=park]"); p.wait_for_timeout(300)
    ok("parks chip", p.evaluate(f"{vis}.map(v=>v.name)") == ["Parc de test"])
    p.click("#list .row >> nth=0"); p.wait_for_timeout(500)
    ok("park: no word about a terrace", "terrasse" not in (p.inner_text("#sheet")).lower(), p.inner_text(".det dl").replace("\n", " | "))
    p.screenshot(path=OUT / "park.png"); p.click("#back"); p.wait_for_timeout(400)
    p.click("[data-f=park]"); p.click("[data-f=cafe]"); p.wait_for_timeout(300)
    ok("'also' counts for the café filter", p.evaluate(f"{vis}.some(v=>v.kind==='restaurant')"))
    p = page(b, hash_=f"#v={rest[1]['id']}&d=2026-06-15&t=13:00", prep=give)
    ok("uncertain place: hint", p.locator("#unsure").count() == 1, p.inner_text("#unsure")); p.screenshot(path=OUT / "unsure.png")
    p.click("#back"); p.wait_for_timeout(500); p.click("#grip"); p.wait_for_timeout(500)
    while not p.locator(".q").count() and p.locator("#more").count():
        p.click("#more"); p.wait_for_timeout(200)
    ok("uncertain place: mark in the list", p.locator(".q").count() == 1); p.locator(".q").scroll_into_view_if_needed(); p.screenshot(path=OUT / "mark.png")
    d["venues"].reverse()
    p = page(b, wait=False, prep=give); p.wait_for_timeout(1500)
    ok("data of two builds: message", "neu" in p.inner_text("#head"), p.inner_text("#head").replace("\n", " | "))


def usertest(b):
    """Findings of the user test (revision 2)."""
    rows = """(() => { const s=document.querySelector('#scroll').getBoundingClientRect();
      return [...document.querySelectorAll('#list .row')].filter(r=>{const q=r.getBoundingClientRect(); return q.top>=s.top-1&&q.bottom<=s.bottom+1}).length })()"""

    # 1 closed places
    p = page(b, hash_="#d=2026-12-26&t=10:15", prep=sunny); p.wait_for_function("__app.H.done===__app.M.n"); p.wait_for_timeout(500)
    q = p.evaluate("""(() => { const {M,H,map}=__app,D=__app.D,k=123; let open=0,shut=0; const list=[...document.querySelectorAll('#list .row')].map(r=>+r.dataset.i);
      for (let i=0;i<M.n;i++) if (D.code(i,k)===3) (H.at(i,k)===1?shut++:open++); const c=[...__app.codes];
      const cl=list.map(i=>H.at(i,k)===1); return {open,shut,pale:c.filter(x=>x===19).length,firstClosed:cl.indexOf(true),openAfter:cl.lastIndexOf(false)} })()""")
    ok("U1 closed places are pale and last in the list", q["pale"] == q["shut"] > 0 and (q["firstClosed"] < 0 or q["openAfter"] < q["firstClosed"]), q)
    ok("U1 headline", "geschlossen" in p.inner_text("#head"), p.inner_text("#head").replace("\n", " | "))
    p.screenshot(path=OUT / "u1.png")
    # 2 grey sky
    p = page(b, hash_="#d=2026-12-26&t=11:00", prep=dull)
    i = p.evaluate("(()=>{for(let i=0;i<__app.M.n;i++)if(__app.D.code(i,132)===3&&__app.D.sunnyUntil(i,132)>140)return i})()")
    ok("U2 markers without a yellow sun", p.evaluate("[...__app.codes].every(c=>(c&15)!==3) && [...__app.codes].some(c=>(c&15)===5)"), p.inner_text("#head").replace("\n", " | "))
    p.screenshot(path=OUT / "u2.png")
    p.goto(BASE + "#d=2026-12-26&t=11:00&v=" + p.evaluate(f"__app.M.venues[{i}].id")); p.reload(); p.wait_for_selector("#dname"); p.wait_for_timeout(1500)
    ok("U2 detail", "Wohl bewölkt. Bei klarem Himmel Sonne" in p.inner_text("#verdict"), p.inner_text("#verdict")); p.screenshot(path=OUT / "u2d.png")
    # 3 first screen
    for w, h in ((390, 660), (393, 659), (412, 860), (390, 844), (360, 640)):
        for lang in ("de-DE", "fr-FR"):
            p = page(b, w, h, lang, "#d=2026-12-26&t=12:30", prep=sunny); p.wait_for_timeout(500)
            n = p.evaluate(rows); mapH = p.evaluate("document.querySelector('#sheet').getBoundingClientRect().top - document.querySelector('#top').getBoundingClientRect().bottom")
            ok(f"U3 {w}x{h} {lang[:2]}: two rows and some map", n >= 2 and mapH >= (110 if w > 360 else 85), f"{n} rows, {mapH:.0f} px of map")
            line = p.evaluate("[...document.querySelectorAll('#wx span')].every(e=>e.getClientRects().length===1 && e.getBoundingClientRect().right <= document.querySelector('#now').getBoundingClientRect().left)")
            ok(f"U11 {w}x{h} {lang[:2]}: one line in the blue bar", line, p.inner_text("#wx"))
            p.screenshot(path=OUT / f"u3-{w}x{h}-{lang[:2]}.png"); p.context.close()
    # 4 nearest sunny place
    p = page(b, geolocation={"longitude": 2.3835, "latitude": 48.8665}, permissions=["geolocation"], hash_="#d=2026-12-26&t=12:30", prep=sunny)
    p.click("#locate"); p.wait_for_timeout(1500); p.screenshot(path=OUT / "u4.png")
    if p.locator("[data-near]").count():
        z = p.evaluate("__app.map.getZoom()"); txt = p.inner_text("[data-near]").replace("\n", " ")
        p.click("[data-near]"); p.wait_for_timeout(1200)
        inside = p.evaluate("(()=>{const v=__app.M.venues[__app.S.sel],q=__app.map.project([v.lon,v.lat]);return q.x>0&&q.x<innerWidth&&q.y>56&&q.y<document.querySelector('#sheet').getBoundingClientRect().top})()")
        ok("U4 nearest sunny place", inside and "bis" in txt, f"{txt}; zoom {z:.1f} -> {p.evaluate('__app.map.getZoom()'):.1f}"); p.screenshot(path=OUT / "u4b.png")
    else:
        ok("U4 nearest sunny place", False, p.inner_text("#head"))
    # 5 dense streets
    p = page(b, hash_="#d=2026-06-15&t=17:00")
    hit = p.evaluate("""(() => { const {M,map}=__app, r=document.querySelector('#sheet').getBoundingClientRect().top, P=[];
      for(let i=0;i<M.n;i++){const q=map.project([M.venues[i].lon,M.venues[i].lat]); if(q.x>30&&q.x<innerWidth-30&&q.y>90&&q.y<r-40)P.push([i,q.x,q.y])}
      const pair=P.find(a=>P.some(b=>b!==a&&Math.hypot(a[1]-b[1],a[2]-b[2])<9)); return pair })()""")
    p.touchscreen.tap(hit[1], hit[2]); p.wait_for_timeout(500)
    n = p.locator(".pick button").count(); ok("U5 choice between close places", n >= 2 and p.evaluate("__app.S.sel") < 0, f"{n} entries"); p.screenshot(path=OUT / "u5.png")
    p.click(".pick button >> nth=0"); p.wait_for_timeout(600); ok("U5 the choice opens", p.evaluate("__app.S.sel") >= 0)
    # 6 credits
    p = page(b, prep=sunny)
    ok("U6 credits closed at the start", not p.evaluate("document.querySelector('.maplibregl-ctrl-attrib').classList.contains('maplibregl-compact-show')"))
    p.click(".maplibregl-ctrl-attrib-button"); p.wait_for_timeout(300)
    a = p.evaluate("[...document.querySelectorAll('.maplibregl-ctrl-attrib a')].map(a=>[a.target,a.rel])")
    ok("U6 credits open, links in a new tab", p.locator(".maplibregl-ctrl-attrib-inner").is_visible() and a and all(x == ["_blank", "noopener"] for x in a), a)
    # 7 streets
    p.fill("#q", "rue Oberkampf"); first = p.inner_text("#hit0").replace("\n", " | "); p.screenshot(path=OUT / "u7.png"); p.keyboard.press("Enter"); p.wait_for_timeout(1300)
    out = p.evaluate("""(() => { const {M,map}=__app, top=document.querySelector('#sheet').getBoundingClientRect().top; let all=0,out=0;
      for (const v of M.venues) if (/rue oberkampf$/i.test(v.addr||'')) { all++; const q=map.project([v.lon,v.lat]); if(q.x<0||q.x>innerWidth||q.y<56||q.y>top) out++ } return [all,out] })()""")
    ok("U7 street", "Rue Oberkampf" in first and "Straße" in first and out[0] > 10 and out[1] == 0, f"{first}; {out[0]} places, {out[1]} outside"); p.screenshot(path=OUT / "u7b.png")
    # 8 evening in June
    p = page(b, hash_="#d=2027-06-21&t=20:00"); p.wait_for_function("__app.H.done===__app.M.n"); p.wait_for_timeout(400)
    go = p.evaluate("[...document.querySelectorAll('[data-go]')].map(e=>e.dataset.go)")
    ok("U8 only times within two hours", all(g.startswith("2027-06-21") and abs(int(g.split("|")[1]) - 1200) <= 120 for g in go), f"{go}; {p.inner_text('#head')}".replace("\n", " | ")); p.screenshot(path=OUT / "u8.png")
    # 9 outside
    p.evaluate("__app.map.jumpTo({center:[2.335,48.86],zoom:15})"); p.wait_for_timeout(700)
    ok("U9 outside the area", "keine Daten" in p.inner_text("#head"), p.inner_text("#head").replace("\n", " | ")); p.screenshot(path=OUT / "u9.png")
    p.click("[data-all]"); p.wait_for_timeout(1400); ok("U9 back to the area", "keine Daten" not in p.inner_text("#head")); p.screenshot(path=OUT / "u9b.png")
    # 13
    p = page(b, hash_="#d=2026-12-26&t=12:30", prep=sunny)
    p.click("#day"); p.click("#days label") if BROWSER != "chrome" else None; p.fill("#date", "2027-01-20"); p.wait_for_timeout(500)
    ok("U13 the day panel closes after a date", not p.locator("#days").is_visible(), p.inner_text("#day-name"))
    small = p.evaluate("""[...document.querySelectorAll('button,a,input')].filter(e=>e.offsetParent&&!e.closest('.maplibregl-ctrl')).map(e=>{const r=e.getBoundingClientRect(),a=getComputedStyle(e,'::after');
      const g=a.content!=='none'&&a.position==='absolute'?-2*parseFloat(a.top):0; return [e.id||e.className,Math.round(r.width+(g?6:0)),Math.round(r.height+g)]}).filter(x=>x[0]!=='grip'&&x[0]!=='slider'&&(x[1]<44||x[2]<44))""")
    ok("U13 touch targets of 44 px", not small, small)
    p.fill("#q", "lou pascalou"); p.keyboard.press("Enter"); p.wait_for_timeout(1300); p.screenshot(path=OUT / "u13.png")
    ok("U13 the search box is empty after a place", p.input_value("#q") == "", p.inner_text("#dopen"))
    p.wait_for_timeout(600); p.reload(); p.wait_for_selector("#dname"); p.wait_for_timeout(900)
    ok("U13 no box around the name", p.evaluate("getComputedStyle(document.querySelector('#dname')).outlineStyle") == "none")
    ok("no console errors (user test)", not p.errs, p.errs[:3])


def last_review(b):
    """Bugs of the last code review."""
    day = "#d=2026-06-15&t=17:00"
    ready = "window.__shadow && __shadow.stats.ready"
    # 1 lost WebGL context
    p = page(b, hash_=day); p.wait_for_function(ready)
    states = "(() => { const c={}; for (let i=0;i<__app.M.n;i++) { const x=__app.codes[i]&15; c[x]=(c[x]||0)+1 } return c })()"
    suns = "__app.marks.gl && __app.map.getLayer('places') ? __app.marks.count : 0"
    a, n = p.evaluate(states), p.evaluate(suns); p.screenshot(path=OUT / "before.png")
    p.evaluate("""async () => { const e=__app.map.painter.context.gl.getExtension('WEBGL_lose_context'); e.loseContext(); await new Promise(r=>setTimeout(r,500)); e.restoreContext(); await new Promise(r=>setTimeout(r,2500)) }""")
    p.wait_for_function(ready); p.wait_for_timeout(800)
    ok("L1 markers after a lost WebGL context", p.evaluate(states) == a and p.evaluate(suns) == n > 0, f"{a}, {n} -> {p.evaluate(states)}, {p.evaluate(suns)}"); p.screenshot(path=OUT / "after.png")
    # 2 the script of the worker does not load at first
    p = page(b, hash_=day, init="const W=Worker; window.__w=0; window.Worker=class extends W { constructor(u,o){ super(/shadow-worker/.test(u)&&window.__w++<1?u+'.gone':u,o) } }")
    p.wait_for_function(ready, timeout=15000)
    ok("L2 shadows after a worker that did not load", p.evaluate("__w") >= 2 and p.evaluate("__shadow.stats.tilesLoaded") > 0, f"{p.evaluate('__w')} workers")
    # 5 long time offline
    Quiet.down = True
    p = page(b, hash_=day); p.wait_for_timeout(1500)
    st = "[...__shadow._tiles.values()].filter(t=>t.status==='failed').map(t=>[t.tries,t.retryAt-performance.now()])"
    failed = p.evaluate(st)
    p.evaluate("(() => { for (const t of __shadow._tiles.values()) if (t.status==='failed') { t.tries=8; __shadow._fail(t,false) } })()")
    late = p.evaluate(st)
    ok("L5 a tile is never given up", failed and all(0 < x[1] <= 60001 for x in late) and not p.evaluate(ready), f"{len(failed)} failed, next try in {late[0][1] / 1000:.0f} s" if late else failed)
    Quiet.down = False
    p.evaluate("dispatchEvent(new Event('online'))"); p.wait_for_function(ready, timeout=8000)
    ok("L5 'online' loads them at once", p.evaluate("__shadow.stats.tilesLoaded") > 0)
    # 3 tomorrow morning, 6 links and streets
    p = page(b, hash_="#d=2026-12-25&t=08:30"); p.wait_for_function("__app.H.done===__app.M.n"); p.wait_for_timeout(400)
    t = p.inner_text("#list"); ok("L3 holiday morning", "Feiertag" in t, t.split("\n")[:6])
    i = p.evaluate("__app.M.venues[7].id")
    p = page(b, hash_=f"#v=x{i[1:]}&d=2026-12-26&t=12:00"); ok("L6 link with an old id", p.evaluate("__app.S.sel") == 7)
    p.click("#back"); p.wait_for_timeout(300)
    for q, name in (("av. gambetta", "Avenue Gambetta"), ("rue st maur", "Rue Saint-Maur")):
        p.fill("#q", q); ok(f"L6 {q}", name in p.inner_text("#hit0"), p.inner_text("#hit0").replace("\n", " | "))
    ok("no console errors (last review)", not p.errs, p.errs[:3])


def polish(b):
    """Eight findings of the final user test."""
    rows = """(() => { const s=document.querySelector('#scroll').getBoundingClientRect();
      return [...document.querySelectorAll('#list .row')].filter(r=>{const q=r.getBoundingClientRect(); return q.top>=s.top-1&&q.bottom<=s.bottom+1}).length })()"""
    find = "(cond => { const D=__app.D,{M,H}=__app; for (let i=0;i<M.n;i++) if (cond(i,D,M.venues[i],H)) return M.venues[i].id })"
    for lang in ("de-DE", "fr-FR"):
        for w, h in ((390, 660), (412, 860), (360, 640)):
            n = f"{lang[:2]}-{w}"
            de = lang == "de-DE"

            def shot(name):
                p.screenshot(path=OUT / f"{name}-{n}.png")
            p = page(b, w, h, lang, "#d=2026-12-26&t=12:30", geolocation={"longitude": 2.3835, "latitude": 48.8665}, permissions=["geolocation"], prep=sunny)
            p.click("#locate"); p.wait_for_function("__app.H.done===__app.M.n"); p.wait_for_timeout(1500); shot("p1")
            rest = p.evaluate("(() => { const e=document.querySelector('[data-near]'); if(!e) return null; const i=+e.dataset.near,D=__app.D,a=D.sunnyFrom(i,150); return [__app.M.venues[i].name, (D.sunnyUntil(i,a)-a)*5, a*5] })()")
            ok(f"P1 {n} goal with enough sun", rest and rest[1] >= 20, f"{rest}; {p.inner_text('#head')}".replace("\n", " | "))
            p = page(b, w, h, lang, "#d=2027-06-21&t=20:30", prep=sunny); p.wait_for_function("__app.H.done===__app.M.n"); p.wait_for_timeout(500); shot("p1late")
            ok(f"P1 {n} buttons fit", p.evaluate("[...document.querySelectorAll('.ctas .cta')].every(e=>e.getBoundingClientRect().right<=innerWidth-14)"))
            ok(f"P1 {n} last sun", ("Letzte Sonne:" if de else "Dernier soleil") in p.inner_text("#head"), p.inner_text("#head").replace("\n", " | "))
            tree = p.evaluate(find + "((i,D)=>D.sunnyFrom(i,0)<0&&D.code(i,200)===2)")
            p = page(b, w, h, lang, f"#v={tree}&d=2027-06-21&t=16:40", prep=sunny); shot("p2")
            x = p.inner_text("#verdict") + " / " + p.inner_text(".det dd >> nth=0")
            ok(f"P2 {n} trees", ("Baumschatten" if de else "ombre des arbres") in x and ("Nur durch Bäume" if de else "à travers les arbres") in x, x)
            p = page(b, w, h, lang, "#d=2026-12-26&t=11:00", prep=dull); p.wait_for_timeout(300); shot("p3")
            ok(f"P3 {n} weather first", ("Wohl keine Sonne" if de else "Pas de soleil prévu") in p.evaluate(head) and p.locator("#head .cta polygon[fill='#ffc91f']").count() == 0, p.inner_text("#head").replace("\n", " | "))
            p.click("#list .row >> nth=0"); p.wait_for_timeout(900); shot("p3d")
            p = page(b, w, h, lang, "#d=2026-12-25&t=14:00", prep=dull); p.click("[data-f=open]"); p.wait_for_function("__app.H.done===__app.M.n"); p.wait_for_timeout(900); shot("p5")
            r = p.evaluate(rows)
            ok(f"P5 {n} two rows with the filter, honest note", r >= (2 if w > 360 else 1) and ("Feiertag" if de else "férié") in p.inner_text("#note"), f"{r} rows; {p.inner_text('#note')} / {p.inner_text('#head')}".replace("\n", " | "))
            v = p.evaluate(find + "((i,D,v)=>v.name==='Parc de Belleville')")
            p = page(b, w, h, lang, f"#v={v}&d=2026-12-26&t=12:30", prep=sunny); p.click("#grip"); p.wait_for_timeout(600); shot("p7")
            ok(f"P7 {n} hours of the day", ("An diesem Tag 9" if de else "Ce jour-là 9") in p.inner_text("#dhours"), p.inner_text("#dhours"))
            v = p.evaluate(find + "((i,D,v)=>v.terraces&&v.terraces.length&&v.terraces.every(x=>x.season)&&D.periods(i).length)")
            p = page(b, w, h, lang, f"#v={v}&d=2026-12-26&t=12:30", prep=sunny); p.wait_for_timeout(400); shot("p8")
            ok(f"P8 {n} season below the name", p.locator("#season").is_visible(), p.inner_text("#head").replace("\n", " | "))
            ok(f"P6 {n} the slider speaks about this place", ("Orte" if de else "lieux") not in p.get_attribute("#slider", "aria-valuetext"), p.get_attribute("#slider", "aria-valuetext"))
            ok(f"no console errors (polish {n})", not p.errs, p.errs[:3])
            for c in b.contexts:
                c.close()

WATCH = """window.__gl=0;window.__asked=[];const f=window.fetch;window.fetch=function(u,...a){window.__asked.push(String(u.url||u));return f.call(this,u,...a)};"""


def view3d(b):
    """The optional 3D view: loaded on a tap, closed by button, Escape and Back, part of the address."""
    day = "#d=2026-06-15&t=17:00"
    p = page(b, 390, 660, hash_=day, init=WATCH, prep=sunny)
    seen = []
    p.on("request", lambda r: seen.append(r.url))
    loaded = lambda: p.evaluate("performance.getEntriesByType('resource').map(r=>r.name).filter(n=>/scene3d|view3d|chair|points/.test(n)).map(n=>n.split('/').pop().split('?')[0]).sort()")
    p.click("#list .row >> nth=0"); p.wait_for_timeout(700)
    ok("3D: nothing is loaded before the tap", loaded() == [], loaded())
    bb = p.locator("#open3d").bounding_box(); dock = p.locator("#dock").bounding_box()
    ok("3D: button visible without scrolling, 44 px", bb["height"] >= 44 and bb["width"] >= 44 and bb["y"] + bb["height"] < dock["y"], bb)
    name, before, hist = p.inner_text("#dname"), p.inner_text("#verdict"), p.evaluate("history.length")
    p.click("#open3d"); p.wait_for_function("window.__app.view && window.__app.view.scene")
    ok("3D: loaded after the tap", [x for x in loaded() if x not in ("scene3d-worker.js", "scene3d-sun.js")] == ["chair.js", "points.json", "scene3d.js", "view3d.js"], loaded())
    ok("3D: name, state, address", p.inner_text("#v3name") == name and p.inner_text("#v3state") == before and "3d=1" in p.url, (p.inner_text("#v3state"), p.url.split("#")[1]))
    ok("3D: focus moves into the view", p.evaluate("document.activeElement.id") == "v3name")
    ok("3D: one more entry in the history", p.evaluate("history.length") == hist + 1)
    if STUB:
        o = p.evaluate("(()=>{const o=window.__scenes.last.options,v=__app.M.venues[__app.S.sel];return [o.lat===v.lat&&o.lon===v.lon,o.points.length,o.tilesUrl.endsWith('/tiles/'),o.reducedMotion]})()")
        ok("3D: options of the scene", o == [True, 5, True, False], o)
        agree = "(()=>{const s=window.__scenes.last,D=__app.D,i=__app.S.sel,lit=new Set(D.periods(i).flatMap(p=>Array.from({length:(p.to-p.from)/5},(_,q)=>p.from+q*5)));return s.path.every(q=>(q.state==='sun')===lit.has(q.min))&&s.path.length>50})()"
        ok("3D: path has the colours of the list", p.evaluate(agree))
    shadows = "window.__shadow ? window.__shadow.visible ?? window.__shadow._visible : null"
    print("     shadow layer visible:", p.evaluate(shadows))
    bar = p.locator("#bar").bounding_box()
    p.mouse.move(bar["x"] + 60, bar["y"] + 25); p.mouse.down(); p.mouse.move(bar["x"] + 120, bar["y"] + 25, steps=6); p.mouse.up(); p.wait_for_timeout(300)
    if STUB:
        ok("3D: the time bar moves the sun", p.evaluate("(()=>{const D=__app.D,k=Math.round(__app.S.min/5),s=window.__scenes.last.sun;return Math.abs(s.az-D.az[k])<.01&&Math.abs(s.el-D.el[k])<.01})()"), p.inner_text("#time"))
    ok("3D: the text follows", p.inner_text("#v3state") == p.evaluate("document.querySelector('#verdict').textContent"), p.inner_text("#v3state"))
    p.click("[data-m=chair]"); p.wait_for_timeout(200)
    ok("3D: chair: address and pressed state", "3d=chair" in p.url or p.wait_for_timeout(400) or "3d=chair" in p.url, p.url.split("#")[1])
    label = p.get_attribute("#v3chair", "aria-label")
    ok("3D: chair says time and state", p.inner_text("#v3state") in label, label)
    c = p.locator("#v3chair").bounding_box(); t0 = p.inner_text("#time")
    p.mouse.move(c["x"] + 120, c["y"] + 250); p.mouse.down(); p.mouse.move(c["x"] + 300, c["y"] + 250, steps=8)
    p.wait_for_timeout(250)  # WebKit draws the last move a little later
    x = p.evaluate("__app.view.L.X(__app.view.now.az)")
    p.mouse.up(); p.wait_for_timeout(700)
    ok("3D: dragging in the sky sets the time, the sun is below the finger", p.inner_text("#time") != t0 and abs(x - 300) < 6, (t0, p.inner_text("#time"), x))
    p.click("#day"); p.wait_for_timeout(150); p.click("#days [data-day] >> nth=1"); p.wait_for_timeout(300)
    ok("3D: another day", p.evaluate("__app.view.path.length===__app.D.k1-__app.D.k0+3") and p.evaluate("__app.view.now.D.day !== '2026-06-15' && __app.S.day === __app.view.now.D.day"), p.inner_text("#v3state"))
    p.keyboard.press("Escape"); p.wait_for_timeout(600)
    ok("3D: Escape closes only the view", p.is_hidden("#view3d") and p.is_visible("#dname") and "3d=" not in p.url and "v=" in p.url, p.url.split("#")[1])
    ok("3D: focus goes back to the button", p.evaluate("document.activeElement.id") == "open3d")
    ok("3D: the map works again", p.evaluate("!document.querySelector('#map').inert && !document.querySelector('#sheet').inert && getComputedStyle(document.querySelector('#map')).visibility") == "visible")
    p.click("#open3d"); p.wait_for_selector("#v3mode"); p.wait_for_timeout(300)
    ok("3D: remembers the perspective", p.get_attribute("[data-m=chair]", "aria-pressed") == "true")
    p.go_back(); p.wait_for_timeout(400)
    ok("3D: Back closes the view", p.is_hidden("#view3d") and p.is_visible("#dname"))
    p.go_forward(); p.wait_for_timeout(600)
    ok("3D: Forward opens it again", p.is_visible("#view3d") and "3d=chair" in p.url)
    url = p.url
    p.click("#v3close"); p.wait_for_timeout(500); p.go_back(); p.wait_for_timeout(500)
    ok("3D: then Back closes the place", not p.locator("#dname").count() and "v=" not in p.url, p.url.split("#")[-1])
    ok("3D: no errors", not p.errs, p.errs)
    # a shared link
    q = page(b, 1440, 900, hash_="#" + url.split("#")[1], prep=sunny); q.wait_for_selector("#v3mode")
    ok("3D: shared link opens the view", q.inner_text("#v3name") == name and q.get_attribute("[data-m=chair]", "aria-pressed") == "true")
    q.click("#back"); q.wait_for_timeout(500)
    ok("3D: back to the list closes view and place", q.is_hidden("#view3d") and "v=" not in q.url and q.locator("#list .row").count() > 0, q.url)
    q.click("#list .row >> nth=1"); q.wait_for_timeout(600); q.click("#open3d"); q.wait_for_selector("#v3mode"); q.wait_for_timeout(400); q.click("#back"); q.wait_for_timeout(700)
    ok("3D: the same with own entries in the history", q.is_hidden("#view3d") and "v=" not in q.url and "3d" not in q.url, q.url)
    q.click("#list .row >> nth=1"); q.wait_for_timeout(500); q.click("#open3d"); q.wait_for_selector("#v3mode"); q.wait_for_timeout(300)
    q.fill("#q", "charbon"); q.keyboard.press("Enter"); q.wait_for_timeout(900)
    ok("3D: another place from the search", "Charbon" in q.inner_text("#v3name") and q.inner_text("#v3name") == q.inner_text("#dname"), q.inner_text("#v3name"))
    q.click("#about-btn"); q.click("[data-lang=fr]"); q.keyboard.press("Escape"); q.wait_for_timeout(600)
    ok("3D: change of the language", q.is_visible("#view3d") and "D’en haut" in q.inner_text("#v3mode"), q.inner_text("#v3mode"))
    ok("3D: no errors on the wide screen", not q.errs, q.errs)
    # the user's setting for the shadows comes back, and the layer is hidden meanwhile
    s = page(b, hash_=day, prep=sunny); s.wait_for_function("window.__shadow"); s.evaluate("(()=>{window.__vis=[];const f=__shadow.setVisible.bind(__shadow);__shadow.setVisible=v=>{__vis.push(v);f(v)}})()")
    for on in (True, False):
        if not on:
            s.click("#shadows")
        s.click("#list .row >> nth=0"); s.wait_for_timeout(500); s.click("#open3d"); s.wait_for_selector("#v3mode"); s.wait_for_timeout(400)
        during = s.evaluate("__vis.at(-1)")
        s.keyboard.press("Escape"); s.wait_for_timeout(500)
        ok(f"3D: shadows {on}: hidden in the view, then as before", during is False and s.evaluate("__vis.at(-1)") is on, (during, s.evaluate("__vis.at(-1)")))
        s.keyboard.press("Escape"); s.wait_for_timeout(500)
    # a day without sun
    w = page(b, 390, 660, hash_="#d=2026-12-24&t=13:00", prep=sunny)
    i = w.evaluate("(()=>{const D=__app.D;for(let i=0;i<__app.M.n;i++)if(!D.raw.subarray(i*288,(i+1)*288).some(x=>x))return __app.M.venues[i].id})()")
    w.evaluate(f"location.hash='#v={i}&d=2026-12-24&t=13:00&3d=chair'"); w.wait_for_selector("#v3mode"); w.wait_for_timeout(400)
    ok("3D: address typed by hand, day behind the roofs", "hinter den Dächern" in w.inner_text("#v3state"), w.inner_text("#v3state"))


def view3d_errors(b):
    """Errors of the 3D view, and ten times open and close."""
    day = "#d=2026-06-15&t=17:00"
    c = page(b, hash_=day, prep=sunny)
    c.click("#list .row >> nth=0"); c.wait_for_timeout(500); c.click("#open3d"); c.wait_for_function("window.__app.view && window.__app.view.scene")
    ok("3D: mark while the scene runs", c.evaluate("sessionStorage.getItem('scene3d')") == "1")
    c.reload(); c.wait_for_function("window.__app && window.__app.view && window.__app.view.scene", timeout=15000)
    ok("3D: a normal reload opens the scene again", c.evaluate("window.__app.view.mode") == "top")
    c.evaluate("addEventListener('pagehide', () => sessionStorage.setItem('scene3d', '1'))")  # as after a crash: the mark is left
    c.reload(); c.wait_for_selector("#v3mode", timeout=15000); c.wait_for_timeout(900)
    ok("3D: after a crash the chair opens, with a message", c.evaluate("window.__app.view.mode") == "chair" and "Vom Stuhl" not in c.inner_text("#toast") and "Stuhl" in c.inner_text("#toast"), c.inner_text("#toast"))
    gap = "(()=>{const a=document.querySelector('%s').getBoundingClientRect(),b=document.querySelector('#v3mode').getBoundingClientRect();return Math.round(Math.max(b.top-a.bottom,a.top-b.bottom))})()"
    ok("3D: the message does not cover the switch", c.evaluate(gap % "#toast") >= 4, c.evaluate(gap % "#toast"))
    c.click("[data-m=top]"); c.wait_for_timeout(300)
    ok("3D: the message goes with a tap on the switch", not c.evaluate("document.querySelector('#toast').classList.contains('on')"))
    c.wait_for_function("window.__app.view.scene", timeout=15000)
    ok("3D: after a crash the lightest level", c.evaluate("window.__app.view.scene.options?.level ?? window.__app.view.scene.level") == 3)
    if not STUB:
        c.evaluate("window.__app.view.scene._fail('too slow')"); c.wait_for_timeout(500)
        ok("3D: far too slow: the view changes to the chair, with a message", c.evaluate("window.__app.view.mode") == "chair" and c.is_visible("#v3mode") and "Stuhl" in c.inner_text("#toast") and "3d=chair" in c.url, (c.inner_text("#toast"), c.url[-20:]))
        ok("3D: far too slow: the message does not cover the switch", c.evaluate(gap % "#toast") >= 4); c.screenshot(path=OUT / "v3heavy.png")
        c.click("[data-m=top]"); c.wait_for_timeout(500)
        ok("3D: too much twice: a sentence and not a third try", c.is_visible("#v3note") and "wohl zu viel" in c.inner_text("#v3note") and c.evaluate("!__app.view.scene && !__app.view.starting && __app.view.mode") == "chair" and c.get_attribute("[data-m=chair]", "aria-pressed") == "true", c.inner_text("#v3note"))
        ok("3D: the sentence is near the switch, the message is gone", 4 <= c.evaluate(gap % "#v3note") < 30 and not c.evaluate("document.querySelector('#toast').classList.contains('on')"), c.evaluate(gap % "#v3note"))
        c.screenshot(path=OUT / "v3note.png")
        c.keyboard.press("Escape"); c.wait_for_timeout(400); c.click("#open3d"); c.wait_for_selector("#v3mode"); c.wait_for_timeout(600)
        ok("3D: too much twice: opens on the chair without a word", c.evaluate("!__app.view.scene && !__app.view.starting && __app.view.mode") == "chair" and c.is_hidden("#v3note") and not c.evaluate("document.querySelector('#toast').classList.contains('on')"))
        c.click("[data-m=top]"); c.click("#v3note button"); c.wait_for_function("window.__app.view.scene", timeout=15000); c.wait_for_timeout(300)
        ok("3D: try anyway", c.is_hidden("#v3note") and c.get_attribute("[data-m=top]", "aria-pressed") == "true" and c.evaluate("__app.view.scene.level") == 3 and c.evaluate("document.activeElement.dataset.m") == "top")
    c.keyboard.press("Escape"); c.wait_for_timeout(300)
    ok("3D: no mark after closing", c.evaluate("sessionStorage.getItem('scene3d')") is None)
    # nobody sees the scene from the chair: it rests, and gets the newest time when it comes back
    z = page(b, hash_=day, prep=sunny); z.click("#list .row >> nth=0"); z.wait_for_timeout(500); z.click("#open3d"); z.wait_for_function("window.__app.view && window.__app.view.scene")
    ok("3D: the first try has no fixed level", z.evaluate("window.__app.view.scene.options ? !('level' in __app.view.scene.options) : !sessionStorage.getItem('heavy3d')"))
    z.evaluate("()=>{const s=__app.view.scene,l=window.__log=[];for(const n of ['setSun','setPath','pause','resume']){const f=s[n]?.bind(s);s[n]=(...a)=>{l.push([n,n=='setSun'?a[0].az:0]);return f?.(...a)}}}")
    z.click("[data-m=chair]"); z.wait_for_timeout(200); z.evaluate("__app.setDay('2026-12-24');__app.setTime(700,true)"); z.wait_for_timeout(500)
    r = z.evaluate("__log.map(x=>x[0])"); ok("3D: rests while the chair is open", r == ["pause"], r)
    z.evaluate("__log.length=0"); z.click("[data-m=top]"); z.wait_for_timeout(60)
    r = z.evaluate("__log"); ok("3D: comes back with the newest path and sun", [x[0] for x in r][:3] == ["setPath", "setSun", "resume"] and abs(r[1][1] - z.evaluate("__app.D.az[140]")) < 0.01, r)
    z.click("[data-m=chair]"); z.evaluate("__app.setDay('2026-06-15')"); z.wait_for_timeout(200); z.evaluate("__log.length=0;__app.view.setMode('top');__app.view.setMode('chair')")
    ok("3D: rests again", z.evaluate("__log.at(-1)[0]") == "pause")
    p = page(b, hash_=day, prep=sunny)
    down = [True]
    p.route("**/view3d.js*", lambda r: r.abort() if down[0] else r.continue_())
    p.click("#list .row >> nth=0"); p.wait_for_timeout(500); p.click("#open3d"); p.wait_for_timeout(700)
    ok("3D: no network: message, detail stays", "nicht laden" in p.inner_text("#toast") and p.is_hidden("#view3d") and p.is_visible("#dname") and "3d" not in p.url, p.inner_text("#toast"))
    ok("3D: no network: the focus stays on the button", p.evaluate("document.activeElement.id") == "open3d" or BROWSER == "webkit")  # Safari does not focus a clicked button
    down[0] = False
    p.click("#open3d"); p.wait_for_timeout(1200)
    ok("3D: the next tap works", p.is_visible("#v3mode"))
    q = page(b, hash_=day, prep=sunny, block="**/points.json")
    q.click("#list .row >> nth=0"); q.wait_for_timeout(500); q.click("#open3d"); q.wait_for_timeout(900)
    ok("3D: no points: message, detail stays", "vom Stuhl" in q.inner_text("#toast") and q.is_hidden("#view3d") and "3d" not in q.url, q.inner_text("#toast"))
    q.click("#open3d"); q.wait_for_timeout(500)
    ok("3D: the chair works without it", q.is_visible("#v3chair") and q.get_attribute("[data-m=chair]", "aria-pressed") == "true")
    n = page(b, hash_=day, prep=sunny, init="""const g=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(k,...a){return k==='webgl2'&&window.__no?null:g.call(this,k,...a)};window.__stub={fail:true};""")
    n.evaluate("window.__no=true"); n.click("#list .row >> nth=0"); n.wait_for_timeout(500); n.click("#open3d"); n.wait_for_timeout(2500)
    ok("3D: no WebGL2: kind message, detail stays", "vom Stuhl" in n.inner_text("#toast") and n.is_hidden("#view3d") and n.is_visible("#dname"), n.inner_text("#toast"))
    if STUB:
        s = page(b, hash_=day, prep=sunny, init="window.__stub={slow:900}")
        s.click("#list .row >> nth=0"); s.wait_for_timeout(500); s.click("#open3d"); s.wait_for_timeout(350)
        ok("3D: says that it loads", "geladen" in s.inner_text("#v3wait"), s.inner_text("#v3wait"))
        s.screenshot(path=OUT / "v3wait.png")
        s.keyboard.press("Escape"); s.wait_for_timeout(1300)
        ok("3D: closed while it loads: nothing stays open", s.evaluate("window.__scenes.open") == 0 and s.is_hidden("#view3d"))
        s.click("#open3d"); s.wait_for_timeout(1400); s.evaluate("window.__scenes.last.lose()"); s.wait_for_timeout(500)
        ok("3D: lost context: closed with a message", s.is_hidden("#view3d") and "vom Stuhl" in s.inner_text("#toast") and s.evaluate("window.__scenes.open") == 0)
    # speed of a drag in both perspectives
    d = page(b, hash_=day, prep=sunny); d.click("#list .row >> nth=0"); d.wait_for_timeout(500); d.click("#open3d"); d.wait_for_function("window.__app.view && window.__app.view.scene"); d.wait_for_timeout(3500)
    for mode in ("top", "chair"):
        d.click(f"[data-m={mode}]"); d.wait_for_timeout(500)
        r = d.evaluate("""async()=>{const t=[];let a=performance.now();for(let i=0;i<120;i++){__app.setTime(480+i*6,false);await new Promise(requestAnimationFrame);const b=performance.now();t.push(b-a);a=b}t.sort((x,y)=>x-y);return [t[60],t[114]].map(x=>+x.toFixed(1))}""")
        if BROWSER == "chrome":
            ok(f"3D: drag, {mode}: median and p95 in ms", r[0] < 20 and r[1] < 40, r)
        else:
            print(f"     drag, {mode}: median and p95 in ms", r)
    # ten times open and close
    m = page(b, hash_=day, prep=sunny); m.click("#list .row >> nth=0"); m.wait_for_timeout(600)
    count = "[document.querySelectorAll('canvas').length, document.querySelectorAll('*').length, history.length]"
    heap = None
    if BROWSER == "chrome":
        cdp = m.context.new_cdp_session(m); cdp.send("HeapProfiler.enable")
        def heap():
            cdp.send("HeapProfiler.collectGarbage"); m.wait_for_timeout(200)
            return cdp.send("Runtime.getHeapUsage")["usedSize"] / 1e6
    sizes, marks = [], []
    for r in range(11):
        m.click("#open3d"); m.wait_for_function("window.__app.view && window.__app.view.scene", timeout=20000)
        m.click("[data-m=chair]"); m.wait_for_timeout(120); m.click("[data-m=top]"); m.wait_for_timeout(120)
        m.click("#v3close"); m.wait_for_function("!window.__app.view"); m.wait_for_timeout(250)
        sizes.append(m.evaluate(count))
        if heap and r in (0, 5, 10):
            marks.append(round(heap(), 2))
    ok("3D: 10 x open and close: no canvas, node or history entry left", sizes[0] == sizes[-1], (sizes[0], sizes[-1]))
    if marks:
        ok("3D: memory of the page stays", marks[-1] - marks[0] < 1.5, f"MB after 1, 6, 11 times: {marks}")
    ok("3D: map and errors after that", not m.errs and m.evaluate("!__app.map.getCanvas().getContext('webgl2').isContextLost()"), m.errs)


# pretends that the page is hidden for some ms
HIDE = """(ms)=>new Promise(done=>{const set=(v)=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>v});document.dispatchEvent(new Event('visibilitychange'))};set(true);setTimeout(()=>{set(false);done()},ms)})"""
# after window.__stall = true no fence is ever reached, as with a graphics chip that hangs
STALL = "{const f=WebGL2RenderingContext.prototype.clientWaitSync;WebGL2RenderingContext.prototype.clientWaitSync=function(...a){return window.__stall?this.TIMEOUT_EXPIRED:f.apply(this,a)}}"


def perf_gpu(b):
    """?perf=gpu: times of the single passes, and a result also when the chip hangs, the context is lost or the page reloads."""
    def run(during=None):
        cx = b.new_context(viewport={"width": 443, "height": 840}, device_scale_factor=2.4375, has_touch=True, locale="de-DE")
        p = cx.new_page(); p.errs = []; p.sent = []
        p.on("pageerror", lambda e: p.errs.append(str(e)))
        p.on("request", lambda r: p.sent.append(r.url) if r.method != "GET" else None)
        sunny(p); p.add_init_script(STALL)
        p.goto(BASE + "?perf=gpu#d=2026-12-24&t=13:00"); p.wait_for_selector("#perf [data-a=go]", timeout=20000); p.wait_for_timeout(500)
        t = time.time(); p.click("#perf [data-a=go]")
        if during:
            p.wait_for_function("/Drehen .einzeln.:/.test(document.querySelector('#perf pre')?.textContent)", timeout=60000)
            during(p)
        p.wait_for_function("window.__perf || document.querySelector('#perf.done')", timeout=90000); p.secs = time.time() - t
        p.wait_for_timeout(300); p.text = p.inner_text("#perf pre")
        return p
    p = run(); print(p.text)
    ok("perf_gpu: times for the passes, first time apart", all(re.search(rf"^{k}.* +\d+ +\d+ +\S+ +\d+\.\d", p.text, re.M) for k in ("Häuser", "Bäume", "Himmel", "Kopie > Schirm")) and "!!" not in p.text)
    ok("perf_gpu: says which version", re.search(r"^Version: scene3d.js [0-9a-f]{7}", p.text, re.M) is not None)
    ok("perf_gpu: with and without fences", all(re.search(rf"{k}: [1-9]\d* Bilder", p.text) for k in (r"Drehen \(ganz\)", r"Uhrzeit \(ganz\)", r"Drehen \(frei\)", r"Uhrzeit \(frei\)")))
    ok("perf_gpu: everything is put back", p.is_hidden("#view3d") and "t=13:00" in p.url and p.evaluate("sessionStorage.getItem('perf-gpu')") is None, p.url)
    ok("perf_gpu: in time, not wider than the phone", p.secs < 60 and p.evaluate("document.querySelector('#perf').scrollWidth <= innerWidth"), p.secs)
    ok("perf_gpu: nothing is sent, no errors", not p.sent and not p.errs, (p.sent, p.errs))
    p.screenshot(path=OUT / "perf-gpu.png")
    p = run(lambda p: p.evaluate("window.__stall = true"))
    ok("perf_gpu: a chip that hangs is named, partial result", "nicht fertig" in p.text and "Drehen (einzeln)" in p.text and p.secs < 75, (round(p.secs), p.text[-700:]))
    p = run(lambda p: p.evaluate("__app.view.scene.gl.getExtension('WEBGL_lose_context').loseContext()"))
    ok("perf_gpu: lost context, partial result", "erloren" in p.text and "Drehen (einzeln)" in p.text and not p.errs, (p.text[-700:], p.errs))
    p = run(lambda p: p.evaluate(HIDE, 1500))
    ok("perf_gpu: hidden time is taken out", "1-mal verdeckt" in p.text and not re.search(r"1[45]\d\d\.\d", p.text) and "!!" not in p.text, p.text[-500:])
    p = run(lambda p: p.reload())
    ok("perf_gpu: result of a run that broke off", "abgestürzt oder neu geladen" in p.text and "Drehen (einzeln)" in p.text, p.text[-200:])


def perf(b):
    """The measuring display: only with ?perf=1, runs by itself, gives a text."""
    n = page(b, hash_="#d=2026-06-15&t=17:00", prep=sunny)
    n.click("#list .row >> nth=0"); n.wait_for_timeout(500); n.click("#open3d"); n.wait_for_selector("#v3mode"); n.wait_for_timeout(800)
    ok("perf: a normal user never loads it", not n.evaluate("performance.getEntriesByType('resource').some(r=>r.name.includes('/perf'))") and not n.locator("#perf").count() and "[native code]" in n.evaluate("requestAnimationFrame.toString()"))
    cx = b.new_context(viewport={"width": 412, "height": 923}, device_scale_factor=3, has_touch=True, locale="de-DE")
    p = cx.new_page(); p.errs = []; out = []
    p.on("pageerror", lambda e: p.errs.append(str(e)))
    p.on("request", lambda r: out.append(r.url) if r.method != "GET" else None)
    sunny(p)
    p.goto(BASE + "?perf=1#d=2026-12-24&t=13:00"); p.wait_for_selector("#perf [data-a=go]", timeout=20000); p.wait_for_timeout(800)
    p.screenshot(path=OUT / "perf-start.png")
    p.click("#perf [data-a=go]"); p.wait_for_timeout(4000); p.screenshot(path=OUT / "perf-run.png")
    p.evaluate(HIDE, 1500)
    p.wait_for_function("window.__perf", timeout=130000); p.wait_for_timeout(500); p.screenshot(path=OUT / "perf-done.png")
    r = p.evaluate("window.__perf"); print(r["text"])
    names = [[x["name"] for x in q["rows"]] for q in r["parts"]]
    ok("perf: two runs with all steps", len(names) == 2 and all(len([x for x in q if x != "3D: Anflug"]) == 6 and q.index("Stuhl allein: Uhrzeit") < q.index("3D: drehen") for q in names), names)
    ok("perf: hidden time is taken out, frames are counted", "1-mal verdeckt" in r["text"] and max(x["max"] for x in r["parts"][0]["rows"] if x["name"].startswith("Karte")) < 1400 and re.search(r"Schritt +n +fps", r["text"]) is not None)
    ok("perf: says which version", re.search(r"^Version: scene3d.js [0-9a-f]{7} \(20\d\d-.*UTC\), app.js [0-9a-f]{7}", r["text"], re.M) is not None, r["text"].splitlines()[1:4])
    ok("perf: the GPU test is not loaded", not p.evaluate("performance.getEntriesByType('resource').some(r=>r.name.includes('perf-gpu'))"))
    ok("perf: every step has numbers", all(x["n"] > 5 and x["fps"] and x["med"] for q in r["parts"] for x in q["rows"]))
    ok("perf: the time of a frame has an owner", all(any(k == "App" for k, _ in x["share"]) for q in r["parts"] for x in q["rows"] if "Uhrzeit" in x["name"]), r["parts"][0]["rows"][0]["share"])
    ok("perf: everything is put back", p.evaluate("devicePixelRatio") == 3 and "t=13:00" in p.url and p.is_hidden("#view3d"), p.url)
    ok("perf: the page is not wider than the phone", p.evaluate("document.querySelector('#perf').scrollWidth <= innerWidth"))
    p.click("#perf [data-a=copy]"); p.wait_for_timeout(200)
    ok("perf: copy or marked text", re.search("Kopiert|markiert", p.inner_text("#perf p[role=status]")) is not None, p.inner_text("#perf p[role=status]"))
    ok("perf: nothing is sent, no errors", not out and not p.errs, (out, p.errs))


# every marker compared with the list, computed from the data and not from app.js: [wrong, of these on the canvas, hidden by a filter]
MARKERS = """async()=>{const {CLOSED}=await import(new URL('js/hours.js',document.baseURI)),{S,M,H,D,map}=__app,k=Math.min(287,Math.round(S.min/5)),b=map.getBounds();let n=0,seen=0,off=0;
  for(let i=0;i<M.n;i++){const v=M.venues[i],x=__app.codes[i],f={c:x&15,m:x&16},hide=i!==S.sel&&((S.kinds.size&&f.c===9)||(S.open&&H.at(i,k)===CLOSED));
    if(hide){off++;if(f.c!==9)n++;continue}
    if(f.c!==D.code(i,k)||!!f.m!==(H.at(i,k)===CLOSED)){n++;if(b.contains([v.lon,v.lat]))seen++}}
  return [n,seen,off]}"""


def light(b):
    """During a drag only what can be seen is updated. Nothing may stay old: markers, list, sheet."""
    p = page(b, 412, 923, hash_="#d=2026-06-15&t=12:00", prep=sunny)
    p.wait_for_function("window.__shadow && __shadow.stats.ready", timeout=20000)
    jump = lambda z, lon=2.3812, lat=48.8652: (p.evaluate("([z,x,y])=>__app.map.jumpTo({zoom:z,center:[x,y]})", [z, lon, lat]), p.wait_for_timeout(500))
    bar = p.locator("#bar").bounding_box()
    x = lambda f: bar["x"] + bar["width"] * f
    y = bar["y"] + 30
    def drag(a, z, release=True):
        p.mouse.move(x(a), y); p.mouse.down()
        for i in range(25):
            p.mouse.move(x(a + (z - a) * i / 24), y); p.wait_for_timeout(16)
        p.wait_for_timeout(150)  # the last frame of the drag; the rest follows after 400 ms
        if release:
            p.mouse.up(); p.wait_for_timeout(300)
    jump(16.6)
    ok("light: map has at most 2 pixels for a point", p.evaluate("__app.map.getPixelRatio()") <= 2, p.evaluate("__app.map.getPixelRatio()"))
    drag(0.3, 0.8, release=False)
    r = p.evaluate(MARKERS); ok("light: in a drag only far markers wait", r[0] > 50 and r[1] == 0, r)
    p.mouse.up(); p.wait_for_timeout(300)
    r = p.evaluate(MARKERS); ok("light: after a drag all markers agree", r[0] == 0, r)
    p.evaluate("__app.map.easeTo({zoom:14,duration:400})"); p.wait_for_timeout(900)
    r = p.evaluate(MARKERS); ok("light: drag, then zoom out: all agree", r[0] == 0, r)
    jump(16.6)
    # the map moves while the finger is still down: checked in the first frames of the movement
    for name, move in (("pan", "map.panBy([260,180],{duration:500})"), ("zoom out", "map.easeTo({zoom:14.2,duration:500})"), ("jump", "map.jumpTo({center:[2.40,48.86]})")):
        drag(0.75, 0.35, release=False)
        old = p.evaluate(MARKERS)[0]
        r = p.evaluate("async()=>{const map=__app.map;" + move + ";const f=" + MARKERS + ";const a=await f();await new Promise(requestAnimationFrame);return [a,await f()]}")
        ok(f"light: finger down, then {name}: all agree at once", old > 20 and r[0][0] == 0 and r[1][0] == 0, (old, r))
        p.mouse.move(x(0.5), y); p.wait_for_timeout(60); p.mouse.move(x(0.6), y); p.wait_for_timeout(700)
        r = p.evaluate(MARKERS); ok(f"light: {name}, drag goes on and rests: all agree", r[0] == 0, r)
        p.mouse.up(); jump(16.6)
    # real touch on the map after a drag, with a filter
    p.click("[data-f=open]"); p.wait_for_timeout(300); drag(0.2, 0.95)
    p.mouse.move(200, 250); p.mouse.down(); p.mouse.move(60, 120, steps=6)
    r = p.evaluate(MARKERS); p.mouse.up(); ok("light: with the filter 'open', panned by hand", r[0] == 0 and r[2] > 0, r)
    p.click("[data-f=open]"); jump(15)
    # frames without an end (the clock moves on)
    p.evaluate("__app.setTime(1100,false)"); p.wait_for_timeout(900)
    r = p.evaluate(MARKERS); ok("light: a frame without an end is completed", r[0] == 0, r)
    # what is drawn is what the codes say, and a tap finds it
    r = p.evaluate("(()=>{const m=__app.marks,c=__app.codes;let n=0;for(const x of c)if((x&15)<6)n++;const bad=[];for(let q=0;q<m.count;q+=6){const i=m.index[q]>>2;if(m.code4[i*4+3]!==c[i])bad.push(i)}return [m.count/6,n,bad.length,m.dirty]})()")
    ok("light: every visible marker is drawn once, with its state", r[0] == r[1] > 100 and r[2] == 0 and not r[3], r)
    r = p.evaluate("(()=>{const m=__app.marks,v=__app.M.venues;let far=0;for(let i=0;i<v.length;i+=7){const q=__app.map.project([v[i].lon,v[i].lat]),w=m._view();far=Math.max(far,Math.hypot(w.x+m.pos[i*2]*w.scale-q.x,w.y+m.pos[i*2+1]*w.scale-q.y))}return far})()")
    ok("light: markers stand where the map has the place", r < 0.05, r)
    # a slow phone: the map takes every second frame, but at the end everything agrees
    if BROWSER == "chrome":
        cdp = p.context.new_cdp_session(p); cdp.send("Emulation.setCPUThrottlingRate", {"rate": 20})
        p.evaluate("async()=>{for(let i=0;i<70;i++){__app.setTime(500+i*5,false);await new Promise(requestAnimationFrame)}}")
        r = p.evaluate("__app.half"); ok("light: slow phone: calm rhythm", r is True, r)
        p.wait_for_timeout(1200)
        r = p.evaluate(MARKERS); ok("light: slow phone: all markers agree when the finger rests", r[0] == 0, r)
        r = p.evaluate("[__shadow._elevation,__app.D.el[169],document.querySelector('#time').textContent,document.querySelector('#slider').value]"); ok("light: slow phone: shadows, clock and slider agree", abs(r[0] - r[1]) < 0.01 and r[2] == "14:05" and r[3] == "845", r)
        cdp.send("Emulation.setCPUThrottlingRate", {"rate": 1})
    # height tiles for a possible 3D view, only when the place stays open and nobody saves data
    AHEAD = "async(o)=>{const f=window.fetch,u=[];window.fetch=(x,...a)=>{u.push(String(x));return f(x,...a)};if(o.save)Object.defineProperty(navigator,'connection',{configurable:true,value:{saveData:true}});location.hash='#v='+encodeURIComponent(__app.M.venues[o.i].id)+'&d=2026-06-15&t=17:00';await new Promise(r=>setTimeout(r,o.ms));if(__app.S.sel!==o.i)u.push('not open');history.back();await new Promise(r=>setTimeout(r,1300));window.fetch=f;if(o.save)delete navigator.connection;return u.filter(x=>/tiles.16|not open/.test(x))}"
    p.evaluate("__app.setTime(1020,true)"); p.wait_for_function("__shadow.stats.ready")
    r = [p.evaluate(AHEAD, {"i": 200, "ms": 1800}), p.evaluate(AHEAD, {"i": 300, "ms": 400}), p.evaluate(AHEAD, {"i": 400, "ms": 1800, "save": True})]
    ok("light: tiles ahead for 3D: after a second, not for a short look, not with saveData", 1 <= len(r[0]) <= 9 and "not open" not in r[0] and r[1] == [] and r[2] == [], r)
    # the list
    jump(14.6)
    rows = "document.querySelectorAll('#list .row').length"
    gap = "(()=>{const s=document.querySelector('#scroll').getBoundingClientRect(),r=[...document.querySelectorAll('#list .row')].at(-1).getBoundingClientRect();return Math.round(r.bottom-s.bottom)})()"
    for top, sheetpos in ((0, "half"), (700, "half"), (900, "full")):
        if sheetpos == "full":
            p.click("#grip"); p.wait_for_timeout(500)
        p.evaluate(f"document.querySelector('#scroll').scrollTop={top}"); p.wait_for_timeout(200)
        full = p.evaluate(rows)
        drag(0.35, 0.6, release=False)
        r = p.evaluate(f"[{rows},{gap},document.querySelector('#scroll').scrollTop]")
        ok(f"light: list {sheetpos}, scrolled {top}: fewer rows, no hole, no jump", r[0] < full and r[1] >= 0 and r[2] == top, (full, r))
        p.wait_for_timeout(600)
        ok(f"light: list {sheetpos}, scrolled {top}: whole while the finger rests", p.evaluate(rows) == full, p.evaluate(rows))
        p.mouse.up(); p.wait_for_timeout(200)
        r = p.evaluate("(()=>{const u=document.querySelector('#list'),d=document.createElement('ul');d.innerHTML=u.rowsNow.join('');return d.innerHTML===u.innerHTML})()"); ok(f"light: list {sheetpos}, scrolled {top}: every row is up to date", r)
        r = p.evaluate(f"[{rows},document.querySelector('#scroll').scrollTop,document.querySelector('#list').style.minHeight]")
        ok(f"light: list {sheetpos}, scrolled {top}: the same place afterwards", r == [full, top, ""], r)
    p.evaluate("document.querySelectorAll('#list .row')[25].focus({preventScroll:true})"); i = p.evaluate("document.activeElement.dataset.i")
    p.evaluate("__app.setTime(__app.S.min+1,false)"); p.wait_for_timeout(200)
    ok("light: a row far down keeps the focus", p.evaluate("document.activeElement.dataset.i") == i, i)
    p.click("#grip"); p.wait_for_timeout(500); p.click("#grip"); p.wait_for_timeout(500)
    # the sheet
    look = "(()=>{const s=document.querySelector('#sheet'),d=document.querySelector('#dock').getBoundingClientRect(),r=s.getBoundingClientRect();return {top:Math.round(r.top),gap:Math.round(d.top-r.bottom),h:s.offsetHeight,t:s.style.transform,i:s.style.height,scroll:document.querySelector('#scroll').scrollTop,cls:s.className}})()"
    grip = lambda: p.locator("#grip").bounding_box()["y"] + 10
    p.evaluate("document.querySelector('#scroll').scrollTop=300"); rest = p.evaluate(look)
    g = grip(); p.mouse.move(200, g); p.mouse.down(); p.mouse.move(200, g - 60, steps=5); p.wait_for_timeout(60)
    r = p.evaluate(look); ok("light: the sheet follows the finger", abs(r["top"] - (rest["top"] - 60)) <= 1 and r["gap"] <= 0, (rest, r))
    p.mouse.move(200, g - 30, steps=3); p.mouse.up(); p.wait_for_timeout(500)
    r = p.evaluate(look); ok("light: a short pull goes back to the same", r == rest, r)
    p.mouse.move(200, g); p.mouse.down(); p.mouse.move(200, g - 300, steps=8); p.mouse.up(); p.wait_for_timeout(120); mid = p.evaluate(look); p.wait_for_timeout(500)
    r = p.evaluate(look); ok("light: pulled up it lies full", r["h"] > rest["h"] + 100 and r["gap"] == 0 and not r["t"] and not r["i"] and r["scroll"] == 300 and "drag" not in r["cls"], (mid, r))
    ok("light: a gap below never shows on the way", mid["gap"] <= 0, mid)
    p.screenshot(path=OUT / "sheet-full.png")
    g = grip(); p.mouse.move(200, g); p.mouse.down(); p.mouse.move(200, g + 700, steps=8); p.mouse.up(); p.wait_for_timeout(100)
    p.click("#grip"); p.wait_for_timeout(700)  # a tap on the way
    r = p.evaluate(look); ok("light: a tap on the way ends in a clean state", r["gap"] == 0 and not r["t"] and not r["i"] and "drag" not in r["cls"], r)
    g = grip(); p.mouse.move(200, g); p.mouse.down(); p.mouse.move(200, g - 80, steps=4)
    p.set_viewport_size({"width": 412, "height": 800}); p.wait_for_timeout(200); p.mouse.move(200, 300); p.mouse.up(); p.wait_for_timeout(600)
    r = p.evaluate(look); ok("light: the window changes during the pull", r["gap"] == 0 and not r["t"] and not r["i"] and "drag" not in r["cls"], r)
    ok("light: no errors", not p.errs, p.errs)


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


def my_place(b):
    """The sun at the position of the user: a line in the list, the 3D view, the way back."""
    where = {"longitude": 2.3835, "latitude": 48.8665, "accuracy": 14}
    for w, h in ((390, 760), (1280, 800)):
        p = page(b, w, h, hash_="#d=2026-06-15&t=15:00", geolocation=where, permissions=["geolocation"], prep=sunny)
        sent = []; p.on("request", lambda r: sent.append(r.url))
        ok(f"{w}: no line before", p.locator("#here").count() == 0 and p.locator("#open3d").count() == 0)
        p.click("#locate"); p.wait_for_selector("#here", timeout=15000); p.wait_for_timeout(900); p.screenshot(path=OUT / f"here_{w}.png")
        said, bb, dock = p.inner_text("#here .verdict"), p.locator("#open3d").bounding_box(), p.locator("#dock").bounding_box()
        ok(f"{w}: verdict and accuracy", len(said) > 5 and "15 m" in p.inner_text("#head"), said)
        ok(f"{w}: 3D can be tapped", bb["height"] >= 44 and (w > 700 or bb["y"] + bb["height"] < dock["y"]), bb)
        ok(f"{w}: the position is not sent", not any("2.38" in u.split("?")[-1] and "open-meteo" not in u for u in sent if "?" in u))
        n = p.evaluate("history.length"); p.click("#open3d"); p.wait_for_function("window.__app.view && window.__app.view.scene", timeout=20000); p.wait_for_timeout(1800); p.screenshot(path=OUT / f"here3d_{w}.png")
        ok(f"{w}: 3D of the position", p.inner_text("#v3name") == "Dein Standort" and p.inner_text("#v3state") == said and p.evaluate("history.length") == n + 1, (p.inner_text("#v3name"), p.inner_text("#v3state")))
        ok(f"{w}: the position is not in the address", "3d" not in p.url and "v=" not in p.url, p.url.split("#")[-1])
        p.evaluate("__app.setTime(11*60,true)"); p.wait_for_timeout(300); p.click("#v3mode [data-m=chair]"); p.wait_for_timeout(500); p.screenshot(path=OUT / f"here_from_{w}.png")
        ok(f"{w}: from here", p.inner_text("#v3mode [data-m=chair]") == "Von hier")
        p.evaluate("__app.setDay('2026-12-26')"); p.wait_for_timeout(400); ok(f"{w}: another day", p.evaluate("__app.view.now.D.day") == "2026-12-26")
        p.go_back(); p.wait_for_timeout(500); ok(f"{w}: Back closes the view, the line stays", p.evaluate("!__app.view") and p.locator("#here").count() == 1)
        p.click("#open3d"); p.wait_for_function("!!window.__app.view"); p.wait_for_timeout(300)
        if w > 700:  # the list lies beside the view
            p.click("#list .row >> nth=0"); p.wait_for_timeout(700)
            ok(f"{w}: a place from the list closes the view of the position", p.evaluate("!__app.view && __app.S.sel>=0"))
            p.click("#open3d"); p.wait_for_function("window.__app.view && window.__app.view.i===window.__app.S.sel"); ok(f"{w}: its own 3D", p.inner_text("#v3name") == p.inner_text("#dname"))
            p.click("#v3close"); p.wait_for_timeout(400); p.click("#back"); p.wait_for_timeout(400); p.click("#open3d"); p.wait_for_function("!!window.__app.view"); p.click("#locate"); p.wait_for_timeout(2500)
            ok(f"{w}: a new position closes the old view", p.evaluate("!__app.view") and p.locator("#here").count() == 1)
        else:
            p.click("#v3close"); p.wait_for_timeout(500); ok(f"{w}: closed", p.evaluate("!__app.view") and p.evaluate("document.activeElement.id") == "open3d", p.evaluate("document.activeElement.id"))
        ok(f"{w}: no errors", not [e for e in p.errs if "ERR_FAILED" not in e], p.errs[:3]); p.context.close()
    p = page(b, geolocation={"longitude": 9.18, "latitude": 47.66}, permissions=["geolocation"]); p.click("#locate"); p.wait_for_timeout(900)
    ok("far away: message, no line", "au\u00dferhalb" in p.inner_text("#toast") and p.locator("#here").count() == 0, p.inner_text("#toast")); p.context.close()
    p = page(b, geolocation=where, permissions=["geolocation"], block="**/tiles/16/**"); p.click("#locate"); p.wait_for_timeout(2500)
    ok("no heights: the list still works", p.locator("#here").count() == 0 and p.locator("#list .row").count() > 3 and "berechnet" not in p.inner_text("#head")); p.context.close()


def ar_here(b):
    """The AR test at the position of the user. Goes away together with ar.js."""
    if not (DOCS / "js/ar.js").exists():
        return
    global BASE
    base, st = BASE, "(()=>{const v=__app.ar.view,s=v.sun();return {at:v.at,state:s.state,el:s.el,roofs:!!v.sky,walls:!!v.walls,own:[...(function(){return __app.bar.own||[]})()].some(x=>x),verdict:document.querySelector('#ar-verdict').textContent,text:document.querySelector('#ar-where').textContent}})()"
    BASE = base + "?ar=1"
    try:
        for name, where in (("paris", {"longitude": 2.3835, "latitude": 48.8665, "accuracy": 14}), ("konstanz", {"longitude": 9.18, "latitude": 47.66, "accuracy": 14})):
            p = page(b, 390, 760, hash_="#d=2026-06-15&t=15:00", geolocation=where, permissions=["geolocation"], prep=sunny); p.screenshot(path=OUT / f"ar_{name}0.png")
            p.click("#ar-open"); p.wait_for_selector("#ar-go:enabled", timeout=15000); p.screenshot(path=OUT / f"ar_{name}1.png"); p.click("#ar-no"); p.wait_for_timeout(2300); p.screenshot(path=OUT / f"ar_{name}2.png")
            x = p.evaluate(st); ok(f"AR {name}", x["roofs"] == x["walls"] == x["own"] == (name == "paris") and bool(x["at"]) == (name != "paris"), x)
            p.go_back(); p.wait_for_timeout(400); ok(f"AR {name}: Back closes it", p.locator("#ar").count() == 0 and p.locator("#ar-open").count() == 1)
            ok(f"AR {name}: no errors", not [e for e in p.errs if "ERR_FAILED" not in e], p.errs[:3])
            if name == "paris":
                p.click("#locate"); p.wait_for_selector("#here", timeout=15000); p.wait_for_timeout(600); p.screenshot(path=OUT / "ar_line.png")
                ok("AR next to 3D", p.locator("#here #ar-open").count() == 1 and p.locator("#here #open3d").count() == 1 and p.locator("#ar-open").count() == 1)
            p.context.close()
        p = page(b, init="navigator.geolocation.getCurrentPosition=(f,no)=>setTimeout(()=>no({code:1}),50)"); p.click("#ar-open"); p.wait_for_timeout(500)
        ok("AR refused position: message", "nicht freigegeben" in p.inner_text("#ar-where") and p.locator("#ar-go:enabled").count() == 0); p.click("#ar-close"); p.context.close()
    finally:
        BASE = base


GROUPS = (near_menilmontant, tomorrow_noon, filters, keyboard, failures, various, regressions, new_fields, usertest, last_review, polish, view3d, view3d_errors, my_place, ar_here, light, perf, perf_gpu, speed)
todo = ARGS[1:]
if not todo:
    run = lambda g: subprocess.Popen([sys.executable, __file__, str(OUT / g), "--browser", BROWSER, *(["--stub"] if STUB else []), g], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    bad = 0
    for names in ([f.__name__ for f in GROUPS if f not in (speed, perf, perf_gpu)], ["perf"], ["perf_gpu"], ["speed"] if BROWSER == "chrome" else []):
        for g, pr in [(g, run(g)) for g in names]:
            text = pr.communicate()[0]
            bad += pr.returncode != 0
            print(f"== {g}\n{text}", flush=True)
    srv.shutdown()
    print("GROUPS WITH FAILURES:", bad)
    sys.exit(bad > 0)
with sync_playwright() as pw:
    b = pw.chromium.launch(channel="chrome", args=["--use-angle=metal", "--enable-gpu"]) if BROWSER == "chrome" else getattr(pw, BROWSER).launch()
    for f in GROUPS:
        if f.__name__ not in todo:
            continue
        try:
            f(b)
        except Exception as e:  # the other checks still run
            ok(f.__name__, False, str(e)[:400])
        for c in b.contexts:
            c.close()
    b.close()
srv.shutdown()
print("FAILED:", fails if fails else "none")
sys.exit(bool(fails))
