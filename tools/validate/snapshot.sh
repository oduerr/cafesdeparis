#!/bin/zsh
# Freeze a consistent set of product files (others may rebuild them at any time). Fails if they do not fit together.
cd ${0:A:h}/../..; S=data/build/validate/snap; mkdir -p $S
.venv/bin/python - <<'P' || exit 1
import json, os, sys
v, p, h, b = "docs/data/venues.json", "data/build/venues_points.json", "docs/data/horizon.json", "docs/data/horizon.bin"
a, q = json.load(open(v))["venues"], json.load(open(p))
ok = [x["id"] for x in a] == [x["id"] for x in q] and json.load(open(h))["n"] == len(a) and os.path.getsize(b) == len(a) * 1330
print("consistent" if ok else "not consistent", len(a)); sys.exit(not ok)
P
for f in docs/data/{venues.json,horizon.json,horizon.bin} data/build/{venues_points.json,grid.json,awnings.npy,dsm.npy,dtm.npy,cls.npy}; do cp -c $f $S/ 2>/dev/null || cp $f $S/; done
