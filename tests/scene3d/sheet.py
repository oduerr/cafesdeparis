"""One sheet of pictures of several places: sheet.py <name> <day> <minute> <w> <h> <index,…>"""
import io
import sys

from PIL import Image

import common as C

name, day, minute, w, h, ids = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5]), [int(x) for x in sys.argv[6].split(",")]
cols = max(1, min(len(ids), 1700 // w))
out = Image.new("RGB", (w * cols, h * -(-len(ids) // cols)))
with C.page(w, h, 2 if w < 700 else 1) as p:
    for k, i in enumerate(ids):
        p.evaluate("([i,d,m]) => open3d(i,d,m)", [i, day, minute])
        p.evaluate("still()")
        im = Image.open(io.BytesIO(p.screenshot())).convert("RGB").resize((w, h))
        out.paste(im, (k % cols * w, k // cols * h))
        p.evaluate("scene.destroy()")
    print([x for x in p.logs if "404" not in x])
out.save(C.OUT / f"{name}.png")
