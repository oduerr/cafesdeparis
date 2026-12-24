"""Sanity of venues.json and venues_points.json: district, spread, position of the points against buildings."""
import json, sys
import numpy as np
from pyproj import Transformer
from shapely import points, prepare
from shapely.geometry import shape
from shapely.ops import unary_union
from areas import ROOT
sys.path.insert(0, str(ROOT))
from pipeline.config import districts
vp = json.loads((ROOT / "data/build/venues_points.json").read_text()); ve = json.loads((ROOT / "docs/data/venues.json").read_text())["venues"]
G = json.loads((ROOT / "data/build/grid.json").read_text()); cls = np.load(ROOT / "data/build/cls.npy", mmap_mode="r")
P = np.array([v["points"] for v in vp]); D = districts()
print("venues", len(ve), "same order", [a["id"] for a in ve] == [b["id"] for b in vp], "duplicate ids", len(ve) - len({v["id"] for v in ve}))
x, y = Transformer.from_crs(4326, 2154, always_xy=True).transform([v["lon"] for v in ve], [v["lat"] for v in ve])
U = unary_union(list(D.values())); dist = np.array([U.distance(p) for p in points(x, y)])
print("more than 50 m outside the districts:", [(ve[i]["id"], ve[i]["name"], ve[i].get("addr"), ve[i]["arr"], f"{dist[i]:.0f} m") for i in np.flatnonzero(dist > 50)])
print("wrong district number:", sum(1 for i, v in enumerate(ve) if dist[i] == 0 and not D[f"751{v['arr']}"].buffer(5).contains(points(x[i], y[i]))))
sp = np.hypot(*np.ptp(P, axis=1).T); sq = np.array([v["kind"] == "square" for v in ve])
ln = np.array([max([t["len"] for t in v.get("terraces") or []] or [0]) for v in ve])
print("terrace points spread over more than 40 m (no squares):", [(ve[i]["id"], ve[i]["name"], ve[i].get("addr"), f"{sp[i]:.0f} m, longest terrace {ln[i]} m") for i in np.flatnonzero((sp > 40) & ~sq)])
r, c = ((G["y1"] - P[..., 1]) * 2).astype(int), ((P[..., 0] - G["x0"]) * 2).astype(int)
ok = (r >= 0) & (c >= 0) & (r < cls.shape[0]) & (c < cls.shape[1]); print("points outside the raster:", int((~ok).sum()))
k = np.where(ok, cls[np.where(ok, r, 0), np.where(ok, c, 0)], 9)
B = [shape(f["geometry"]) for f in json.loads((ROOT / "data/raw/buildings.geojson").read_text())["features"]]
from shapely import STRtree
t = STRtree(B); pp = points(P.reshape(-1, 2)); inside = np.zeros(len(pp), bool); inside[t.query(pp, "intersects")[0]] = True
_, dd = t.query_nearest(pp, return_distance=True, all_matches=False)
print(f"points: solid cell {np.mean(k == 1):.3f}, vegetation cell {np.mean(k == 2):.3f}, inside a BD TOPO footprint {inside.mean():.3f}; distance to the footprint m (outside) {np.percentile(dd[~inside], [5, 25, 50, 75, 95]).round(1).tolist()}")
print("venues with >= 3 points in a solid cell:", int(((k == 1).sum(1) >= 3).sum()), "| inside a footprint:", int((inside.reshape(-1, 5).sum(1) >= 3).sum()))
# facing: does the outward normal point away from the building?
f = np.array([np.nan if v.get("facing") is None else v["facing"] for v in ve], float); q = P[:, 2]
back, front = ([(t.query(points(q[i] + s * 4 * np.array([np.sin(np.radians(f[i])), np.cos(np.radians(f[i]))])), "intersects")).size > 0 for i in np.flatnonzero(np.isfinite(f))] for s in (-1, 1))
print(f"facing given for {np.isfinite(f).mean():.2f}; 4 m behind lies a building: {np.mean(back):.2f}, 4 m in front: {np.mean(front):.2f}")
