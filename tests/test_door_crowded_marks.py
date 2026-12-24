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
    assert "position: 'bottom'" in found[0].detail and "Keep every signal" in found[0].detail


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
    assert "85% of the bars" in note and "visible on EVERY bar it is on" in note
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
    assert "position: 'bottom'" in str(model["messages"][1][-1]["content"])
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
    assert {"crowded_marks_repaired", "crowded_marks_said", "crowded_marks_lost"} <= set(dconv.JS_STEP_FLAGS)
    assert dconv.routes_of({"js": {"crowded_marks_said": True}}) == "js:crowded_marks_said"
    assert dcm.CODE in dsv.MEMBER_FACTS


# ── (rework after the rig drive) the repair keeps the state seen on every bar of its runs ───────────────────────────
def test_THE_REPAIR_asks_for_a_quiet_row_on_every_bar_of_the_state_never_its_first_bar_or_a_legend_value():
    d = _found(0.85)[0].detail
    assert "on EVERY bar it is on" in d and "a quiet row along the bottom edge of the pane" in d
    assert "`position: 'bottom'`" in d and "`shape: 'square'`" in d and "true on every bar the state is on" in d
    assert "Never mark only the bar where the state starts" in d and "never leave it to a legend value alone" in d
    assert "remove it" not in d and "paint only the bar" not in d


RUNS = [(20, 80), (100, 190), (230, 300)]        # the draft's shade: three runs, 70 + 90 + 70 bars of 320
STATE = frozenset(i for a, b in RUNS for i in range(a, b))
FTD = frozenset(a for a, _ in RUNS)               # a signal on each run's first bar


def _v(marks, *codes):
    found = [dsv.Finding(c, "on", "x") if c == dcm.CODE else dsv.Finding(c, "x", "x") for c in codes]
    return dsv.Verdict(ran=True, findings=found, marks=marks)


DRAFT = _v({"on": (320, STATE), "ftd": (320, FTD)}, dcm.CODE)


def test_KEEP_a_repair_that_marks_the_state_on_every_bar_keeps_it():
    assert not dcm.state_lost(DRAFT, _v({"row": (320, STATE), "ftd": (320, FTD)}))
    # the same key, kept on the same bars at a light tint (no longer a finding), is the state too
    assert not dcm.state_lost(DRAFT, _v({"on": (320, STATE), "ftd": (320, FTD)}))


@pytest.mark.parametrize("now", [
    {"on": (320, FTD), "ftd": (320, FTD)},                         # shaded on the first bar of each run only
    {"start": (320, FTD), "ftd": (320, FTD)},                      # ...under another key
    {"ftd": (320, FTD)},                                            # a legend value: nothing drawn for it
    {"ftd": (320, FTD), "other": (320, frozenset())},              # removed
])
def test_LOST_a_repair_that_shows_the_state_on_its_first_bar_only_or_not_at_all(now):
    assert dcm.state_lost(DRAFT, _v(now)) and dcm.keep_draft(DRAFT, _v(now))


def test_LOST_a_signal_kept_as_it_was_is_not_the_state():
    inside = frozenset(i for i in STATE if i % 5)                  # a signal on 4 in 5 of the state's bars, unchanged
    draft = _v({"on": (320, STATE), "dist": (320, inside)}, dcm.CODE)
    assert dcm.state_lost(draft, _v({"dist": (320, inside)}))
    assert not dcm.state_lost(draft, _v({"dist": (320, inside), "row": (320, STATE)}))


def test_KEEP_is_measured_on_the_bars_after_each_runs_first_bar():
    later = sorted(i for i in STATE if i - 1 in STATE)
    def cover(k):
        return _v({"row": (320, FTD | frozenset(later[:k]))})
    k = int(dcm.KEEP * len(later))
    assert dcm.state_lost(DRAFT, cover(k - 1)) and not dcm.state_lost(DRAFT, cover(k + 1))


def test_the_bars_are_matched_from_the_newest_back():
    longer = frozenset(i + 50 for i in STATE)
    assert not dcm.state_lost(DRAFT, _v({"row": (370, longer)}))
    assert dcm.state_lost(DRAFT, _v({"row": (370, STATE)}))       # read without the shift, half the bars miss


def test_CONTROL_nothing_to_lose_or_nothing_read_is_never_lost():
    short = frozenset(range(0, 300, 3))                           # a state on single bars: no run after its first bar
    assert not dcm.state_lost(_v({"on": (320, short)}, dcm.CODE), _v({}))
    assert not dcm.state_lost(_v({"on": (320, STATE)}), _v({}))   # the draft carried no finding
    assert not dcm.state_lost(DRAFT, _v(None)) and not dcm.state_lost(_v(None, dcm.CODE), _v({}))
    assert not dcm.state_lost(None, None)


def test_keep_draft_CONTROL_a_repair_that_mended_something_else_ships():
    draft = _v({"on": (320, STATE), "ftd": (320, FTD)}, dcm.CODE, "never-fires")
    assert dcm.state_lost(draft, _v({"ftd": (320, FTD)}))
    assert not dcm.keep_draft(draft, _v({"ftd": (320, FTD)}))
    assert dcm.keep_draft(draft, _v({"ftd": (320, FTD)}, "never-fires"))


def test_the_kill_switch_holds_no_repair(monkeypatch):
    monkeypatch.setenv(dcm.ENV, "off")
    assert not dcm.keep_draft(DRAFT, _v({"ftd": (320, FTD)}))


def test_marks_reads_what_each_shown_output_draws_on_the_runs_judged():
    meta = {"outputs": {"on": {"type": "background"}, "c": {"type": "barcolor"}, "m": {"type": "marker"},
                        "h": {"type": "marker", "hidden": True}, "l": {"type": "line"}}}
    cols = {"on": [0, 5, 5], "c": [7, 0, 0], "m": [0, 0, 1], "h": [1, 1, 1], "l": [1, 2, 3]}
    assert dcm.marks(meta, cols, ASK) == {"on": (3, frozenset({1, 2})), "c": (3, frozenset({0})), "m": (3, frozenset({2}))}
    assert dcm.marks(meta, cols, "shade the background while it trends") is None
    assert dcm.marks(meta, cols, ASK, ["mark the follow-through day"]) is None


# ── on a real run: what the draft and its repairs draw ──────────────────────────────────────────────────────────────
ROW = SHADED.replace("on: { type: 'background', label: 'Follow-through on', color: '#f5c54233' }",
                     "on: { type: 'marker', label: 'Follow-through on', position: 'bottom', shape: 'square', color: '#f5c542' }")
FIRST = SHADED.replace("on: bar.index >= 10", "on: bar.index === 10")


def test_ON_A_RUN_a_bottom_row_keeps_the_state_and_a_first_bar_shade_loses_it():
    def run(src):
        return dsv.verify_js(src, ASK, {"sym": "AAPL", "tf": "D"}, bars=list(BARS))
    draft = run(SHADED)
    if not draft.ran:
        pytest.skip(f"the server lane did not run here: {draft.skipped}")
    assert draft.marks["on"] == (150, frozenset(range(10, 150)))
    row, first = run(ROW), run(FIRST)
    assert assert_row_ok(row) and not dcm.state_lost(draft, row)
    assert dcm.CODE not in [f.code for f in first.findings] and dcm.state_lost(draft, first)


def assert_row_ok(v):
    """the row is no finding and no crowding advice: an edge row is the quiet form"""
    assert dcm.CODE not in [f.code for f in v.findings]
    assert "marks-crowded" not in [f.code for f in v.advice]
    return True


def test_an_edge_row_is_never_crowding_advice_and_a_row_on_the_candles_still_is():
    intent = SimpleNamespace(every_bar=False)
    col = ([0] * 10 + [1] * 30) * 5
    for pos, advised in (("bottom", False), ("top", False), ("below", True)):
        meta = {"outputs": {"m": {"type": "marker", "label": "On", "position": pos}}}
        assert bool(dsv.check_crowded(meta, {"m": col}, intent)) is advised


# ── in the turn: a repair that lost the state is not shipped ─────────────────────────────────────────────────────────
def test_IN_THE_TURN_a_repair_that_shades_only_the_first_bar_ships_the_draft_with_its_line(model):
    model["answers"] += [_answer(SHADED), _answer(FIRST)]
    draft = _verdict(dcm.CODE)
    draft.marks = {"on": (N, STATE), "ftd": (N, FTD)}
    model["verdicts"] += [draft, _v({"on": (N, FTD), "ftd": (N, FTD)}), _verdict()]
    trace = {}
    out = _turn(trace)
    assert out["ok"] and out["script"]["source"] == SHADED and len(model["messages"]) == 2
    assert trace["js"]["crowded_marks_lost"] is True and trace["js"]["crowded_marks_said"] is True
    assert "crowded_marks_repaired" not in trace["js"]
    assert "is on 85% of the bars checked, so it tints most of the chart" in out["reply"]


def test_IN_THE_TURN_CONTROL_a_repair_with_the_row_ships(model):
    model["answers"] += [_answer(SHADED), _answer(ROW)]
    draft = _verdict(dcm.CODE)
    draft.marks = {"on": (N, STATE), "ftd": (N, FTD)}
    model["verdicts"] += [draft, _v({"on": (N, STATE), "ftd": (N, FTD)}), _verdict()]
    trace = {}
    out = _turn(trace)
    assert out["script"]["source"] == ROW and trace["js"]["crowded_marks_repaired"] is True
    assert "crowded_marks_lost" not in trace["js"] and "tints most of the chart" not in out["reply"]
