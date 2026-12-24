"""Synthetic scenes with a known answer."""
import math

import numpy as np
import pytest

from pipeline import config as C
from pipeline import awnings
from pipeline.horizon import compute_horizons, convergence, encode, id_hash, to_open_ground

N = 800                                              # 400 m x 400 m
GRID = dict(x0=655000.0, y1=6862400.0, res=0.5, width=N, height=N)
P = np.array([[655200.25, 6862200.25]])              # a cell centre in the middle
AZ = C.AZ0 + C.AZ_STEP * np.arange(C.N_AZ)
E = GRID["x0"] + (np.arange(N) + .5) * .5 - P[0, 0]                 # metres east of P, per column
S = (GRID["y1"] - (np.arange(N) + .5) * .5 - P[0, 1])[:, None]      # metres north of P, per row


def scene(height=0.0, label=1):
    """Flat ground at 50 m plus `height` (array or number); cells above 2 m get `label`."""
    h = np.broadcast_to(np.asarray(height, "f4"), (N, N))
    dtm = np.full((N, N), 50, "f4")
    return dtm + h, dtm, np.where(h > 2, label, 0).astype("u1")


def run(sc, conv=0.0, **kw):
    s, a = compute_horizons(P, *sc, GRID, conv=conv, **kw)
    return s[0], a[0]


def at(profile, az):
    return profile[int(round((az - C.AZ0) / C.AZ_STEP))]


def test_plane_is_open():
    s, a = run(scene())
    assert s.max() == a.max() == 0


@pytest.mark.parametrize("dist,height", [(3, 20), (15, 20), (100, 30)])
def test_wall_in_the_south(dist, height):
    s, a = run(scene(np.where(S <= -dist, height, 0)))
    for az in (130, 180, 220):
        # raster and step may place the wall 0.3 m too near or 0.6 m too far (measured at a right angle to it)
        cos = math.cos(math.radians(az - 180))
        lo, hi = (math.degrees(math.atan((height - 1.2) * cos / q)) for q in (dist + .6, dist - .3))
        assert lo <= at(s, az) <= hi
    assert at(s, 60) == at(s, 90) == 0
    assert np.array_equal(s, a)


def test_facade_behind_the_seat_counts():
    """Wall 0.5 m behind the guest: must not vanish in the skipped first metre."""
    s, _ = run(scene(np.where(E <= -0.5, 18, 0)))
    assert at(s, 270) > 80 and at(s, 90) == 0


def test_slope():
    """Terrain that rises to the south with 10 %: 5.7 degrees minus the eye height."""
    dtm = np.broadcast_to(50 - 0.1 * S, (N, N)).astype("f4").copy()
    s, _ = compute_horizons(P, dtm, dtm, np.zeros((N, N), "u1"), GRID, conv=0)
    far = 199.0
    assert at(s[0], 180) == pytest.approx(math.degrees(math.atan(0.1 - 1.2 / far)), abs=.1)
    assert at(s[0], 60) == 0


def test_tree_only_in_layer_all():
    s, a = run(scene(np.where((S <= -10) & (S > -15), 12, 0), label=2))
    assert at(s, 180) == 0
    assert at(a, 180) == pytest.approx(math.degrees(math.atan(10.8 / 10)), abs=1.5)


def test_wall_behind_a_tree():
    h = np.where((S <= -10) & (S > -15), 8, 0) + np.where(S <= -40, 25, 0)
    dsm, dtm, cls = scene(h)
    cls[np.broadcast_to((S > -15), (N, N)) & (h > 2)] = 2
    s, a = run((dsm, dtm, cls))
    assert at(s, 180) == pytest.approx(math.degrees(math.atan(23.8 / 40)), abs=.6)
    assert at(a, 180) == pytest.approx(math.degrees(math.atan(6.8 / 10)), abs=1.5)


def test_convergence_against_geodesy():
    """A tower exactly at true azimuth 180 / 90 (from WGS84 coordinates) must appear in that direction."""
    from pyproj import Geod, Transformer
    fwd = Transformer.from_crs(C.CRS, "EPSG:4326", always_xy=True)
    lon, lat = fwd.transform(*P[0])
    assert -0.6 < convergence(P)[0] < -0.3
    az = np.arange(80, 200, .05)
    for true in (90.0, 180.0):
        lo, la, _ = Geod(ellps="GRS80").fwd(lon, lat, true, 180)
        x, y = fwd.transform(lo, la, direction="INVERSE")
        tower = np.hypot(E - (x - P[0, 0]), S - (y - P[0, 1])) <= 2
        s = compute_horizons(P, *scene(np.where(tower, 60, 0)), GRID, az=az, subrays=1)[0][0]
        assert az[s > 5].mean() == pytest.approx(true, abs=.12)


def test_point_in_building_moves_out():
    sc = scene(np.where(np.broadcast_to(E <= 1.1, (N, N)), 15, 0))
    p, moved, state = to_open_ground(P, sc[2], GRID)
    assert state[0] == 2 and 1.2 < moved[0] <= 2.5 and p[0, 0] > P[0, 0] + 1.2
    _, _, state = to_open_ground(P, scene(15)[2], GRID)
    assert state[0] == 3


def test_encode():
    assert encode(np.array([0, .13, 10, 63.75, 89])).tolist() == [0, 1, 40, 255, 255]


def test_id_hash():
    assert id_hash(["foobar"]) == "bf9cf968"                        # published FNV-1a test vector
    assert id_hash(["rb7864eea", "c0a1"]) == "3a0c263c"             # same value in tests/js/model.test.js


def test_awnings():
    """Facade 2 m north of the guest with an awning over him; a house of 8 m and a far kiosk must stay."""
    fp = np.broadcast_to(S >= 2, (N, N))
    awning = (S < 2) & (S > -2) & (np.abs(E) < 5)
    house = (S < 2) & (S > -2) & (E > 5) & (E < 6)
    kiosk = (S < 2) & (S > -2) & (E < -7) & (E > -10)
    dsm, dtm, cls = scene(np.where(fp, 18, np.where(house, 8, np.where(awning | kiosk, 4, 0))))
    got = np.zeros((N, N), bool)
    got[tuple(awnings.find(P, dsm, dtm, cls, fp, GRID).T)] = True
    assert got[awning & (S < 1.4)].all() and not got[house | kiosk | fp].any()
