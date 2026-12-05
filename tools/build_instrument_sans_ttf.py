"""Build the static Instrument Sans TTFs the Signature calendar cards draw with.

PIL cannot read woff2 or pick a weight from a variable font, so this decompresses
the app's own self-hosted woff2 files (app/public/fonts, Google's v4 binaries) and
pins the wght axis at 400/500/600/700:

  InstrumentSans-<W>.ttf     latin + latin-ext (merged), proportional figures
  InstrumentSansTab-<W>.ttf  latin, tabular figures baked in (the app's tab cut)

Run from the repo root:  python tools/build_instrument_sans_ttf.py
Needs fontTools + brotli. Output goes to api/services/desk_assets/.
"""
from __future__ import annotations

import io
import os
import tempfile

from fontTools.merge import Merger
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "app", "public", "fonts")
OUT = os.path.join(ROOT, "api", "services", "desk_assets")
WEIGHTS = {400: "Regular", 500: "Medium", 600: "SemiBold", 700: "Bold"}


def _static(woff2: str, wght: int) -> TTFont:
    vf = TTFont(os.path.join(SRC, woff2))
    vf.flavor = None
    f = instantiateVariableFont(vf, {"wght": wght}, updateFontNames=True)
    f.flavor = None
    return f


def _name(f: TTFont, family: str, style: str) -> None:
    n = f["name"]
    for rec in list(n.names):
        if rec.nameID in (1, 2, 3, 4, 6, 16, 17):
            n.removeNames(nameID=rec.nameID)
    full = f"{family} {style}"
    for nid, val in ((1, full if style not in ("Regular", "Bold") else family),
                     (2, style if style in ("Regular", "Bold") else "Regular"),
                     (3, f"{family.replace(' ', '')}-{style};static"),
                     (4, full), (6, f"{family.replace(' ', '')}-{style}"),
                     (16, family), (17, style)):
        n.setName(val, nid, 3, 1, 0x409)


def _save_tmp(f: TTFont, d: str, name: str) -> str:
    p = os.path.join(d, name)
    f.save(p)
    return p


def main() -> None:
    with tempfile.TemporaryDirectory() as d:
        for wght, style in WEIGHTS.items():
            latin = _save_tmp(_static("instrument-sans-v4-latin.woff2", wght), d, "l.ttf")
            ext = _save_tmp(_static("instrument-sans-v4-latin-ext.woff2", wght), d, "e.ttf")
            merged = Merger().merge([latin, ext])
            _name(merged, "Instrument Sans", style)
            merged.save(os.path.join(OUT, f"InstrumentSans-{style}.ttf"))

            tab = _static("instrument-sans-v4-latin-tab.woff2", wght)
            _name(tab, "Instrument Sans Tab", style)
            tab.save(os.path.join(OUT, f"InstrumentSansTab-{style}.ttf"))
            print("built", style)


if __name__ == "__main__":
    main()
