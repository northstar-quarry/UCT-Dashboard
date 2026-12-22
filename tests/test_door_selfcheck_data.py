"""(2026-12-21, rig set d alerts-D005) A BUILD THAT READS A DATA SERIES IS CHECKED WHEN ITS FIGURES ARRIVE, AND TOLD WHEN
IT COULD NOT BE.

The first read of a symbol's financial document answers "pending" and starts gathering it. The door's check asked once,
was skipped (`supply-missing`) and the reply said what the build draws with nothing under it. `door_selfcheck_data.gathered`
asks again for a few seconds while the document is on its way, and `unchecked_line` says plainly that the build was not
tested when the check still could not hold a declared read."""
from __future__ import annotations

import pytest

from api.services import ast_data_supply as ads
from api.services import door_chart_reads as der
from api.services import door_self_verify as dsv
from api.services import door_selfcheck_data as dsd
from api.services import script_server_lane as ssl
from tests.test_door_events_parts import _turn, model  # noqa: F401 -- fixture by name

T0 = 1_700_000_000
ROWS = [{"t": T0 + 86400 * i, "o": 100 + i * .1, "h": 101 + i * .1, "l": 99 + i * .1, "c": 100.5 + i * .1, "v": 1e6}
        for i in range(260)]
FIELD = "UCT_ANALYST_RATING:D"                  # `EV-FAR-D0`: a read `door_chart_reads` answers
DATA_JS = """indicator({ name: 'Analyst rating', pane: 'own', inputs: {}, data: ['EV-FAR-D0'], symbols: [], timeframes: [],
  outputs: { r: { type: 'line', label: 'Rating', color: '#2962ff' } },
  compute(bar) { return { r: bar.data('EV-FAR-D0') } } })"""
PRICE_JS = ("indicator({ name: 'MA', pane: 'price', inputs: {}, outputs: { ma: { type: 'line', label: '50-day average' } }, "
            "compute(bar) { return { ma: bar.ta.sma('close', 50) } } })")
PENDING = {"state": "pending", "symbol": "ACME"}
READY = {"state": "ready", "familyState": "ok", "symbol": "ACME",
         "fields": {FIELD: {"state": "ok", "points": [{"knownFrom": "2023-11-20", "v": 4}]}}}


def _supply(fails):
    """A supply that raises ``NotSupplied`` ``fails`` times, then answers; ``calls`` counts the asks."""
    seen = {"calls": 0}

    def supply(rows):
        seen["calls"] += 1
        if seen["calls"] <= fails:
            raise der.NotSupplied("the figures are not in hand")
        return {"data_columns": {"X": [1.0] * len(rows)}}
    return supply, seen


def test_THE_CASE_figures_on_their_way_are_asked_for_again_until_they_land(monkeypatch):
    monkeypatch.setattr(ads, "financial_document", lambda sym: dict(PENDING))
    supply, seen = _supply(fails=3)
    slept = []
    assert dsd.gathered(supply, ROWS, "ACME", sleep=slept.append)["data_columns"]["X"][0] == 1.0
    assert seen["calls"] == 4 and slept == [dsd.DATA_WAIT_STEP_S] * 3


def test_figures_that_land_between_the_ask_and_the_look_are_asked_for_once_more(monkeypatch):
    docs = [dict(PENDING), {"state": "ready"}]
    monkeypatch.setattr(ads, "financial_document", lambda sym: docs.pop(0))
    supply, seen = _supply(fails=2)
    assert dsd.gathered(supply, ROWS, "ACME", sleep=lambda s: None) and seen["calls"] == 3


@pytest.mark.parametrize("doc", [None, {"state": "ready", "familyState": "refused"}, {"state": "ready", "fields": {}}],
                         ids=["no-document", "refused", "ready-without-the-field"])
def test_CONTROL_a_read_that_is_not_coming_is_never_waited_for(monkeypatch, doc):
    monkeypatch.setattr(ads, "financial_document", lambda sym: doc)
    supply, seen = _supply(fails=99)
    slept = []
    with pytest.raises(der.NotSupplied):
        dsd.gathered(supply, ROWS, "ACME", sleep=slept.append)
    assert seen["calls"] == 1 and slept == []


def test_CONTROL_the_wait_ends_and_a_supply_that_answers_is_asked_once(monkeypatch):
    monkeypatch.setattr(ads, "financial_document", lambda sym: dict(PENDING))
    supply, seen = _supply(fails=99)
    with pytest.raises(der.NotSupplied):
        dsd.gathered(supply, ROWS, "ACME", wait_s=0.0, sleep=lambda s: None)
    assert seen["calls"] == 1
    supply, seen = _supply(fails=0)
    slept = []
    assert dsd.gathered(supply, ROWS, "ACME", sleep=slept.append) and seen["calls"] == 1 and slept == []
    assert dsd.DATA_WAIT_S < dsv.CHECK_CEILING_S / 2                    # the wait never eats the check's own ceiling


@pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")
def test_THE_RUN_a_document_that_lands_inside_the_wait_is_checked(monkeypatch):
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(dsd, "DATA_WAIT_STEP_S", 0.0)
    asked = {"n": 0}

    def document(sym):
        asked["n"] += 1
        return dict(PENDING) if asked["n"] <= 3 else dict(READY)
    monkeypatch.setattr(ads, "financial_document", document)
    v = dsv.verify_js(DATA_JS, "plot the analyst rating", {"sym": "ACME", "tf": "D"}, list(ROWS))
    assert v.ran and not v.skipped, (v.skipped, asked)
    assert dsd.unchecked_line(v, DATA_JS) is None


@pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")
def test_THE_RUN_a_document_that_never_lands_is_a_skip_and_the_line_says_so(monkeypatch):
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(dsd, "DATA_WAIT_S", 0.0)
    monkeypatch.setattr(ads, "financial_document", lambda sym: dict(PENDING))
    v = dsv.verify_js(DATA_JS, "plot the analyst rating", {"sym": "ACME", "tf": "D"}, list(ROWS))
    assert (v.ran, v.skipped) == (False, "supply-missing")
    assert dsv.line_for(v) is None and dsd.unchecked_line(v, DATA_JS) == dsd.UNCHECKED_LINE


def test_the_line_is_said_only_of_a_data_build_whose_read_was_not_held():
    skipped = lambda why: dsv.Verdict(skipped=why)  # noqa: E731
    for why in dsd.NOT_HELD_SKIPS:
        assert dsd.unchecked_line(skipped(why), DATA_JS) == dsd.UNCHECKED_LINE
    assert dsd.unchecked_line(dsv.Verdict(ran=True, facts={"unread": ["EV-FAR-D0"], "events": []}), DATA_JS) == dsd.UNCHECKED_LINE
    built = DATA_JS.replace("data: ['EV-FAR-D0']", "data: ids")
    assert dsd.unchecked_line(skipped("declares-reads"), built) == dsd.UNCHECKED_LINE
    # controls: a build that reads no data series, a skip that is not about a read, a run that held its reads, a finding
    for why in dsd.NOT_HELD_SKIPS:
        assert dsd.unchecked_line(skipped(why), PRICE_JS) is None
    for why in ("off", "no-chart", "few-bars", "no-engine", "engine:refused", "ceiling", "error", ""):
        assert dsd.unchecked_line(skipped(why), DATA_JS) is None
    assert dsd.unchecked_line(dsv.Verdict(ran=True, facts={"events": []}), DATA_JS) is None
    found = dsv.Verdict(ran=True, facts={"unread": ["X"]}, findings=[dsv.Finding("lookahead", "r", "s")])
    assert dsd.unchecked_line(found, DATA_JS) is None
    for odd in (None, 7, object()):
        assert dsd.unchecked_line(odd, DATA_JS) is None and dsd.unchecked_line(skipped("supply-missing"), odd) is None


def test_the_line_opens_as_the_doors_own_unfinished_line_does():
    from api.services import reply_claims
    assert reply_claims.DOOR_LINE.match(dsd.UNCHECKED_LINE) and dsv.member_safe(dsd.UNCHECKED_LINE)
    assert dsd.UNCHECKED_LINE.split(",")[0] == dsv.SELF_CHECK_UNFINISHED_LINE.split(",")[0]


def _answer(source):
    return {"disposition": "script", "name": "Rating", "source": source, "reply": "Plots the analyst rating as a line."}


def test_THE_TURN_a_data_build_whose_check_was_skipped_says_it_was_not_tested(model, monkeypatch):  # noqa: F811
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: dsv.Verdict(skipped="supply-missing"))
    model["answers"].append(_answer(DATA_JS))
    out = _turn("plot the analyst rating")
    assert out["ok"] and dsd.UNCHECKED_LINE in out["reply"] and out["reply"].count("I couldn't test") == 1


def test_CONTROL_THE_TURN_a_price_build_with_the_same_skip_says_nothing(model, monkeypatch):  # noqa: F811
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: dsv.Verdict(skipped="supply-missing"))
    model["answers"].append({**_answer(PRICE_JS), "reply": "Plots the 50-day simple average of the close."})
    out = _turn("Plot the 50 day moving average")
    assert out["ok"] and "couldn't test" not in out["reply"]


def test_CONTROL_THE_TURN_a_data_build_that_was_checked_says_only_its_own_line(model, monkeypatch):  # noqa: F811
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: dsv.Verdict(ran=True, facts={"events": []}))
    model["answers"].append(_answer(DATA_JS))
    out = _turn("plot the analyst rating")
    assert out["ok"] and "couldn't test" not in out["reply"]
