"""⭐⭐ (2026-12-12, plan V1) ONE INDICATOR, MANY PANES at the door: a JavaScript program whose outputs name their pane
(`outputs.<k>.pane`) is judged pane by pane, so an average on the candles beside an RSI in its own pane is neither "off the
price scale" nor "a mixed scale", and a pane that draws nothing is found. A one-pane program is checked exactly as before
(`pane_metas` answers the meta itself). Each rail has a mutant that proves it can fail."""
from __future__ import annotations

import math

import pytest

from api.services import door_self_verify as dsv
from api.services import script_definitions as sd

N = 120
BARS = [{"t": 20250601 + i, "o": 100 + 10 * math.sin(i / 9), "h": 101 + 10 * math.sin(i / 9),
         "l": 99 + 10 * math.sin(i / 9), "c": 100 + 10 * math.sin(i / 9), "v": 1e6} for i in range(N)]
CLOSE = [b["c"] for b in BARS]
RSI = [50 + 30 * math.sin(i / 7) for i in range(N)]
NO = dsv.Intent()

#: an RSI in its own pane, with its average of the close on the candles
MULTI = {"pane": "own", "outputs": {"rsi": {"type": "line", "label": "RSI"},
                                    "ma": {"type": "line", "label": "Close average", "pane": "price"}}}
COLS = {"rsi": RSI, "ma": CLOSE}


def codes(found):
    return [f.code for f in found]


def test_a_one_pane_program_is_its_own_meta():
    meta = {"pane": "own", "outputs": {"rsi": {"type": "line"}}}
    assert dsv.pane_metas(meta) == [meta]
    assert dsv.pane_metas(meta)[0] is meta
    same = {"pane": "price", "outputs": {"a": {"type": "line", "pane": "price"}}}
    assert dsv.pane_metas(same)[0] is same


def test_a_multi_pane_program_is_one_meta_per_pane():
    metas = dsv.pane_metas(MULTI)
    assert [(m["pane"], m["panePart"], sorted(m["outputs"])) for m in metas] == [("own", "own", ["rsi"]),
                                                                                   ("price", "price", ["ma"])]


def test_each_pane_is_judged_on_its_own_scale():
    # judged as one own pane, the close average (about 100) beside RSI reads as a different scale; it is on price
    assert dsv.run_checks(MULTI, COLS, BARS, NO) == []
    assert "mixed-scale" not in codes(dsv.run_advice(MULTI, COLS, NO, BARS))


def test_mutant_one_meta_for_every_pane_finds_a_false_fault(monkeypatch):
    monkeypatch.setattr(dsv, "pane_metas", lambda meta: [meta])
    found = codes(dsv.run_checks({**MULTI, "pane": "price"}, COLS, BARS, NO))
    assert "off-price-scale" in found


def test_an_rsi_put_on_the_price_pane_is_still_found():
    wrong = {"pane": "own", "outputs": {"rsi": {"type": "line", "label": "RSI", "pane": "price"},
                                       "x": {"type": "line", "label": "x"}}}
    assert "off-price-scale" in codes(dsv.run_checks(wrong, {"rsi": RSI, "x": RSI}, BARS, NO))


def test_a_pane_that_draws_nothing_is_found():
    meta = {"pane": "own", "outputs": {"rsi": {"type": "line"}, "v": {"type": "value", "pane": "own2"}}}
    found = dsv.check_panes(meta, {"rsi": RSI, "v": RSI})
    assert codes(found) == ["pane-empty"] and "own2" in found[0].sentence
    assert dsv.member_safe(found[0].sentence)
    assert "pane-empty" in dsv.MEMBER_FACTS
    assert dsv.check_panes(MULTI, COLS) == []
    assert dsv.check_panes({"pane": "own", "outputs": {"v": {"type": "value"}}}, {"v": RSI}) == []


def test_the_store_takes_a_pane_and_refuses_one_it_does_not_know():
    doc = {"compute": {"kind": "script", "source": "indicator({})", "data": []},
           "plots": [{"key": "a", "pane": "price"}, {"key": "b"}]}
    sd.validate(doc)
    with pytest.raises(ValueError, match="pane is one of"):
        sd.validate({**doc, "plots": [{"key": "a", "pane": "left"}]})
