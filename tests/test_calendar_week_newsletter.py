"""Newsletter skin for /r/calendar-week.png (Sunday Scans, owner 2026-12-18:
"make the earnings calendar and economic event screenshots a lot cleaner and clearer").
Substack draws a post image 728px wide; the 1600px cards landed their labels at ~6px."""
import struct

import pytest
from PIL import Image, ImageDraw

from api.routers import render_panels as rp
from api.services import calendar_week_png_newsletter as nl
from api.services import calendar_week_png_signature as sig
from tests import _calendar_week_fixture as fx


def _size(png):
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
    return struct.unpack(">II", png[16:24])


@pytest.fixture
def route(monkeypatch):
    monkeypatch.setattr(rp, "_check_token", lambda token: None)
    from api.services import calendar_week_poster as poster
    monkeypatch.setattr(poster, "build_payloads", lambda m: (fx.earnings_days(), fx.econ_days()))
    return rp.render_calendar_week


def test_route_serves_the_newsletter_skin(route):
    for kind, fn, days in (("earnings", nl.render_earnings_week_png, fx.earnings_days()),
                           ("econ", nl.render_econ_week_png, fx.econ_days())):
        body = route(token="x", kind=kind, monday="2026-12-07", skin="newsletter").body
        assert _size(body)[0] == nl.W == 1120
        # CONTROL: the signature card is still its own, 1600 wide.
        assert _size(route(token="x", kind=kind, monday="2026-12-07", skin="signature").body)[0] == 1600


def _econ(n):
    ev = dict(time="8:30 AM", event="Core PCE Price Index YoY (Nov)", estimate="3.3%", prior="3.3%")
    return [dict(label="MON 7", events=[dict(ev) for _ in range(n)])] + \
           [dict(label=f"{d} {8 + i}", events=[]) for i, d in enumerate(("TUE", "WED", "THU", "FRI"))]


def test_every_economic_event_is_drawn_no_more_cap():
    """The old cards cut a day at 7 events and printed '+N more'. Here the card grows."""
    h7 = _size(nl.render_econ_week_png("W", _econ(7)))[1]
    h11 = _size(nl.render_econ_week_png("W", _econ(11)))[1]
    assert h11 > h7                      # four more events, four more rows
    assert nl.render_econ_week_png("W", _econ(11)) == nl.render_econ_week_png("W", _econ(11))


def test_names_wrap_and_numbers_never_ellipsised():
    dr = ImageDraw.Draw(Image.new("RGB", (8, 8)))
    lines, meta, _h = nl._econ_layout(dr, dict(time="8:30 AM", event="Jobless Claims 4-Week Average (Dec/19)",
                                                estimate="1695K", prior="1683K"))
    assert len(lines) > 1 and " ".join(lines) == "Jobless Claims 4-Week Average (Dec/19)"
    assert all("…" not in m and "..." not in m for m in meta)
    assert "est 1695K" in " ".join(meta) and "prior 1683K" in " ".join(meta)


def test_empty_weeks_render():
    assert _size(nl.render_econ_week_png("W", _econ(0)))[0] == nl.W
    empty = [dict(label="MON 7", total=0, bmo=[], amc=[])]
    assert _size(nl.render_earnings_week_png("W", empty))[0] == nl.W


def test_fixture_cards_render_and_differ_from_signature():
    e = nl.render_earnings_week_png(fx.LABEL, fx.earnings_days())
    assert e != sig.render_earnings_week_png(fx.LABEL, fx.earnings_days())
    assert _size(nl.render_econ_week_png(fx.LABEL, fx.econ_days()))[0] == nl.W
