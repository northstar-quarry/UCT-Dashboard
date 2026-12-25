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


# ── (2026-12-24, second rig drive) the row is quiet: the smallest size, a colour no other mark wears ─────────────────
def _built(state="#ef444433", **more):
    """A build of our own: a red signal, a yellow one coloured bar by bar, a line, the shade, and colour settings."""
    outs = {"warn": {"type": "marker", "label": "Warning day", "color": "#EF4444", "position": "above"},
            "go": {"type": "marker", "label": "Go day", "color": "#FACC15", "barColor": True, "position": "below"},
            "avg": {"type": "line", "label": "Average", "color": "#2962FF"},
            "note": {"type": "value", "label": "Count", "color": "#123456"},
            "gone": {"type": "marker", "label": "Hidden mark", "color": "#00FF00", "hidden": True},
            "on": {"type": "background", "label": "Warning on", "color": state}}
    outs.update(more)
    ins = {"warnCol": {"type": "color", "default": "#ef4444", "label": "Warning colour"},
           "edgeCol": {"type": "color", "default": "#a78bfa", "label": "Edge line colour"},
           "onCol": {"type": "color", "default": state, "label": "Warning on colour"},
           "len": {"type": "int", "default": 20, "label": "Length"}}
    return {"pane": "price", "outputs": outs, "inputs": ins}


GO_COLOURS = [0, 0xFF15CCFA, 0, 0xFF5A1EE8]        # packed 0xTTBBGGRR: #FACC15, then #E81E5A on a later bar
COLS = {"on": _col(0.85), "go__color": GO_COLOURS, "warn": [0] * N, "go": [0] * N}


def test_QUIET_the_note_asks_for_the_smallest_size_and_names_every_colour_taken_in_the_programs_order():
    d = dcm.findings(_built(), COLS, ASK)[0].detail
    assert d.startswith("TO FIX: ") and "`size: 'tiny'` (the smallest size)" in d and "ONE `marker` output" in d
    assert ("they are drawn in #EF4444 (`Warning day`), #FACC15 (`Go day`), #E81E5A (`Go day`), #2962FF (`Average`), "
            "#A78BFA (`Edge line colour`).") in d
    assert "#123456" not in d and "#00FF00" not in d and "Warning on colour" not in d    # a value, a hidden mark, its own
    assert "Change nothing else." in d and dcm.findings(_built(), COLS, ASK)[0].detail == d   # the same every time


def test_QUIET_the_size_named_is_the_smallest_the_writers_contract_offers():
    from pathlib import Path
    contract = (Path(__file__).resolve().parents[1] / "api" / "data" / "script_lane_contract.md").read_text("utf-8")
    assert f"`size` is `'{dcm.ROW_SIZE}'` to `'huge'`" in contract


def test_QUIET_a_state_in_another_marks_hue_is_asked_for_a_neutral_grey():
    d = dcm.findings(_built(), COLS, ASK)[0].detail
    assert "The state's own hue #EF4444 is already the colour of `Warning day`, so draw the row in the neutral grey '#787B86'" in d


def test_QUIET_a_state_in_a_hue_of_its_own_is_asked_for_a_muted_version_of_it():
    d = dcm.findings(_built(state="#22d3ee33"), COLS, ASK)[0].detail
    assert "Draw the row in a muted version of the state's own hue, '#4DA7BA' (from #22D3EE)" in d and "grey" not in d


def test_QUIET_a_grey_another_mark_wears_is_never_offered():
    more = {"base": {"type": "line", "label": "Base", "color": "#787b86"}}
    d = dcm.findings(_built(**more), COLS, ASK)[0].detail
    assert "#787B86 (`Base`)" in d and "neutral grey '#9598A1'" in d


def test_QUIET_a_state_painted_bar_by_bar_with_no_colour_declared_reads_the_colour_it_paints():
    meta = _built()
    del meta["outputs"]["on"]["color"]
    painted = [0] * 20 + [0x334444EF] * 180                         # #EF4444 at 20% on 180 of 200 bars
    d = dcm.findings(meta, {**COLS, "on": painted}, ASK)[0].detail
    assert "own hue #EF4444 is already the colour of `Warning day`" in d


def test_QUIET_CONTROL_nothing_else_drawn_names_no_colours():
    d = _found(0.85)[0].detail
    assert "they are drawn in" not in d and "a muted version of the state's own hue" in d and "`size: 'tiny'`" in d


def test_QUIET_the_kill_switch_gives_the_first_words(monkeypatch):
    monkeypatch.setenv(dcm.QUIET_ENV, "off")
    d = dcm.findings(_built(), COLS, ASK)[0].detail
    assert d == dcm.REPAIR.format(key="on", pct=85) and "tiny" not in d and "same hue at full strength" in d
    assert dcm.COLOURS not in dcm.marks(_built(), COLS, ASK)


def test_QUIET_marks_carry_each_drawn_outputs_colours_and_its_edge():
    row = {"type": "marker", "label": "Warning on", "color": "#ef4444", "position": "bottom", "shape": "square"}
    m = dcm.marks(_built(**{"on": row}), COLS, ASK)
    assert m[dcm.COLOURS] == {"warn": (frozenset({"#EF4444"}), False), "go": (frozenset({"#FACC15", "#E81E5A"}), False),
                              "avg": (frozenset({"#2962FF"}), False), "on": (frozenset({"#EF4444"}), True)}


def _cv(marks, colours, *codes):
    return _v({**marks, dcm.COLOURS: colours} if colours is not None else marks, *codes)


RED, GREY = frozenset({"#EF4444"}), frozenset({"#787B86"})


def test_CLASH_a_row_in_another_marks_colour_is_held_and_its_draft_ships():
    now = _cv({"row": (320, STATE), "ftd": (320, FTD)}, {"row": (RED, True), "ftd": (RED, False)})
    assert dcm.row_clash(DRAFT, now) and dcm.keep_draft(DRAFT, now) and not dcm.state_lost(DRAFT, now)


@pytest.mark.parametrize("now", [
    _cv({"row": (320, STATE), "ftd": (320, FTD)}, {"row": (GREY, True), "ftd": (RED, False)}),     # a colour of its own
    _cv({"row": (320, STATE), "ftd": (320, FTD)}, {"row": (RED, False), "ftd": (RED, False)}),     # not an edge row
    _cv({"row": (320, FTD), "ftd": (320, FTD), "s": (320, STATE)},
        {"row": (RED, True), "ftd": (RED, False)}),                                                  # the row is not the state
    _cv({"row": (320, STATE), "ftd": (320, FTD)}, None),                                             # no colours read
])
def test_CLASH_CONTROL_a_quiet_row_or_one_that_is_not_the_state_is_no_clash(now):
    assert not dcm.row_clash(DRAFT, now) and not dcm.keep_draft(DRAFT, now)


def test_CLASH_CONTROL_a_repair_that_mended_something_else_ships_and_the_switch_holds_nothing(monkeypatch):
    draft = _v({"on": (320, STATE), "ftd": (320, FTD)}, dcm.CODE, "never-fires")
    now = _cv({"row": (320, STATE), "ftd": (320, FTD)}, {"row": (RED, True), "ftd": (RED, False)})
    assert dcm.row_clash(draft, now) and not dcm.keep_draft(draft, now)
    monkeypatch.setenv(dcm.QUIET_ENV, "off")
    assert not dcm.row_clash(DRAFT, now) and not dcm.keep_draft(DRAFT, now)


def test_CLASH_the_colours_entry_is_never_read_as_an_output():
    now = _cv({"row": (320, STATE), "ftd": (320, FTD)}, {"row": (GREY, True)})
    assert not dcm.state_lost(DRAFT, now)
    assert dcm.state_lost(DRAFT, _cv({"ftd": (320, FTD)}, {"ftd": (RED, False)}))


RED_FTD = SHADED.replace("position: 'below' }", "position: 'below', color: '#f5c542' }")
LOUD = RED_FTD.replace("on: { type: 'background', label: 'Follow-through on', color: '#f5c54233' }",
                       "on: { type: 'marker', label: 'Follow-through on', position: 'bottom', shape: 'square', color: '#f5c542' }")
QUIET = LOUD.replace("shape: 'square', color: '#f5c542' }", "shape: 'square', size: 'tiny', color: '#787b86' }")


def test_ON_A_RUN_a_row_in_the_signals_colour_clashes_and_a_grey_tiny_row_does_not():
    def run(src):
        return dsv.verify_js(src, ASK, {"sym": "AAPL", "tf": "D"}, bars=list(BARS))
    draft = run(RED_FTD)
    if not draft.ran:
        pytest.skip(f"the server lane did not run here: {draft.skipped}")
    f = [x for x in draft.findings if x.code == dcm.CODE][0]
    assert "#F5C542 (`Follow-through day`)" in f.detail and "neutral grey '#787B86'" in f.detail
    loud, quiet = run(LOUD), run(QUIET)
    assert dcm.row_clash(draft, loud) and dcm.keep_draft(draft, loud)
    assert assert_row_ok(quiet) and not dcm.row_clash(draft, quiet) and not dcm.keep_draft(draft, quiet)


def test_IN_THE_TURN_a_repair_whose_row_wears_a_signals_colour_ships_the_draft(model):
    model["answers"] += [_answer(SHADED), _answer(ROW)]
    draft = _verdict(dcm.CODE)
    draft.marks = {"on": (N, STATE), "ftd": (N, FTD)}
    model["verdicts"] += [draft, _cv({"on": (N, STATE), "ftd": (N, FTD)}, {"on": (RED, True), "ftd": (RED, False)}),
                          _verdict()]
    trace = {}
    out = _turn(trace)
    assert out["script"]["source"] == SHADED and trace["js"]["crowded_marks_lost"] is True
    assert "is on 85% of the bars checked, so it tints most of the chart" in out["reply"]


# ── (2026-12-24, the quiet row's rig drive) a colour the member named for the state outranks the clash ───────────────
# Asked for "clusters in red", the quiet-row note sent the row to grey: the build lost the member's red and never said so.
NAMED_ASK = "mark warning days above the bar and keep the warning state in red, then arrows on a cross"


def test_NAMED_a_colour_named_for_the_state_with_a_clash_keeps_the_hue_and_asks_for_side_and_shape():
    d = dcm.findings(_built(), COLS, NAMED_ASK)[0].detail
    assert "The member asked for this state in red: draw the row in that red '#EF4444', the colour they named" in d
    assert "`Warning day` also wears red: keep the member's red on this row all the same" in d
    assert "tell the two apart by side and shape" in d and "never change a colour the member named on the other mark" in d
    assert "neutral grey '" not in d and "muted version" not in d
    assert "`size: 'tiny'`" in d and "ONE `marker` output" in d


def test_NAMED_a_colour_named_for_the_state_with_no_clash_keeps_the_hue_and_says_nothing_of_another_mark():
    d = dcm.findings(_built(state="#22d3ee33"), COLS, "show the warning state in cyan")[0].detail
    assert "The member asked for this state in cyan: draw the row in that cyan '#22D3EE'" in d
    assert "also wear" not in d and "side and shape" not in d and "grey '" not in d and "muted version" not in d


def test_NAMED_the_states_own_colour_named_anywhere_counts_and_an_unsure_clause_is_named():
    # "red" said in a clause that is not about the state, while the state's own colour is red: the member's hue
    assert dcm.named_hue(_built(), COLS, "on", "a red average line, please") == ("red", "red")
    # one clause about the state and another part (never split at "and"): unsure, so it is the member's colour
    assert dcm.named_hue(_built(state="#22d3ee33"), COLS, "on", "warning days and the warning state in pink") == ("pink", "pink")
    # an earlier turn's words count too
    assert dcm.named_hue(_built(state="#22d3ee33"), COLS, "on", "make it smaller", ["the warning state in pink"]) == ("pink", "pink")


def test_NAMED_a_colour_the_member_named_that_the_build_does_not_wear_is_asked_by_its_word_value():
    d = dcm.findings(_built(), COLS, "keep the warning state in blue")[0].detail
    assert "The member asked for this state in blue: draw the row in that blue '#2962FF'" in d
    assert "`Average` also wears blue" in d


def test_NAMED_CONTROL_no_colour_named_is_the_muted_hue_or_the_grey_as_before():
    assert dcm.named_hue(_built(), COLS, "on", ASK) is None
    assert "neutral grey '#787B86'" in dcm.findings(_built(), COLS, ASK)[0].detail
    assert "muted version of the state's own hue" in dcm.findings(_built(state="#22d3ee33"), COLS, ASK)[0].detail


def test_NAMED_CONTROL_a_colour_named_for_a_different_part_only_is_as_before():
    ask = "mark the warning days, and draw the average as a blue line"
    meta = _built(state="#22d3ee33")
    assert dcm.named_hue(meta, COLS, "on", ask) is None
    d = dcm.findings(meta, COLS, ask)[0].detail
    assert "muted version of the state's own hue" in d and "asked for this state" not in d


def test_NAMED_CONTROL_the_kill_switch_gives_the_first_words_and_holds_nothing(monkeypatch):
    monkeypatch.setenv(dcm.QUIET_ENV, "off")
    d = dcm.findings(_built(), COLS, NAMED_ASK)[0].detail
    assert d == dcm.REPAIR.format(key="on", pct=85) and "asked for this state" not in d
    m = dcm.marks(_built(), COLS, NAMED_ASK)
    assert dcm.NAMED not in m and dcm.COLOURS not in m


def test_NAMED_marks_carry_the_family_named_for_each_shade_and_never_read_it_as_an_output():
    assert dcm.marks(_built(), COLS, NAMED_ASK)[dcm.NAMED] == {"on": "red"}
    assert dcm.NAMED not in dcm.marks(_built(state="#22d3ee33"), COLS, ASK)
    draft = _v({"on": (320, STATE), "ftd": (320, FTD), dcm.NAMED: {"on": "red"}}, dcm.CODE)
    assert not dcm.state_lost(draft, _cv({"row": (320, STATE), "ftd": (320, FTD)}, {"row": (GREY, True)}))


def test_NAMED_CLASH_a_row_sharing_only_the_members_hue_is_no_clash_and_another_shared_colour_still_is():
    draft = _v({"on": (320, STATE), "ftd": (320, FTD), dcm.NAMED: {"on": "red"}}, dcm.CODE)
    now = _cv({"row": (320, STATE), "ftd": (320, FTD)}, {"row": (RED, True), "ftd": (RED, False)})
    assert not dcm.row_clash(draft, now) and not dcm.keep_draft(draft, now)
    assert dcm.row_clash(DRAFT, now)                              # the same repair, no colour named: held, as before
    both = frozenset({"#EF4444", "#787B86"})
    now2 = _cv({"row": (320, STATE), "ftd": (320, FTD)}, {"row": (both, True), "ftd": (both, False)})
    assert dcm.row_clash(draft, now2)                             # a grey shared as well is still a clash
    blue = _v({"on": (320, STATE), "ftd": (320, FTD), dcm.NAMED: {"on": "blue"}}, dcm.CODE)
    assert dcm.row_clash(blue, now)                               # the member named another hue: red is a clash


def test_NAMED_ON_A_RUN_a_row_in_the_members_named_colour_is_kept():
    ask = "mark follow-through days and keep the follow-through state in yellow"

    def run(src):
        return dsv.verify_js(src, ask, {"sym": "AAPL", "tf": "D"}, bars=list(BARS))
    draft = run(RED_FTD)
    if not draft.ran:
        pytest.skip(f"the server lane did not run here: {draft.skipped}")
    f = [x for x in draft.findings if x.code == dcm.CODE][0]
    assert "The member asked for this state in yellow: draw the row in that yellow '#F5C542'" in f.detail
    assert "`Follow-through day` also wears yellow" in f.detail and "neutral grey" not in f.detail
    loud = run(LOUD)
    assert not dcm.row_clash(draft, loud)
