"""(2026-12-23, low-pass study class 8) A SHADE OR BAR COLOUR NOBODY ASKED FOR, ON MOST BARS, IS A FINDING (`door_crowded_marks`).

Positives and controls for each rule: the type, the share (`SHARE`, measured), the member's words (`ASKED`, written
once), the first build only, the bars needed, the kill switch; then the run, the repair note, and the turn.
"""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services import door_crowded_marks as dcm
from api.services import door_finding_words as words
from api.services import door_self_verify as dsv

N = 200
ASK = "mark the follow-through day and keep it on until the rally low is undercut"


def _meta(kind="background", **spec):
    return {"pane": "price", "outputs": {"on": {"type": kind, "label": "Follow-through on", **spec},
                                         "ftd": {"type": "marker", "label": "Follow-through day"}}}


def _col(share, n=N):
    painted = int(round(share * n))
    return [0] * (n - painted) + [4294901760] * painted


def _found(share, kind="background", message=ASK, earlier=(), n=N, **spec):
    return dcm.findings(_meta(kind, **spec), {"on": _col(share, n), "ftd": [0] * n}, message, earlier)


# ── the rule ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_THE_CASE_an_unasked_background_on_most_bars_is_one_finding_with_one_repair():
    found = _found(0.85)
    assert [f.code for f in found] == [dcm.CODE] and found[0].key == "on"
    assert found[0].sentence == "the background `Follow-through on` is on 85% of the bars checked, so it tints most of the chart"
    assert "paint only the bar where its state starts" in found[0].detail and "Keep every signal" in found[0].detail


def test_a_bar_colour_on_most_bars_is_the_same_finding():
    found = _found(0.9, kind="barcolor")
    assert [f.code for f in found] == [dcm.CODE] and found[0].sentence.startswith("the bar colour ")


@pytest.mark.parametrize("share, fires", [(0.2, False), (0.4, False), (0.405, True), (0.54, True), (1.0, True)])
def test_the_share_is_measured_against_SHARE(share, fires):
    assert bool(_found(share)) is fires


def test_CONTROL_a_marker_a_hidden_shade_and_a_short_run_are_not_judged():
    assert dcm.findings({"outputs": {"m": {"type": "marker"}}}, {"m": [1] * N}, ASK) == []
    assert _found(0.9, hidden=True) == []
    assert _found(0.9, n=dcm.MIN_BARS - 1) == []


@pytest.mark.parametrize("ask", [
    "Shade the background while the stock trends up", "Tint the chart green whenever it beats SPY",
    "highlight the bars inside the range", "colour the candles by trend", "a teal background during bullish stretches",
    "paint the regime", "red when volatility is high, shown as a zone", "an orange bg on squeeze days",
])
def test_CONTROL_a_shade_or_colour_the_member_asked_for_is_theirs(ask):
    assert dcm.asked(ask) and _found(0.9, message=ask) == []


@pytest.mark.parametrize("ask", [ASK, "mark distribution days with clusters in red", "arrows when the 8 EMA crosses the 21"])
def test_asks_that_name_no_shade_are_judged(ask):
    assert not dcm.asked(ask) and _found(0.9, message=ask)


def test_CONTROL_a_follow_up_is_never_judged_and_an_earlier_ask_for_a_shade_counts():
    assert _found(0.9, earlier=["make the arrows bigger"]) == []
    assert dcm.asked("make it smaller", ["shade the background while it trends"])


def test_the_kill_switch(monkeypatch):
    monkeypatch.setenv(dcm.ENV, "off")
    assert _found(0.9) == []


def test_CONTROL_what_it_cannot_read_is_no_finding():
    assert dcm.findings(None, None, ASK) == [] and dcm.findings({"outputs": 7}, {}, ASK) == []


# ── said to the member in plain words; told to the repair in full ────────────────────────────────────────────────────
def test_the_member_reads_the_fact_and_the_repair_reads_the_fix():
    f = _found(0.85)[0]
    said = dsv.member_sentence(f)
    assert said == f.sentence and dsv.member_safe(said) and list(words.machine_words(said)) == []
    note = dsv.repair_note({"bars": N, "sym": "AAPL", "tf": "D"}, [f], "js")
    assert "85% of the bars" in note and "paint only the bar where its state starts" in note
    line = dsv.off_line({"bars": N, "sym": "AAPL", "tf": "D"}, [f])
    assert line == "UCT's check on 200 AAPL daily bars: the background `Follow-through on` is on 85% of the bars checked, so it tints most of the chart."


# ── on a real run ────────────────────────────────────────────────────────────────────────────────────────────────────
BARS = [{"t": 1735689600 + 86400 * i, "o": 100 + i, "h": 101 + i, "l": 99 + i, "c": 100.5 + i, "v": 1000 + i}
        for i in range(150)]
SHADED = """indicator({ name: 'FTD', pane: 'price',
  outputs: { ftd: { type: 'marker', label: 'Follow-through day', position: 'below' },
             on: { type: 'background', label: 'Follow-through on', color: '#f5c54233' } },
  compute(bar) { return { ftd: bar.index === 10, on: bar.index >= 10 } } })"""


def _verify(message, earlier=()):
    return dsv.verify_js(SHADED, message, {"sym": "AAPL", "tf": "D"}, bars=list(BARS), earlier=earlier)


def test_ON_A_RUN_the_check_finds_it_and_its_controls_do_not(monkeypatch):
    v = _verify(ASK)
    if not v.ran:
        pytest.skip(f"the server lane did not run here: {v.skipped}")
    assert dcm.CODE in [f.code for f in v.findings]
    assert dcm.CODE not in [f.code for f in _verify("shade the background after a follow-through day").findings]
    assert dcm.CODE not in [f.code for f in _verify(ASK, earlier=["mark follow-through days"]).findings]
    monkeypatch.setenv(dcm.ENV, "off")
    assert dcm.CODE not in [f.code for f in _verify(ASK).findings]


# ── in the turn: the one self-check repair, and the tags ─────────────────────────────────────────────────────────────
def _verdict(*codes):
    return dsv.Verdict(ran=True, facts={"bars": N, "sym": "AAPL", "tf": "D", "to": "2026-12-11"},
                       findings=[_found(0.85)[0] if c == dcm.CODE else dsv.Finding(c, "x", "`x` never fired") for c in codes])


@pytest.fixture
def model(monkeypatch):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    from api.services import script_js_conversation as sjs
    seen = {"messages": [], "answers": [], "verdicts": []}

    def fake(messages):
        seen["messages"].append(messages)
        block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=seen["answers"].pop(0), id="toolu_1")
        usage = SimpleNamespace(input_tokens=10, output_tokens=20, cache_read_input_tokens=0, cache_creation_input_tokens=0)
        return SimpleNamespace(content=[block], usage=usage), 10, 20
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: seen["verdicts"].pop(0))
    return seen


def _turn(trace):
    from api.services import script_js_conversation as sjs
    return sjs.js_turn(ASK, user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace)


def _answer(source):
    return {"disposition": "script", "name": "FTD", "source": source, "reply": "A yellow flag marks each follow-through day."}


def test_IN_THE_TURN_the_shade_gets_the_one_repair_and_the_turn_is_tagged_repaired(model):
    fixed = SHADED.replace("bar.index >= 10", "bar.index === 10")
    model["answers"] += [_answer(SHADED), _answer(fixed)]
    model["verdicts"] += [_verdict(dcm.CODE), _verdict(), _verdict()]
    trace = {}
    out = _turn(trace)
    assert out["ok"] and out["script"]["source"] == fixed and len(model["messages"]) == 2
    assert trace["js"]["verify_repaired"] == [dcm.CODE] and trace["js"]["crowded_marks_repaired"] is True
    assert "paint only the bar where its state starts" in str(model["messages"][1][-1]["content"])
    assert "crowded_marks_said" not in trace["js"] and "tints most of the chart" not in out["reply"]


def test_IN_THE_TURN_a_repair_that_keeps_it_ships_with_the_fact_said(model):
    again = SHADED.replace("'FTD'", "'FTD 2'")
    model["answers"] += [_answer(SHADED), _answer(again)]
    model["verdicts"] += [_verdict(dcm.CODE)] * 4
    trace = {}
    out = _turn(trace)
    assert trace["js"]["crowded_marks_said"] is True and "crowded_marks_repaired" not in trace["js"]
    assert "is on 85% of the bars checked, so it tints most of the chart" in out["reply"]


def test_IN_THE_TURN_CONTROL_a_clean_build_starts_no_repair_and_carries_no_tag(model):
    model["answers"] += [_answer(SHADED)]
    model["verdicts"] += [_verdict(), _verdict()]
    trace = {}
    out = _turn(trace)
    assert out["ok"] and len(model["messages"]) == 1
    assert not {"crowded_marks_said", "crowded_marks_repaired", "verify_repaired"} & set(trace["js"])


def test_the_tags_are_route_names():
    from api.services import definition_conversation as dconv
    assert {"crowded_marks_repaired", "crowded_marks_said"} <= set(dconv.JS_STEP_FLAGS)
    assert dconv.routes_of({"js": {"crowded_marks_said": True}}) == "js:crowded_marks_said"
    assert dcm.CODE in dsv.MEMBER_FACTS
