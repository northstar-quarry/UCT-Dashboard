"""⭐ LANE L1 part 3 (2026-12-01): THE KLINGER VOLUME OSCILLATOR IS A CHECKED ENTRY, from Stephen Klinger's published form.

It was the door's worked example of a WITHHELD name (built from recollection, the name kept off the chart); those
rails moved to names that stay withheld first (#3672). The definition, as read (TradingView's help restating Klinger,
S&C December 1997; MotiveWave's published study code):

    Trend = +1 if (H + L + C) > the prior bar's (H + L + C), else -1
    dm = H - L;  cm = cm-1 + dm while the trend holds, dm-1 + dm when it turns
    VF = V x |2 x (dm / cm - 1)| x Trend x 100        (MotiveWave's absolute value: the printed bracket is never
                                                         positive, so without it the line has the trend's opposite sign)
    KVO = EMA(VF, 34) - EMA(VF, 55);  signal = EMA(KVO, 13)

The value check is `tests/test_named_indicators_values.py::klinger_volume_oscillator` (`named_indicators_values_l1`).
Here: the volume force against Klinger's cm carried from the chart's first bar (the bounded 300-bar running value is
the same number wherever its window holds a change of trend), the sign, the door, and what is not TradingView's.
"""
from __future__ import annotations

import math

from api.services import ast_interpret, call_expansions
from api.services import indicator_names as names
from api.services import named_indicators as ni
from tests.test_house_indicators_values import _walk
from tests.test_p2_truth_server import conv  # noqa: F401 -- fixture by name

KVO = ni.entry("klinger_volume_oscillator")
CHART = {"sym": "NVDA", "tf": "D"}
NAN = float("nan")


def ok(v):
    return v is not None and not (isinstance(v, float) and math.isnan(v))


def full_history_vf(bars):
    """Klinger's volume force with cm carried ONCE from the chart's first bar (no window)."""
    out, cm, prev_trend = [NAN], None, None
    for i in range(1, len(bars)):
        b, p = bars[i], bars[i - 1]
        trend = 1 if (b["h"] + b["l"] + b["c"]) > (p["h"] + p["l"] + p["c"]) else -1
        dm = b["h"] - b["l"]
        cm = cm + dm if (cm is not None and trend == prev_trend) else (p["h"] - p["l"]) + dm
        prev_trend = trend
        out.append(b["v"] * abs(2 * (dm / cm - 1)) * trend * 100)
    return out


def _vf_tree():
    return KVO["outputs"][0]["tree"]["args"][0]["args"][0]          # ema(VF, fast) -> VF


def test_the_volume_force_is_klingers_carried_from_the_first_bar():
    for seed in (11, 29):
        bars = _walk(seed, n=620)
        got = ast_interpret.interpret(call_expansions.expand_calls(_vf_tree()), bars)
        want = full_history_vf(bars)
        compared = 0
        for i in range(301, len(bars)):
            assert ok(got[i]), i
            assert math.isclose(got[i], want[i], rel_tol=1e-9, abs_tol=1e-6), (seed, i, got[i], want[i])
            compared += 1
        assert compared == 319


def test_the_force_has_the_trends_sign_and_the_printed_bracket_alone_would_not():
    bars = _walk(11, n=620)
    vf = ast_interpret.interpret(call_expansions.expand_calls(_vf_tree()), bars)
    for i in range(301, len(bars)):
        b, p = bars[i], bars[i - 1]
        up = (b["h"] + b["l"] + b["c"]) > (p["h"] + p["l"] + p["c"])
        assert (vf[i] > 0) == up or vf[i] == 0, i
    # CONTROL: 2 x (dm / cm - 1) is never above zero (dm is part of cm), so without the absolute value an up-trend
    # bar's force would be negative
    want = full_history_vf(bars)
    assert all(w == 0 or (w > 0) == ((bars[i]["h"] + bars[i]["l"] + bars[i]["c"]) >
                                     (bars[i - 1]["h"] + bars[i - 1]["l"] + bars[i - 1]["c"]))
               for i, w in enumerate(want) if i > 0)


def test_the_entry_says_what_was_read_and_how_tradingview_differs():
    pub = KVO["evidence"]["published"]
    assert pub["by"] == "Stephen J. Klinger"
    assert "Volume Force = V x [2 x ((dm/cm) - 1)] x T x 100" in pub["says"] and "abs(2 * (dm/CM - 1))" in pub["says"]
    assert "NOT TradingView's built-in" in pub["note"] and "typical price" in pub["note"]
    assert [p["default"] for p in KVO["params"]] == [34, 55, 13]
    assert KVO["evidence"]["capture"] is None                      # nothing is claimed about a TradingView grade


def test_the_door_builds_it_by_name_and_it_is_withheld_no_longer(conv):
    for words in ("Add the Klinger Volume Oscillator", "add a klinger oscillator", "Add KVO"):
        r = conv.understand_turn(words, CHART)
        assert r["refusal"] is None and [e["id"] for e in r["named"]] == ["klinger_volume_oscillator"], words
        assert r["withheld"] == [], words
    assert "klinger_volume_oscillator" not in {i for _s, i in names.withheld_spellings()}
    assert names.now_in_library()["klinger_volume_oscillator"] == "klinger_volume_oscillator"
