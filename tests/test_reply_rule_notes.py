"""(2026-12-25) THE REPLY CHECK SAYS WHERE THE BUILD DIFFERS FROM THE RULE THE MEMBER STATED, AND WHICH READING IT TOOK
(`reply_rule_notes`).

The same reply-check call (no new model call) returns a <rules> block before its reply. The door says, at most twice,
"Built with X where you said Y; ..." or "I read 'P' as R; ...". A missing or malformed block is today's reply exactly.
Also tested here: the contract's sentences on numbering every bar of a run and on an event's own day; the taught
event-day form runs on the sandbox (`script_server_lane`). The asks, programs and replies are written for this test.
"""
from __future__ import annotations

import datetime as dt
from types import SimpleNamespace

import pytest

from api.services import door_self_verify as dsv
from api.services import reply_claims as rc
from api.services import reply_rule_notes as rn
from api.services import reply_voice_truth as rvt
from api.services import script_reply as sr
from api.services import script_server_lane as ssl

DIFFERS = {"kind": "differs", "built": "the stop at the 21-day average", "asked": "the low of the signal bar"}
READING = {"kind": "reading", "phrase": "trail on the 10-day average", "reading": "exit on a close below it"}
LONG = {"kind": "differs", "built": "marks on every fifth close of the up run only, from the first",
        "asked": "a number on every close of the run"}
BLOCK = ("<rules>\nas stated | a close over the 50-day average\n"
         "differs | the stop at the 21-day average | the low of the signal bar\n"
         "reading | trail on the 10-day average | exit on a close below it\n</rules>\n")
REPLY = ("A green line marks the 50-day average and an up arrow marks each close over it. "
         "A red line shows the stop. Want the stop as a setting?")


# ── the instruction ─────────────────────────────────────────────────────────────────────────────────────────────────
def test_the_instruction_asks_for_the_block_before_the_reply_and_the_switch_restores_it_exactly(monkeypatch):
    on = rn.system(sr.CHECK_SYSTEM)
    assert rn.MASTER_OUTPUT in sr.CHECK_SYSTEM and rn.MASTER_OUTPUT not in on and rn.OUTPUT in on
    assert on.index("<rules>") < on.index("<reply>") and on.replace(rn.OUTPUT, rn.MASTER_OUTPUT) == sr.CHECK_SYSTEM
    assert "the CODE against each condition the member stated" in on and "two fair readings" in on
    assert len(on) - len(sr.CHECK_SYSTEM) < 560                                    # short: about 130 tokens more
    monkeypatch.setenv(rn.ENV, "off")
    assert rn.system(sr.CHECK_SYSTEM) == sr.CHECK_SYSTEM


# ── the parse ───────────────────────────────────────────────────────────────────────────────────────────────────────
def test_the_parse_reads_each_kind_in_order():
    got = rn.parse(BLOCK + "<reply>" + REPLY + "</reply>")
    assert [i["kind"] for i in got] == ["stated", "differs", "reading"]
    assert got[1] == DIFFERS and got[2] == READING and rn.counts(got) == {"stated": 1, "differs": 1, "reading": 1}


@pytest.mark.parametrize("text", [
    "<reply>" + REPLY + "</reply>",                                               # no block
    "<rules>differs | the stop at the 21-day average</rules>",                    # a part missing
    "<rules>differs | `ema21` | the low</rules>",                                 # code styling
    "<rules>differs | bar.ta.ema(close, 21) | the low</rules>",                   # code
    "<rules>maybe | the stop | the low</rules>",                                  # an unknown kind
    "<rules>differs | the low of the bar | The low of the bar</rules>",            # no difference at all
    "<rules>differs | " + "a very long part " * 9 + "| the low</rules>",           # too long
    "<rules>\ndiffers | the stop at the 21-day average | the low\n",               # never closed
])
def test_MALFORMED_a_block_or_line_that_cannot_be_read_is_nothing(text):
    assert rn.parse(text) == []


def test_MALFORMED_one_bad_line_drops_only_itself():
    got = rn.parse("<rules>\nreading | x\ndiffers | the stop at the 21-day average | the low of the signal bar\n</rules>")
    assert got == [DIFFERS]


# ── the lines ───────────────────────────────────────────────────────────────────────────────────────────────────────
def test_BOTH_LINE_KINDS_are_said_before_the_closing_offer():
    trace = {}
    out = rn.with_said(REPLY, [DIFFERS, READING], 600, trace)
    d = "Built with the stop at the 21-day average where you said the low of the signal bar; say if you want it as you said."
    r = "I read 'trail on the 10-day average' as exit on a close below it; say if you meant the other."
    assert d in out and r in out and out.endswith("Want the stop as a setting?")
    assert trace["rule_items"] == {"stated": 0, "differs": 1, "reading": 1}
    assert trace["rule_differs"] and trace["rule_reading"] and trace["rule_said"]


def test_THE_CAP_at_most_two_lines_shortest_first():
    third = {"kind": "differs", "built": "weekly closes", "asked": "daily closes"}
    lines = rn.lines_for(REPLY, [LONG, DIFFERS, third, READING])
    assert len(lines) == 2 and lines[0].startswith("Built with weekly closes") and not any("fifth" in x for x in lines)


def test_NO_DUPLICATE_a_line_the_reply_already_says_is_not_said_again():
    said = REPLY + " " + rn.line_of(DIFFERS)
    assert rn.lines_for(said, [DIFFERS]) == []
    told = "It puts the stop at the 21-day average rather than the low of the signal bar. " + REPLY   # its own words
    assert rn.lines_for(told, [DIFFERS]) == []
    assert rn.lines_for(REPLY, [DIFFERS, DIFFERS]) == [rn.line_of(DIFFERS)]


def test_as_stated_items_say_nothing_but_are_counted():
    trace = {}
    items = [{"kind": "stated", "condition": "a close over the 50-day average"}]
    assert rn.with_said(REPLY, items, 600, trace) == REPLY and trace["rule_items"]["stated"] == 1
    assert "rule_said" not in trace and trace["rule_differs"] is False


def test_THE_KILL_SWITCH_parses_and_says_nothing(monkeypatch):
    monkeypatch.setenv(rn.ENV, "off")
    trace = {}
    assert rn.parse(BLOCK) == [] and rn.with_said(REPLY, [DIFFERS], 600, trace) == REPLY and trace == {}


# ── the truth rails run after: they do not judge UCT's own lines ────────────────────────────────────────────────────
def test_THE_TRUTH_RAILS_never_cut_the_new_lines():
    for item in (DIFFERS, READING, {"kind": "differs", "built": "a table of 9 rows", "asked": "a label per bar"}):
        line = rn.line_of(item)
        assert rc.DOOR_LINE.search(line), line
        assert rc.drawn_claims(line, frozenset({"line_drawing"}), {"label": 0, "table": 0}) == []
    src = ("indicator({ name: 'Stop', pane: 'price', outputs: { s: { type: 'line', color: '#ef4444' } },\n"
           "  compute(bar) { return { s: bar.ta.ema('close', 21) } } })")
    run = ssl.run(src, _bars(dt.date(2024, 1, 2), 60))
    record = dsv.run_record(run["meta"], run["columns"], run["drawings"])
    said = rn.with_said(REPLY, [{"kind": "differs", "built": "a table of 9 rows", "asked": "a label per bar"}], 600)
    result = {"ok": True, "turn": "js", "reply": said, "script": {"name": "x", "source": src}}
    out = rvt.truthful(result, "a stop line", view={"empty": True}, trace={"run_record": record, "js": {}})
    assert rn.line_of({"kind": "differs", "built": "a table of 9 rows", "asked": "a label per bar"}) in out["reply"]
    assert out["reply"].endswith("Want the stop as a setting?")


# ── the reply check returns the items (a first build and a follow-up) ───────────────────────────────────────────────
@pytest.fixture
def check(monkeypatch):
    seen = {}

    def fake(system, messages, key, **kw):
        seen["system"], seen["messages"] = system, messages
        return {"reply": REPLY, "usd": 0.001, "input": 10, "output": 20, "raw": BLOCK + "<reply>" + REPLY + "</reply>"}
    monkeypatch.setattr(sr, "_reply_call", fake)
    monkeypatch.delenv(sr.REPLY_CHECK_ENV, raising=False)
    return seen


def _checked(prior=None):
    return sr.checked_reply("long over the 50-day average, stop at the signal bar's low", "indicator({ name: 'x' })",
                            "draft reply of the writer, long enough to check.", "js", prior_code=prior,
                            last_call_s=10.0, user_id="u1", market_date="2026-12-25", cap_usd=10.0, calls=[])


def test_THE_CHECK_returns_the_items_with_its_reply(check):
    got = _checked()
    assert got["reply"] == REPLY and got["rules"] == rn.parse(BLOCK) and "raw" not in got
    assert check["system"] == rn.system(sr.check_system())   # with the facts master adds


def test_A_FOLLOW_UP_sends_the_previous_code_and_still_returns_the_items(check):
    got = _checked(prior="indicator({ name: 'before' })")
    assert "<previous_code>" in check["messages"][0]["content"] and [i["kind"] for i in got["rules"]][1:] == ["differs", "reading"]


def test_THE_CHECK_with_the_switch_off_sends_today_s_instruction_and_returns_no_items(check, monkeypatch):
    monkeypatch.setenv(rn.ENV, "off")
    got = _checked()
    assert check["system"] == sr.check_system() and got["rules"] == [] and got["reply"] == REPLY


# ── in the turn ─────────────────────────────────────────────────────────────────────────────────────────────────────
SOURCE = ("indicator({ name: 'Trend stop', pane: 'price', outputs: { s: { type: 'line', color: '#ef4444' } },\n"
          "  compute(bar) { return { s: bar.ta.ema('close', 21) } } })")


@pytest.fixture
def turn(monkeypatch, check):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    from api.services import script_js_conversation as sjs
    seen = {"messages": []}

    def fake(messages):
        seen["messages"].append(messages)
        answer = {"disposition": "script", "name": "Trend stop", "source": SOURCE,
                  "reply": "A red line follows the 21-day average as the stop. Want it as a setting?"}
        block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=answer, id="toolu_1")
        usage = SimpleNamespace(input_tokens=10, output_tokens=20, cache_read_input_tokens=0, cache_creation_input_tokens=0)
        return SimpleNamespace(content=[block], usage=usage), 10, 20
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: dsv.Verdict(
        ran=True, facts={"bars": 300, "sym": "SPY", "tf": "D", "to": "2026-12-11"}, findings=[]))

    def go(prior=None):
        trace = {}
        out = sjs.js_turn("long over the 50-day average, stop at the signal bar's low", user_id="u1",
                          chart={"sym": "SPY", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                          contract_id="uct.authoring.patch/1", trace=trace, prior=prior,
                          turns=[{"role": "user", "content": "earlier"}] if prior else None)
        return out, trace
    return go


def test_IN_THE_TURN_the_differs_and_reading_lines_reach_the_member_and_the_routes(turn):
    out, trace = turn()
    assert out["ok"] and rn.line_of(DIFFERS) in out["reply"] and rn.line_of(READING) in out["reply"]
    assert trace["js"]["rule_items"] == {"stated": 1, "differs": 1, "reading": 1} and trace["js"]["rule_said"]
    from api.services import definition_conversation as dconv
    assert {"js:rule_differs", "js:rule_reading", "js:rule_said"} <= set((dconv.routes_of(trace) or "").split(","))
    assert {"rule_differs", "rule_reading", "rule_said"} <= set(dconv.JS_STEP_FLAGS)


def test_IN_THE_TURN_a_follow_up_says_them_too(turn):
    out, trace = turn(prior={"source": SOURCE.replace("21", "10"), "name": "Trend stop"})
    assert out["ok"] and rn.line_of(DIFFERS) in out["reply"] and trace["js"]["rule_said"]


def test_IN_THE_TURN_CONTROL_the_kill_switch_says_nothing(turn, monkeypatch):
    monkeypatch.setenv(rn.ENV, "off")
    out, trace = turn()
    assert out["ok"] and "Built with" not in out["reply"] and "I read '" not in out["reply"]
    assert not {"rule_items", "rule_said", "rule_differs"} & set(trace["js"])


# ── the contract's sentences ────────────────────────────────────────────────────────────────────────────────────────
def _contract():
    from pathlib import Path
    return (Path(__file__).resolve().parents[1] / "api" / "data" / "script_lane_contract.md").read_text(encoding="utf-8")


def test_THE_CONTRACT_numbers_every_bar_of_a_run_and_keeps_an_event_s_own_day():
    text = _contract()
    assert "\"number the closes\" or \"count each bar\" numbers every bar of the run, not only its last" in text
    assert "An event has one EVENT DAY; its first reaction day is the first session after it" in text
    assert "the Tuesday after November's first Monday" in text and "`reply` names the day used" in text


def _bars(start, n):
    out, day, c = [], start, 100.0
    while len(out) < n:
        if day.weekday() < 5:
            c += 0.5
            out.append({"t": day.year * 10000 + day.month * 100 + day.day, "o": c, "h": c + 1, "l": c - 1, "c": c,
                        "v": 1e6})
        day += dt.timedelta(days=1)
    return out


#: the taught form: the event's own day is a setting, the reaction mark goes on the first session after it
TAUGHT = """indicator({ name: 'Event reaction', pane: 'price',
  inputs: { ev: { type: 'date', default: '2024-11-05', label: 'Event day' } },
  outputs: { rx: { type: 'marker', label: 'First reaction day', position: 'below', shape: 'diamond', color: '#facc15' } },
  compute(bar) {
    const st = bar.state
    let rx = false
    if (!st.done && bar.session.day > bar.input.ev) { st.done = true; rx = true }
    return { rx }
  } })"""
#: the shape the stored builds took: the range's first session as the reaction day
RANGE_FIRST = TAUGHT.replace("bar.session.day > bar.input.ev", "bar.session.day >= '2024-11-04'")


def _marked(src):
    bars = _bars(dt.date(2024, 10, 21), 25)
    run = ssl.run(src, bars)
    col = run["columns"]["rx"]
    return [bars[i]["t"] for i, v in enumerate(col) if v not in (None, False, 0)]


def test_THE_SANDBOX_the_taught_form_marks_the_session_after_the_event_day():
    assert _marked(TAUGHT) == [20241106]            # election day 2024-11-05 (a Tuesday): the reaction is Wednesday


def test_THE_SANDBOX_CONTROL_the_range_first_day_form_marks_the_monday_before_the_vote():
    assert _marked(RANGE_FIRST) == [20241104]
