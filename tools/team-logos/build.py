#!/usr/bin/env python3
"""Rasterize the NFL team logos into a ladder of pre-resampled PNGs.

    assets/icons/nfl/<ABBR>.svg ─> assets/icons/nfl/<px>/<ABBR>.png

The SVGs are 500x500 masters. Left to the browser at 15-20px, a crest that
detailed comes out smeared: each shape is antialiased on its own, so adjacent
shapes leak a hairline of background between them, and thin outlines land
half on a pixel and go grey. Here each logo is drawn once, large, by Chromium
(the same renderer the site is viewed in), then shrunk with Lanczos in
premultiplied alpha — every output pixel is a proper average of the hundreds
of master pixels under it, so edges stay clean and colors do not halo.

Pages never pick a file from this ladder by hand: nflLogo() in
scripts/base/nav.js takes the CSS size a logo is shown at and writes the 1x/2x/3x
srcset from SIZES below. The two lists must match.

Run after adding or replacing an SVG:

    python3 tools/team-logos/build.py

Needs Pillow and the global Playwright (see ~/.local/lib/node_modules).
"""
import base64
import io
import json
import os
import subprocess
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "assets" / "icons" / "nfl"

# Keep in step with NFL_LOGO_SIZES in scripts/base/nav.js. Dense at the small
# end, where a few pixels of downscaling in the browser is most visible, and
# reaching 288 for the 92px game-odds crest on a 3x phone.
SIZES = [16, 20, 24, 32, 40, 48, 64, 80, 96, 128, 160, 192, 288]

# Drawn at 4x the largest output so even that one is averaged, not copied.
MASTER = 1152

RENDER_JS = r"""
const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const [size, ...files] = process.argv.slice(1);
  const px = Number(size);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: px, height: px } });
  const out = {};
  for (const f of files) {
    const svg = fs.readFileSync(f).toString('base64');
    await page.setContent(
      '<style>html,body{margin:0;background:transparent}img{display:block}</style>' +
      '<img width="' + px + '" height="' + px + '" src="data:image/svg+xml;base64,' + svg + '">');
    await page.waitForFunction(() => document.images[0].complete);
    out[f] = (await page.screenshot({ omitBackground: true })).toString('base64');
  }
  await browser.close();
  process.stdout.write(JSON.stringify(out));
})();
"""


def render_masters(svgs):
    env = dict(os.environ, NODE_PATH=str(Path.home() / ".local" / "lib" / "node_modules"))
    res = subprocess.run(
        ["node", "-e", RENDER_JS, str(MASTER), *map(str, svgs)],
        capture_output=True, env=env, check=True,
    )
    return {Path(k): base64.b64decode(v) for k, v in json.loads(res.stdout).items()}


def main():
    svgs = sorted(SRC.glob("*.svg"))
    if not svgs:
        sys.exit(f"no SVGs in {SRC}")
    masters = render_masters(svgs)
    for svg in svgs:
        # Resample in premultiplied alpha: in straight RGBA the color under a
        # fully transparent pixel (black, here) bleeds into the edge as a halo.
        big = Image.open(io.BytesIO(masters[svg])).convert("RGBA").convert("RGBa")
        for px in SIZES:
            out = SRC / str(px)
            out.mkdir(exist_ok=True)
            small = big.resize((px, px), Image.Resampling.LANCZOS).convert("RGBA")
            small.save(out / f"{svg.stem}.png", optimize=True)
    print(f"{len(svgs)} logos x {len(SIZES)} sizes -> {SRC.relative_to(ROOT)}/<px>/")


if __name__ == "__main__":
    main()
