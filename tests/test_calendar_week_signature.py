"""UCT Signature skin for /r/calendar-week.png.

Payloads come from tests/_calendar_week_fixture.py -- a FIXTURE for the week of
2026-12-07, invented data, never real market numbers.
"""
import hashlib
import struct
from datetime import date

import pytest
from fastapi import HTTPException

from api.routers import render_panels as rp
from api.services import calendar_week_png_signature as sig
from api.services.calendar_week_png import (
    W, render_earnings_week_png, render_econ_week_png,
)
from tests import _calendar_week_fixture as fx


def _pixels(png: bytes) -> str:
    from io import BytesIO
    from PIL import Image
    return hashlib.sha256(Image.open(BytesIO(png)).convert("RGBA").tobytes()).hexdigest()


def _png_size(png: bytes):
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
    return struct.unpack(">II", png[16:24])


@pytest.fixture
def route(monkeypatch):
    monkeypatch.setattr(rp, "_check_token", lambda token: None)
    from api.services import calendar_week_poster as poster
    monkeypatch.setattr(poster, "build_payloads",
                        lambda m: (fx.earnings_days(), fx.econ_days()))
    return rp.render_calendar_week


@pytest.mark.parametrize("skin", ["", "default", "signature"])
def test_valid_skins_accepted(route, skin):
    for kind in ("earnings", "econ"):
        r = route(token="x", kind=kind, monday="2026-12-07", skin=skin)
        assert r.media_type == "image/png"
        assert _png_size(r.body)[0] == W


@pytest.mark.parametrize("skin", ["Signature", "SIGNATURE", "dark", "sig", " ", "1"])
def test_other_skins_rejected_422(route, skin):
    with pytest.raises(HTTPException) as e:
        route(token="x", kind="earnings", monday="2026-12-07", skin=skin)
    assert e.value.status_code == 422


def test_non_monday_still_422_with_signature(route):
    with pytest.raises(HTTPException) as e:
        route(token="x", kind="earnings", monday="2026-12-09", skin="signature")
    assert e.value.status_code == 422


def test_token_gate_still_runs_before_skin(monkeypatch):
    def deny(token):
        raise HTTPException(status_code=403, detail="forbidden")
    monkeypatch.setattr(rp, "_check_token", deny)
    with pytest.raises(HTTPException) as e:
        rp.render_calendar_week(token="bad", kind="earnings",
                                monday="2026-12-07", skin="signature")
    assert e.value.status_code == 403


def test_default_skin_equals_direct_default_renderer(route):
    for kind, direct in (("earnings", render_earnings_week_png(fx.LABEL, fx.earnings_days())),
                         ("econ", render_econ_week_png(fx.LABEL, fx.econ_days()))):
        for skin in ("", "default"):
            got = route(token="x", kind=kind, monday="2026-12-07", skin=skin).body
            assert got == direct


def test_signature_differs_from_default_and_is_deterministic(route):
    a = sig.render_earnings_week_png(fx.LABEL, fx.earnings_days(), "WED 9")
    assert a == sig.render_earnings_week_png(fx.LABEL, fx.earnings_days(), "WED 9")
    assert _pixels(a) != _pixels(render_earnings_week_png(fx.LABEL, fx.earnings_days()))
    assert _png_size(a)[0] == W
    b = sig.render_econ_week_png(fx.LABEL, fx.econ_days())
    assert _png_size(b)[0] == W and b[:8] == b"\x89PNG\r\n\x1a\n"


def test_gold_is_a_touch_not_a_fill():
    """Gold only on today's underline + notable dots: a tiny share of pixels."""
    from io import BytesIO
    from PIL import Image
    png = sig.render_econ_week_png(fx.LABEL, fx.econ_days(), "WED 9")
    im = Image.open(BytesIO(png)).convert("RGB")
    gold = sum(1 for p in im.getdata() if p == sig.GOLD)
    assert 0 < gold < im.width * im.height * 0.001
    none = Image.open(BytesIO(sig.render_econ_week_png(fx.LABEL, fx.econ_days()))).convert("RGB")
    assert sum(1 for p in none.getdata() if p == sig.GOLD) == 0


def test_signature_empty_week_renders():
    png = sig.render_earnings_week_png("W", [{"label": f"D{i}", "bmo": [], "amc": [], "tbd": []}
                                             for i in range(5)])
    assert _png_size(png)[0] == W


def test_default_card_pixels_pinned():
    """Default card on the fixture, pinned from master BEFORE the skin existed.

    ⚠️ Re-pinned 2026-12-18 to the RUNNER's decoded pixels, with no change to either card. The first
    pin (earnings 12159f3c..., econ d14346b9...) was taken on the Windows dev box, which rasterises
    DejaVu differently from the Linux runners at the same Pillow 13.0.0 / FreeType 2.14.3, so this
    was red in every runner lane (nightly full suite run 50406423195; remote run with the values,
    2026-12-18). The Windows values still match there: the default card is what it was before the
    skin. Like the pins in test_calendar_week_post.py (re-pinned 2026-11-24), the runner is the
    authority; a Windows run of this test is expected to differ.
    """
    got = (_pixels(render_earnings_week_png(fx.LABEL, fx.earnings_days())),
           _pixels(render_econ_week_png(fx.LABEL, fx.econ_days())))
    assert got == ("f2d17dcbce54ba6fa872851be85fdcd0b5b1b560882bde48a26c988da05d428f",
                   "dbdb6bf2de32f5a5fe45e9f9fef8dbc06367f5dae98d988b374eafa56c27c810"), f"rendered {got[0]} {got[1]}"


# ── The Signature cards draw in the app's own sans (Instrument Sans) ─────────

def _drawn_fonts(monkeypatch, render):
    """(text, font file) for every string the card draws."""
    import os
    from PIL import ImageDraw
    seen = []
    real = ImageDraw.ImageDraw.text

    def spy(self, xy, text, *a, **k):
        f = k.get("font")
        seen.append((str(text), os.path.basename(getattr(f, "path", "") or "")))
        return real(self, xy, text, *a, **k)
    monkeypatch.setattr(ImageDraw.ImageDraw, "text", spy)
    render()
    return seen


def test_signature_font_files_are_instrument_sans():
    import os
    from PIL import ImageFont
    from api.services.calendar_png_common import ASSETS
    for name in sig.SIG_FONTS:
        f = ImageFont.truetype(os.path.join(ASSETS, name), 20)
        assert f.getname()[0] in ("Instrument Sans", "Instrument Sans Tab"), name
    # The tab cut really is tabular: every digit the same advance.
    tab = ImageFont.truetype(os.path.join(ASSETS, sig.TAB), 40)
    assert len({tab.getlength(d) for d in "0123456789"}) == 1


@pytest.mark.parametrize("kind", ["earnings", "econ"])
def test_signature_cards_draw_every_string_in_instrument_sans(monkeypatch, kind):
    days = fx.earnings_days()
    for d in days:                       # no logo files -> monogram tiles drawn too
        for e in d["bmo"] + d["amc"]:
            e["logo_path"] = None
    render = ((lambda: sig.render_earnings_week_png(fx.LABEL, days, "WED 9"))
              if kind == "earnings" else
              (lambda: sig.render_econ_week_png(fx.LABEL, fx.econ_days(), "WED 9")))
    seen = _drawn_fonts(monkeypatch, render)
    assert seen
    off = [(t, f) for t, f in seen if f not in sig.SIG_FONTS]
    assert off == []


def test_CONTROL_default_cards_still_draw_in_dejavu(monkeypatch):
    seen = _drawn_fonts(monkeypatch, lambda: render_econ_week_png(fx.LABEL, fx.econ_days()))
    assert seen and all(f.startswith("DejaVu") for _, f in seen)


def test_signature_times_use_tabular_figures(monkeypatch):
    seen = _drawn_fonts(monkeypatch, lambda: sig.render_econ_week_png(fx.LABEL, fx.econ_days()))
    times = [f for t, f in seen if t in ("8:30 AM", "10:00 AM", "2:00 PM")]
    assert times and all(f.startswith("InstrumentSansTab-") for f in times)


def test_signature_empty_econ_day_says_no_major_releases(monkeypatch):
    econ = fx.econ_days()
    econ[0]["events"] = []
    seen = [t for t, _ in _drawn_fonts(monkeypatch, lambda: sig.render_econ_week_png(fx.LABEL, econ))]
    assert seen.count(sig.NO_RELEASES) == 1
    assert "—" not in seen


def test_CONTROL_default_empty_econ_day_unchanged(monkeypatch):
    econ = fx.econ_days()
    econ[0]["events"] = []
    seen = [t for t, _ in _drawn_fonts(monkeypatch, lambda: render_econ_week_png(fx.LABEL, econ))]
    assert sig.NO_RELEASES not in seen


def test_signature_monogram_has_no_gold_and_default_monogram_unchanged():
    from api.services import calendar_png_common as common
    plain = common.logo_tile("ZS", 54, None)
    assert plain.tobytes() == common.logo_tile("ZS", 54, None, monogram=None).tobytes()
    assert any(px[:3] == common.GOLD for px in plain.getdata())
    tile = common.logo_tile("ZS", 54, None, monogram=sig._MONOGRAM)
    assert not any(px[:3] in (common.GOLD, sig.GOLD) for px in tile.getdata())
