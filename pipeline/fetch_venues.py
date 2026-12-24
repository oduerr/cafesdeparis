"""Download the raw data for the venues: city terraces, OSM, street plan of the city.

Run: .venv/bin/python -m pipeline.fetch_venues [--force]
Files go to data/raw/venues/; a file that exists is not downloaded again.
"""
import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import requests
from pyproj import Transformer

from . import config

DIR = config.RAW / "venues"
UA = {"User-Agent": "terrace-sun-pipeline/1.0"}
CITY = "https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/{}/exports/geojson"
OVERPASS = "https://overpass.openstreetmap.fr/api/interpreter"
SIRENE = "https://recherche-entreprises.api.gouv.fr/search"
WFS = "https://data.geopf.fr/wfs/ows"
MARGIN_M = 300   # squares on the border reach into the next district

# file name -> (dataset of opendata.paris.fr, geometry column)
CITY_LAYERS = {
    "pavement": ("plan-de-voirie-trottoirs-emprises", "geo_shape"),
    "blocks": ("plan-de-voirie-emprises-ilots-prives", "geo_shape"),
    "medians": ("plan-de-voirie-terre-pleins", "geo_shape"),
    "mixed": ("plan-de-voirie-aires-mixtes-vehicules-et-pietons", "geo_shape"),
    "green": ("plan-de-voirie-emprises-espaces-verts", "geo_shape"),
    "streets": ("denominations-emprises-voies-actuelles", "geo_shape"),
}


def bbox_l93():
    b = [p.bounds for p in config.districts().values()]
    return (min(v[0] for v in b) - MARGIN_M, min(v[1] for v in b) - MARGIN_M,
            max(v[2] for v in b) + MARGIN_M, max(v[3] for v in b) + MARGIN_M)


def bbox_wgs():
    t = Transformer.from_crs(config.CRS, "EPSG:4326", always_xy=True)
    return t.transform_bounds(*bbox_l93())


def _save(path, data):
    json.loads(data)                       # refuse truncated or HTML answers
    tmp = path.with_suffix(".tmp")
    tmp.write_bytes(data)
    tmp.replace(path)


def _try(fn, tries=3):
    for k in range(tries):
        try:
            return fn()
        except (requests.RequestException, ValueError):
            if k == tries - 1:
                raise
            time.sleep(5 * (k + 1))


def city_terraces(path):
    codes = ",".join(f'"75{c[2:]}"' for c in config.ARRONDISSEMENTS)
    codes = codes.replace('"751', '"750')  # INSEE 75111 -> postcode 75011
    r = requests.get(CITY.format("terrasses-autorisations"), headers=UA, timeout=120,
                     params={"where": f"arrondissement in ({codes})"})
    r.raise_for_status()
    _save(path, r.content)


def city_layer(path, dataset, geom):
    w, s, e, n = bbox_wgs()
    r = requests.get(CITY.format(dataset), headers=UA, timeout=300,
                     params={"where": f"in_bbox({geom},{s},{w},{n},{e})"})
    r.raise_for_status()
    _save(path, r.content)


def overpass(path, query):
    r = requests.post(OVERPASS, data={"data": query}, headers=UA, timeout=300)
    r.raise_for_status()
    _save(path, r.content)


def osm_venues(path):
    areas = "".join(f'area["ref:INSEE"="{c}"]["boundary"="administrative"];' for c in config.ARRONDISSEMENTS)
    overpass(path, f"""[out:json][timeout:170];({areas})->.z;(
 nwr["amenity"~"^(cafe|bar|pub|restaurant|fast_food|ice_cream|biergarten|nightclub|food_court|theatre|arts_centre|cinema|social_centre|community_centre)$"](area.z);
 nwr["shop"](area.z);
 nwr["outdoor_seating"](area.z);
 nwr["place"="square"](area.z);
 way["highway"="pedestrian"](area.z);
 relation["highway"="pedestrian"](area.z);
 nwr["tourism"~"^(hotel|hostel)$"](area.z);
 nwr["leisure"~"^(park|garden|outdoor_seating)$"]["name"](area.z);
 nwr["natural"="water"](area.z);
 nwr["leisure"~"^(pitch|sports_centre|swimming_pool)$"](area.z);
);out meta geom;""")                                      # meta: date of the last edit


def sirene(path, terraces):
    """Company register (activity code, trade names, open or closed) for every SIRET of the terrace list.
    The API allows about 7 requests a second; the answer is saved now and then, so a stop loses little."""
    old = json.loads(path.read_text()) if path.exists() else {}
    want = {str(f["properties"]["siret"] or "").strip() for f in json.loads(terraces.read_text())["features"]}
    todo = sorted(s for s in want if len(s) == 14 and s.isdigit() and "start" not in old.get(s, {"start": None} if s in old and not old[s] else {}))

    def one(siret):
        for k in range(5):
            t = time.time()
            try:
                r = requests.get(SIRENE, params={"q": siret, "per_page": 1}, headers=UA, timeout=30)
                if r.status_code == 200:
                    time.sleep(max(0, 0.65 - (time.time() - t)))
                    return siret, r.json()["results"]
            except requests.RequestException:
                pass
            time.sleep(3 * (k + 1))
        return siret, None

    with ThreadPoolExecutor(4) as ex:
        for i, (siret, res) in enumerate(ex.map(one, todo)):
            if res is None:
                continue
            if not res:
                old[siret] = {}
                continue
            u = res[0]
            est = next((e for e in u.get("matching_etablissements") or [] if e["siret"] == siret),
                       u["siege"] if u["siege"]["siret"] == siret else {})
            old[siret] = {
                "naf": est.get("activite_principale") or u.get("activite_principale"),
                "enseignes": est.get("liste_enseignes"), "nom_commercial": est.get("nom_commercial"),
                "sole_trader": u.get("nature_juridique") == "1000",
                "company": u.get("nom_raison_sociale"),
                "start": est.get("date_debut_activite") or est.get("date_creation"),
                "open": est.get("etat_administratif"), "closed_on": est.get("date_fermeture"),
                "lat": est.get("latitude"), "lon": est.get("longitude"), "address": est.get("adresse")}
            if i % 200 == 199:
                _save(path, json.dumps(old, ensure_ascii=False).encode())
    _save(path, json.dumps(old, ensure_ascii=False).encode())


def buildings(path, wait=240):
    """The elevation step writes this file for a larger area; get our own copy only if it does not come."""
    for _ in range(wait // 10):
        if config.BUILDINGS.exists():
            return
        time.sleep(10)
    x0, y0, x1, y1 = bbox_l93()
    feats, start = {}, 0
    while True:
        r = requests.get(WFS, headers=UA, timeout=120, params={
            "SERVICE": "WFS", "VERSION": "2.0.0", "REQUEST": "GetFeature", "TYPENAMES": "BDTOPO_V3:batiment",
            "OUTPUTFORMAT": "application/json", "SRSNAME": config.CRS, "COUNT": 5000, "STARTINDEX": start,
            "SORTBY": "cleabs", "BBOX": f"{x0},{y0},{x1},{y1},{config.CRS}"})
        r.raise_for_status()
        page = r.json()["features"]
        feats.update((f["id"], f) for f in page)
        if len(page) < 5000:
            break
        start += 5000
    _save(path, json.dumps({"type": "FeatureCollection", "features": list(feats.values())}).encode())


def main(force=False):
    DIR.mkdir(parents=True, exist_ok=True)
    jobs = {"city": city_terraces, "osm": osm_venues, "buildings_own": buildings}
    for name, (ds, geom) in CITY_LAYERS.items():
        jobs[name] = lambda p, ds=ds, geom=geom: city_layer(p, ds, geom)

    def run(item):
        name, fn = item
        path = DIR / f"{name}.json"
        t = time.time()
        if force or not path.exists():
            _try(lambda: fn(path))
        size = path.stat().st_size / 1e6 if path.exists() else 0
        print(f"{name:14s} {size:7.1f} MB  {time.time() - t:5.0f} s", flush=True)

    # one Overpass request at a time, four for the city portal
    osm = [(k, v) for k, v in jobs.items() if k.startswith("osm")]
    rest = [(k, v) for k, v in jobs.items() if not k.startswith("osm")]
    with ThreadPoolExecutor(5) as ex:
        a = ex.submit(lambda: [run(i) for i in osm])
        list(ex.map(run, rest))
        a.result()
    t = time.time()
    sirene(DIR / "sirene.json", DIR / "city.json")
    print(f"sirene         {time.time() - t:5.0f} s")


if __name__ == "__main__":
    main("--force" in sys.argv)
