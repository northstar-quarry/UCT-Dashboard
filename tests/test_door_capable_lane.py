"""A REQUEST GOES TO A LANE THAT CAN HOLD IT, BY WHAT IT NEEDS (2026-12-11, canary A0 lane class, lane L).

The formula lane declined or shrank what a script lane holds, and the door read the reply's WORDS to decide: a table of
past events was repaired into a smaller one, a ribbon of many coloured lines came back with three coloured, a yearly
reset summed a few days, a restyle on the bench became a second indicator in JavaScript, and a script the chart refused
was edited and shipped refused again. Held: the registry's declared ``needs`` (`capabilities.json`) say what each lane
holds; the formula lane declares a need by id, the door's own gates name theirs, and the turn goes to a lane that holds
it. Synthetic wording, stubs only, no paid calls.
"""
from __future__ import annotations

import json
import pathlib

import pytest

from api.services import capability_registry as reg
from api.services import definition_conversation as dc
from api.services import door_self_verify as dsv
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import SHORT, lane  # noqa: F401 -- `lane` is a fixture by name
from tests.test_door_named_pine_lane import pine_writes
from tests.test_door_pine_decline_to_js import ACCEPTS_JS, js_writes, tools_called
from tests.test_p2_truth_server import RSI14, conv, emits, empty_view, env, model, out, view  # noqa: F401
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


EDITED = SHORT.replace("10", "12").replace("20", "25")
DAILY = {"sym": "AAPL", "tf": "D"}
CLOSE = {"type": "series", "name": "close"}
YEAR = {"type": "series", "name": "year"}


def ema(n):
    return {"type": "call", "name": "ema", "args": [CLOSE, {"type": "num", "value": n}]}


def bench():
    o = out("rsi", RSI14, label="RSI", type_="value")
    o["formula"] = "rsi(close, 14)"
    return view(1, [o], name="RSI")


def declines(note=None, reply="A formula can't do that. Want it as a script?", revision=0):
    extra = {"note": note} if note else {}
    return emits(env(revision, [], disposition="unsupported", reply=reply, **extra))


def builds(ops, reply="Built it.", revision=0, **extra):
    return emits(env(revision, ops, disposition="change", reply=reply, **extra))


def ask(conv, words, v=None, chart=DAILY, accepts=ACCEPTS_JS, **kw):
    return conv.converse(words, user_id="u1", view=v or empty_view(0), chart=chart, admin=True, accepts=accepts, **kw)


# ── the registry ─────────────────────────────────────────────────────────────────────────────────────────────────────
def test_THE_REGISTRY_says_which_lanes_hold_each_need():
    for need in ("event_table", "nested_state", "long_memory", "many_coloured_lines", "event_text", "drawn_shape",
                 "kept_list"):
        assert reg.capable_lanes(need) == ("pine", "js") and reg.beyond("formula", need), need
        assert f"`{need}`" in dc.NEEDS_SCRIPT_RULE
    for held in ("restyle", "latest_table"):                                                 # CONTROL: a formula's own
        assert "formula" in reg.capable_lanes(held) and not reg.beyond("formula", held), held
        assert f"`{held}`" not in dc.NEEDS_SCRIPT_RULE
    assert reg.capable_lanes("no_such_need") == () and not reg.beyond("formula", "no_such_need")


def test_every_gate_a_need_names_hands_the_turn_to_a_script_lane():
    gates = reg.need_gates("formula")
    assert {dc.COLUMN_CAP_GATE, dc.RUNNING_MEMORY_GATE} == gates and gates < dc.SCRIPT_LANE_GATES
    assert gates <= dc._TERMINAL_GATES                        # never repaired into a smaller build first
    assert gates <= dc.BENCH_SCRIPT_GATES and all(g in dc.REFUSALS for g in gates)


@pytest.mark.parametrize("note,need,beyond", [
    ("Needs a script: event_table: the ten heaviest days", "event_table", True),
    ("needs a script: `kept_list`: a median", "kept_list", True),
    ("Needs a script: a label naming the anchor", None, True),              # a part said in words is taken as said
    ("Needs a script: restyle: bigger dots", "restyle", False),             # a formula holds it
])
def test_THE_DECLARATION_is_judged_by_the_registry(note, need, beyond):
    assert dc.declared_need({"note": note})[0] == need
    assert dc.declares_beyond_formula({"note": note}) is beyond


@pytest.mark.parametrize("note", [None, "", "Needs a script:", "Second indicator: the VIX", "a remark"])
def test_CONTROL_no_declaration(note):
    assert dc.declared_need({"note": note}) is None and not dc.declares_beyond_formula({"note": note})


def test_THE_LANE_is_decided_before_a_formula_is_worked_out():
    """(canary A2m session_seasonal-020 / -023) the model wrote 5,700 to 12,500 tokens toward a formula that cannot hold the
    ask and ran past the turn: the rule says to decide from the list first, and answer in one sentence."""
    rule = dc.NEEDS_SCRIPT_RULE
    assert rule.startswith("DECIDE THE LANE FIRST") and rule.index("DECIDE") < rule.index("`event_table`")
    assert "one short sentence" in rule and "the same date in each prior year" in rule and "`scheduled_sessions`" in rule


# ── a need only Pine holds (none today: the mechanism is held on a registry where one is) ───────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("on_bench", [False, True])
@pytest.mark.parametrize("note,want", [("Needs a script: named_choices: pick the symbol from a list", sjs.TOOL_NAME),
                                       ("Needs a script: shifted_back: the lagging span", sjs.TOOL_NAME),
                                       ("Needs a script: scheduled_sessions: shade them", sjs.TOOL_NAME),
                                       ("Needs a script: kept_list: a median", sjs.TOOL_NAME)])       # CONTROL
def test_THE_CASE_a_need_a_program_holds_goes_to_a_program(conv, clean_env, model, lane, note, want, on_bench):
    client = model([declines(note, revision=1 if on_bench else 0),
                    pine_writes() if want == sc.TOOL_NAME else js_writes()])
    r = ask(conv, "let me choose how it compares", bench() if on_bench else None)
    assert tools_called(client) == [dc.TOOL_NAME, want], (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["turn"] == ("script" if want == sc.TOOL_NAME else "js")


@pytest.fixture
def pine_alone(monkeypatch):
    """The registry as it was: the market's schedule is Pine's alone."""
    was = reg.capable_lanes
    monkeypatch.setattr(reg, "capable_lanes", lambda n: ("pine",) if n == "scheduled_sessions" else was(n))


def test_THE_RAIL_a_need_only_pine_holds_reaches_pine_from_a_saved_browser_turn(conv, clean_env, model, lane, pine_alone):
    """(canary session_seasonal-023) the lane is picked by the declared need, never by a word of the ask: the same ask with
    another need goes elsewhere. (Since 2026-12-30 a program reads the exchange's calendar, so today it is a program's.)"""
    q = json.loads((pathlib.Path(__file__).parent / "fixtures/door/scheduled_sessions_browser_turn.json")
                   .read_text(encoding="utf-8"))["request"]
    for need, want, writes in (("scheduled_sessions", sc.TOOL_NAME, pine_writes), ("kept_list", sjs.TOOL_NAME, js_writes)):
        client = model([declines(f"Needs a script: {need}: shade them"), writes(), writes()])
        r = conv.converse(q["message"], user_id="u1", admin=True, **{k: v for k, v in q.items() if k != "message"})
        assert tools_called(client)[:2] == [dc.TOOL_NAME, want], (need, r.get("gate"), r.get("reason"))
        assert f"need:{need}" in r["usage"]["routes"]


def test_no_need_is_pines_alone_and_a_program_holds_what_the_registry_says():
    from api.services import script_server_lane as ssl
    assert [n["id"] for n in reg.needs() if reg.capable_lanes(n["id"]) == ("pine",)] == []
    if ssl.available():                            # a dropdown and a line drawn back in time, run
        got = ssl.run("indicator({ inputs: { m: { type: 'choice', options: ['A', 'B'], default: 'B', label: 'Kind' } }, "
                      "outputs: { x: { type: 'line', offset: -26 } }, compute(bar) { return { x: bar.input.m === 'B' ? 2 : 1 } } })",
                      [{"o": 1, "h": 1, "l": 1, "c": 1, "v": 1, "t": 1_760_000_000 + k * 86400} for k in range(40)])
        assert got["columns"]["x"] == [2] * 40


# ── a table with a row per past event or ranked bar ──────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("words", [
    # (an ask that says "table" is JavaScript's first by its words: `test_door_table_that_walks_the_past.py`)
    "List the last 10 earnings reactions in the corner: date, gap %, close vs open and the move 5 days later",
    "List the 5 biggest volume days this year in the corner with date, volume multiple and price change"])
@pytest.mark.parametrize("note", ["Needs a script: event_table: a row per event", None])
def test_THE_CASE_a_table_of_past_events_goes_straight_to_a_script(conv, clean_env, model, lane, words, note):
    """One short formula answer, then the script: a decline is never argued into a smaller table (`false-limit`)."""
    reply = "A table can't be drawn by a formula with a row for each past event."
    assert reg.false_limits(reply, "formula")                              # the wording gate reads it as false
    client = model([declines(note, reply), js_writes(), js_writes()])     # (the script's own parts check may ask once more)
    r = ask(conv, words)
    assert tools_called(client)[:2] == [dc.TOOL_NAME, sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert tools_called(client).count(dc.TOOL_NAME) == 1
    assert r["ok"] is True and r["turn"] == "js"


def test_CONTROL_with_no_javascript_lane_a_false_limit_is_not_argued_with(conv, clean_env, model, lane):
    said = "A table can't be drawn by a formula."
    client = model([declines(None, said), declines(None, "No."), pine_writes()])
    ask(conv, "a table of the last close and the 14 RSI", accepts=["note.by", "offer"])
    assert tools_called(client).count(dc.TOOL_NAME) == 1     # (2026-12-12, gate audit: 13 of 13 such repairs were wrong)


def test_A_FALSE_DATA_LIMIT_goes_to_the_script_lane_and_is_not_argued_with(conv, clean_env, model, lane):
    client = model([declines(None, "UCT serves no new-lows count."), declines(None, "No."), js_writes()])
    ask(conv, "plot the new highs minus the new lows")
    assert tools_called(client)[:2] == [dc.TOOL_NAME, sjs.TOOL_NAME]


# ── more coloured lines than the columns hold ────────────────────────────────────────────────────────────────────────
def ribbon(n):
    outs = [{"key": f"e{i}", "tree": ema(10 * i), "label": f"EMA {10 * i}"} for i in range(1, n + 1)]
    states = [{"op": "set_color_states", "output": f"e{i}", "otherwise": "#ef4444",
               "states": [{"when": {"type": "op", "name": ">", "args": [CLOSE, ema(10 * i)]}, "color": "#22c55e"}]}
              for i in range(1, n + 1)]
    return [{"op": "create", "name": "Ribbon", "placement": "price", "outputs": outs}, *states]


def test_THE_CASE_ten_lines_each_coloured_by_its_own_rule_are_a_scripts(conv, clean_env, model, lane):
    client = model([builds(ribbon(10)), js_writes()])
    r = ask(conv, "ten averages from 10 to 100, each green when price is above it and red when below")
    assert tools_called(client) == [dc.TOOL_NAME, sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["turn"] == "js"


def test_CONTROL_three_coloured_lines_stay_a_formula(conv, clean_env, model, lane):
    client = model([builds(ribbon(3))])
    r = ask(conv, "three averages from 10 to 30, each green when price is above it and red when below")
    assert dc.TOOL_NAME == tools_called(client)[0] and sjs.TOOL_NAME not in tools_called(client), r.get("reason")


# ── a running value that must reach back to a calendar reset ─────────────────────────────────────────────────────────
def yearly(warmup, period=YEAR):
    self_ = {"type": "series", "name": "self"}
    changed = {"type": "op", "name": "!=", "args": [period, {"type": "offset", "value": 1, "args": [period]}]}
    ret = {"type": "op", "name": "-", "args": [CLOSE, {"type": "series", "name": "open"}]}
    update = {"type": "op", "name": "?:", "args": [changed, ret, {"type": "op", "name": "+", "args": [self_, ret]}]}
    return env(0, [{"op": "create", "name": "YTD", "placement": "pane", "outputs": [{
        "key": "v", "label": "YTD", "tree": {"type": "call", "name": "accum", "args": [
            ret, update, {"type": "num", "value": warmup}]}}]}], reply="x")


@pytest.mark.parametrize("lanes,tf,warmup,gate", [
    ("new", "5", 300, dc.RUNNING_MEMORY_GATE),       # a year of 5-minute bars: no formula reaches it
    ("", "5", 300, dc.RUNNING_VALUE_GATE),           # with no script lane the refusal is the old one
    ("new", "D", 200, dc.RUNNING_VALUE_GATE),        # a longer warm-up holds it: repaired
    ("new", "D", 300, None), ("new", "W", 300, None), ("new", "M", 300, None)])              # CONTROLS: it reaches
def test_THE_MEMORY_of_a_yearly_reset(lanes, tf, warmup, gate):
    token = dc._SCRIPT_LANES.set(lanes)
    try:
        if gate is None:
            dc.check_running_memory(yearly(warmup), {"tf": tf})
        else:
            with pytest.raises(dc._Refused) as e:
                dc.check_running_memory(yearly(warmup), {"tf": tf})
            assert e.value.gate == gate
    finally:
        dc._SCRIPT_LANES.reset(token)


def test_CONTROL_a_yearly_reset_calculated_on_daily_bars_reaches_the_year():
    e = yearly(300)
    e["ops"].append({"op": "set_calculation_timeframe", "timeframe": "D"})
    dc.check_running_memory(e, {"tf": "5"})
    dc.check_running_memory(yearly(300), {"tf": "5"}, {"requests": {"calculationTimeframe": "D"}})


def test_THE_CASE_a_value_with_its_own_rule_since_january_beside_a_session_line_is_a_scripts(conv, clean_env, model, lane):
    """The line of the chart's own session keeps the indicator off daily bars (`mend_period_totals`), and no formula on
    5-minute bars remembers back to January by a rule of its own (here a fading sum): the script lane holds both. A plain
    total, high or low since January is `cumSince` and its kin, and stays a formula."""
    e = yearly(300)
    tree = e["ops"][0]["outputs"][0]["tree"]
    tree["args"][1]["args"][2] = {"type": "op", "name": "+", "args": [{"type": "op", "name": "*", "args": [
        {"type": "series", "name": "self"}, {"type": "num", "value": 0.99}]}, CLOSE]}
    e["ops"][0]["outputs"].append({"key": "s", "label": "Session start", "tree": {"type": "op", "name": "?:", "args": [
        {"type": "series", "name": "sessionfirst"}, CLOSE, {"type": "num", "value": 0}]}})
    client = model([emits(e), js_writes(), js_writes()])
    r = ask(conv, "show a fading sum of price since January and where each day opened", chart={"sym": "SPY", "tf": "5"})
    assert tools_called(client)[:2] == [dc.TOOL_NAME, sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["turn"] == "js" and "need:" not in (r["usage"]["routes"] or "")


def test_CONTROL_a_years_total_alone_is_calculated_on_daily_bars_with_no_script(conv, clean_env, model, lane):
    client = model([emits(yearly(300))])
    r = ask(conv, "show how far price has gone since January, adding close minus open", chart={"sym": "SPY", "tf": "5"})
    assert tools_called(client) == [dc.TOOL_NAME] and r["ok"] is True, (r.get("gate"), r.get("reason"))


# ── an edit of the bench stays on the bench ──────────────────────────────────────────────────────────────────────────
MARK = {"op": "add_output", "key": "hot", "label": "Hot", "tree": {"type": "op", "name": ">", "args": [
    RSI14, {"type": "num", "value": 70}]}}


@pytest.mark.parametrize("note", [None, "Needs a script: restyle: bigger dots"])
def test_THE_CASE_a_restyle_of_a_mark_the_bench_lacks_is_made_on_the_bench(conv, clean_env, model, lane, note):
    client = model([declines(note, "There are no dots on this one.", 1), builds([MARK], "Added larger dots.", 1),
                    js_writes()])
    r = ask(conv, "make the overbought dots bigger", bench())
    assert tools_called(client) == [dc.TOOL_NAME, dc.TOOL_NAME], (r.get("turn"), r.get("reason"))
    assert r["ok"] is True and r["turn"] == "patch"
    assert "names nothing a formula lacks" in str(client.calls[1]["messages"])


def test_a_restyle_declined_twice_is_still_never_a_second_indicator(conv, clean_env, model, lane):
    said = "A formula can't draw a text label on each dot."
    assert dc._lane_limit_sentences(said)                  # words the old bench route read as a script's
    client = model([declines(None, said, 1), declines(None, said, 1), js_writes()])
    r = ask(conv, "make the overbought dots bigger", bench())
    assert tools_called(client) == [dc.TOOL_NAME, dc.TOOL_NAME] and r.get("turn") != "js"


def test_CONTROL_an_edit_with_a_declared_need_is_written_by_the_script_lane(conv, clean_env, model, lane):
    client = model([declines("Needs a script: nested_state: the drawdown of the total", revision=1), js_writes()])
    r = ask(conv, "add the max drawdown since January", bench())
    assert tools_called(client) == [dc.TOOL_NAME, sjs.TOOL_NAME] and r["script"].get("replaces_bench") is True


def test_CONTROL_a_second_indicator_handed_on_is_not_argued_with(conv, clean_env, model, lane):
    """(canary A2m multi_part-008, both runs) the formula lane names a second indicator in `note`; one call, then its script."""
    client = model([declines("Second indicator: the slope of the RSI on its own scale", revision=1), js_writes(), js_writes()])
    r = ask(conv, "put the slope on its own scale", bench())
    assert tools_called(client)[:2] == [dc.TOOL_NAME, sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert tools_called(client).count(dc.TOOL_NAME) == 1


def test_CONTROL_a_decline_of_data_nobody_serves_is_not_argued_with(conv, clean_env, model, lane):
    client = model([declines(None, "UCT has no order-book data.", 1), js_writes()])
    ask(conv, "add the order book depth", bench())
    assert tools_called(client) == [dc.TOOL_NAME]


# ── a script the chart refuses never ships twice ─────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("words,refused,want", [
    ("only take it on double volume", True, "js"), ("only take it on double volume", False, "script"),
    ("only take it on double volume, keep it in Pine", True, "script")])
def test_THE_CASE_an_edit_of_a_script_the_chart_refuses_moves_to_javascript(conv, clean_env, model, lane, monkeypatch,
                                                                            words, refused, want):
    found = [dsv.Finding("chart-refuses", "pine:state", "the chart refuses to draw it")] if refused else []
    monkeypatch.setattr(dsv, "verify_pine", lambda *a, **k: dsv.Verdict(ran=True, findings=list(found)))
    client = model([pine_writes(EDITED), js_writes(), js_writes()] if want == "js"
                   else [pine_writes(EDITED), pine_writes(EDITED)])
    r = ask(conv, words, script={"lane": "pine", "source": SHORT, "name": "Two averages"})
    assert r["ok"] is True and r["turn"] == want, (tools_called(client), r.get("reason"))
    if want == "js":
        assert tools_called(client)[-1] == sjs.TOOL_NAME and "which this chart cannot draw" in str(client.calls[-1])
    else:
        assert set(tools_called(client)) == {sc.TOOL_NAME}
