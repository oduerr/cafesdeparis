"""Download the IGN BD TOPO buildings of the raster extent (EPSG:2154) to one GeoJSON file."""
import json

import requests

from . import config as C

URL = "https://data.geopf.fr/wfs/ows"
PAGE = 5000


def main():
    features, seen = [], set()
    while True:
        r = requests.get(URL, timeout=120, params=dict(
            SERVICE="WFS", VERSION="2.0.0", REQUEST="GetFeature", TYPENAMES="BDTOPO_V3:batiment",
            OUTPUTFORMAT="application/json", SRSNAME=C.CRS, SORTBY="cleabs", COUNT=PAGE, STARTINDEX=len(features),
            BBOX=",".join(map(str, C.extent())) + "," + C.CRS))
        r.raise_for_status()
        d = r.json()
        features += d["features"]
        seen |= {f["properties"]["cleabs"] for f in d["features"]}
        total = d.get("numberMatched") or d.get("totalFeatures")
        print(f"{len(features)} of {total}")
        if not d["features"] or len(features) >= total:
            break
    if len(seen) != len(features):
        raise SystemExit(f"{len(features) - len(seen)} buildings came twice: paging is not stable")
    out = dict(type="FeatureCollection", crs=dict(type="name", properties=dict(name="urn:ogc:def:crs:EPSG::2154")),
               features=features)
    C.BUILDINGS.write_text(json.dumps(out))
    nul = sum(f["properties"]["hauteur"] is None for f in features)
    print(f"{len(features)} buildings written, {nul} without a height")


if __name__ == "__main__":
    main()
