"""(2026-12-24) `door_threw`: a build that stops with an error on the chart's bars.

  0. it is repaired whenever a call fits the turn, not only inside the hint budget;
  1. a repair that stops with an error never ships over a draft that ran;
  2. the repair note for an intraday period's time names the rule and the read that does the job;
  3. a build that still stops with an error is answered plainly, with no sentence describing its drawings.

Every program, ask and reply here is this file's own. No network; the model is a stub (`tests.test_door_events_parts`)."""
from __future__ import annotations

import pathlib

import pytest

from api.services import definition_conversation as dconv
from api.services import door_self_verify as dsv
from api.services import door_threw as T
from api.services import script_js_conversation as sjs
from api.services import script_server_lane as ssl
from tests.test_door_events_parts import model  # noqa: F401 -- fixture by name
from tests.test_member_words_are_plain import not_plain

ROOT = pathlib.Path(__file__).resolve().parents[1]
CHART = {"sym": "MSFT", "tf": "15"}
sandbox = pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")


def _program(name, body, frames="[]"):
    return ("indicator({ name: '" + name + "', pane: 'price', inputs: {}, timeframes: " + frames + ", "
            "outputs: { v: { type: 'line', label: 'Hourly average' } }, compute(bar) { " + body + " } })")


#: a draft that runs: the hourly average of closed hourly bars
RUNS = _program("Hourly", "return { v: bar.tfTa('60', 'sma', 'close', 5) }", "['60']")
#: the same draft with a flag that is tested and never set (the door sends it back once, as a hint)
RUNS_FLAGGED = _program("Hourly", "const st = bar.state; st.armed = false; if (st.armed) return { v: null }; "
                                  "return { v: bar.tfTa('60', 'sma', 'close', 5) }", "['60']")
#: a repair that spots a new hourly bar by its time: the engine stops it
STOPS = _program("Hourly", "const t = bar.tf('60', 'time'); const st = bar.state; "
                           "if (t !== st.t) { st.t = t; st.v = bar.tf('60', 'close') } return { v: st.v }", "['60']")
#: a repair the stub check answers as stopping for another reason (the door's own probe runs it)
STOPS_OTHER = _program("Hourly", "return { v: bar.tfTa('60', 'wma', 'close', 5) }", "['60']")
#: a repair that runs
RUNS_AGAIN = _program("Hourly", "return { v: bar.tfTa('60', 'ema', 'close', 5) }", "['60']")

#: the engine's own sentence for the period time read on a minutes code (checked against the engine below)
ENGINE_SAID = ("Error: bar.tf(\"60\", \"time\"): a period's date is read on 'D', 'W' and 'M' only; on '60' read open, "
               "high, low, close, volume, hl2, hlc3 or ohlc4")
ASK = "Show the hourly 5 bar average of the close on my 15 minute chart"
WRITER = "A line on the candles is the 5 bar average of hourly closes, drawn from finished hourly bars."


def _threw(sentence=ENGINE_SAID):
    v = dsv.Verdict(ran=True)
    v.findings = [dsv.Finding("runtime-error", "", f"it stops with an error on these bars ({sentence})")]
    return v


def _verdicts(**by_source):
    """A check that answers each program by name: a clean run unless listed."""
    def check(source, *a, **k):
        for src, v in by_source.items():
            if source == globals()[src]:
                return v() if callable(v) else v
        return dsv.Verdict(ran=True)
    return check


@pytest.fixture
def on(monkeypatch):
    monkeypatch.delenv(T.ENV, raising=False)


def _turn(model, monkeypatch, answers, check, trace):  # noqa: F811
    monkeypatch.setattr(dsv, "verify_js", check)
    model["answers"] += [{"disposition": "script", "name": "Hourly", "source": s, "reply": WRITER} for s in answers]
    return sjs.js_turn(ASK, user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace)


def _told(messages):
    """What the last message of a call told the writer, as text."""
    def text(c):
        if isinstance(c, str):
            return c
        if isinstance(c, list):
            return " ".join(text(x) for x in c)
        if isinstance(c, dict):
            return text(c.get("content") or c.get("text") or "")
        return str(c)
    return " ".join(text(m["content"]) for m in messages[-1:])


# ------------------------------------------------------------------------------------------------- the rules alone
def test_a_run_that_stopped_is_read_and_nothing_else_is(on):
    assert T.throws(_threw().findings) and T.must_repair(_threw().findings)
    for code in ("plots-empty", "never-fires", "chart-refuses", "part-missing"):
        assert not T.throws([dsv.Finding(code, "", "x")]) and not T.must_repair([dsv.Finding(code, "", "x")])
    assert not T.throws([]) and not T.throws(None)


def test_a_draft_that_ran_is_kept_over_a_repair_that_stopped(on):
    assert T.keeps_draft(dsv.Verdict(ran=True), _threw())
    with_finding = dsv.Verdict(ran=True, findings=[dsv.Finding("plots-flat", "v", "flat")])
    assert T.keeps_draft(with_finding, _threw())          # a draft with a lesser finding still beats no run at all


@pytest.mark.parametrize("draft, shipped", [
    (dsv.Verdict(ran=False), "threw"),                    # the draft was never run: nothing proves it runs
    ("threw", "threw"),                                   # both stop: the repair stands, written knowing the error
    (dsv.Verdict(ran=True), dsv.Verdict(ran=True)),       # neither stops
    ("threw", dsv.Verdict(ran=True)),                     # the repair fixed it
    (None, "threw"),
])
def test_CONTROL_no_other_pair_keeps_the_draft(on, draft, shipped):
    draft = _threw() if draft == "threw" else draft
    shipped = _threw() if shipped == "threw" else shipped
    assert not T.keeps_draft(draft, shipped)


def test_the_intraday_period_time_read_is_named_with_its_code(on):
    assert T.intraday_time_read(_threw().findings) == "60"
    note = T.with_repair_hint("[js:verify] fix it.", _threw().findings)
    assert note.startswith("[js:verify] fix it. ") and "bar.tfTa('60', 'ema', 'close', 20)" in note
    assert "only for 'D', 'W' and 'M'" in note
    assert T.with_repair_hint(note, _threw().findings) == note            # said once


@pytest.mark.parametrize("sentence", [
    "TypeError: Cannot read properties of null (reading 'v')",
    "Error: bar.tf needs a timeframe from the indicator's timeframes list",
    "outputs.v returned an object; return a number",
])
def test_CONTROL_another_error_gets_no_hint_and_no_reason(on, sentence):
    assert T.intraday_time_read(_threw(sentence).findings) is None
    assert T.with_repair_hint("[js:verify] fix it.", _threw(sentence).findings) == "[js:verify] fix it."
    assert T.said(_threw(sentence)) == f"{T.DOES_NOT_RUN} {T.ASK_FOR_FIX}"


def test_the_reply_for_a_build_that_stops_says_so_plainly(on):
    said = T.said(_threw())
    assert said.startswith(T.DOES_NOT_RUN) and "60-minute bar" in said and said.endswith(T.ASK_FOR_FIX)
    assert not_plain(said) == []


@pytest.mark.parametrize("verdict", [dsv.Verdict(ran=True), dsv.Verdict(ran=False), None,
                                     dsv.Verdict(ran=True, findings=[dsv.Finding("plots-empty", "v", "empty")])])
def test_CONTROL_a_build_that_runs_or_was_not_run_keeps_its_reply(on, verdict):
    assert T.said(verdict) is None


def test_KILL_SWITCH_off_each_rule_answers_as_before(monkeypatch):
    monkeypatch.setenv(T.ENV, "off")
    assert not T.must_repair(_threw().findings) and not T.keeps_draft(dsv.Verdict(ran=True), _threw())
    assert T.with_repair_hint("n", _threw().findings) == "n" and T.said(_threw()) is None


# ------------------------------------------------------------------------------------------------- the engine's words
def test_the_engine_still_says_the_rule_in_the_words_read_here():
    """The rule is read off the engine's own refusal (`jsLane/prelude.js`, `bar.tf`): reworded there, red here."""
    prelude = (ROOT / "app/src/components/chart/engine/jsLane/prelude.js").read_text(encoding="utf-8")
    assert "): a period's date is read on 'D', 'W' and 'M' only; on '\" + f + \"' read open" in prelude
    assert 'if (f === "W" || f === "M") return __periodAt(f, src, back);' in prelude


@sandbox
def test_the_sandbox_stops_on_that_read_with_that_sentence_and_runs_the_hinted_read():
    rows, t0 = [], 1_767_225_600
    for d in range(20):
        for k in range(26):
            c = 100 + d + k * 0.05
            rows.append({"t": t0 + d * 86400 + 52200 + k * 900, "o": c, "h": c + 0.5, "l": c - 0.5, "c": c, "v": 1000})
    with pytest.raises(ssl.ScriptRefused) as stopped:
        ssl.run(STOPS, rows)
    assert stopped.value.guard == ssl.GUARD_RUN and stopped.value.sentence.startswith(ENGINE_SAID)
    v = dsv.Verdict(ran=True, findings=[dsv.Finding("runtime-error", "", "it stops with an error on these bars ("
                                                    + dsv.whole_sentences(stopped.value.sentence, 200) + ")")])
    assert T.intraday_time_read(v.findings) == "60"
    ssl.run(RUNS, rows)                                   # the read the hint names runs on the same bars
    ssl.run(RUNS_AGAIN, rows)


# ------------------------------------------------------------------------------------------------- the turn
def test_THE_TURN_a_repair_that_stops_never_ships_over_the_draft_that_ran(model, monkeypatch, on):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [RUNS_FLAGGED, STOPS], _verdicts(STOPS=_threw), trace)
    assert len(model["messages"]) == 2 and "[js:constant-flag]" in _told(model["messages"][1])
    assert out["ok"] and out["script"]["source"] == RUNS_FLAGGED
    assert trace["js"]["threw_kept_draft"] is True and "threw_said" not in trace["js"]
    assert WRITER in out["reply"] and T.DOES_NOT_RUN not in out["reply"]
    assert "js:threw_kept_draft" in dconv.routes_of(trace)


def test_THE_TURN_a_self_check_repair_sent_for_a_finding_outside_the_run_is_judged_the_same(model, monkeypatch, on):  # noqa: F811
    from api.services import ask_parts
    monkeypatch.setattr(ask_parts, "missing", lambda source, *a, **k: [dsv.Finding(
        "part-missing", "the hourly part", "the part \"the hourly part\" the member asked for is not in the build")]
        if source == RUNS else [])
    trace = {}
    out = _turn(model, monkeypatch, [RUNS, STOPS], _verdicts(STOPS=_threw), trace)
    assert trace["js"]["verify_repaired"] == ["part-missing"] and len(model["messages"]) == 2
    assert out["script"]["source"] == RUNS and trace["js"]["threw_kept_draft"] is True
    assert "verify_repair_worse" not in trace["js"]          # the old comparison saw no finding against the draft


@pytest.mark.parametrize("fixed", ["RUNS_AGAIN", "RUNS"])
def test_THE_TURN_CONTROL_a_repair_that_runs_ships(model, monkeypatch, on, fixed):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [RUNS_FLAGGED, globals()[fixed]], _verdicts(), trace)
    assert out["script"]["source"] == globals()[fixed] and "threw_kept_draft" not in trace["js"]
    assert "threw_said" not in trace["js"] and WRITER in out["reply"]


def test_THE_TURN_a_build_that_stops_is_repaired_when_the_hint_budget_is_spent(model, monkeypatch, on):  # noqa: F811
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *a, **k: False)
    monkeypatch.setattr(dconv, "another_call_fits", lambda *a, **k: True)
    trace = {}
    out = _turn(model, monkeypatch, [STOPS, RUNS], _verdicts(STOPS=_threw), trace)
    assert len(model["messages"]) == 2 and out["script"]["source"] == RUNS
    told = _told(model["messages"][1])
    assert "[js:verify]" in told and "bar.tfTa('60', 'ema', 'close', 20)" in told
    assert trace["js"]["threw_repair"] is True and trace["js"]["verify_repaired"][0] == "runtime-error"
    assert "js:threw_repair" in dconv.routes_of(trace)


def test_THE_TURN_inside_the_hint_budget_the_repair_is_the_one_it_always_was_plus_the_hint(model, monkeypatch, on):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [STOPS, RUNS], _verdicts(STOPS=_threw), trace)
    assert out["script"]["source"] == RUNS and "threw_repair" not in trace["js"]
    assert "bar.tfTa('60', 'ema', 'close', 20)" in _told(model["messages"][1])


def test_THE_TURN_with_no_call_left_a_build_that_stops_is_said_plainly(model, monkeypatch, on):  # noqa: F811
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *a, **k: False)
    monkeypatch.setattr(dconv, "another_call_fits", lambda *a, **k: False)
    trace = {}
    out = _turn(model, monkeypatch, [STOPS], _verdicts(STOPS=_threw), trace)
    assert len(model["messages"]) == 1 and out["ok"] and out["script"]["source"] == STOPS
    assert out["reply"] == T.said(_threw()) and out["envelope"]["reply"] == out["reply"]
    assert WRITER not in out["reply"] and "threw_repair" not in trace["js"]
    assert trace["js"]["threw_said"] is True and "js:threw_said" in dconv.routes_of(trace)


def test_THE_TURN_a_repair_that_still_stops_after_a_stopped_draft_ships_said_plainly(model, monkeypatch, on):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [STOPS, STOPS_OTHER],
                _verdicts(STOPS=_threw, STOPS_OTHER=lambda: _threw("TypeError: Cannot read properties of null")), trace)
    assert out["script"]["source"] == STOPS_OTHER and "threw_kept_draft" not in trace["js"]
    assert out["reply"] == f"{T.DOES_NOT_RUN} {T.ASK_FOR_FIX}"


def test_THE_TURN_CONTROL_a_clean_build_keeps_the_writers_reply(model, monkeypatch, on):  # noqa: F811
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *a, **k: False)
    trace = {}
    out = _turn(model, monkeypatch, [RUNS], _verdicts(), trace)
    assert len(model["messages"]) == 1 and WRITER in out["reply"]
    assert not {"threw_repair", "threw_kept_draft", "threw_said"} & set(trace["js"])


def test_THE_TURN_CONTROL_another_finding_outside_the_hint_budget_takes_no_repair(model, monkeypatch, on):  # noqa: F811
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *a, **k: False)
    monkeypatch.setattr(dconv, "another_call_fits", lambda *a, **k: True)
    flat = dsv.Verdict(ran=True, findings=[dsv.Finding("plots-flat", "v", "the line is flat on every bar")])
    trace = {}
    out = _turn(model, monkeypatch, [RUNS, RUNS_AGAIN], _verdicts(RUNS=flat), trace)
    assert len(model["messages"]) == 1 and out["script"]["source"] == RUNS and "threw_repair" not in trace["js"]


def test_THE_TURN_KILL_SWITCH_off_is_the_turn_as_it_was(model, monkeypatch):  # noqa: F811
    monkeypatch.setenv(T.ENV, "off")
    trace = {}
    out = _turn(model, monkeypatch, [RUNS_FLAGGED, STOPS], _verdicts(STOPS=_threw), trace)
    assert out["script"]["source"] == STOPS and WRITER in out["reply"]
    assert not {"threw_repair", "threw_kept_draft", "threw_said"} & set(trace["js"])


def test_THE_TURN_KILL_SWITCH_off_no_repair_outside_the_hint_budget(model, monkeypatch):  # noqa: F811
    monkeypatch.setenv(T.ENV, "off")
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *a, **k: False)
    monkeypatch.setattr(dconv, "another_call_fits", lambda *a, **k: True)
    trace = {}
    out = _turn(model, monkeypatch, [STOPS, RUNS], _verdicts(STOPS=_threw), trace)
    assert len(model["messages"]) == 1 and out["script"]["source"] == STOPS and WRITER in out["reply"]
