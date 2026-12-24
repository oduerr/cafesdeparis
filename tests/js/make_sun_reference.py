"""Reference sun positions from pvlib (NREL SPA) for sun.test.js. Run: .venv/bin/python tests/js/make_sun_reference.py"""
import json
from pathlib import Path

import pandas as pd
import pvlib

LAT, LON = 48.862, 2.388
t = []
for y in (2020, 2023, 2026, 2030, 2035, 2040):
    t += list(pd.date_range(f"{y}-01-01", f"{y}-12-31 23:00", freq="1717min", tz="UTC"))
# the days around both time changes, and 24 December 2026, every 20 minutes
for a in ("2026-03-28", "2026-10-24", "2027-03-27", "2026-12-24", "2026-06-21"):
    t += list(pd.date_range(a, periods=3 * 72, freq="20min", tz="UTC"))
t = pd.DatetimeIndex(t).unique().sort_values()
p = pvlib.solarposition.get_solarposition(t, LAT, LON, altitude=60, pressure=101325, temperature=12, method="nrel_numpy")
rows = [[int(x.timestamp()), round(a, 5), round(e, 5)] for x, a, e in zip(t, p["azimuth"], p["apparent_elevation"]) if e > -3]
s = pvlib.solarposition.sun_rise_set_transit_spa(pd.date_range("2026-01-05", "2026-12-30", freq="17D", tz="UTC"), LAT, LON)
st = [[int(r[c].timestamp()) for c in ("sunrise", "sunset", "transit")] for _, r in s.iterrows()]
Path(__file__).with_name("sun_reference.json").write_text(json.dumps({"lat": LAT, "lon": LON, "rows": rows, "times": st}))
print(len(rows), len(st))
