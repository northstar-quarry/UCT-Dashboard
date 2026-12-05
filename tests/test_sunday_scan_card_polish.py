"""Sunday Scans week-card polish (2026-12-05).

D4 (signature earnings card): a session with reporters but none drawn says
   "N smaller name(s)" instead of a bare dash under its count; a "notable" key
   for the gold dot appears only when a drawn name carries one; a logo whose art
   is effectively blank (OLLI's cached "No image" placeholder) falls back to the
   lettered monogram tile.
D5 (build_payloads econ rows, shared by Discord + newsletter): CPI index-level
   rows drop when the day carries CPI rate rows; inflation-rate rows are key;
   the per-day cap picks key/Fed rows first, then shows them in time order.

Payloads are FIXTURES (invented data for the week of 2026-12-07), never real
market numbers.
"""
from __future__ import annotations

from datetime import date, timedelta
from unittest import mock

import pytest
from PIL import Image, ImageDraw

from api.services import calendar_png_common as common
from api.services import calendar_week_png_signature as sig
from api.services import calendar_week_poster as poster
from api.services.calendar_week_png import MAX_ECON_PER_DAY
from tests import _calendar_week_fixture as fx


# ── helpers ───────────────────────────────────────────────────────────────────

@pytest.fixture
def drawn_text(monkeypatch):
    """Every string the card draws, in order."""
    seen: list[str] = []
    real = ImageDraw.ImageDraw.text

    def spy(self, xy, text, *a, **k):
        seen.append(str(text))
        return real(self, xy, text, *a, **k)
    monkeypatch.setattr(ImageDraw.ImageDraw, "text", spy)
    return seen


def _days_with_hidden_sessions():
    days = fx.earnings_days()
    # Mon: one before-open reporter, none drawn (below the draw floor).
    days[0]["bmo"], days[0]["bmo_n"] = [], 1
    # Fri: two after-close reporters, none drawn.
    days[4]["amc"], days[4]["amc_n"] = [], 2
    # Wed: a genuinely empty session -- still a dash.
    days[2]["bmo"], days[2]["bmo_n"] = [], 0
    for d in days:
        d["overflow"] = d["total"] - len(d["bmo"]) - len(d["amc"])
    return days


# ── D4a: the count never promises a name the card does not account for ─────

def test_hidden_note_pluralises():
    assert sig._hidden_note(1) == "1 smaller name"
    assert sig._hidden_note(3) == "3 smaller names"


def test_a_session_with_reporters_but_no_tiles_says_so(drawn_text):
    sig.render_earnings_week_png(fx.LABEL, _days_with_hidden_sessions())
    assert "1 smaller name" in drawn_text
    assert "2 smaller names" in drawn_text
    # Only the truly empty session keeps the dash.
    assert drawn_text.count("—") == 1


def test_CONTROL_fully_drawn_sessions_print_no_note(drawn_text):
    sig.render_earnings_week_png(fx.LABEL, fx.earnings_days())
    assert not any("smaller name" in t for t in drawn_text)


def test_the_days_more_count_still_covers_the_hidden_names(drawn_text):
    days = _days_with_hidden_sessions()
    sig.render_earnings_week_png(fx.LABEL, days)
    for d in days:
        drawn = len(d["bmo"][:12]) + len(d["amc"][:12])
        assert drawn + d["overflow"] == d["total"]
    assert f"+{days[0]['overflow']} more" in drawn_text


# ── D4b: the gold dot has a key, only when a dot is on the card ─────────────

def test_notable_legend_only_with_a_marquee_name(drawn_text):
    sig.render_earnings_week_png(fx.LABEL, fx.earnings_days())
    assert "notable" in drawn_text
    drawn_text.clear()
    plain = fx.earnings_days()
    for d in plain:
        for e in d["bmo"] + d["amc"]:
            e["marquee"] = False
    sig.render_earnings_week_png(fx.LABEL, plain)
    assert "notable" not in drawn_text


def test_default_card_untouched_by_the_signature_legend(drawn_text):
    from api.services.calendar_week_png import render_earnings_week_png
    render_earnings_week_png(fx.LABEL, fx.earnings_days())
    assert "notable" not in drawn_text and not any("smaller name" in t for t in drawn_text)


# ── D4c: an effectively blank logo is a miss ────────────────────────────────

def _save(tmp_path, name, img):
    p = tmp_path / name
    img.save(p)
    return str(p)


def _tile_bytes(sym, path):
    return common.logo_tile(sym, 54, path).tobytes()


def test_a_near_blank_logo_falls_back_to_the_monogram(tmp_path):
    # OLLI's real cached art: opaque white with a faint grey "No image" glyph.
    im = Image.new("RGBA", (256, 256), (255, 255, 255, 255))
    d = ImageDraw.Draw(im)
    d.ellipse([100, 80, 156, 136], outline=(240, 240, 240, 255), width=4)
    d.text((100, 150), "No image", fill=(200, 200, 200, 255))
    path = _save(tmp_path, "OLLI.png", im)
    assert common._is_effectively_blank(Image.open(path).convert("RGBA"))
    assert _tile_bytes("OLLI", path) == _tile_bytes("OLLI", None)


def test_a_white_glyph_on_transparency_falls_back(tmp_path):
    im = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    ImageDraw.Draw(im).rectangle([30, 30, 98, 98], fill=(255, 255, 255, 255))
    path = _save(tmp_path, "NOK.png", im)
    assert _tile_bytes("NOK", path) == _tile_bytes("NOK", None)


def test_CONTROL_a_real_mark_is_still_drawn(tmp_path):
    im = Image.new("RGBA", (128, 128), (255, 255, 255, 255))
    ImageDraw.Draw(im).rectangle([40, 40, 88, 88], fill=(200, 20, 40, 255))
    path = _save(tmp_path, "RED.png", im)
    assert not common._is_effectively_blank(Image.open(path).convert("RGBA"))
    assert _tile_bytes("RED", path) != _tile_bytes("RED", None)


def test_CONTROL_a_flat_brand_colour_square_is_still_drawn(tmp_path):
    """Only a LIGHT near-uniform tile is blank; a flat colour keeps its cover-fit."""
    path = _save(tmp_path, "BRAND.png", Image.new("RGBA", (64, 64), (237, 28, 36, 255)))
    assert not common._is_effectively_blank(Image.open(path).convert("RGBA"))
    assert common.logo_tile("X", 54, path).getpixel((27, 3))[:3] == (237, 28, 36)


def test_CONTROL_a_faint_but_real_wordmark_is_still_drawn(tmp_path):
    """~1% ink, the faintest real logo class in the cache (AG): kept."""
    im = Image.new("RGBA", (200, 200), (255, 255, 255, 255))
    ImageDraw.Draw(im).rectangle([20, 96, 180, 99], fill=(120, 120, 120, 255))
    path = _save(tmp_path, "AG.png", im)
    assert not common._is_effectively_blank(Image.open(path).convert("RGBA"))


# ── D5: econ rows ─────────────────────────────────────────────────────────────

MON = date(2026, 12, 7)
THU = (MON + timedelta(days=3)).isoformat()      # 2026-12-10, CPI day
TUE = (MON + timedelta(days=1)).isoformat()


def _econ(time, name, est, prior, key=False):
    return {"time": time, "event": name, "estimate": est, "prior": prior,
            "actual": None, "is_key": key}


# Thursday Dec 10 2026, in the order the calendar payload hands it over (the
# provider's order among 8:30 rows is arbitrary). `is_key` is what
# `_is_key_event` gives: anything containing "cpi" -- so the index rows are key
# and the inflation-rate rows are not.
THU_ECON = [
    _econ("8:30 AM", "CPI s.a (Nov)", "337.8", "337.476", key=True),
    _econ("8:30 AM", "CPI (Nov)", "336.4", "337.51", key=True),
    _econ("8:30 AM", "Core CPI (Nov)", "340.6", "339.9", key=True),
    _econ("8:30 AM", "Initial Jobless Claims", "225K", "220K"),
    _econ("8:30 AM", "Continuing Jobless Claims", "1.95M", "1.94M"),
    _econ("8:30 AM", "Jobless Claims 4-week Average", "221K", "219K"),
    _econ("10:00 AM", "Wholesale Inventories MoM (Oct)", "0.1%", "0.2%"),
    _econ("8:30 AM", "Inflation Rate MoM (Nov)", "0.3%", "0.3%"),
    _econ("8:30 AM", "Inflation Rate YoY (Nov)", "2.9%", "3.0%"),
    _econ("8:30 AM", "Core Inflation Rate MoM (Nov)", "0.3%", "0.2%"),
    _econ("8:30 AM", "Core Inflation Rate YoY (Nov)", "3.0%", "3.0%"),
    _econ("2:00 PM", "Monthly Budget Statement (Nov)", "-$173B", "-$284B"),
]
THU_FED = [{"time": "1:00 PM", "event": "Fed Waller Speech", "note": "Fed"}]

TUE_ECON = [
    _econ("8:30 AM", "Balance of Trade (Oct)", "-$61.0B", "-$59.1B"),
    _econ("8:30 AM", "Imports (Oct)", "$340.1B", "$338.0B"),
    _econ("8:30 AM", "Exports (Oct)", "$279.1B", "$278.9B"),
    _econ("6:00 AM", "NFIB Business Optimism Index (Nov)", "98.5", "98.2"),
]


def _build_econ(econ_by_day: dict, fed_by_day: dict | None = None):
    days = {}
    for i in range(5):
        ds = (MON + timedelta(days=i)).isoformat()
        days[ds] = {"bmo": [], "amc": [], "tbd": [],
                    "econ": econ_by_day.get(ds, []),
                    "fed": (fed_by_day or {}).get(ds, [])}
    with mock.patch("api.routers.calendar.get_calendar", return_value={"days": days}), \
         mock.patch("api.routers.calendar.get_day_metrics", return_value={}), \
         mock.patch("api.routers.calendar._week_dates", return_value=[MON]), \
         mock.patch("api.services.ticker_logos.get_logo_path", return_value=None):
        _, econ = poster.build_payloads(MON)
    return {d["ds"]: d["events"] for d in econ}


def test_cpi_day_drops_index_levels_and_shows_every_rate_print():
    evs = _build_econ({THU: THU_ECON}, {THU: THU_FED})[THU]
    names = [e["event"] for e in evs]
    assert not any(n in names for n in ("CPI s.a (Nov)", "CPI (Nov)", "Core CPI (Nov)"))
    shown = evs[:MAX_ECON_PER_DAY]
    shown_names = [e["event"] for e in shown]
    for rate in ("Inflation Rate MoM (Nov)", "Inflation Rate YoY (Nov)",
                 "Core Inflation Rate MoM (Nov)", "Core Inflation Rate YoY (Nov)"):
        assert rate in shown_names, f"{rate} hidden behind the cap"
        assert next(e for e in shown if e["event"] == rate)["is_key"] is True
    assert "Fed Waller Speech" in shown_names
    # what the card draws reads in time order
    mins = [poster._minutes(e["time"]) for e in shown]
    assert mins == sorted(mins)
    # nothing dropped except the three index rows: the rest is "+N more"
    assert len(evs) == len(THU_ECON) - 3 + len(THU_FED)


def test_CONTROL_without_rate_rows_an_index_row_stays():
    only_index = [_econ("8:30 AM", "CPI (Nov)", "336.4", "337.51", key=True)]
    evs = _build_econ({THU: only_index})[THU]
    assert [e["event"] for e in evs] == ["CPI (Nov)"]


def test_index_level_detection_is_narrow():
    assert poster._is_cpi_index_level(_econ("", "CPI s.a (Nov)", "337.8", "337.476"))
    assert poster._is_cpi_index_level(_econ("", "Core CPI (Nov)", "340.6", None))
    assert poster._is_cpi_index_level(_econ("", "CPI Index, n.s.a.", None, None))
    for rate in (_econ("", "CPI MoM", "0.3%", "0.2%"),
                 _econ("", "Core CPI YoY", "3.1%", "3.2%"),
                 _econ("", "CPI m/m", "0.3", "0.2"),
                 _econ("", "Core CPI (Nov)", "0.3%", "0.2%"),
                 _econ("", "Inflation Rate YoY (Nov)", "2.9%", "3.0%"),
                 _econ("", "PPI (Nov)", "150.2", "149.9")):
        assert not poster._is_cpi_index_level(rate), rate["event"]


def test_trade_legs_drop_beside_the_balance_and_stay_without_it():
    evs = _build_econ({TUE: TUE_ECON})[TUE]
    assert [e["event"] for e in evs] == ["NFIB Business Optimism Index (Nov)",
                                          "Balance of Trade (Oct)"]
    alone = _build_econ({TUE: TUE_ECON[1:3]})[TUE]
    assert [e["event"] for e in alone] == ["Imports (Oct)", "Exports (Oct)"]


def test_the_cap_never_hides_a_key_row_behind_an_ordinary_one():
    plain = [_econ(f"{7 + i:02d}:00", f"Ordinary {i}", "1", "1") for i in range(MAX_ECON_PER_DAY)]
    key = _econ("3:00 PM", "Retail Sales MoM", "0.4%", "0.2%", key=True)
    out = poster.curate_econ_day(plain + [key], MAX_ECON_PER_DAY)
    assert key["event"] in [e["event"] for e in out[:MAX_ECON_PER_DAY]]
    assert out[MAX_ECON_PER_DAY - 1]["event"] == "Retail Sales MoM"   # time order: 3 PM last
    assert len(out) == MAX_ECON_PER_DAY + 1


def test_CONTROL_a_light_day_is_only_time_ordered():
    evs = [_econ("10:00 AM", "B", "1", "1"), _econ("8:30 AM", "A", "1", "1")]
    out = poster.curate_econ_day(evs, MAX_ECON_PER_DAY)
    assert [e["event"] for e in out] == ["A", "B"]
    assert all(not e["is_key"] for e in out)
