"""Height tiles of the start view (phone, zoom 14.6) for several sun positions.

.venv/bin/python tests/shadow/firstload.py [module tiles]
"""
import sys

from common import chrome, open_page, server
from screens import sun

TIMES = ["2026-03-20 18:30", "2026-06-21 12:00", "2026-06-21 20:00", "2026-06-21 21:15", "2026-12-21 09:30", "2026-12-21 12:30", "2026-12-21 16:20"]

if __name__ == "__main__":
    q = dict(zip(("js", "tiles"), sys.argv[1:]))
    with server() as host:
        for t in TIMES:
            with chrome(412, 860, 2.625) as page:
                sizes = []
                page.on("response", lambda r: "/tiles/1" in r.url and sizes.append(int(r.headers.get("content-length") or 0)))
                az, el = sun(t)
                ok = open_page(page, host, timeout=20000, base="blank", lng=2.3812, lat=48.8652, zoom=14.6, az=az, el=el, **q)
                print(f"{t}  azimuth {az:5.1f} elevation {el:4.1f}: {len(sizes):3} tiles {sum(sizes) / 1e6:5.2f} MB, settled {ok}, lod {page.evaluate('shadows.stats.lod')}")
