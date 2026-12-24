"""Screenshots with the real tiles over the OpenFreeMap basemap, sun from pvlib.

.venv/bin/python tests/shadow/screens.py [base style]
"""
import sys

import pandas as pd
import pvlib

from common import OUT, chrome, open_page, server

PLACES = {"voltaire": (2.3800, 48.8578, 16.6), "gambetta": (2.3985, 48.8651, 16.6)}
TIMES = ["2026-06-21 10:00", "2026-06-21 15:00", "2026-06-21 20:00", "2026-12-21 12:00", "2026-12-21 16:20"]


def sun(time, lat=48.86, lon=2.38):
    p = pvlib.solarposition.get_solarposition(pd.DatetimeIndex([time]).tz_localize("Europe/Paris"), lat, lon)
    return float(p["azimuth"].iloc[0]), float(p["apparent_elevation"].iloc[0])


if __name__ == "__main__":
    base = sys.argv[1] if len(sys.argv) > 1 else "positron"
    with server() as host, chrome(1000, 760) as page:
        for place, (lng, lat, zoom) in PLACES.items():
            for i, t in enumerate(TIMES):
                az, el = sun(t)
                if i == 0:
                    ok = open_page(page, host, timeout=20000, base=base, lng=lng, lat=lat, zoom=zoom, az=az, el=el)
                else:
                    ok = page.evaluate("([a,e]) => { shadows.setSun(a,e); return settled(); }", [az, el])
                name = f"{place}_{t[5:].replace(' ', '_').replace(':', '')}.png"
                page.screenshot(path=str(OUT / name))
                print(name, f"az {az:.1f} el {el:.1f} settled {ok}", page.evaluate("JSON.stringify(shadows.stats)"))
        print([l for l in page.logs if l.startswith(("error", "pageerror", "warn"))][:5], page.evaluate("errors")[:3])
