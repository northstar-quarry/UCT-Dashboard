"""(2026-12-25, engine 155) A FLAT DRAWING NEAR PRICE IS ON THE SCALE, BY THE CHART'S OWN RULE.

The chart lets a flat drawing (a horizontal line, a label at its price) within 3% of price join the price scale whatever
that leaves the candles (`drawingAnchor.js::nearPriceBands(candles).level`). The door's in-view fact
(`door_in_view.price_band`) knew only the candles' share, so it said such a level was "below the prices on screen"
beside a chart that showed it. The door now RUNS the chart's function (QuickJS, as its check runs the prelude): the
rule is never restated in Python, and a change to the chart's number is a change to the door's answer.

The fixtures are this file's own: 800 daily bars trading flat near 100, so 3% of price is wider than the candles' range."""
from __future__ import annotations

import datetime as dt
import math

import pytest

from api.services import door_in_view as div
from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl

REAL_VERIFY = dsv.verify_js
sandbox = pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")
DAY = 86400
T0 = int(dt.datetime(2021, 1, 4, tzinfo=dt.timezone.utc).timestamp())
CHART = {"sym": "AAPL", "tf": "D"}
#: 800 days between about 99.2 and 100.8: the candles' range is 1.6, 3% of price is 3.0
ROWS = [{"t": T0 + i * DAY, "o": 100 + 0.3 * math.sin(i), "h": 100.5 + 0.3 * math.sin(i), "l": 99.5 + 0.3 * math.sin(i),
         "c": 100 + 0.3 * math.sin(i), "v": 1000 + i} for i in range(800)]


def _level(y: float) -> str:
    return ("indicator({ name: 'Level', pane: 'price', inputs: {}, outputs: { v: { type: 'value', label: 'Close' } }, "
            "compute(bar) { if (bar.isLast) bar.line('l', bar.index - 50, " + str(y) + ", bar.index, " + str(y)
            + ", { extend: 'right' }); return { v: bar.close } } })")


#: 3% under price is about 96.2: a level at 97 is inside it, and further from the candles than half the pane allows
NEAR = _level(97.0)
#: a level at 95.5 is outside it, and off the pane by the candles' share too
FAR = _level(95.5)


@pytest.fixture
def bars(monkeypatch):
    monkeypatch.delenv(div.ENV, raising=False)
    monkeypatch.delenv(div.LEVEL_BAND_ENV, raising=False)
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: ROWS[-260:])
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: ROWS[-cap:])
    return ROWS


def _view(source):
    return REAL_VERIFY(source, "draw it", CHART, bars=list(ROWS)).facts.get(div.FACT)


# --------------------------------------------------------------------------------------------- the chart's function
def test_the_door_reads_the_charts_own_bands():
    got = div.near_price_bands(99.0, 101.0)
    assert got["level"] == pytest.approx({"min": 96.0, "max": 104.0})            # 3% of 100 either side of the candles
    assert set(got) == {"level", "line", "riding"}
    assert div.near_price_bands(5.0, 5.0) is None


def test_a_flat_drawing_inside_the_level_band_joins_and_a_path_or_a_far_one_does_not():
    view = [{"l": 99.2, "h": 100.8}]
    off_by_share = div.price_band(view, [(97.0, 97.0, "line")])
    assert off_by_share[2] <= 97.0                                                 # joined: the band holds it
    for spans in ([(95.5, 95.5, "line")], [(97.0, 97.0, "polyline")], [(96.5, 97.0, "box")]):
        assert div.price_band(view, spans)[2] > spans[0][1], spans                   # left out whole, as before


def test_the_door_follows_the_chart_when_its_number_moves(monkeypatch):
    """No restated 3%: the chart's own file is what decides (here with the chart's number made 1%)."""
    src = div._anchor_source()
    assert src.count("export const NEAR_PRICE_PCT = 0.03") == 1
    monkeypatch.setattr(div, "_anchor_source", lambda: src.replace("export const NEAR_PRICE_PCT = 0.03",
                                                                    "export const NEAR_PRICE_PCT = 0.01"))
    assert div.price_band([{"l": 99.2, "h": 100.8}], [(97.0, 97.0, "line")])[2] > 97.0


def test_CONTROL_without_the_charts_code_nothing_is_said(monkeypatch):
    monkeypatch.setattr(div, "_anchor_source", lambda: "export const nothing = 1")
    assert div.price_band([{"l": 99.2, "h": 100.8}], [(97.0, 97.0, "line")]) is None


# ------------------------------------------------------------------------------------------------- the door's fact
@sandbox
def test_THE_FACT_a_level_within_3_percent_of_price_is_not_called_off_screen(bars):
    assert _view(NEAR) is None


@sandbox
def test_CONTROL_a_level_beyond_the_band_is_still_said(bars):
    got = _view(FAR)
    assert got and got["why"] == "off" and got["side"] == "below" and got["levels"] == [95.5]


@sandbox
@pytest.mark.parametrize("off", ["off", "0", "false", "no", "OFF"])
def test_KILL_SWITCH_off_the_candles_share_alone_decides(bars, monkeypatch, off):
    monkeypatch.setenv(div.LEVEL_BAND_ENV, off)
    got = _view(NEAR)
    assert got and got["why"] == "off" and got["levels"] == [97.0]
