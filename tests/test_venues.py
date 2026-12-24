"""Checks of the published venue list. Run: .venv/bin/python -m pytest tests/test_venues.py"""
import json
import re
from functools import cache

import numpy as np
import pytest
from pyproj import Transformer
from shapely import STRtree, points as to_points, unary_union
from shapely.geometry import shape

from pipeline import config
from pipeline.venues import Accents, bare, bearing, numbers, opens_early, similarity, split_address

VENUES = config.DOCS_DATA / "venues.json"
pytestmark = pytest.mark.skipif(not (VENUES.exists() and config.VENUE_POINTS.exists()), reason="venues not built")
KINDS = {"cafe", "bar", "pub", "restaurant", "other", "square", "park"}
AREAS = {"square", "park"}
TYPES = {"open", "closed", "summer", "counter", "parking"}


@cache
def data():
    return json.loads(VENUES.read_text(encoding="utf-8"))


def venues():
    return data()["venues"]


@cache
def pts():
    return np.array([p["points"] for p in json.loads(config.VENUE_POINTS.read_text())], float)


def test_schema():
    assert re.fullmatch(r"\d{4}-\d\d-\d\d", data()["generated"])
    assert [a["id"] for a in data()["areas"]] == list(config.ARRONDISSEMENTS)
    arrs = {int(c[-2:]) for c in config.ARRONDISSEMENTS}
    for v in venues():
        assert v["name"].strip() and v["kind"] in KINDS and v["src"] in {"city", "osm", "both"} and v["arr"] in arrs, v
        assert None not in v.values()
        assert v["kind"] in AREAS and not v["terraces"] or v["terraces"] and v["addr"], v
        assert v.get("also") in (None, ["cafe"]) and not (v.get("also") and v["kind"] in AREAS | {"cafe"}), v
        assert v.get("unsure") in (None, True)
        assert 0 <= v.get("facing", 0) < 360
        assert re.fullmatch(r"(node|way|relation)/\d+", v.get("osm", "node/1"))
        assert v.get("web", "http").startswith("http")
        for t in v["terraces"]:
            assert t["type"] in TYPES and 0 < t["len"] < 40 and 0 < t["wid"] < 20, v
            assert t.get("season") in (None, [4, 10])
            assert t["type"] != "summer" or t["season"]


def test_ids_and_order():
    ids = [v["id"] for v in venues()]
    assert len(set(ids)) == len(ids) > 1000
    assert ids == [p["id"] for p in json.loads(config.VENUE_POINTS.read_text())]
    assert pts().shape == (len(ids), config.N_POINTS, 2)


def test_every_venue_in_its_district():
    d = config.districts()
    to_l93 = Transformer.from_crs("EPSG:4326", config.CRS, always_xy=True)
    x, y = to_l93.transform([v["lon"] for v in venues()], [v["lat"] for v in venues()])
    both = unary_union(list(d.values()))
    for v, p, all5 in zip(venues(), to_points(np.c_[x, y]), pts()):
        # a border square (Bastille, République, Nation) is shared: its points may lie in the next district
        assert both.distance(p) <= (200 if v["kind"] == "square" else 5), v["name"]
        if v["kind"] not in AREAS:
            assert d[f"751{v['arr']:02d}"].distance(p) <= 25, v["name"]
        assert np.hypot(*(all5 - [p.x, p.y]).T).min() < 0.2, v["name"]     # lat/lon is one of the points


def test_points_outside_of_buildings():
    b = [shape(f["geometry"]) for f in json.loads(config.BUILDINGS.read_text())["features"]
         if f["properties"].get("etat_de_l_objet") != "En projet"]
    hit = STRtree(b).query(to_points(pts().reshape(-1, 2)), "within")[0]
    assert sorted({venues()[i // config.N_POINTS]["name"] for i in hit}) == []


def test_points_on_open_ground():
    if not (config.CLS.exists() and config.GRID.exists()):
        pytest.skip("no height raster")
    g, cls = json.loads(config.GRID.read_text()), np.load(config.CLS, mmap_mode="r")
    p = pts().reshape(-1, 2)
    c, r = ((p[:, 0] - g["x0"]) // g["res"]).astype(int), ((g["y1"] - p[:, 1]) // g["res"]).astype(int)
    assert ((r > 0) & (c > 0) & (r < g["height"]) & (c < g["width"])).all()
    assert (cls[r, c] == 1).mean() < 0.02


def test_spread():
    size = np.ptp(pts(), axis=1).max(1)
    assert size.min() > 0.4 and size[[v["kind"] not in AREAS for v in venues()]].max() < 60


def test_parks():
    parks = [(v, p) for v, p in zip(venues(), pts()) if v["kind"] == "park"]
    assert 30 <= len(parks) <= 60
    names = " ".join(v["name"] for v, _ in parks)
    assert "Belleville" in names and "TEP" not in names and "Petite Ceinture" not in names
    if config.CLS.exists() and config.GRID.exists():
        g, cls = json.loads(config.GRID.read_text()), np.load(config.CLS, mmap_mode="r")
        for v, p in parks:
            c, r = ((p[:, 0] - g["x0"]) // g["res"]).astype(int), ((g["y1"] - p[:, 1]) // g["res"]).astype(int)
            assert (cls[r, c] == 0).all(), v["name"]
            assert np.ptp(p, axis=0).max() > 10, v["name"]


def test_corrections():
    """Results of the audit of December 2026: stale OSM names, merge errors, kinds."""
    by = {}
    for v in venues():
        by.setdefault(v["name"], []).append(v)
    for gone in ("Les Tontons Bringueurs", "Le Houblon du Vin ème", "Lelagny", "Le Falstaff", "Fanie", "WePok",
                 "Café de l'Industrie", "Le Barbouquin", "Place de la Porte de Montreuil"):
        assert gone not in by, gone
    for name in ("Chez Hubert", "Ni Moi Ni Toi", "La Plaine", "Tabac du Soleil", "Samourïce", "Le Lagny", "Falstaff",
                 "Façon des boulangers", "La Place verte", "Café Gambetta"):
        assert len(by.get(name, [])) == 1, name
    assert by["Crudo"][0]["kind"] == "restaurant" and by["Aimer"][0]["kind"] == "bar"
    assert by["Ampelia"][0].get("unsure") and "osm" not in by["Chez Hubert"][0]
    assert by["Café Charbon"][0]["also"] == ["cafe"]


def test_accents():
    names = " ".join(v["name"] + " " + v.get("addr", "") for v in venues())
    assert "Ã" not in names and "\ufffd" not in names
    for w in ("Ménilmontant", "Café", "République", "à"):
        assert w in names
    assert not [v["name"] for v in venues() if re.search(r"'S\b", v["name"])]


def test_helpers():
    a = Accents(["Le Père Lachaise"])
    assert a.title("LE GALLIERE") == "Le Galliere"
    assert a.title("L ORANGE") == "L'Orange"
    assert a.title("CAFE DU PERE") == "Café du Père"
    assert a.title("SANDY'S BAR") == "Sandy's Bar"
    assert split_address("12BIS RUE DE LA CHINE")[:2] == ("12", "bis")
    assert similarity("CAFE JULIETTE", "Juliette") > 0.85 > 0.6 > similarity("Le Rallye", "Chez Prosper")
    assert bare("Le Lagny") == bare("Lelagny") and bare("Le Falstaff") == bare("Falstaff") != bare("Le Lagny")
    assert numbers("10-12") == {10, 11, 12} and numbers("12 bis rue X") == {12} and numbers("rue X") == set()
    assert opens_early("Mo-Fr 07:30-20:00") and opens_early("09:00-17:00") and not opens_early("Mo-Su 18:00-02:00")
    assert abs((bearing(654000, 6862000, 0, 1) + 180) % 360 - 180 + 0.45) < 0.1     # grid north is 0.45° west
