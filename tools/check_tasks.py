"""Real tasks, keyboard, failures and speed.

.venv/bin/python tools/check_tasks.py OUTDIR [--browser chrome|webkit|firefox] [group ...]
Without a group: all groups at the same time as own processes, each with its own folder, then `speed` alone.
"""
import functools
import json
import re
import http.server
import subprocess
import sys
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

DOCS = Path(__file__).parent.parent / "docs"
ARGS = sys.argv[1:]
BROWSER = "chrome"
if "--browser" in ARGS:
    n = ARGS.index("--browser"); BROWSER = ARGS[n + 1]; del ARGS[n:n + 2]
OUT = Path(ARGS[0])
OUT.mkdir(parents=True, exist_ok=True)


class Quiet(http.server.SimpleHTTPRequestHandler):
    down = False  # the server answers 503 for the height tiles

    def log_message(self, *_):
        pass

    def do_GET(self):
        if Quiet.down and self.path.split("?")[0].endswith(".png") and "/tiles/" in self.path:
            return self.send_error(503)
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
    p = page(b, wait=False, prep=lambda p: p.route("**/tiles.openfreemap.org/**", lambda r: None))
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

    p = page(b, prep=lambda p: (p.route("**/opening_hours.min.mjs*", once("oh")), p.route("**/tiles/meta.json", once("meta"))))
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
    p = page(b, wait=False, init="HTMLCanvasElement.prototype.getContext=(o=>function(t,...a){return /webgl/.test(t)?null:o.call(this,t,...a)})(HTMLCanvasElement.prototype.getContext)"); p.wait_for_timeout(1200)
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
    states = "(() => { const c={}; for (let i=0;i<__app.M.n;i++) { const x=__app.map.getFeatureState({source:'places',id:i}).c; c[x]=(c[x]||0)+1 } return c })()"
    suns = "__app.map.queryRenderedFeatures({layers:['st3']}).length"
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


GROUPS = (near_menilmontant, tomorrow_noon, filters, keyboard, failures, various, regressions, new_fields, usertest, last_review, polish, speed)
todo = ARGS[1:]
if not todo:
    run = lambda g: subprocess.Popen([sys.executable, __file__, str(OUT / g), "--browser", BROWSER, g], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    bad = 0
    for names in ([f.__name__ for f in GROUPS if f is not speed], ["speed"] if BROWSER == "chrome" else []):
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
