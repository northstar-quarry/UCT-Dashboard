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
    """Default card on the fixture, pinned from master BEFORE the skin existed."""
    assert _pixels(render_earnings_week_png(fx.LABEL, fx.earnings_days())) == "12159f3c54ccebabaebeb4ccd8f1eae09750b2823bf02e85c73e2b1a41900fc9"
    assert _pixels(render_econ_week_png(fx.LABEL, fx.econ_days())) == "d14346b9ec3796826eff72acacd7ad41e2ac545f5dfecac73e815357705e4f0f"
