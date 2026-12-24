"""Photo with the outline of the computed shadow. Usage: overlay.py tag area x0 y0 size_m out.jpg [errors]"""
import sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi
from areas import OUT, SIZE, photo
from ground import SHIFT

def panel(tag, area, dx, dy, size, scale=8, errors=False):
    """dx, dy: metres from the west / north edge of the area. scale: output pixels per metre."""
    d = np.load(OUT / f"masks_{tag}_{area}.npz")
    p = photo(area, tag=tag)[int(dy*5):int((dy+size)*5), int(dx*5):int((dx+size)*5)]
    n = size * scale
    im = np.asarray(Image.fromarray(p).resize((n, n), Image.BICUBIC), "f4").copy()
    yy, xx = (np.mgrid[0:n, 0:n] + .5) / scale
    r = np.clip(((yy + dy + SHIFT) * 2).astype(int), 0, SIZE*2-1); c = np.clip(((xx + dx + SHIFT) * 2).astype(int), 0, SIZE*2-1)
    sh, gr, lab = d["shade"][r, c], d["ground"][r, c], d["label"][r, c]
    if errors:
        for m, col in ((gr & sh & (lab == 1), (255, 40, 40)), (gr & ~sh & (lab == 0), (40, 120, 255))):
            im[m] = .35 * im[m] + .65 * np.array(col)
    else:
        im[~gr] *= .55
        s = sh & gr
        edge = s & ~ndi.binary_erosion(s, iterations=2)
        im[edge] = (255, 220, 0)
    return im.clip(0, 255).astype("u1")

if __name__ == "__main__":
    tag, area, x, y, s, out = sys.argv[1:7]
    a = [panel(tag, area, int(x), int(y), int(s), 1000 // int(s), e) for e in (False, True)]
    Image.fromarray(np.concatenate(a, 1)).save(OUT / out, quality=88)
