"""Build docs/data/venues.json and data/build/venues_points.json.

Run: .venv/bin/python -m pipeline.venues     (after pipeline.fetch_venues)

Position of a terrace: each row of the city list has its own point, put at the terrace itself (against the
façade, at the kerb or on the parking lane), not only at the address. That point is the centre. The five
sample points follow a line parallel to the façade through it; the line bends round street corners.
"""
import datetime as dt
import hashlib
import json
import math
import re
import unicodedata
from collections import Counter, defaultdict
from difflib import SequenceMatcher

import numpy as np
from pyproj import Geod, Transformer
from scipy import ndimage
from shapely import STRtree, contains_xy, unary_union
from shapely.geometry import LineString, Point, Polygon, shape
from shapely.ops import nearest_points, polygonize
from shapely.ops import transform as xy_transform

from . import config
from .fetch_venues import DIR

MIN_D = 0.7            # a guest sits at least this far from the wall (and clear of its raster cell), m
DEFAULT_LEN, DEFAULT_WID = 5.0, 1.5      # terrace known only from OSM
MAX_STEP = 2.5         # way out from under cornices and balconies of the height raster, m
SUMMER = [4, 10]
SUMMER_WEIGHT = 0.3    # a summer terrace beats a year-round one only if it is more than 3 times as large
EDGE_M = 0             # tolerance at the border of the districts
SQUARE_MIN_M2 = 250    # open area of a square after removal of narrow pavements

TO_L93 = Transformer.from_crs("EPSG:4326", config.CRS, always_xy=True).transform
TO_WGS = Transformer.from_crs(config.CRS, "EPSG:4326", always_xy=True).transform
GEOD = Geod(ellps="GRS80")

NO_SQUARE = {"place de la porte de montreuil", "place de la porte de bagnolet",       # road junctions, a car park
             "place du general tessier de marguerittes"}
PARK_MIN_M2 = 1000     # ground of a park without trees, buildings and water
NO_PARK = r"\btep\b|petite ceinture|terrain|stade"
FOOD = {"cafe", "bar", "pub", "restaurant", "fast_food", "ice_cream", "biergarten", "food_court", "nightclub"}
SNACK_SHOPS = {"bakery", "pastry", "coffee", "tea", "wine", "deli", "chocolate"}
OTHER = {"theatre", "arts_centre", "cinema", "social_centre", "community_centre"}
SEATING_NO = {None, "no", "garden", "patio", "roof", "rooftop", "courtyard"}   # last ones: not at the street
SQUARE_TYPES = {"place", "esplanade", "parvis", "terrasse", "promenade", "mail", "belvédère"}


# ---------------------------------------------------------------- text

def plain(s):
    s = unicodedata.normalize("NFKD", (s or "").replace("œ", "oe").replace("Œ", "OE").replace("’", "'"))
    return "".join(c for c in s if not unicodedata.combining(c)).lower()


def words(s):
    return re.findall(r"[a-z0-9]+", plain(s))


GENERIC = set("le la les l d de du des au aux a et the of and un une cafe caffe coffee restaurant resto bar brasserie "
              "bistro bistrot hotel paris sarl sas eurl snc societe pizzeria boulangerie patisserie shop chez "
              "maison tabac 11 20 11e 20e".split())


def similarity(a, b):
    """0..1 for two names; generic words (café, bar, le, la) count little."""
    wa, wb = words(a), words(b)
    if not wa or not wb:
        return 0.0
    full = SequenceMatcher(None, "".join(wa), "".join(wb)).ratio()
    ka, kb = [w for w in wa if w not in GENERIC], [w for w in wb if w not in GENERIC]
    if not ka or not kb:
        return full if full > 0.9 else full * 0.7
    core = SequenceMatcher(None, "".join(ka), "".join(kb)).ratio()
    small, large = sorted((set(ka), set(kb)), key=len)
    if small <= large and sum(map(len, small)) >= 4:
        core = max(core, 0.9)
    return max(core, full if core > 0.5 else 0)


def full_ratio(a, b):
    a, b = "".join(words(a)), "".join(words(b))
    return SequenceMatcher(None, a, b).ratio() if a and b else 0.0


def bare(name):
    """Name without articles and spaces: Le Lagny = Lelagny, Le Falstaff = Falstaff."""
    return re.sub(r"^(le|la|les|l|au|aux)(?=\w{4})", "", "".join(words(name)))


LOWER = set("de du des la le les à a au aux et en sur sous d l the of and un une y chez".split())


class Accents:
    """Most common spelling with accents of each word, learnt from OSM names and official street names."""

    def __init__(self, texts):
        count = defaultdict(Counter)
        for t in texts:
            for w in re.findall(r"[^\W\d_]+", (t or "").replace("’", "'")):
                if not w.isupper():
                    count[plain(w)][w.lower()] += 1
        self.map = {k: c.most_common(1)[0][0] for k, c in count.items()}
        self.map.update(cafe="café", hotel="hôtel", theatre="théâtre", creperie="crêperie", a="à", ca="ça")

    def title(self, s):
        """'L ARTISTE DU CAFE' -> "L'Artiste du Café" """
        s = re.sub(r"\s+", " ", s.replace("’", "'").replace("`", "'")).strip(" -/,.")
        s = re.sub(r"\b([LDldQq]u?) (?=[AEIOUYHÀÂÉÈÊÎÔaeiouyhàâéèêîô]\w)", r"\1'", s)
        out = []
        for i, tok in enumerate(re.split(r"([^\w]+)", s)):
            if re.fullmatch(r"[^\W\d_]+", tok) and not (len(tok) > 1 and tok[1:] != tok[1:].upper()):
                low = self.map.get(plain(tok), tok.lower()) if tok.isascii() else tok.lower()
                before = "".join(out)
                first = not before.strip(" '\"(") or before.rstrip().endswith(("-", "/", "&", "(", ":"))
                if len(tok) == 1 and before.endswith("'"):
                    low = tok.lower()                              # Mary's
                elif len(tok) == 1 and not first and plain(tok) not in LOWER:
                    low = tok
                elif re.search(r"\.\Z", before) or (len(tok) > 1 and not re.search(r"[aeiouy]", plain(tok))):
                    low = tok                                      # initials and abbreviations stay
                elif first or not (low in LOWER or plain(low) in LOWER):
                    low = low[0].upper() + low[1:]
                out.append(low)
            else:
                out.append(tok)
        return "".join(out)


ABBR = {"st": "saint", "ste": "sainte", "bd": "boulevard", "bld": "boulevard", "av": "avenue", "fbg": "faubourg",
        "fg": "faubourg", "pl": "place", "r": "rue", "pass": "passage", "dr": "docteur", "gal": "general"}


def street_key(s):
    return " ".join(ABBR.get(w, w) for w in words(s) if w not in ("d", "l", "de", "du", "des", "la", "le", "les"))


def split_address(a):
    m = re.match(r"\s*(\d+)\s*(?:[-/]\s*\d+\s*)?(bis|ter|quater|[a-d]\b|(?<=\d)[a-z]\b)?\b\s*,?\s*(.*)", a or "", re.I)
    if not m:
        return "", "", a or ""
    return m[1], {"b": "bis", "t": "ter"}.get((m[2] or "").lower(), (m[2] or "").lower()), m[3]


def numbers(a):
    """All house numbers at the start of an address: '10-12' -> {10, 11, 12}."""
    m = re.match(r"\s*(\d+)\s*(?:bis|ter|[a-z]\b)?\s*(?:[-/;,]\s*(\d+))?", a or "", re.I)
    if not m:
        return set()
    a, b = int(m[1]), int(m[2] or m[1])
    return set(range(a, b + 1)) if a <= b < a + 20 else {a, b}


# ---------------------------------------------------------------- geometry

def features(name):
    return json.loads((DIR / f"{name}.json").read_text())["features"]


def l93(g):
    g = xy_transform(TO_L93, g)
    return g if g.is_valid else g.buffer(0)


def bearing(x, y, dx, dy):
    """Azimuth from true north of the grid direction (dx, dy) at the point (x, y)."""
    lon, lat = TO_WGS([x, x + 10 * dx], [y, y + 10 * dy])
    return GEOD.inv(lon[0], lat[0], lon[1], lat[1])[0] % 360


class Tree:
    def __init__(self, geoms):
        self.g = np.array(geoms, dtype=object)
        self.t = STRtree(geoms)

    def near(self, g, r=0.0):
        return list(self.g[self.t.query(g, "dwithin", r)] if r else self.g[self.t.query(g, "intersects")])


class Ground:
    """What stands where: buildings (IGN), private blocks and pavements (street plan of the city)."""

    def __init__(self):
        b = json.loads(config.BUILDINGS.read_text())["features"]
        self.buildings = Tree([shape(f["geometry"]).buffer(0) for f in b
                               if f["geometry"] and f["properties"].get("etat_de_l_objet") != "En projet"])
        polys = {n: [l93(shape(f["geometry"])) for f in features(n) if f["geometry"]]
                 for n in ("blocks", "pavement", "medians", "mixed", "green")}
        self.blocks = Tree(polys["blocks"])
        self.walk = Tree(polys["pavement"] + polys["medians"] + polys["mixed"])
        self.pavement = Tree(polys["pavement"])
        self.open = Tree(polys["pavement"] + polys["medians"] + polys["mixed"] + polys["green"])
        self.streets = []
        for f in features("streets"):
            if f["geometry"]:
                self.streets.append((f["properties"], l93(shape(f["geometry"]))))
        self.street_names = {street_key(p["typo_min"]): p["typo_min"] for p, _ in self.streets}
        self.street_geoms = defaultdict(list)
        for p, g in self.streets:
            self.street_geoms[street_key(p["typo_min"])].append(g)
        self._cache = {}
        self.grid = self.cls = None
        self.load_cls()

    def street_at(self, p):
        """Official name of the street at p; a square or crossing street with a smaller area wins."""
        near = [(max(g.distance(p) - 1, 0), g.area, q["typo_min"]) for q, g in self.streets if g.distance(p) < 60]
        return min(near)[2] if near else None

    def solid(self, p, r=45):
        """Union of blocks and buildings near p, small gaps closed."""
        key = (round(p.x / 10), round(p.y / 10), r)
        if key not in self._cache:
            c = Point(key[0] * 10, key[1] * 10)
            u = unary_union(self.blocks.near(c, r) + self.buildings.near(c, r))
            self._cache[key] = u.buffer(0.3, join_style="mitre").buffer(-0.3, join_style="mitre")
        return self._cache[key]

    def load_cls(self):
        """Class raster of the elevation step (1 = solid), if it is there."""
        if config.CLS.exists() and config.GRID.exists():
            self.grid, self.cls = json.loads(config.GRID.read_text()), np.load(config.CLS, mmap_mode="r")

    def clear(self, x, y):
        """True if the raster cell at (x, y) and its eight neighbours are not solid."""
        if self.cls is None:
            return True
        g = self.grid
        c, r = int((x - g["x0"]) // g["res"]), int((g["y1"] - y) // g["res"])
        if not (0 < r < self.cls.shape[0] - 1 and 0 < c < self.cls.shape[1] - 1):
            return True
        return not (self.cls[r - 1:r + 2, c - 1:c + 2] == 1).any()

    def in_building(self, p, margin=0.0):
        return any(g.distance(p) <= margin for g in self.buildings.near(p, margin or 0.01))

    def on_walk(self, p, r=0.15):
        return bool(self.walk.near(p, r))


def rings(poly):
    out = []
    for p in getattr(poly, "geoms", [poly]):
        if p.geom_type == "Polygon" and not p.is_empty:
            out += [p.exterior, *p.interiors]
    return out


def along(solid, centre, d, offsets):
    """Points on the line at distance d from the solid mass, `offsets` metres along it from the centre."""
    rs = rings(solid.buffer(d, quad_segs=3))
    line = min(rs, key=lambda r: r.distance(centre))
    s0, n = line.project(centre), line.length
    return [line.interpolate((s0 + o) % n) for o in offsets]


def normal(solid, p):
    """Unit vector from the wall to p (outward); the mean over 3 m, so that small ledges do not matter."""
    d = max(solid.distance(p), 0.8)
    a, b = along(solid, p, d, (-1.5, 1.5))
    dx, dy = b.x - a.x, b.y - a.y
    n = math.hypot(dx, dy) or 1
    nx, ny = dy / n, -dx / n
    q = nearest_points(solid, p)[0]
    if q.distance(p) > 0.05 and nx * (p.x - q.x) + ny * (p.y - q.y) < 0:
        nx, ny = -nx, -ny
    elif q.distance(p) <= 0.05 and solid.contains(Point(p.x + nx, p.y + ny)):
        nx, ny = -nx, -ny
    return nx, ny


def kerb(ground, p, solid):
    """Nearest kerb line: border of the pavements that is not the façade side."""
    u = unary_union(ground.walk.near(p, 14))
    if u.is_empty:
        return None
    line = u.buffer(0.1).boundary.difference(solid.buffer(1.0))
    return None if line.is_empty or line.distance(p) > 6 else line


FRACTIONS = (0.1, 0.3, 0.5, 0.7, 0.9)


def place_row(ground, row, us):
    """Sample points of one terrace. us: positions along its length, 0..1. Returns [(x, y)]."""
    c, length, wid, kind = row["p"], row["len"], row["wid"], row["type"]
    solid = ground.solid(c)
    off = [(u - 0.5) * length for u in us]
    d0 = solid.distance(c)
    if solid.is_empty or d0 > 30:
        return [(c.x + o, c.y) for o in off]
    if kind == "closed":
        # guests sit behind the glass: what counts is the view just in front of it
        d = max(min(d0, wid) + wid / 2, wid) + 0.5
        pts = along(solid, c, d, off)
    elif kind in ("open", "summer") and d0 <= 4.5:
        d = max(d0, wid / 2, MIN_D)
        side = [(i % 2 * 2 - 1) * wid / 4 if wid >= 3 and u != 0.5 else 0 for i, u in enumerate(us)]
        pts = [along(solid, c, max(MIN_D, d + e), [o])[0] for o, e in zip(off, side)]
    else:
        nx, ny = normal(solid, c)
        k = kerb(ground, c, solid)
        if k is not None:
            q = k.interpolate(k.project(c)) if k.geom_type == "LineString" else nearest_points(k, c)[0]
            near = k.intersection(q.buffer(3))
            xy = np.array([xy for g in getattr(near, "geoms", [near]) for xy in getattr(g, "coords", [])])
            if len(xy) >= 2 and kind == "parking":
                if ground.on_walk(c, 0):             # the parking lane begins at the kerb
                    c = Point(q.x + nx * (wid / 2 + .1), q.y + ny * (wid / 2 + .1))
                v = np.linalg.svd(xy - xy.mean(0))[2][0]
                if abs(v[0] * nx + v[1] * ny) < 0.35:
                    nx, ny = (v[1], -v[0]) if v[1] * nx - v[0] * ny > 0 else (-v[1], v[0])
        tx, ty = -ny, nx
        side = [(i % 2 * 2 - 1) * wid / 4 if wid >= 3 and u != 0.5 else 0 for i, u in enumerate(us)]

        def straight(ax, ay, bx, by):
            return [Point(c.x + o * ax + e * bx, c.y + o * ay + e * by) for o, e in zip(off, side)]
        pts = straight(tx, ty, nx, ny)
        if kind != "parking" and wid >= 2.5:         # some rows give the depth as the length
            turned = straight(nx, ny, tx, ty)

            def bad(ps):
                return sum(not ground.on_walk(p) or solid.distance(p) < MIN_D for p in ps)
            if bad(pts) >= 2 and bad(turned) == 0:
                pts = turned
    return [(p.x, p.y) for p in pts]


def repair(ground, pts, parking):
    """Last check of each point: out of buildings, and on the pavement unless it is a parking terrace."""
    out, moved, steps = [], 0, []
    for x, y in pts:
        p = Point(x, y)
        solid = ground.solid(p)
        if solid.distance(p) < MIN_D - 0.05:
            moved += 1
            p = along(solid, p, MIN_D, [0])[0]
        if not parking and not ground.on_walk(p):
            near = ground.walk.near(p, 3)
            if near:
                walk = unary_union(near).buffer(-0.2).difference(solid.buffer(MIN_D))
                if not walk.is_empty and walk.distance(p) < 3:
                    moved += 1
                    p = nearest_points(walk, p)[0]
        if not ground.clear(p.x, p.y):
            p, n = step_out(ground, p, solid, parking)
            steps.append(n)
        else:
            steps.append(0.0)
        out.append((p.x, p.y))
    return out, moved, steps


def step_out(ground, p, solid, parking):
    """The laser sees cornices, balconies and roof edges in front of the wall line. Move the point straight away
    from the façade until it is clear of them. Returns (point, metres); nan if there is no clear place."""
    nx, ny = normal(solid, p)
    for stay_on_walk in (True, False):
        for t in np.arange(0.25, MAX_STEP + 0.01, 0.25):
            q = Point(p.x + t * nx, p.y + t * ny)
            if ground.clear(q.x, q.y) and solid.distance(q) >= MIN_D - 0.05 and (
                    parking or not stay_on_walk or ground.on_walk(q)):
                return q, float(t)
            if not stay_on_walk and t > 1.5:
                break
    return p, float("nan")


# ---------------------------------------------------------------- city rows -> venues

def terrace_type(t):
    t = plain(t)
    summer = "estivale" in t
    if "stationnement" in t:
        k = "parking"
    elif "contre" in t or "terre-plein" in t:
        k = "counter"
    elif "fermee" in t:
        k = "closed"
    else:
        k = "summer" if summer else "open"
    return k, SUMMER if summer else None


def city_rows(area):
    """Rows of the city list without the shop displays. Rows with a point outside of the area are wrong."""
    rows, dropped, area = [], Counter(), area.buffer(EDGE_M)
    for f in features("city"):
        p = f["properties"]
        if "etalage" in plain(p["typologie"]):
            dropped["shop_displays"] += 1
            continue
        kind, season = terrace_type(p["typologie"])
        x, y = TO_L93(*f["geometry"]["coordinates"])
        if not area.contains(Point(x, y)):
            dropped["rows_outside"] += 1
            print("outside:", p["nom_enseigne"], p["adresse"], round(area.distance(Point(x, y))), "m")
            continue
        siret = re.sub(r"\D", "", p["siret"] or "")
        rows.append({"type": kind, "season": season, "p": Point(x, y), "addr": p["adresse"],
                     "arr": int(p["arrondissement"][-2:]), "name": (p["nom_enseigne"] or p["nom_societe"] or "").strip(),
                     "siret": siret if len(siret) == 14 else None,
                     "len": float(p["longueur"] or 3), "wid": float(p["largeur"] or 1)})
    return rows, dropped


def group_rows(rows):
    """Rows of one venue: same company number or (nearly) the same full name, and close to each other.
    Café Gambetta, Le Gambetta and Twenty Gambetta are three places: generic words count here."""
    parent = list(range(len(rows)))

    def find(i):
        while parent[i] != i:
            parent[i] = i = parent[parent[i]]
        return i
    tree = STRtree([r["p"] for r in rows])
    for i, r in enumerate(rows):
        for j in tree.query(r["p"], "dwithin", 45):
            if j > i and find(i) != find(j):
                s = rows[j]
                if (r["siret"] and r["siret"] == s["siret"]) or full_ratio(r["name"], s["name"]) >= 0.9:
                    parent[find(j)] = find(i)
    groups = defaultdict(list)
    for i, r in enumerate(rows):
        groups[find(i)].append(r)
    out = []
    for g in groups.values():
        keep = []
        for r in g:                       # an old and a renewed permit for the same terrace
            if not any(r["type"] == k["type"] and r["p"].distance(k["p"]) < 1.0 and abs(r["len"] - k["len"]) < 1.5
                       for k in keep):
                keep.append(r)
        out.append(keep)
    return out


def main_terrace(rows):
    """The rows that the sample points stand on: the largest terrace plus the pieces of the same kind next to it."""
    pool = [r for r in rows if r["type"] != "closed"] or rows

    def score(rs):
        return sum(r["len"] * r["wid"] for r in rs) * (SUMMER_WEIGHT if rs[0]["season"] else 1)
    best, todo = None, list(pool)
    while todo:
        part = [todo.pop(0)]
        grew = True
        while grew:
            grew = False
            for r in list(todo):
                if any((r["type"], r["season"]) == (q["type"], q["season"]) and
                       r["p"].distance(q["p"]) <= (r["len"] + q["len"]) / 2 + 2.5 for q in part):
                    part.append(r)
                    todo.remove(r)
                    grew = True
        if best is None or score(part) > score(best):
            best = part
    return sorted(best, key=lambda r: -r["len"] * r["wid"])


def sample(ground, rows):
    """Five points over the total length of the rows, and the direction the façade faces."""
    total = sum(r["len"] for r in rows)
    pts, start = [], 0.0
    for r in rows:
        us = [(f * total - start) / r["len"] for f in FRACTIONS if start <= f * total < start + r["len"]]
        if us:
            pts += place_row(ground, r, us)
        start += r["len"]
    pts, moved, steps = repair(ground, pts, rows[0]["type"] == "parking")
    c = rows[0]["p"]
    solid = ground.solid(c)
    facing = None
    if not solid.is_empty and solid.distance(c) < 25:
        facing = round(bearing(c.x, c.y, *normal(solid, c))) % 360
    return pts, facing, moved, steps


# ---------------------------------------------------------------- OSM

def osm_elements():
    out = []
    for e in json.loads((DIR / "osm.json").read_text())["elements"]:
        t = e.get("tags", {})
        poly = None
        if e["type"] == "node":
            p = Point(TO_L93(e["lon"], e["lat"]))
        else:
            lines = []
            for m in ([e] if e["type"] == "way" else [m for m in e.get("members", []) if m.get("role") != "inner"]):
                xy = [TO_L93(q["lon"], q["lat"]) for q in m.get("geometry") or [] if q]
                if len(xy) > 1:
                    lines.append(LineString(xy))
            if not lines:
                continue
            ps = list(polygonize(unary_union(lines)))
            poly = unary_union(ps) if ps else None
            p = poly.centroid if poly is not None else unary_union(lines).centroid
        out.append({"id": f"{e['type']}/{e['id']}", "t": t, "p": p, "poly": poly, "name": t.get("name"),
                    "edited": (e.get("timestamp") or "")[:10]})
    return out


def osm_kind(t):
    a, shop, cuisine = t.get("amenity"), t.get("shop"), t.get("cuisine") or ""
    if a in ("cafe", "bar", "pub", "restaurant"):
        return a
    if a == "ice_cream" or shop in ("coffee", "tea") or re.search("coffee|bubble_tea|ice_cream", cuisine):
        return "cafe"
    if a in ("fast_food", "food_court"):
        return "restaurant"
    if a in ("biergarten", "nightclub"):
        return "bar"
    return "other"


def is_food(t):
    return t.get("amenity") in FOOD


def legal_name_only(rows, s):
    """The city list has the name of the company, and the register knows no other trade name."""
    trade = [e for e in [s.get("nom_commercial"), *(s.get("enseignes") or [])]
             if e and similarity(e, s.get("company") or "") < 0.85]
    return not trade and similarity(rows[0]["name"], s.get("company") or "") >= 0.85


def newer_tenant(rows, o, sirene):
    """True if the company of the permit opened after the last edit of the OSM object: OSM shows the old tenant."""
    found = [s for s in (sirene.get(r["siret"] or "") for r in rows) if s and s.get("open") == "A" and s.get("start")]
    if not found or not o["edited"]:
        return False
    s = max(found, key=lambda v: v["start"])
    return s["start"] > o["edited"] and not (legal_name_only(rows, s) and s["start"] < "2022")


def other_number(rows, o):
    a = numbers(o["t"].get("addr:housenumber") or o["t"].get("contact:housenumber"))
    b = set().union(*(numbers(r["addr"]) for r in rows))
    return bool(a and b and not a & b)


def match(groups, osm, sirene, ruled):
    """One OSM object per city venue at most, and the other way round.

    ruled: {group: osm id or None} from overrides.json. Returns ({group: (osm index, how)}, ids of old tenants)."""
    cand = [i for i, o in enumerate(osm) if o["name"] and (
        is_food(o["t"]) or o["t"].get("shop") or o["t"].get("amenity") in OTHER or o["t"].get("tourism"))]
    tree = STRtree([osm[i]["p"] for i in cand])
    pairs, close, old_here = [], defaultdict(list), set()
    for gi, rows in enumerate(groups):
        names, sirets = set(), {r["siret"] for r in rows} - {None}
        for r in rows:
            s = sirene.get(r["siret"] or "", {})
            names |= {r["name"], *re.split(r"//|\(|\)", r["name"]), s.get("nom_commercial"), *(s.get("enseignes") or [])}
            names.add(s.get("company"))
        names = [n for n in names if n and n.strip()]
        here = {(split_address(r["addr"])[0], street_key(split_address(r["addr"])[2])) for r in rows}
        near = {int(k) for r in rows for k in tree.query(r["p"], "dwithin", 45)}
        for k in near:
            o = osm[cand[k]]
            d = min(o["p"].distance(r["p"]) for r in rows)
            sim = max((similarity(n, m) for n in names
                       for m in (o["name"], o["t"].get("old_name"), o["t"].get("alt_name")) if m), default=0)
            bonus = 0.05 if is_food(o["t"]) else 0
            if o["t"].get("ref:FR:SIRET", "").replace(" ", "") in sirets:
                pairs.append((2.0, gi, cand[k], "siret"))
            elif sim >= 0.78 or (sim >= 0.62 and d < 20):
                pairs.append((sim - d / 100 + bonus, gi, cand[k], "name"))
            if is_food(o["t"]):
                same = (split_address(o["t"].get("addr:housenumber", "") + " ")[0],
                        street_key(o["t"].get("addr:street") or o["t"].get("contact:street"))) in here
                if d < 9 and (same or not o["t"].get("addr:housenumber")) and newer_tenant(rows, o, sirene):
                    old_here.add(o["id"])
                if (same or d < 9) and d < 12 and not other_number(rows, o):
                    close[gi].append((cand[k], same, d))
    index = {o["id"]: i for i, o in enumerate(osm)}
    got = {gi: (index[i], "override") for gi, i in ruled.items() if i in index}
    used = {oi for oi, _ in got.values()}
    stale = set()
    for score, gi, oi, how in sorted(pairs, reverse=True, key=lambda v: v[0]):
        if gi not in got and gi not in ruled and oi not in used:
            got[gi] = (oi, how)
            used.add(oi)
    # same place, other name: take it only when it is the only possibility on both sides
    claims = defaultdict(list)
    for gi, cs in close.items():
        if gi not in got and gi not in ruled:
            cs = [c for c in cs if c[0] not in used]
            best = [c for c in cs if c[1]] or cs
            if len(best) == 1:
                claims[best[0][0]].append(gi)
    for oi, gs in claims.items():
        if len(gs) == 1 and newer_tenant(groups[gs[0]], osm[oi], sirene):
            stale.add(osm[oi]["id"])
        elif len(gs) == 1:
            got[gs[0]] = (oi, "place")
    # the old tenant of a permit that has no match at all must not come back as a venue of its own
    return got, stale | (old_here - {osm[oi]["id"] for oi, _ in got.values()})


# ---------------------------------------------------------------- what is food and drink

NAME_KIND = [("cafe", r"cafe|caffe|coffee|coffe\b|salon de the|\btea\b|espresso|torref"),
             ("bar", r"\bbar\b|\bpub\b|biere|\bbrew|cave a |wine|cocktail|taproom|rhum|\brum\b"),
             ("restaurant", r"restaurant|resto|brasserie|bistro|pizz|burger|sushi|kebab|grill|cantine|creperie|"
                            r"trattoria|ramen|couscous|traiteur|kitchen|cuisine|auberge|table|bao|raviol|canteen|"
                            r"tacos|poke|thai|pho\b|noodle|gourmet|bouillon|snack|rotisserie")]


FRENCH = {"french", "coffee_shop", "regional", "brasserie", "bistro", "bistrot", "local", "sandwich", "salad"}
NOT_CAFE = r"pizz|sushi|burger|kebab|thai|ramen|couscous|hotel|traiteur|boulanger|cave|wine|\bvin"

NO_FOOD = r"cordonnerie|concept store|bureau|coiff|librairie|galerie|institut|beauty|fleur"


def by_name(name):
    n = plain(name)
    return next((k for k, rx in NAME_KIND if re.search(rx, n)), None)


def kind_without_osm(name, naf, types=()):
    """Kind of a venue without OSM match, from its activity code and name; None = not food or drink."""
    n = by_name(name)
    naf = naf or ""
    if naf.startswith("47.26"):
        return n or "cafe"                                # tobacconist with tables: café-tabac
    if naf.startswith("56.3"):
        return n or "bar"
    if naf.startswith("56."):
        if re.search(NO_FOOD, plain(name)) and not n:
            return None
        return n if n in ("cafe", "bar") else "restaurant"
    if naf.startswith(("10.71", "55.1", "47.24")):
        return n or "other"                               # bakeries and hotels with tables outside
    if not naf or naf[:2] in ("64", "68", "70", "82"):
        return n or (None if re.search(NO_FOOD, plain(name)) else "other")   # holding or no number
    if naf[:2] in ("10", "47", "90") and {"parking", "closed"} & set(types):
        return n or "other"                               # shops do not get a glazed or kerbside terrace
    return n


def opens_early(hours):
    """Some opening time from 5:00 to 9:00."""
    return any(5 <= int(h) < 9 or (int(h), m) == (9, "00")
               for h, m in re.findall(r"(?:^|[\s,])(\d\d):(\d\d)\s*-", hours or ""))


def also_cafe(v, t, naf):
    """True for a bar or restaurant that somebody who looks for a café expects to find."""
    if v["kind"] not in ("bar", "pub", "restaurant") or t.get("amenity") in ("fast_food", "nightclub"):
        return False
    if re.search(r"\bcafe\b|\bcaffe\b|\bcoffee", plain(v["name"])):
        return True
    cuisine = set(re.split(r"[;,]\s*", t.get("cuisine") or "")) - {""}
    if not t or not cuisine <= FRENCH or re.search(NOT_CAFE, plain(v["name"])):
        return False
    h = t.get("opening_hours")
    return opens_early(h) or (not h and v["kind"] == "restaurant" and (naf or "").startswith("56.30"))


def display_name(rows, s, accents):
    """Trade name in normal case. None if the list only has the name of a private person."""
    raw = Counter(r["name"] for r in rows).most_common(1)[0][0]
    raw = raw.split("//")[-1].strip()
    raw = re.sub(r"^(SARL|SAS|SASU|EURL|SNC|SOCIETE|SOCIÉTÉ)\s+|\s+(SARL|SAS|SASU|EURL|SNC)$", "", raw, flags=re.I)
    company = set(words(re.sub(r"\(.*", "", s.get("company") or "")))
    w = words(raw)
    looks = len(w) in (2, 3) and not by_name(raw) and not set(w) & (LOWER - {"y"})
    if s.get("sole_trader"):                              # the register hides some names: company is empty then
        person = set(w) <= company if company else looks
    else:
        person = not s and looks and not any(v in accents.map for v in w)
    if person or not raw:
        for alt in [s.get("nom_commercial"), *(s.get("enseignes") or [])]:
            if alt and not set(words(alt)) <= company:
                return accents.title(alt)
        return None
    return accents.title(raw)


KIND_LABEL = {"cafe": "Café", "bar": "Bar", "pub": "Pub", "restaurant": "Restaurant", "other": "Terrasse"}


def nice_address(ground, addr, accents):
    num, suffix, street = split_address(addr)
    street = re.sub(r"\s+\d{5}.*$", "", street)
    name = ground.street_names.get(street_key(street))
    if not name:
        name = accents.title(street)
        name = name[:1].lower() + name[1:]
    if len(suffix) == 1:
        num, suffix = num + suffix.upper(), ""             # 10V place de la Bastille
    return " ".join(v for v in (num, suffix, name) if v)


# ---------------------------------------------------------------- OSM-only venues

def osm_terrace(ground, o):
    """Default terrace in front of the street façade nearest to the OSM point; the street of the address wins."""
    p, t = o["p"], o["t"]
    seat = t.get("outdoor_seating")
    kind, season, wid = "open", None, DEFAULT_WID
    if seat == "parklet":
        kind, wid = "parking", 1.7
    elif seat == "summer":
        kind, season = "summer", SUMMER
    solid = ground.solid(p)
    if solid.is_empty:
        return None
    if solid.distance(p) > 2.5:                           # mapped at the terrace itself, or a kiosk
        c = p
        if ground.in_building(c, 0.3):
            return None
    else:
        # façade = border of the solid mass that touches public ground
        public = ground.walk.near(p, 40)
        geoms = ground.street_geoms.get(street_key(t.get("addr:street") or ""), [])
        geoms = [g for g in geoms if g.distance(p) < 25]
        edge = solid.boundary
        front = None
        if geoms:
            front = edge.intersection(unary_union(geoms).buffer(1.0))
        if front is None or front.is_empty or front.distance(p) > 25:
            pub = public + [g for _, g in ground.streets if g.distance(p) < 30]
            front = edge.intersection(unary_union(pub).buffer(1.0)) if pub else edge
        if front.is_empty or front.distance(p) > 30:
            return None
        q = nearest_points(front, p)[0]
        c = along(solid, q, max(wid / 2, MIN_D), [0])[0]
        if kind == "parking":
            k = kerb(ground, c, solid)
            if k is not None:
                nx, ny = normal(solid, c)
                q = nearest_points(k, c)[0]
                c = Point(q.x + nx, q.y + ny)
    return {"type": kind, "season": season, "p": c, "len": DEFAULT_LEN, "wid": wid}


# ---------------------------------------------------------------- squares

def spread(area, n=5):
    """n points spread evenly over an area: centres of n equal parts (k-means on a fine grid)."""
    x0, y0, x1, y1 = area.bounds
    step = max(1.0, math.sqrt(area.area) / 60)
    gx, gy = np.meshgrid(np.arange(x0 + step / 2, x1, step), np.arange(y0 + step / 2, y1, step))
    xy = np.c_[gx.ravel(), gy.ravel()]
    xy = xy[contains_xy(area, xy[:, 0], xy[:, 1])]
    return spread_xy(xy, n) if len(xy) >= n else None


def spread_xy(xy, n=5, limit=6000):
    if len(xy) > limit:
        xy = xy[np.linspace(0, len(xy) - 1, limit).astype(int)]
    c = [xy[np.argmin(((xy - xy.mean(0)) ** 2).sum(1))]]
    while len(c) < n:
        c.append(xy[np.argmax(np.min([((xy - q) ** 2).sum(1) for q in c], axis=0))])
    c = np.array(c)
    for _ in range(30):
        lab = np.argmin(((xy[:, None] - c[None]) ** 2).sum(2), axis=1)
        c = np.array([xy[lab == k].mean(0) if (lab == k).any() else c[k] for k in range(n)])
    return [tuple(xy[np.argmin(((xy - q) ** 2).sum(1))]) for q in c]       # snap into the area


def squares(ground, osm, districts):
    arr = {int(c[-2:]) for c in config.ARRONDISSEMENTS}
    todo = {}
    for p, g in ground.streets:
        if plain(p["typvoie"] or "") in {plain(s) for s in SQUARE_TYPES}:
            mine = {int(re.sub(r"\D", "", a)) for a in p["arrdt"] or []} & arr
            if mine:
                todo[street_key(p["typo_min"])] = [p["typo_min"], g, mine, f"s{p['id']}", None]
    for o in osm:
        t = o["t"]
        if o["poly"] is None or not o["name"]:
            continue
        typ = words(o["name"])[0]
        if t.get("place") == "square" or (t.get("highway") == "pedestrian" and typ in
                                          ("place", "esplanade", "parvis", "mail", "promenade", "terrasse")):
            k = street_key(o["name"])
            if k in todo:
                todo[k][4] = todo[k][4] or o["id"]
            else:
                mine = {int(c[-2:]) for c, d in districts.items() if d.intersects(o["poly"])}
                if mine:
                    todo[k] = [o["name"], o["poly"], mine, "s" + o["id"].replace("/", ""), o["id"]]
    ped = [o["poly"] for o in osm if o["poly"] is not None and o["t"].get("highway") == "pedestrian"]
    out, skipped = [], []
    for name, g, mine, vid, oid in todo.values():
        walk = unary_union([w for w in ground.open.near(g) + ped if w.intersects(g)])
        solid = unary_union(ground.blocks.near(g, 5) + ground.buildings.near(g, 5)).buffer(1.5)
        if plain(name) in NO_SQUARE:
            continue
        area = walk.intersection(g).difference(solid)
        area = area.buffer(-2.5).buffer(2.3)              # pavements under 5 m are no square
        if area.area < SQUARE_MIN_M2:
            skipped.append((name, round(area.area)))
            continue
        parts = [q for q in getattr(area, "geoms", [area]) if q.area >= max(60, 0.08 * area.area)]
        pts = spread(unary_union(parts)) if parts else None
        if pts:
            m = Point(np.mean(pts, axis=0))
            a = min(mine, key=lambda k: districts[f"751{k:02d}"].distance(m))
            out.append({"id": vid, "name": name[0].upper() + name[1:], "kind": "square", "arr": a, "osm": oid,
                        "src": "both" if oid else "city", "terraces": [], "pts": pts, "area": area})
    # a named part of a larger square of the list (Esplanade André Tollet on Place de la République) is not repeated
    parts = {a["id"] for a in out for b in out if a is not b and a["area"].area < b["area"].area
             and a["area"].intersection(b["area"]).area > 0.7 * a["area"].area}
    skipped += [(a["name"], "part of a larger square") for a in out if a["id"] in parts]
    out = [a for a in out if a["id"] not in parts]
    return out, skipped


def parks(ground, osm, districts):
    """Public parks with enough ground that is open to the sky; the points stand on it."""
    from rasterio.features import rasterize
    from rasterio.transform import from_origin
    if ground.cls is None:
        raise SystemExit("parks need cls.npy: run the elevation steps first")
    g, res = ground.grid, ground.grid["res"]
    both = unary_union(list(districts.values()))
    wet = [o["poly"] for o in osm if o["poly"] is not None and
           (o["t"].get("natural") == "water" or o["t"].get("leisure") in ("pitch", "sports_centre", "swimming_pool"))]
    wet = Tree(wet)
    out, skipped = [], []
    for o in osm:
        t = o["t"]
        if (o["poly"] is None or not o["name"] or t.get("leisure") not in ("park", "garden")
                or t.get("access") in ("private", "no", "residents", "customers")
                or t.get("garden:type") in ("private", "residential", "community")
                or re.search(NO_PARK, plain(o["name"]))):
            continue
        area = o["poly"].intersection(both)
        if area.area < PARK_MIN_M2:
            continue
        x0, y0, x1, y1 = area.bounds
        c0, c1 = int((x0 - g["x0"]) / res), int((x1 - g["x0"]) / res) + 1
        r0, r1 = int((g["y1"] - y1) / res), int((g["y1"] - y0) / res) + 1
        put = dict(out_shape=(r1 - r0, c1 - c0), dtype="u1",
                   transform=from_origin(g["x0"] + c0 * res, g["y1"] - r0 * res, res, res))
        free = rasterize([area], **put).astype(bool) & (np.array(ground.cls[r0:r1, c0:c1]) == 0)
        block = wet.near(area) + ground.buildings.near(area)
        if block:
            free &= ~rasterize(block, **put).astype(bool)
        m2 = free.sum() * res * res
        if m2 < PARK_MIN_M2:
            skipped.append((o["name"], round(float(m2))))
            continue
        free = ndimage.binary_opening(free, np.ones((5, 5)))              # not a gap between two crowns
        if free.sum() * res * res < PARK_MIN_M2 / 4:
            skipped.append((o["name"], "only small gaps"))
            continue
        # keep off the edge where there is room: a point 1.5 m from the next tree or wall
        deep = ndimage.distance_transform_edt(np.pad(free, 1))[1:-1, 1:-1] * res > 1.5
        r, c = np.nonzero(deep if deep.sum() > 200 else free)
        pts = spread_xy(np.c_[g["x0"] + (c0 + c + .5) * res, g["y1"] - (r0 + r + .5) * res])
        a = min(districts, key=lambda k: districts[k].distance(Point(np.mean(pts, axis=0))))
        out.append({"id": "p" + o["id"].replace("/", ""), "name": o["name"], "kind": "park", "arr": int(a[-2:]),
                    "osm": o["id"], "hours": t.get("opening_hours"), "web": web(t), "src": "osm", "terraces": [],
                    "pts": pts, "free": round(float(m2))})
    return out, skipped


# ---------------------------------------------------------------- main

def web(t):
    u = t.get("website") or t.get("contact:website") or t.get("url")
    if not u:
        return None
    u = u.split(";")[0].strip()
    u = u if re.match(r"https?://", u) else "https://" + u
    return u if re.fullmatch(r"https?://[^\s\"'<>]+\.[^\s\"'<>]+", u) else None


def same_venue(v, w):
    d = v["main"][0]["p"].distance(w["main"][0]["p"])
    if plain(v["name"]) == plain(w["name"]):
        return d < 45

    def at(u):
        return {(split_address(r["addr"])[0], street_key(split_address(r["addr"])[2])) for r in u["rows"]}
    near = min(a["p"].distance(b["p"]) for a in v["rows"] for b in w["rows"])
    return bare(v["name"]) == bare(w["name"]) and near < 15 and bool(at(v) & at(w))


OVERRIDES = json.loads((config.ROOT / "pipeline" / "overrides.json").read_text())


def build():
    ground = Ground()
    districts = config.districts()
    sirene = json.loads((DIR / "sirene.json").read_text())
    osm = osm_elements()
    accents = Accents([o["name"] for o in osm] + [p["typo_min"] for p, _ in ground.streets])
    rows, dropped = city_rows(unary_union(list(districts.values())))
    groups = group_rows(rows)
    rules = [r | {"key": (plain(r["city"]), split_address(r["addr"])[0])} for r in OVERRIDES["city"]]
    rule = {}
    for gi, rs in enumerate(groups):
        for r in rules:
            if any((plain(q["name"]), split_address(q["addr"])[0]) == r["key"] for q in rs):
                rule[gi] = r
    unused = [r["city"] for r in rules if not any(r is q for q in rule.values())]
    if unused:
        print("overrides without a row in the city list:", unused)
    matched, stale = match(groups, osm, sirene, {gi: r["osm"] for gi, r in rule.items() if "osm" in r})
    stale |= {i for r in rule.values() for i in r.get("old_tenant", [])}
    stats = Counter(**dropped, city_rows=len(rows), city_groups=len(groups))
    venues, not_food, shops, moved = [], [], [], 0

    def info(rs):
        found = [sirene.get(r["siret"] or "") or {} for r in rs]
        return next((s for s in found if s.get("open") == "A"), found[0])

    for gi, rs in enumerate(groups):
        s, name = info(rs), rs[0]["name"]
        o, how = (osm[matched[gi][0]], matched[gi][1]) if gi in matched else (None, None)
        kind = osm_kind(o["t"]) if o and is_food(o["t"]) else kind_without_osm(name, s.get("naf"), {r["type"] for r in rs})
        if o and kind is None and (o["t"].get("shop") in ("coffee", "tea") or o["t"].get("amenity") in OTHER):
            kind = osm_kind(o["t"])
        if kind is None:
            not_food.append((name, s.get("naf"), o and o["name"]))
            shops.append((s, rs))
            continue
        main = main_terrace(rs)
        fix = rule.get(gi, {})
        shown = fix.get("name") or (o["name"] if o else display_name(rs, s, accents))
        kind = fix.get("kind") or (kind if o else OVERRIDES["kinds"].get(shown, kind))
        addr = nice_address(ground, main[0]["addr"], accents)
        key = rs[0]["siret"] or hashlib.md5(plain(rs[0]["name"] + rs[0]["addr"]).encode()).hexdigest()[:12]
        venues.append({"id": f"c{key}", "name": shown or f"{KIND_LABEL[kind]}, {addr}", "kind": kind, "addr": addr,
                       "arr": rs[0]["arr"], "rows": rs, "main": main, "o": o, "how": how, "fix": fix,
                       "closed": s.get("open") == "F" and not fix.get("unsure"),
                       "src": "both" if o else "city", "naf": s.get("naf"),
                       # the company closed after the last look of the OSM community
                       "unsure": fix.get("unsure") or bool(
                           o and s.get("open") == "F" and (s.get("closed_on") or "") > (o["edited"] or "9"))})

    # two permits on the same spot: the older owner is still in the list
    tree = STRtree([v["main"][0]["p"] for v in venues])
    drop = set()
    for i, v in enumerate(venues):
        for j in tree.query(v["main"][0]["p"], "dwithin", 2.0):
            if j > i and i not in drop and j not in drop:
                w = venues[j]
                rank = [(q["o"] is not None, not q["closed"], len(q["rows"])) for q in (v, w)]
                if v["main"][0]["type"] == w["main"][0]["type"]:
                    drop.add(j if rank[0] >= rank[1] else i)
    stats["same_spot_dropped"] = len(drop)
    stats["company_closed_no_osm_dropped"] = sum(
        v["closed"] and not v["o"] for i, v in enumerate(venues) if i not in drop)
    venues = [v for i, v in enumerate(venues) if i not in drop and not (v["closed"] and not v["o"])]

    # one business under an old and a new name in the city list: after the OSM match both have the same name
    venues.sort(key=lambda v: v["o"] is None)
    merged = []
    for v in venues:
        twin = next((w for w in merged if same_venue(w, v)), None)
        if twin:
            twin["rows"] = twin["rows"] + v["rows"]
            twin["main"] = main_terrace(twin["rows"])
            stats["same_name_merged"] += 1
        else:
            merged.append(v)
    venues = merged

    used = {v["o"]["id"] for v in venues if v["o"]} | stale
    no_place = []
    for o in osm:
        t = o["t"]
        extra = OVERRIDES["osm"].get(o["id"], {})
        if o["id"] in used or not o["name"] or (t.get("outdoor_seating") in SEATING_NO and not extra):
            continue
        if not (is_food(t) or t.get("shop") in SNACK_SHOPS or t.get("amenity") in OTHER):
            continue
        arr = next((int(c[-2:]) for c, d in districts.items() if d.contains(o["p"])), None)
        if arr is None:
            continue
        if any(plain(v["name"]) == plain(o["name"]) and v["main"][0]["p"].distance(o["p"]) < 45 for v in venues):
            continue                                       # mapped twice
        r = osm_terrace(ground, o)
        if r is None:
            no_place.append(o["name"])
            continue
        r.update(extra.get("terrace", {}))
        twin = [v for v in venues if v["src"] == "city" and v["main"][0]["p"].distance(r["p"]) < 5
                and "osm" not in v.get("fix", {}) and not other_number(v["rows"], o)]
        if len(twin) == 1 and is_food(t) and newer_tenant(twin[0]["rows"], o, sirene):
            continue
        if len(twin) == 1 and is_food(t):                  # a city venue without a match on the same spot
            twin[0].update(o=o, how="spot", src="both", name=o["name"], kind=osm_kind(t))
            continue
        # a shop by its activity code, but OSM says that it serves food or drink: take the city's terrace
        shop = next((rs for _, rs in shops if min(q["p"].distance(o["p"]) for q in rs) < 45
                     and similarity(rs[0]["name"], o["name"]) >= 0.85), None)
        if shop:
            key = shop[0]["siret"] or hashlib.md5(plain(shop[0]["name"] + shop[0]["addr"]).encode()).hexdigest()[:12]
            main = main_terrace(shop)
            venues.append({"id": f"c{key}", "name": o["name"], "kind": osm_kind(t), "arr": arr, "rows": shop,
                           "main": main, "addr": nice_address(ground, main[0]["addr"], accents), "o": o,
                           "how": "name", "src": "both"})
            continue
        street = t.get("addr:street") or t.get("contact:street")
        number = t.get("addr:housenumber") or t.get("contact:housenumber") or ""
        addr = nice_address(ground, f"{number} {street}".strip(), accents) if street else ground.street_at(r["p"])
        venues.append({"id": "o" + o["id"].replace("/", ""), "name": o["name"], "kind": osm_kind(t), "addr": addr,
                       "arr": arr, "rows": [r], "main": [r], "o": o, "how": "osm", "src": "osm"})

    no_cafe = {v["id"] for v in venues if plain(v["name"]) in {plain(n) for n in OVERRIDES["not_also_cafe"]}}
    seen = Counter()
    out, points, steps = [], [], {}
    for v in sorted(venues, key=lambda v: v["id"]):
        seen[v["id"]] += 1
        if seen[v["id"]] > 1:                              # one company number, two places
            v["id"] += "-" + hashlib.md5(plain(v["addr"]).encode()).hexdigest()[:4]
        pts, facing, m, st = sample(ground, v["main"])
        moved += m
        steps[v["id"]] = st
        t = v["o"]["t"] if v["o"] else {}
        out.append({"id": v["id"], "name": v["name"], "kind": v["kind"], "addr": v["addr"], "arr": v["arr"],
                    "terraces": [{"type": r["type"], "len": round(r["len"], 1), "wid": round(r["wid"], 1),
                                  **({"season": r["season"]} if r["season"] else {})}
                                 for r in v["main"] + [r for r in v["rows"] if r not in v["main"]]],
                    "facing": facing, "also": ["cafe"] if also_cafe(v, t, v.get("naf")) and v["id"] not in no_cafe else None,
                    "unsure": True if v.get("unsure") else None, "hours": t.get("opening_hours"), "osm": v["o"] and v["o"]["id"],
                    "web": web(t), "src": v["src"]})
        points.append(pts)
        stats["match_" + (v["how"] or "none")] += 1
        stats["main_" + v["main"][0]["type"]] += 1
    sq, skipped = squares(ground, osm, districts)
    for s in sorted(sq, key=lambda s: s["id"]):
        points.append(s.pop("pts"))
        s.pop("area")
        out.append(s)
    pk, no_park = parks(ground, osm, districts)
    for s in sorted(pk, key=lambda s: s["id"]):
        points.append(s.pop("pts"))
        out.append(s)
    for v, pts in zip(out, points):
        mean = np.mean(pts, axis=0)
        x, y = min(pts, key=lambda q: (q[0] - mean[0]) ** 2 + (q[1] - mean[1]) ** 2)
        lon, lat = TO_WGS(x, y)
        v["lat"], v["lon"] = round(lat, 6), round(lon, 6)
    stats["points_moved"] = moved
    st = np.array(list(steps.values()))
    print("step off the façade: none %.1f%%, up to 1 m %.1f%%, more %.1f%%, no clear place %.1f%%" % tuple(
        100 * np.mean(k) for k in (st == 0, (st > 0) & (st <= 1), st > 1, np.isnan(st))))
    order = ("id", "name", "kind", "lat", "lon", "addr", "arr", "terraces", "facing", "also", "unsure", "hours", "osm", "web",
             "src")
    out = [{k: v[k] for k in order if v.get(k) is not None} for v in out]
    return out, points, districts, stats, {"not_food": not_food, "squares_skipped": skipped, "no_place": no_place, "parks_skipped": no_park,
                                            "parks": [(s["name"], s["free"]) for s in pk],
                                            "far_steps": {k: v for k, v in steps.items() if sum(not x <= 1.5 for x in v) >= 2}}


def main():
    venues, points, districts, stats, notes = build()
    # Short public ids, without the company number. The first letter was the kind when the venue came into the list:
    # it stays when the kind is corrected, so that shared links keep working.
    file = config.DOCS_DATA / "venues.json"
    old = {v["id"][1:]: v["id"] for v in json.loads(file.read_text())["venues"]} if file.exists() else {}
    for v in venues:
        h = hashlib.md5(v["id"].encode()).hexdigest()[:8]
        v["id"] = old.get(h, v["kind"][0] + h)
    areas = []
    for c, d in districts.items():
        w, s, e, n = xy_transform(TO_WGS, d).bounds
        line = max(getattr(d, "geoms", [d]), key=lambda g: g.area).simplify(5).exterior.coords
        areas.append({"id": c, "name": f"{int(c[-2:])}e", "bbox": [round(v, 5) for v in (w, s, e, n)],
                      "ring": [[round(q, 5) for q in TO_WGS(*xy[:2])] for xy in line]})
    union = unary_union([d.buffer(2) for d in districts.values()]).buffer(-2).simplify(5)     # outer edge only
    edge = [[[round(q, 5) for q in TO_WGS(*xy[:2])] for xy in g.exterior.coords] for g in getattr(union, "geoms", [union])]
    data = {"generated": dt.date.today().isoformat(), "areas": areas, "outline": edge, "venues": venues}
    file.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")))
    config.VENUE_POINTS.write_text(json.dumps(
        [{"id": v["id"], "points": [[round(x, 2), round(y, 2)] for x, y in p]} for v, p in zip(venues, points)]))
    from .horizon import id_hash                          # late: loads numba
    # The sample points for the 3D view, loaded only there: metres east and north (true) of lat/lon of the venue.
    rel = []
    for v, p in zip(venues, points):
        ll = [TO_WGS(x, y) for x, y in p]
        rel.append([[round(math.radians(lon - v["lon"]) * 6371000 * math.cos(math.radians(v["lat"])), 1),
                     round(math.radians(lat - v["lat"]) * 6371000, 1)] for lon, lat in ll])
    (config.DOCS_DATA / "points.json").write_text(json.dumps(
        {"ids": id_hash(v["id"] for v in venues), "points": rel}, separators=(",", ":")))
    print(len(venues), "venues", dict(stats))
    print("also café", sum("also" in v for v in venues), " unsure", sum("unsure" in v for v in venues))
    for k in ("kind", "src", "arr"):
        print(k, dict(Counter(v[k] for v in venues)))
    (DIR / "notes.json").write_text(json.dumps(notes, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
