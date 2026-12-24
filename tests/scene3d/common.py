"""Helpers of the scene3d tests. ENGINE=webkit|firefox changes the browser."""
import contextlib
import importlib.util
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("shadow_common", ROOT / "tests/shadow/common.py")
_c = importlib.util.module_from_spec(spec)
spec.loader.exec_module(_c)
server, chrome = _c.server, _c.chrome
OUT = ROOT / "tests/scene3d/out"
OUT.mkdir(exist_ok=True)


@contextlib.contextmanager
def page(width=1000, height=800, dpr=1, engine=None):
    with server() as host, chrome(width, height, dpr, engine) as p:
        p.goto(f"{host}/tests/scene3d/page.html")
        p.wait_for_function("window.ready")
        yield p


# name -> index in venues.json is looked up in shots.py
