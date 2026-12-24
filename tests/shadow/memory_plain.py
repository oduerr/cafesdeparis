"""Memory after a pan over the whole area in WebKit WITHOUT the inspector of Playwright.

The inspector keeps every response of the page in memory (about 1.4 times the bytes loaded), so
memory.py shows too much for a page that loads many files. Here the page drives itself: the app runs
in a frame of the size of the device, and asks the server to measure between the steps.

.venv/bin/python tests/shadow/memory_plain.py [phone|ipad] [folder of the site] [--off]
"""
import functools
import http.server
import json
import os
import pathlib
import signal
import subprocess
import sys
import threading

from common import ROOT
from memory import AREA, VIEWS, memory, page_process, processes

WEBKIT = max((pathlib.Path.home() / "Library/Caches/ms-playwright").glob("webkit-*"), default=None)
PAGE = """<!doctype html><body style="margin:0"><script>
const CFG = %s;
localStorage.setItem('shadows', CFG.off ? '0' : '1');
const f = document.createElement('iframe');
f.style = `border:0;width:${CFG.w}px;height:${CFG.h}px`;
f.src = CFG.app + 'index.html';
document.body.append(f);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  let m;
  while (!(m = f.contentWindow.__app?.map) || !m.loaded()) await sleep(100);
  await sleep(3000);
  await fetch('/measure/start');
  const [x0, y0, x1, y1] = CFG.area;
  for (const [zoom, n] of [[14.6, 3], [16, 6], [16.8, 7]]) {
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      m.jumpTo({ center: [x0 + (x1 - x0) * (j %% 2 ? n - 1 - i : i) / (n - 1), y0 + (y1 - y0) * j / (n - 1)], zoom });
      await Promise.race([new Promise((r) => m.once('idle', r)), sleep(4000)]);
      await sleep(60);
    }
    await fetch('/measure/zoom ' + zoom);
  }
  await sleep(8000);
  await fetch('/measure/after 8 s rest');
  await fetch('/end');
})();
</script>"""
CLOCK = """<script>{ const t0 = Date.parse('2026-12-24T12:30:00+01:00') - Date.now(), D = Date;
  window.Date = class extends D { constructor(...a) { a.length ? super(...a) : super(D.now() + t0); } static now() { return D.now() + t0; } }; }</script>"""


def main(view="phone", app="docs", off=False):
    old, end, pid = processes(), threading.Event(), []
    w, h, _ = VIEWS[view]

    class Handler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def answer(self, body):
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.path == "/frame":
                return self.answer((PAGE % json.dumps(dict(w=w, h=h, app=f"/{app}/", area=AREA, off=off))).encode())
            if self.path.startswith("/measure/"):
                pid or pid.append(page_process(old))
                print(f"  {self.path[9:].replace('%20', ' '):16} {memory(pid[0])}", flush=True)
                return self.answer(b"ok")
            if self.path == "/end":
                end.set()
                return self.answer(b"ok")
            if self.path == f"/{app}/index.html":
                return self.answer((ROOT / app / "index.html").read_text().replace("<head>", "<head>" + CLOCK, 1).encode())
            super().do_GET()

    s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(ROOT)))
    threading.Thread(target=s.serve_forever, daemon=True).start()
    print(f"webkit without inspector, {view}, {app}, {'without' if off else 'with'} shadows")
    p = subprocess.Popen([str(WEBKIT / "pw_run.sh"), "--headless", f"http://127.0.0.1:{s.server_port}/frame"],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    try:
        if not end.wait(160):
            print("  NOT FINISHED after 160 s")
    finally:
        os.killpg(p.pid, signal.SIGTERM)
        s.shutdown()


if __name__ == "__main__":
    main(*[x for x in sys.argv[1:] if not x.startswith("--")], off="--off" in sys.argv)
