"""Download the other photo vintages. Flight dates come from IGN's mosaic graph (WFS)."""
from concurrent.futures import ThreadPoolExecutor
from areas import AREAS, photo
# tag: (layer, flight date in the mosaic graph for these areas)
VINTAGES = {
    "hr": ("HR.ORTHOIMAGERY.ORTHOPHOTOS", "2024-08-27"),
    "2021": ("ORTHOIMAGERY.ORTHOPHOTOS2021", "2021-09-06"),
    "2018": ("ORTHOIMAGERY.ORTHOPHOTOS2018", "2018-08-03"),
    "2014": ("ORTHOIMAGERY.ORTHOPHOTOS2014", "2014-05-17"),   # or 05-19, by strip
}
if __name__ == "__main__":
    with ThreadPoolExecutor(6) as ex:
        for r in [ex.submit(photo, a, VINTAGES[t][0], t) for t in VINTAGES for a in AREAS]:
            print(r.result().shape)
