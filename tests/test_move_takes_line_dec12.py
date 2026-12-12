"""(2026-12-12, canary A2m multi_part-008, both reps) "put the slope on its own scale": the slope was drawn as a new
indicator and stayed in the MACD as well, unsaid. A line that gets a pane of its own leaves the one it was in, in the
same answer (`definition_conversation.move_takes_the_line`)."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import edit_scope as es
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, CHART, writes_js  # noqa: F401
from tests.test_p2_truth_server import call, conv, emits, env, model, num, out, view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- `lane` is a fixture

CLOSE = {"type": "series", "name": "close"}
ASK = "put the slope on its own scale"
SLOPE = """indicator({
  name: 'MACD Histogram Slope', pane: 'own', inputs: { len: { type: 'int', default: 9, label: 'Slope length' } },
  data: [], symbols: [], timeframes: [],
  outputs: { slope: { type: 'line', label: '%s', color: '%s', width: 2 },
    zero: { type: 'hline', label: 'Zero', price: 0, color: '#787b86' } },
  compute(bar) { return { slope: bar.close - bar.open } },
})"""


def _script(label="Histogram slope (per 9 bars)", color="#9C27B0"):
    return SLOPE % (label, color)


def _view(keys=("macd", "slope")):
    labels = {"macd": "MACD", "slope": "Histogram slope (per 9 bars)"}
    v = view(2, [out(k, call("sma", CLOSE, num(9)), label=labels[k]) for k in keys])
    for o in v["definition"]["outputs"]:
        o["presentation"]["color"] = {"macd": "#2962ff", "slope": "#9c27b0"}[o["key"]]
        o["primary"] = o["key"] == "macd"
    v["definition"]["name"] = {"untrusted_text": "MACD with slope"}
    return v


def _result(source):
    return {"ok": True, "disposition": "answer", "turn": "js", "reply": "The slope has its own pane.", "envelope": {"ops": []},
            "script": {"name": "S", "source": source, "data": [], "round": 0}, "verified": {"ok": True}}


@pytest.mark.parametrize("source", [_script(), _script(label="MACD Histogram Slope")])      # rep 1, rep 2
def test_THE_FINDING_the_moved_line_leaves_the_indicator_it_was_in(source):
    r = dc.move_takes_the_line(_result(source), ASK, _view())
    assert r["turn"] == "patch" and r["disposition"] == "change" and "script" not in r
    assert r["envelope"]["ops"] == [{"op": "remove_output", "output": "slope"}] and r["envelope"]["baseRevision"] == 2
    second = r["second_indicator"]
    assert second["turn"] == "js" and second["script"]["source"] == source and second["script"]["companion"] is True
    assert 'I took "Histogram slope (per 9 bars)" out of MACD with slope' in r["reply"]
    assert "press Add to chart" in r["reply"] and "Undo" in r["reply"]


def test_the_new_indicators_own_reply_never_says_the_old_one_is_unchanged():
    result = _result(_script())
    result["reply"] = f"The slope has its own pane. {dc.SECOND_INDICATOR_LINE}"
    assert dc.move_takes_the_line(result, ASK, _view())["second_indicator"]["reply"] == "The slope has its own pane."


@pytest.mark.parametrize("verified", [None, {"ok": False}, {}])
def test_CONTROL_a_new_indicator_that_was_not_seen_to_run_never_costs_the_member_the_line(verified):
    result = {**_result(_script()), "verified": verified}
    r = dc.move_takes_the_line(result, ASK, _view())
    assert r["turn"] == "js" and "is still drawn in MACD with slope too" in r["reply"]


@pytest.mark.parametrize("source,v,script", [
    (_script(label="Relative volume", color="#ff9800"), _view(), None),                    # another line
    (_script(label="Relative volume"), _view(), None),                                     # the colour alone is not the line
    (_script().replace("zero: { type: 'hline'", "b: { type: 'line'"), _view(), None),      # more than that line
    (_script(), _view(), {"lane": "js", "source": _script()}),                             # an edit of the script beside it
])
def test_CONTROL_anything_but_the_same_line_alone_is_as_it_came(source, v, script):
    result = _result(source)
    assert dc.move_takes_the_line(result, ASK, v, script) is result


def test_where_it_cannot_leave_cleanly_the_reply_says_it_is_drawn_twice():
    only, filled, primary = _view(keys=("slope",)), _view(), _view()
    filled["definition"]["outputs"][0]["presentation"]["fill"] = {"with": "slope"}
    primary["definition"]["outputs"][1]["primary"] = True
    for v, ask in ((only, ASK), (filled, ASK), (primary, ASK), (_view(), "also draw the slope in a pane of its own")):
        r = dc.move_takes_the_line(_result(_script()), ask, v)
        assert r["turn"] == "js" and "is still drawn in MACD with slope too" in r["reply"], ask


@pytest.mark.parametrize("words,companion", [
    ("make the histogram slope line orange", True), ("make the slope orange", True), ("make the slope length 20", True),
    ("make the histogram orange", False), ("make the MACD thicker", False), ("make it red", False),
])
def test_THE_FINDING_words_about_the_moved_line_reach_it_and_words_about_the_rest_do_not(words, companion):
    v = _view(keys=("macd",))
    v["definition"]["outputs"].append({**v["definition"]["outputs"][0], "key": "hist", "label": {"untrusted_text": "Histogram"}})
    v["definition"]["name"] = {"untrusted_text": "MACD with Histogram Slope"}       # the name keeps the moved line's word
    prior = {"lane": "js", "source": _script(), "name": "MACD Histogram Slope", "companion": True}
    assert dc.companion_named(words, prior, v) is companion


def test_at_the_door_the_answer_carries_both(conv, clean_env, model, lane, monkeypatch):
    # the canary's own path: the formula lane hands the line on as a second indicator, and JavaScript writes it
    declined = env(2, [], disposition="unsupported", reply="One indicator draws in one place.",
                   note=f"{dc.SECOND_INDICATOR_NOTE} histogram slope over 9 bars, in its own pane")
    model([emits(declined)] + [writes_js(_script(), reply="The slope has a pane and scale of its own.") for _ in range(3)])
    from api.services import door_self_verify as dsv
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: dsv.Verdict(ran=True, facts={"bars": 260, "sym": "AAPL", "tf": "D", "lines": 1}))
    r = conv.converse(ASK, user_id="u1", view=_view(), chart=CHART, admin=True, accepts=ACCEPTS_JS)
    assert r["ok"] is True and r["turn"] == "patch", r
    assert r["envelope"]["ops"] == [{"op": "remove_output", "output": "slope"}]
    assert r["second_indicator"]["script"]["source"] == _script()
    assert 'I took "Histogram slope (per 9 bars)" out' in r["reply"] and r["envelope"]["reply"] == r["reply"]
    assert es.line_drawn_twice(_view(), _script(), "js")["removable"] is True
