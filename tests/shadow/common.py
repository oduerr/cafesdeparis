"""Helpers of the ShadowLayer tests: a local server on a free port and a Chrome page."""
import contextlib
import functools
import http.server
import os
import pathlib
import threading

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / "tests/shadow/out"
OUT.mkdir(exist_ok=True)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


@contextlib.contextmanager
def server():
    s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT)))
    threading.Thread(target=s.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{s.server_port}"
    finally:
        s.shutdown()


@contextlib.contextmanager
def chrome(width=1024, height=900, dpr=1, engine=None):
    """A page in Chrome, or in the engine named in the environment: ENGINE=webkit|firefox."""
    engine = engine or os.environ.get("ENGINE", "chromium")
    with sync_playwright() as p:
        b = getattr(p, engine).launch(**({"channel": "chrome", "args": ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"]}
                                         if engine == "chromium" else {}))
        page = b.new_page(viewport={"width": width, "height": height}, device_scale_factor=dpr)
        page.logs = []
        page.on("console", lambda m: page.logs.append(f"{m.type}: {m.text}"))
        page.on("pageerror", lambda e: page.logs.append(f"pageerror: {e}"))
        try:
            yield page
        finally:
            b.close()


def open_page(page, host, timeout=8000, **q):
    page.goto(f"{host}/tests/shadow/page.html?" + "&".join(f"{k}={v}" for k, v in q.items()))
    page.wait_for_function("window.shadows && window.settled")
    return page.evaluate(f"settled({timeout})")
