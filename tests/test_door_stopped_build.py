"""⭐⭐ (2026-12-22) A build the door's own check saw STOP on the member's chart (`door_stopped_build`): repaired whenever
a call fits the turn, with the engine's words; an earlier build that runs ships before it; with the calls used, one more
repair inside the member's wait; and when it ships all the same, the reply says it stopped, why in plain words, and that
"fix it" repairs it, which the follow-up is then told. The scripts and asks below are written for this file."""
from __future__ import annotations

import datetime as dt
from types import SimpleNamespace

import pytest

from api.services import definition_conversation as dconv
from api.services import door_self_verify as dsv
from api.services import door_stopped_build as stop
from api.services import script_server_lane as ssl

quickjs = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
CHART = {"sym": "AAPL", "tf": "D"}
ASK = "label each new 20 day high and draw a line at the newest one"


def _bars(n=160):
    d, out = dt.date(2025, 3, 3), []
    while len(out) < n:
        if d.weekday() < 5:
            i = len(out)
            c = 50 + (i % 11) - 5 + i * 0.1
            out.append({"t": d.year * 10000 + d.month * 100 + d.day, "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1e6})
        d += dt.timedelta(days=1)
    return out


BARS = _bars()


def program(body: str) -> str:
    return ("indicator({ name: 'New highs', pane: 'price',\n"
            "  inputs: { len: { type: 'int', default: 20, min: 2, max: 200, label: 'High lookback' } },\n"
            "  outputs: { hi: { type: 'marker', label: 'New high', position: 'above', shape: 'triangleDown' } },\n"
            f"  compute(bar) {{\n    const top = bar.ta.highest('high', bar.input.len), on = bar.high >= top && bar.index % 7 === 0\n{body}\n"
            "    return { hi: on }\n  } })")


#: runs: the newest high's label and line under two names
RUNS = program("    if (on) { bar.label('hiText', bar.index, bar.high, 'High'); bar.line('hiLine', bar.index, bar.high, bar.index + 5, bar.high) }")
#: stops once the chart is 90 bars long: a label and a line under ONE name, which the engine refuses by name
ONE_NAME = program("    if (on && bar.index > 90) { bar.label('hi', bar.index, bar.high, 'High'); bar.line('hi', bar.index, bar.high, bar.index + 5, bar.high) }")
#: stops on another line: a week's date, which the chart serves for days only
WEEK_DATE = program("    if (bar.index > 90) bar.state.w = bar.tf('W', 'time')").replace("inputs:", "timeframes: ['W'],\n  inputs:")
#: an edit that runs but drops the setting (a rewrite the lane sends back), and nothing else
CLAIMS = "A red triangle marks each new 20 day high, with a label and a short line at the newest one."


def codes(v):
    return [f.code for f in v.findings]


def check(source):
    return dsv.verify_js(source, ASK, CHART, bars=BARS)


# -------------------------------------------------------------------------------------------- what stopped, and its words

@quickjs
def test_THE_RUN_the_scripts_of_this_file_stop_or_run_on_the_charts_bars_as_they_say():
    assert codes(check(RUNS)) == [] and stop.runs(check(RUNS))
    for source in (ONE_NAME, WEEK_DATE):
        v = check(source)
        assert v.ran and "runtime-error" in codes(v) and stop.stopped(v.findings) and not stop.runs(v)


def F(code, sentence="said"):
    return dsv.Finding(code, "k", sentence)


def test_only_a_run_that_stopped_is_a_stopped_build():
    assert stop.stopped([F("hardcoded-length"), F("runtime-error")])
    for other in ("never-fires", "plots-empty", "drawings-none", "chart-refuses", "hardcoded-length"):
        assert not stop.stopped([F(other)])                              # CONTROL: shows nothing, yet it ran
    assert not stop.stopped([]) and not stop.stopped(None) and not stop.stopped([object()])
    unrun = SimpleNamespace(ran=False, findings=[])
    assert not stop.runs(unrun) and stop.reply_for(unrun) is None        # a check that did not run proves nothing


@pytest.mark.parametrize("sentence, words", [
    ("it stops with an error on these bars (on the chart's 1,500 bars: bar.polyline(\"b325\"): the id 'b325' already "
     "names a box on this chart; one id is one drawing)",
     "bar.polyline(\"b325\"): the id 'b325' already names a box on this chart; one id is one drawing"),
    ("it stops with an error on these bars (Error: bar.tf(\"W\", \"time\"): a period's date is read on 'D' only at tf "
     "(<input>:3956) at compute (<input>))", "bar.tf(\"W\", \"time\"): a period's date is read on 'D' only"),
    ("it stops with an error on these bars (TypeError: cannot read property 'x' of undefined at compute (<input>:4)",
     "cannot read property 'x' of undefined"),
    ("it stops with an error on these bars", ""),
])
def test_the_engines_words_are_read_without_the_lead_the_error_type_and_the_stack(sentence, words):
    assert stop.engine_words([F("runtime-error", sentence)]) == words
    assert stop.engine_words([F("never-fires", sentence)]) == ""         # CONTROL: another finding's sentence is not it


@pytest.mark.parametrize("words, says, never", [
    ("bar.polyline(\"b325\"): the id 'b325' already names a box on this chart; one id is one drawing",
     "two different kinds of drawing under one name ('b325')", "bar.polyline"),
    ("bar.tf(\"W\", \"time\"): a period's date is read on 'D' only (a finished day's date)",
     "reads the date of a week or a month", "bar.tf"),
    ("bar.box(\"z9\"): more than 500 drawings at once; delete old ones with bar.remove(id), or reuse an id",
     "keeps more than 500 drawings on the chart at once", "bar.remove"),
    ("bar.symbol('QQQ') is not declared in the indicator's symbols list", "reads another symbol it did not list", "bar."),
    ("zones is not defined", "a name or a value that is not there when it runs", "zones"),
])
def test_a_known_refusal_is_said_in_a_traders_words(words, says, never):
    said = stop.plain(words)
    assert says in said and never not in said


def test_CONTROL_an_unknown_error_is_quoted_whole_words_and_never_invented():
    assert stop.plain("the stop must be below the entry for a long") == \
        "the chart's engine reported \"the stop must be below the entry for a long\""
    long = "the level " + "is far away from the price and " * 12 + "ends"
    quoted = stop.plain(long)
    assert quoted.endswith(" ...\"") and len(quoted) < stop.QUOTE_MAX + 40 and "  " not in quoted
    assert stop.plain("") == stop.plain(None) == "the chart's engine gave no reason"


@quickjs
def test_the_reply_of_a_stopped_build_says_it_stopped_why_and_how_to_have_it_repaired():
    said = stop.reply_for(check(ONE_NAME))
    assert stop.STOPPED_MARK in said and "not drawing here yet" in said
    assert "two different kinds of drawing under one name ('hi')" in said and "\"fix it\"" in said
    assert stop.reply_for(check(RUNS)) is None                           # CONTROL: a build that runs keeps its reply


# ------------------------------------------------------------------------------------------------ the JS lane's turn

@pytest.fixture
def model(monkeypatch):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    from api.services import script_js_conversation as sjs
    from api.services import script_reply
    seen = {"messages": [], "answers": [], "reply_calls": 0}

    def fake(messages):
        seen["messages"].append(messages)
        block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=seen["answers"].pop(0), id="toolu_1")
        return SimpleNamespace(content=[block], usage=SimpleNamespace(
            input_tokens=10, output_tokens=20, cache_read_input_tokens=0, cache_creation_input_tokens=0)), 10, 20

    def reply_call(message, source, reply, lane, **_k):
        seen["reply_calls"] += 1
        return {"reply": reply, "usd": 0.0, "input": 0, "output": 0}
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(script_reply, "checked_reply", reply_call)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(BARS))
    monkeypatch.delenv(stop.EXTRA_ENV, raising=False)
    return seen


def turn(message=ASK, trace=None, **more):
    from api.services import script_js_conversation as sjs
    return sjs.js_turn(message, user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace, **more)


def answer(source, reply=CLAIMS):
    return {"disposition": "script", "name": "New highs", "source": source, "reply": reply}


def sent(model, call):
    """The repair request the writer was handed before its call number ``call`` (2 is the first repair)."""
    return model["messages"][call - 1][-1]["content"][0]["content"]


def late_first_call(monkeypatch, repair_fits=True):
    """The first call ran past the hint budget (a repair of a hint may not start); a repair call still fits the turn, or
    not."""
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda kind="formula_repair": False)
    monkeypatch.setattr(dconv, "another_call_fits", lambda *kinds, held=None: repair_fits)


@quickjs
def test_THE_TURN_a_build_that_stopped_is_repaired_past_the_hint_budget_with_the_engines_words(model, monkeypatch):
    late_first_call(monkeypatch)
    model["answers"] += [answer(ONE_NAME), answer(RUNS)]
    trace = {}
    r = turn(trace=trace)
    assert r["ok"] and len(model["messages"]) == 2
    note = sent(model, 2)
    assert note.startswith("[js:verify]") and "the id 'hi' already names a label" in note
    assert r["script"]["source"] == RUNS and r["verified"]["ok"] and r["reply"].startswith(CLAIMS[:40])
    assert stop.STOPPED_MARK not in r["reply"] and "stopped_reply" not in trace["js"]
    assert trace["js"]["stopped_repair"] == 2                             # the lane's own second call, not one past it


@quickjs
def test_THE_TURN_CONTROL_a_hint_finding_past_the_hint_budget_still_ships_unrepaired(model, monkeypatch):
    late_first_call(monkeypatch)
    fixed = RUNS.replace("bar.input.len", "20")                          # a length fixed in the code: a hint, it runs
    model["answers"] += [answer(fixed), answer(RUNS)]
    r = turn()
    assert len(model["messages"]) == 1 and r["script"]["source"] == fixed
    assert stop.STOPPED_MARK not in r["reply"]


@quickjs
def test_THE_TURN_no_room_for_a_repair_the_reply_says_it_stopped_and_nothing_it_was_said_to_draw(model, monkeypatch):
    late_first_call(monkeypatch, repair_fits=False)
    model["answers"] += [answer(ONE_NAME)]
    trace = {}
    r = turn(trace=trace)
    assert r["ok"] and len(model["messages"]) == 1 and r["script"]["source"] == ONE_NAME
    assert r["verified"]["findings"][0] == "runtime-error"
    said = r["reply"]
    assert said.startswith("This indicator stopped with an error on this chart, so it is not drawing here yet.")
    assert "two different kinds of drawing under one name ('hi')" in said and "Reply \"fix it\"" in said
    for claimed in ("red triangle", "marks each new", "short line", "High lookback"):
        assert claimed not in said                                       # neither the writer's account nor a settings line
    assert r["envelope"]["reply"] == said and trace["js"]["stopped_reply"] is True
    assert model["reply_calls"] == 0                                     # no reply-only call for words it will not carry


@quickjs
def test_THE_TURN_CONTROL_a_build_that_runs_keeps_the_writers_reply_and_its_reply_check(model):
    model["answers"] += [answer(RUNS)]
    trace = {}
    r = turn(trace=trace)
    assert len(model["messages"]) == 1 and r["reply"].startswith(CLAIMS[:40]) and stop.STOPPED_MARK not in r["reply"]
    assert model["reply_calls"] == 1
    assert not any(k.startswith("stopped") for k in trace["js"])


@quickjs
def test_THE_TURN_a_repair_that_stops_on_another_line_gets_one_more_call_inside_the_members_wait(model, monkeypatch):
    from api.services import script_js_conversation as sjs
    monkeypatch.setattr(sjs, "shape_extra_fits", lambda: True)
    model["answers"] += [answer(ONE_NAME), answer(WEEK_DATE), answer(RUNS)]
    trace = {}
    r = turn(trace=trace)
    assert len(model["messages"]) == 3 == sjs.MAX_CALLS + 1
    assert "already names a label" in sent(model, 2)
    assert "a period's date is read on 'D' only" in sent(model, 3)       # the second stop's own words, not the first's
    assert r["script"]["source"] == RUNS and r["verified"]["ok"] and stop.STOPPED_MARK not in r["reply"]
    assert trace["js"]["stopped_repair"] == 3


@quickjs
@pytest.mark.parametrize("how", ["no time left", "switched off"])
def test_THE_TURN_CONTROL_no_call_past_the_lanes_own_when_it_would_not_fit_or_is_switched_off(model, monkeypatch, how):
    from api.services import script_js_conversation as sjs
    monkeypatch.setattr(sjs, "shape_extra_fits", lambda: how != "no time left")
    if how == "switched off":
        monkeypatch.setenv(stop.EXTRA_ENV, "off")
    model["answers"] += [answer(ONE_NAME), answer(WEEK_DATE), answer(RUNS)]
    r = turn()
    assert len(model["messages"]) == 2 and r["script"]["source"] == WEEK_DATE
    assert stop.STOPPED_MARK in r["reply"] and "date of a week or a month" in r["reply"]
    assert "red triangle" not in r["reply"]


@quickjs
def test_THE_TURN_one_more_call_and_no_more_a_third_build_that_stops_ships_saying_so(model, monkeypatch):
    from api.services import script_js_conversation as sjs
    monkeypatch.setattr(sjs, "shape_extra_fits", lambda: True)
    again = ONE_NAME.replace("'hi'", "'top'")
    model["answers"] += [answer(ONE_NAME), answer(WEEK_DATE), answer(again), answer(RUNS)]
    r = turn()
    assert len(model["messages"]) == 3 and r["script"]["source"] == again
    assert stop.STOPPED_MARK in r["reply"] and "under one name ('top')" in r["reply"]


@quickjs
def test_THE_TURN_a_repair_that_stops_does_not_replace_a_first_build_that_runs(model):
    fixed = RUNS.replace("bar.input.len", "20")                          # runs, with a hint finding: sent back once
    model["answers"] += [answer(fixed), answer(ONE_NAME), answer(RUNS)]
    trace = {}
    r = turn(trace=trace)
    assert len(model["messages"]) == 2                                   # no third call: a build that runs is in hand
    assert r["script"]["source"] == fixed and stop.STOPPED_MARK not in r["reply"]
    assert trace["js"]["stopped_fallback"] is True


# ----------------------------------------------------------------------------------------------- the follow-up: "fix it"

STOPPED_TURNS = [{"role": "member", "text": ASK},
                 {"role": "assistant", "text": stop.REPLY.format(mark=stop.STOPPED_MARK, why="it draws two kinds")}]


def first_request(model):
    return model["messages"][0][0]["content"]


@quickjs
def test_THE_FOLLOW_UP_fix_it_is_told_the_error_the_working_script_stops_with(model):
    model["answers"] += [answer(RUNS, "Fixed: the label and the line now have their own names.")]
    trace = {}
    r = turn("fix it", trace=trace, turns=STOPPED_TURNS, prior={"lane": "js", "source": ONE_NAME, "name": "New highs"})
    asked = first_request(model)
    assert "which the changed script must not keep: on this chart's bars it stops with an error" in asked
    assert "the id 'hi' already names a label" in asked
    assert trace["js"]["stopped_context"] is True and r["script"]["source"] == RUNS


@quickjs
def test_THE_FOLLOW_UP_CONTROL_no_error_is_told_after_another_reply_or_for_a_script_that_runs(model):
    ordinary = [{"role": "member", "text": ASK}, {"role": "assistant", "text": CLAIMS}]
    for turns, source in ((ordinary, ONE_NAME), (STOPPED_TURNS, RUNS)):
        model["messages"].clear()
        model["answers"][:] = [answer(RUNS.replace("'High'", "'New high'"), "The label now reads New high.")]
        trace = {}
        turn("make the label say New high", trace=trace, turns=turns,
             prior={"lane": "js", "source": source, "name": "New highs"})
        assert "must not keep" not in first_request(model) and "stopped_context" not in trace["js"]


def test_the_error_is_added_only_after_a_reply_that_said_it_stopped_and_never_over_another_problem():
    prior = {"lane": "js", "source": ONE_NAME, "name": "New highs"}
    seen = []

    def run(source):
        seen.append(source)
        return SimpleNamespace(ran=True, findings=[F("runtime-error", "it stops with an error on these bars (boom)")])
    told = stop.with_problem(prior, STOPPED_TURNS, run)
    assert told["problem"] == "on this chart's bars it stops with an error (boom), so it draws nothing"
    assert told["source"] == ONE_NAME and prior.get("problem") is None   # the carried script itself is not changed
    seen.clear()
    assert stop.with_problem(prior, [{"role": "assistant", "text": CLAIMS}], run) is prior and not seen   # no run made
    later = STOPPED_TURNS + [{"role": "member", "text": "ok"}, {"role": "assistant", "text": CLAIMS}]
    assert stop.with_problem(prior, later, run) is prior                 # an answer since then: not the newest reply
    has = {**prior, "problem": "it declares no outputs"}
    assert stop.with_problem(has, STOPPED_TURNS, run) is has
    assert stop.with_problem(None, STOPPED_TURNS, run) is None

    def broken(_source):
        raise RuntimeError("no bars")
    assert stop.with_problem(prior, STOPPED_TURNS, broken) is prior      # a check that fails changes nothing
