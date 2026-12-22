"""⭐⭐ (2026-12-22) A build the door's own check saw STOP on the member's chart (`door_stopped_build`): repaired whenever
a call of the lane's own fits the turn, before any lesser repair, with the engine's words and the line that raised
them; an earlier build that runs ships before it; a follow-up whose repair fails keeps the indicator the member had;
a first build ships with a reply that leads with "does not run yet", why in plain words, and that "fix it" repairs
it, which the follow-up is then told. A financial read the chart's timeframe is not served is left blank by the chart:
the build ships and its reply names that read (never sent back: the chart draws the rest). `DOOR_STOPPED_BUILD=off`
turns it all off. The scripts and asks below are written for this file."""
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
#: stops on another line and under another name: a box and a line as 'zone'
TWO_KINDS = program("    if (on && bar.index > 90) { bar.box('zone', bar.index - 2, bar.high, bar.index, bar.low); bar.line('zone', bar.index, bar.high, bar.index + 5, bar.high) }")


def dated(code, src):
    """A program that reads the date of a finished period (`bar.tf(code, 'time' | 'day')`)."""
    return program(f"    if (bar.index > 90) bar.state.w = bar.tf('{code}', '{src}')").replace(
        "inputs:", f"timeframes: ['{code}'],\n  inputs:")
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
    for source in (ONE_NAME, TWO_KINDS):
        v = check(source)
        assert v.ran and "runtime-error" in codes(v) and stop.stopped(v.findings) and not stop.runs(v)


@quickjs
@pytest.mark.parametrize("code", ["W", "M", "D"])
@pytest.mark.parametrize("src", ["time", "day"])
def test_THE_ENGINE_MOVED_a_weeks_and_a_months_date_are_served_such_a_build_runs(code, src):
    """⚰️ `bar.tf('W', 'time')` stopped every run ("a period's date is read on 'D' only") and this file said so to a
    member. The chart serves it now: the run goes to its end, and nothing is said of it."""
    v = check(dated(code, src))
    assert v.ran and codes(v) == [] and stop.runs(v) and stop.reply_for(v) is None


ENGINE = (__import__("pathlib").Path(__file__).resolve().parents[1]
          / "app/src/components/chart/engine/jsLane/prelude.js").read_text(encoding="utf-8")


def test_the_one_date_still_refused_is_a_period_below_a_day_in_the_engines_own_words():
    """The refusal the rule reads is the engine's own line (a period below a day, e.g. '60'), found in its source: when
    the engine's words move again, this fails and the rule moves with them. Not a week's or a month's."""
    line = next(l for l in ENGINE.splitlines() if "a period's date is read on" in l)
    assert 'if (f === "W" || f === "M") return __periodAt(f, src, back);' in ENGINE
    assert "read on 'D', 'W' and 'M' only; on '\" + f + \"' read open" in line
    said = stop.plain("bar.tf(\"60\", \"time\"): a period's date is read on 'D', 'W' and 'M' only; on '60' read open, high")
    assert said == ("it reads the date of a period shorter than a day, and the chart gives a date for finished days, "
                    "weeks and months only")
    old = stop.plain("bar.tf(\"W\", \"time\"): a period's date is read on 'D' only")
    assert "week or a month" not in old and "shorter than a day" not in old      # the retired words name no rule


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
    ("it stops with an error on these bars (Error: bar.tf(\"60\", \"time\"): a period's date is read on 'D', 'W' and 'M' "
     "only at tf (<input>:3956) at compute (<input>))",
     "bar.tf(\"60\", \"time\"): a period's date is read on 'D', 'W' and 'M' only"),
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
    ("bar.tf(\"60\", \"time\"): a period's date is read on 'D', 'W' and 'M' only; on '60' read open, high, low, close",
     "reads the date of a period shorter than a day", "bar.tf"),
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
    assert said.startswith("This indicator does not run yet") and stop.STOPPED_MARK in said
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
    monkeypatch.delenv(stop.ON_ENV, raising=False)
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
    assert "does not run at all" in note and "fix this before anything else" in note
    line = next(n for n, text in enumerate(ONE_NAME.splitlines(), 1) if "bar.line('hi'" in text)
    assert f"comes from line {line} of the program: `" in note and "bar.line('hi'" in note.split("comes from line")[1]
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
    assert said.startswith("This indicator does not run yet: it stopped with an error on this chart, so it draws "
                           "nothing here.")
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
def test_THE_TURN_a_first_build_whose_repair_stops_too_leads_with_the_fact_and_never_gets_a_third_call(model, monkeypatch):
    from api.services import script_js_conversation as sjs
    monkeypatch.setattr(sjs, "shape_extra_fits", lambda: True)           # room for one more would not be taken
    model["answers"] += [answer(ONE_NAME), answer(TWO_KINDS), answer(RUNS)]
    trace = {}
    r = turn(trace=trace)
    assert len(model["messages"]) == 2 == sjs.MAX_CALLS
    assert "already names a label" in sent(model, 2)
    assert r["ok"] and r["script"]["source"] == TWO_KINDS and r["verified"]["ok"] is False
    said = r["reply"]
    assert said.startswith("This indicator does not run yet") and "under one name ('zone')" in said
    assert "red triangle" not in said and "Reply \"fix it\"" in said     # nothing presented as working
    assert trace["js"]["stopped_reply"] is True and model["reply_calls"] == 0


@quickjs
def test_THE_TURN_a_stopped_build_is_never_the_fallback_a_repair_call_that_fails_ends_the_turn_as_before(model, monkeypatch):
    """A build that does not run is never held for a later failure (`kept_build`): when its repair call fails, the
    member reads that failure, as after a first call's, and is not handed the build that stopped."""
    from api.services import script_js_conversation as sjs
    real = sjs._call_model

    def fails_on_the_second(messages):
        if model["messages"]:
            raise RuntimeError("the call failed")
        return real(messages)
    monkeypatch.setattr(sjs, "_call_model", fails_on_the_second)
    model["answers"] += [answer(ONE_NAME)]
    r = turn()
    assert len(model["messages"]) == 1 and r["ok"] is False and "script" not in r


PRIOR = {"lane": "js", "source": RUNS, "name": "New highs"}
EARLIER = [{"role": "member", "text": ASK}, {"role": "assistant", "text": CLAIMS}]
CHANGE = "also label the newest one with its price"


@quickjs
def test_THE_FOLLOW_UP_a_change_that_stops_twice_is_not_applied_the_member_keeps_the_indicator_they_had(model):
    model["answers"] += [answer(ONE_NAME, "The newest high now carries its price."),
                         answer(TWO_KINDS, "The newest high now carries its price.")]
    trace = {}
    r = turn(CHANGE, trace=trace, turns=EARLIER, prior=PRIOR)
    assert len(model["messages"]) == 2
    assert r["ok"] and r["unchanged"] is True and "script" not in r        # the browser keeps the working indicator
    said = r["reply"]
    assert said.startswith("I did not apply that change: the new version stopped with an error")
    assert "under one name ('zone')" in said and "I left the indicator as it was." in said
    assert "Nothing in the script changed" not in said and "carries its price" not in said
    assert stop.STOPPED_MARK not in said                                  # the kept indicator did not stop: no "fix it" turn
    assert r["envelope"]["reply"] == said and trace["js"]["stopped_kept_prior"] is True
    assert model["reply_calls"] == 0


@quickjs
def test_THE_FOLLOW_UP_with_no_room_for_a_repair_the_change_is_not_applied_either(model, monkeypatch):
    late_first_call(monkeypatch, repair_fits=False)
    model["answers"] += [answer(ONE_NAME, "The newest high now carries its price.")]
    r = turn(CHANGE, turns=EARLIER, prior=PRIOR)
    assert len(model["messages"]) == 1 and r["unchanged"] is True and "script" not in r
    assert "two different kinds of drawing under one name ('hi')" in r["reply"]


@quickjs
def test_THE_FOLLOW_UP_CONTROL_an_indicator_that_itself_stopped_is_replaced_and_says_it_does_not_run_yet(model):
    """"fix it" after a first build that stopped: there is no working indicator to keep, so the new version ships
    where the next "fix it" can reach it."""
    model["answers"] += [answer(TWO_KINDS), answer(ONE_NAME.replace("'hi'", "'top'"))]
    r = turn("fix it", turns=STOPPED_TURNS, prior={"lane": "js", "source": ONE_NAME, "name": "New highs"})
    assert len(model["messages"]) == 2 and "unchanged" not in r
    assert r["script"]["source"] == ONE_NAME.replace("'hi'", "'top'")
    assert r["reply"].startswith("This indicator does not run yet") and "under one name ('top')" in r["reply"]


@quickjs
def test_THE_FOLLOW_UP_CONTROL_a_change_that_runs_is_applied_as_before(model):
    changed = RUNS.replace("'High'", "'High ' + bar.high")
    model["answers"] += [answer(changed, "The newest high now carries its price.")]
    trace = {}
    r = turn(CHANGE, trace=trace, turns=EARLIER, prior=PRIOR)
    assert r["script"]["source"] == changed and "unchanged" not in r and "did not apply" not in r["reply"]
    assert not any(k.startswith("stopped") for k in trace["js"])


def test_the_kept_reply_is_only_for_a_follow_up_whose_own_indicator_is_not_broken():
    threw = SimpleNamespace(ran=True, findings=[F("runtime-error", "it stops with an error on these bars (zones is not defined)")])
    fine = SimpleNamespace(ran=True, findings=[])
    unrun = SimpleNamespace(ran=False, findings=[])
    said = stop.kept_reply(PRIOR, threw, lambda src: fine)
    assert said.startswith("I did not apply that change") and "a name or a value that is not there" in said
    assert stop.kept_reply(PRIOR, threw, lambda src: unrun)              # not known to stop: the member keeps it
    assert stop.kept_reply(None, threw, lambda src: fine) is None        # CONTROL: a first build has nothing to keep
    assert stop.kept_reply(PRIOR, fine, lambda src: fine) is None        # CONTROL: the new version runs
    assert stop.kept_reply(PRIOR, threw, lambda src: threw) is None      # CONTROL: the old one stops too
    assert stop.kept_reply({**PRIOR, "problem": "refused"}, threw, lambda src: fine) is None

    def broken(_source):
        raise RuntimeError("no bars")
    assert stop.kept_reply(PRIOR, threw, broken) is None                 # a check that fails: the new version ships, said


# ------------------------------------------------------------------------- the stop gets the turn's one repair, first

@quickjs
def test_THE_ORDER_a_draft_that_stopped_gets_the_repair_before_a_lesser_one(model):
    """An empty reply is asked for once while a call is left, before the self-check's repair: that call is the turn's
    only repair, and a draft that does not run needs it more."""
    model["answers"] += [answer(ONE_NAME, ""), answer(RUNS)]
    trace = {}
    r = turn(trace=trace)
    assert len(model["messages"]) == 2
    note = sent(model, 2)
    assert note.startswith("[js:verify]") and "already names a label" in note
    assert "empty_reply" not in trace["js"] and trace["js"]["stopped_repair"] == 2
    assert r["script"]["source"] == RUNS and r["verified"]["ok"]


#: a reply that claims a level the program does not declare: sent back for its wording while a call is left
CLAIMS_A_LEVEL = "A red triangle marks each new 20 day high, with a dashed line at 70."


@quickjs
def test_THE_ORDER_a_draft_that_stopped_and_claims_what_it_does_not_draw_is_repaired_for_the_stop(model):
    from api.services import script_js_conversation as sjs
    assert sjs.reply_fidelity_problems(CLAIMS_A_LEVEL, ONE_NAME)         # the reply WOULD be sent back
    model["answers"] += [answer(ONE_NAME, CLAIMS_A_LEVEL), answer(RUNS)]
    trace = {}
    r = turn(trace=trace)
    note = sent(model, 2)
    assert note.startswith("[js:verify]") and "already names a label" in note and "does not run at all" in note
    assert "reply_fidelity" not in trace["js"] and r["script"]["source"] == RUNS


@quickjs
def test_THE_ORDER_CONTROL_a_draft_that_runs_and_claims_what_it_does_not_draw_is_sent_back_for_its_reply(model):
    model["answers"] += [answer(RUNS, CLAIMS_A_LEVEL), answer(RUNS)]
    trace = {}
    turn(trace=trace)
    assert trace["js"]["reply_fidelity"] is True and "does not run at all" not in sent(model, 2)


@quickjs
def test_THE_ORDER_CONTROL_a_draft_that_runs_with_an_empty_reply_is_asked_for_its_reply_as_before(model):
    model["answers"] += [answer(RUNS, ""), answer(RUNS)]
    trace = {}
    turn(trace=trace)
    assert trace["js"]["empty_reply"] is True and "[js:verify]" not in sent(model, 2)
    assert not any(k.startswith("stopped") for k in trace["js"])


def test_the_stop_is_named_first_in_a_note_that_names_three_findings():
    facts = {"bars": 160, "sym": "AAPL", "tf": "D"}
    lesser = [F("hardcoded-length", "its lengths are fixed"), F("never-fires", "`A` never fired"),
              F("plots-flat", "`B` is flat")]
    found = lesser + [F("runtime-error", "it stops with an error on these bars (zones is not defined)")]
    assert [f.code for f in stop.first(found)] == ["runtime-error", "hardcoded-length", "never-fires", "plots-flat"]
    assert "zones is not defined" in dsv.repair_note(facts, stop.first(found))
    assert "zones is not defined" not in dsv.repair_note(facts, found)   # CONTROL: as found, it is the fourth and unsaid
    assert stop.first(lesser) == lesser and stop.first(None) == []


@pytest.mark.parametrize("words, source, line", [
    ("bar.tf(\"60\", \"time\"): a period's date is read on 'D', 'W' and 'M' only",
     "compute(b) {\n  const d = b.tf('D', 'close')\n  const ht = b.tf('60', 'time')\n  return {}\n}", (3, "const ht = b.tf('60', 'time')")),
    ("bar.polyline(\"b325\"): the id 'b325' already names a box",
     "compute(bar) {\n  bar.box('b' + n, 1, 2, 3, 4)\n  bar.polyline('b' + n, pts)\n}", (3, "bar.polyline('b' + n, pts)")),
    ("inputs.htf: a choice setting needs options: a list of 2 to 30 texts",
     "inputs: {\n  len: { type: 'int' },\n  htf: { type: 'choice', options: ['D'] },\n},\ncompute(bar) { return bar.input.htf }",
     (3, "htf: { type: 'choice', options: ['D'] },")),
    ("zones is not defined", "compute(bar) {\n  const z = 1\n  return { a: zones.length }\n}", (3, "return { a: zones.length }")),
    ("the stop must be below the entry for a long", "compute(bar) {\n  return {}\n}", None),   # CONTROL: names nothing
    ("bar.tf(\"60\", \"time\"): a period's date", "compute(bar) {\n  return { a: bar.close }\n}", None),   # CONTROL: not there
])
def test_the_line_that_raised_the_engines_message_is_read_from_what_the_message_names(words, source, line):
    assert stop.offending_line(source, words) == line


def test_the_repair_note_of_a_stop_says_it_does_not_run_and_a_note_of_anything_else_is_untouched():
    threw = [F("runtime-error", "it stops with an error on these bars (Error: zones is not defined at compute (<input>:4))")]
    said = stop.repair_note("[js:verify] it stops.", "compute(bar) {\n  return zones\n}", threw)
    assert said.startswith("[js:verify] it stops. This build does not run at all")
    assert said.endswith("comes from line 2 of the program: `return zones`.")
    assert stop.repair_note("[js:verify] it stops.", "compute(bar) {}", threw).endswith("fix this before anything else.")
    assert stop.repair_note("[js:verify] flat.", "x", [F("plots-flat")]) == "[js:verify] flat."     # CONTROL


# ------------------------------------------------------------------------------ switched off, and a build that runs

@quickjs
def test_THE_SWITCH_off_a_stopped_build_ships_as_it_did_before_this_module(model, monkeypatch):
    monkeypatch.setenv(stop.ON_ENV, "off")
    late_first_call(monkeypatch)
    model["answers"] += [answer(ONE_NAME), answer(RUNS)]
    trace = {}
    r = turn(trace=trace)
    assert len(model["messages"]) == 1 and r["script"]["source"] == ONE_NAME
    assert r["reply"].startswith(CLAIMS[:40]) and "some or all of it may not draw" in r["reply"]
    assert "does not run yet" not in r["reply"] and not any(k.startswith("stopped") for k in trace["js"])
    assert model["reply_calls"] == 1
    assert not stop.on() and not stop.stopped([F("runtime-error")])
    assert stop.blank_reads(["EV-X"], "", {"sym": "COST", "tf": "W"}, lambda: READS) == []


@quickjs
def test_THE_SWITCH_CONTROL_a_build_that_runs_is_answered_the_same_on_and_off_with_the_same_calls(model, monkeypatch):
    got = {}
    for how in ("on", "off"):
        monkeypatch.setenv(stop.ON_ENV, how)
        model["messages"].clear()
        model["reply_calls"] = 0
        model["answers"][:] = [answer(RUNS)]
        r = turn()
        r["verified"] = {k: v for k, v in r["verified"].items() if k != "ms"}
        got[how] = ({k: v for k, v in r.items() if k not in ("usage", "cost_usd", "tokens")},
                    len(model["messages"]), model["reply_calls"])
    assert got["on"] == got["off"] and got["on"][1:] == (1, 1)


# --------------------------------------------- a financial read this chart's timeframe leaves blank: named, never sent back

READS = {"EV-X": {"family": "financial", "charts": ["D"], "words": "earnings gap (percent), for the latest report (..)"},
         "EV-Y": {"family": "financial", "charts": ["D", "W", "M"], "words": "days since the report"},
         "EV-Z": {"family": "financial"}, "VIX9": {"family": "index", "charts": ["D"]},
         "EV-V": {"family": "financial", "charts": ["D", "W"], "words": "a weekly figure"}}
WEEKLY, DAILY = {"sym": "COST", "tf": "W"}, {"sym": "COST", "tf": "D"}


def test_a_financial_read_served_on_other_charts_only_is_blank_on_this_chart_by_name():
    assert stop.blank_reads(["EV-Y", "EV-X", "EV-X"], "", WEEKLY, lambda: READS) == [("EV-X", "daily", "weekly")]
    assert stop.blank_reads(["EV-V"], "", {"sym": "COST", "tf": "1M"}, lambda: READS) == [("EV-V", "daily or weekly", "monthly")]
    # CONTROLS: served here; a daily chart; an intraday chart (read another way); no list; another family; no chart
    assert stop.blank_reads(["EV-Y", "EV-V"], "", WEEKLY, lambda: READS) == []
    assert stop.blank_reads(["EV-X"], "", DAILY, lambda: READS) == []
    assert stop.blank_reads(["EV-X"], "", {"sym": "COST", "tf": "5"}, lambda: READS) == []
    assert stop.blank_reads(["EV-Z", "VIX9", "NOPE", 7], "", WEEKLY, lambda: READS) == []
    assert stop.blank_reads(["EV-X"], "", None, lambda: READS) == []

    def broken():
        raise RuntimeError("no catalogue")
    assert stop.blank_reads(["EV-X"], "", WEEKLY, broken) == []
    assert stop.with_blank_note("It draws.", "", WEEKLY, broken, ["EV-X"]) == "It draws."


def test_the_blank_read_is_said_once_in_its_own_words_and_only_when_the_program_reads_it():
    reads = "data: ['EV-X'], compute(bar) { return { g: bar.data('EV-X') } }"
    said = stop.with_blank_note("It draws.", reads, WEEKLY, lambda: READS, ["EV-X"])
    assert said == ("It draws. Earnings gap is served on a daily chart only, so on this weekly chart it is left blank; "
                    "the rest of this indicator still draws.")
    assert "EV-X" not in said                                             # the read's words, never its id
    assert stop.with_blank_note(said, reads, WEEKLY, lambda: READS, ["EV-X"]) == said          # not repeated
    # CONTROLS: listed and never read; a daily chart; a read served here
    assert stop.with_blank_note("It draws.", "data: ['EV-X'], compute(bar) { return {} }", WEEKLY, lambda: READS, ["EV-X"]) == "It draws."
    assert stop.with_blank_note("It draws.", reads, DAILY, lambda: READS, ["EV-X"]) == "It draws."
    assert stop.with_blank_note("It draws.", reads.replace("EV-X", "EV-Y"), WEEKLY, lambda: READS, ["EV-Y"]) == "It draws."


@pytest.mark.parametrize("body, reads", [
    ("const g = bar.earnings().gap", True),
    ("const e = bar.earnings()\n  if (e.reported) bar.label('g', bar.index, bar.high, bar.fmt(e.gap))", True),
    ("const { reported, gap } = bar.earnings()", True),
    ("const e = b.earnings(); return { g: e.gap }", True),
    ("const e = bar.earnings()\n  return { er: e.reported, d: e.daysSince }", False),          # CONTROL: never the gap
    ("const e = bar.earnings()\n  const z = { gap: 2 }\n  return { er: e.reported, w: z.gap }", False),   # another gap
    ("const gap = bar.open / bar.close - 1\n  return { g: gap, w: zone.gap }", False),          # no earnings read
])
def test_the_gap_of_bar_earnings_is_read_off_the_program_and_never_another_gap(body, reads):
    assert stop.reads_earnings_gap(body) is reads
    assert not stop.reads_earnings_gap(None) and not stop.reads_earnings_gap("")


def test_THE_CATALOGUE_the_days_since_a_report_are_on_all_three_charts_and_the_gap_on_a_daily_one():
    """⭐⭐ (2026-12-22, #6000: the chart places the days since a report on weeks and months) THE CATALOGUE SAYS WHAT
    THE CHART DRAWS, and the door reads it: a build that reads the day count on a weekly or monthly chart is left
    alone; one that reads the gap there ships with the blank read named. The chart's rule reads this same list
    (`pineFinancial.js::financialChartsOf`), and the gap's id is the chart's own."""
    reads = dconv.formula_data_reads()
    for days in ("EV-FRD-D0", "EV-FRL-D0"):
        assert reads[days]["family"] == "financial" and reads[days]["charts"] == ["D", "W", "M"]
    assert reads["EV-FRG-D0"]["charts"] == ["D"]
    for tf in ("W", "M", "D"):
        chart = {"sym": "COST", "tf": tf}
        assert stop.blank_reads(["EV-FRD-D0", "EV-FRL-D0", "EV-FED-Q0"], "const e = bar.earnings(); return { er: e.reported }",
                                chart, dconv.formula_data_reads) == []
    assert stop.blank_reads(["EV-FRG-D0"], "", WEEKLY, dconv.formula_data_reads) == [("EV-FRG-D0", "daily", "weekly")]
    assert stop.blank_reads(["EV-FRD-D0"], "const e = bar.earnings(); return { g: e.gap }", {"sym": "COST", "tf": "M"},
                            dconv.formula_data_reads) == [("EV-FRG-D0", "daily", "monthly")]
    assert stop.blank_reads(["EV-FRD-D0"], "const e = bar.earnings(); return { g: e.gap }", DAILY, dconv.formula_data_reads) == []
    columns = (__import__("pathlib").Path(__file__).resolve().parents[1]
               / "app/src/components/chart/engine/scriptColumns.js").read_text(encoding="utf-8")
    assert f"const EARNINGS_GAP_READ = '{stop.EARNINGS_GAP_READ}'" in columns


EARNINGS = RUNS.replace("inputs:", "data: ['EV-FRD-D0'],\n  inputs:").replace(
    "const top =", "const e = bar.earnings(), top =")
GAP_SAID = ("Earnings gap is served on a daily chart only, so on this {here} chart it is left blank; the rest of this "
            "indicator still draws.")


@quickjs
@pytest.mark.parametrize("tf, source, blank", [
    ("W", EARNINGS, None),                                               # THE CASE: the day count on a weekly chart
    ("M", EARNINGS, None),
    ("W", EARNINGS.replace("return { hi: on }", "return { hi: on && e.gap !== null }"), "weekly"),   # the gap: named
    ("M", EARNINGS.replace("return { hi: on }", "return { hi: on && e.gap !== null }"), "monthly"),
    ("D", EARNINGS.replace("return { hi: on }", "return { hi: on && e.gap !== null }"), None),       # CONTROL: daily
    ("W", RUNS.replace("inputs:", "data: ['EV-FRG-D0'],\n  inputs:").replace(
        "return { hi: on }", "return { hi: on && bar.data('EV-FRG-D0') !== null }"), "weekly"),
], ids=["days-weekly", "days-monthly", "gap-weekly", "gap-monthly", "gap-daily", "gap-read-weekly"])
def test_THE_TURN_a_build_reading_earnings_on_a_weekly_chart_is_never_sent_back_and_a_blank_gap_is_named(
        model, monkeypatch, tf, source, blank):
    """⚰️ The day count on a weekly chart was sent back by name ("served on a daily chart only") and its repair took the
    turn's one call. The chart draws it now. The gap there is left blank by the chart and the rest draws, so the build
    ships after ONE writer call and the reply names the blank read."""
    from api.services import script_js_conversation as sjs
    assert "EV-FR" in "".join(sjs.declared_data(source))
    monkeypatch.setitem(CHART, "tf", tf)
    real = dsv.verify_js                                                 # (reading the series itself is not this test's)
    monkeypatch.setattr(dsv, "verify_js", lambda src, *a, **k: real(RUNS, *a, **k))
    model["answers"] += [answer(source), answer(RUNS)]
    trace = {}
    r = turn(trace=trace)
    assert len(model["messages"]) == 1 and r["ok"] and r["script"]["source"] == source      # never sent back
    assert trace["js"].get("blank_read_named") is (True if blank else None)
    assert "js:blank_read_named" in dconv.route_names() and "js:stopped_repair" in dconv.route_names()
    assert "served on a daily chart only" not in "".join(str(m) for m in model["messages"])
    if blank:
        assert r["reply"].count(GAP_SAID.format(here=blank)) == 1
    else:
        assert "left blank" not in r["reply"]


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


# ------------------------------------------------------------------------------------------------ a member's words

def test_what_a_member_reads_of_a_stopped_build_is_plain():
    import re
    from api.services import door_finding_words as words
    from api.services import door_lints
    codes = sorted(set(dsv.MEMBER_FACTS) | set(door_lints.REPAIRS) | set(words.MEMBER_WORDS))
    code_said = re.compile(r"(?<![\w-])(?:" + "|".join(re.escape(c) for c in codes) + r")(?![\w-])")

    def not_plain(text):
        return list(words.machine_words(text)) + code_said.findall(text) + (["<code>"] if words.reads_as_code(text) else [])
    engine = ["bar.polyline(\"b325\"): the id 'b325' already names a box on this chart; one id is one drawing",
              "bar.tf(\"60\", \"time\"): a period's date is read on 'D', 'W' and 'M' only; on '60' read open, high",
              "bar.box(\"z9\"): more than 500 drawings at once; delete old ones with bar.remove(id), or reuse an id",
              "bar.table(\"t\"): more than 400 table cells", "bar.symbol('QQQ') is not declared in the indicator's symbols list",
              "inputs.htf: a choice setting needs options: a list of 2 to 30 texts (each at most 40 characters)",
              "zones is not defined", "x.map is not a function", "bar.state.levels[3] is undefined",
              "the stop must be below the entry for a long", ""]
    for said in engine:
        why = stop.plain(said)
        for reply in (stop.REPLY.format(mark=stop.STOPPED_MARK, why=why), stop.KEPT_REPLY.format(why=why)):
            assert not_plain(reply) == [], (said, reply)
    assert stop.plain("bar.state.levels[3] is undefined") == stop.UNSAID                 # code is never quoted
    assert "<code>" in not_plain("the chart's engine reported \"bar.state.levels[3] is undefined\"")   # CONTROL: it would fail


def test_every_step_this_module_marks_on_a_turn_is_a_route_the_telemetry_store_keeps():
    """The trace keys the lane writes for a stopped build (and for a blank read it named) are in the producer's own
    tuple (`definition_conversation.JS_STEP_FLAGS`), which the store reads: a key written and not listed is dropped."""
    import pathlib
    import re
    lane = (pathlib.Path(__file__).resolve().parents[1] / "api/services/script_js_conversation.py").read_text(encoding="utf-8")
    written = set(re.findall(r'trace\["js"\]\["(stopped_[a-z_]+|blank_read_named)"\]', lane))
    assert written == {"stopped_repair", "stopped_fallback", "stopped_reply", "stopped_kept_prior", "stopped_context",
                       "blank_read_named"}
    assert written <= set(dconv.JS_STEP_FLAGS)
    assert dconv.routes_of({"js": {"stopped_repair": 2, "verify_repaired": ["x"]}}) == "js:stopped_repair,js:verify_repaired"
