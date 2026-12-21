"""Extrait le contour des lettres D, I, S, O de la police du nom (Fraunces 750).

Usage : python -I scripts/brand-kit/extract-glyphs.py public/fonts/fraunces-disso.woff2
Écrit scripts/brand-kit/glyphs.json, lu par build-svg.js. Demande fontTools et brotli.
"""
import json
import os
import sys

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTFont

font = TTFont(sys.argv[1])
cmap = font.getBestCmap()
glyphs = font.getGlyphSet()
out = {"upm": font["head"].unitsPerEm, "cap": font["OS/2"].sCapHeight, "glyphs": {}}
for ch in "DISO":
    g = glyphs[cmap[ord(ch)]]
    pen, bounds = SVGPathPen(glyphs), BoundsPen(glyphs)
    g.draw(pen)
    g.draw(bounds)
    out["glyphs"][ch] = {"adv": g.width, "d": pen.getCommands(), "bounds": bounds.bounds}
dest = os.path.join(os.path.dirname(os.path.abspath(__file__)), "glyphs.json")
with open(dest, "w") as f:
    json.dump(out, f)
print("écrit", dest)
