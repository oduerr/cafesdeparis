"""PNG icons from docs/icons/icon.svg (Chrome via Playwright). .venv/bin/python tools/make_icons.py"""
from pathlib import Path

from playwright.sync_api import sync_playwright

D = Path(__file__).parent.parent / "docs" / "icons"
svg = (D / "icon.svg").read_text()
full = svg.replace(' rx="84"', "")  # iOS and Android cut the corners themselves
with sync_playwright() as p:
    b = p.chromium.launch(channel="chrome")
    for name, size, s, pad in (("icon-192", 192, svg, 0), ("icon-512", 512, svg, 0), ("icon-180", 180, full, 0), ("icon-mask-512", 512, full, 46)):
        pg = b.new_page(viewport={"width": size, "height": size})
        pg.set_content(f"<style>body{{margin:0;background:{'#1f6b4c' if pad else 'transparent'}}}svg{{display:block;width:{size - 2 * pad}px;margin:{pad}px}}</style>{s}")
        pg.screenshot(path=D / f"{name}.png", omit_background=not pad)
    b.close()
