"""(2026-12-22, logic-misreads class 7: "the follow-up did not propagate") A RULE OVER ALL THE LINES REACHES THE LINE A
FOLLOW-UP ADDS.

A build coloured the candles when price was above both of its lines; "add a third line" came back with the third line
drawn and the candle rule still naming only the first two. `door_edit_propagation.findings` names that left-out line,
the turn sends the program back ONCE, and a program that ships with the rule still short says so plainly. Every
positive here has controls that must stay silent, and the switch (``DOOR_EDIT_PROPAGATION=off``) is master."""
from __future__ import annotations

import re

import pytest

from api.services import definition_conversation as dconv
from api.services import door_edit_propagation as dep
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_door_events_parts import model  # noqa: F401 -- fixture by name


def program(lines, rule, extra_outputs="", rule_out="paint: up ? '#22c55e' : null,", head=""):
    """A program drawing ``lines`` ([(key, label, var, call)]) and a candle rule written as ``rule`` (its own line)."""
    outs = "".join(f"    {k}: {{ type: 'line', label: '{label}', color: '#2962ff' }},\n" for k, label, _v, _c in lines)
    binds = "".join(f"    const {v} = {call}\n" for _k, _l, v, call in lines)
    rets = "".join(f"      {k}: {v},\n" for k, _l, v, _c in lines)
    return ("indicator({\n  name: 'Lines',\n  pane: 'price',\n  timeframes: ['60', '240', 'D', 'W', 'M'],\n  inputs: {\n    len: { type: 'int', default: 20, label: 'Length' },\n"
            "  },\n  outputs: {\n" + outs + extra_outputs
            + "    paint: { type: 'barcolor', label: 'Above all', color: '#22c55e' },\n  },\n  compute(bar) {\n"
            + head + binds + f"    {rule}\n    return {{\n" + rets + f"      {rule_out}\n    }}\n  }},\n}})\n")


D = ("ed", "Daily EMA", "a", "bar.tfTa('D', 'ema', 'close', bar.input.len)")
W = ("ew", "Weekly EMA", "b", "bar.tfTa('W', 'ema', 'close', 10)")
H4 = ("e4", "4-hour EMA", "c", "bar.tfTa('240', 'ema', 'close', 50)")
ABOVE_2 = "const up = a !== null && b !== null && bar.close > a && bar.close > b"
ABOVE_3 = "const up = a !== null && b !== null && c !== null && bar.close > a && bar.close > b && bar.close > c"
PRIOR = program([D, W], ABOVE_2)
LEFT_OUT = program([D, W, H4], ABOVE_2)
REACHED = program([D, W, H4], ABOVE_3)
ADD_THIRD = "add the 240 minute 50 EMA as a third line"


def ma(key, label, var, n, fn="sma"):
    return (key, label, var, f"bar.ta.{fn}('close', {n})")


S50, S150, S200 = ma("s50", "50 SMA", "m1", 50), ma("s150", "150 SMA", "m2", 150), ma("s200", "200 SMA", "m3", 200)
E10, E20, E30, E40 = (ma(f"e{n}", f"{n} EMA", f"x{n}", n, "ema") for n in (10, 20, 30, 40))
HI20, HI55, HI100 = (("h%d" % n, f"{n}-bar high", f"u{n}", f"bar.ta.highest('high', {n})") for n in (20, 55, 100))
LO10, LO20, LO50 = (("l%d" % n, f"{n}-bar low", f"d{n}", f"bar.ta.lowest('low', {n})") for n in (10, 20, 50))
DH, WH, MH = (("%sh" % t.lower(), f"{name} high", f"{t.lower()}hi", f"bar.tf('{t}').high") for t, name in
              (("D", "Daily"), ("W", "Weekly"), ("M", "Monthly")))
R1, R2, R3 = (("r%s" % t, f"{t} RSI", f"rsi{t}", f"bar.tfTa('{t}', 'rsi', 'close', 14)") for t in ("60", "D", "W"))

#: (prior, edited, the member's words, the added output's key, the variables the rule still names)
LEFT_BEHIND = [
    pytest.param(PRIOR, LEFT_OUT, ADD_THIRD, "e4", ["a", "b"], id="timeframes-2-to-3-above-both"),
    pytest.param(program([D, W], "const up = bar.close < a || bar.close < b"),
                 program([D, W, H4], "const up = bar.close < a || bar.close < b"),
                 "also draw the 4 hour 50 EMA", "e4", ["a", "b"], id="timeframes-below-either"),
    pytest.param(program([S50, S150], "const up = bar.close > m1 && bar.close > m2 && m1 > m2"),
                 program([S50, S150, S200], "const up = bar.close > m1 && bar.close > m2 && m1 > m2"),
                 "add the 200 day too", "s200", ["m1", "m2"], id="three-moving-averages"),
    pytest.param(program([E10, E20, E30], "const up = bar.close > x10 && x10 > x20 && x20 > x30"),
                 program([E10, E20, E30, E40], "const up = bar.close > x10 && x10 > x20 && x20 > x30"),
                 "just add a 40 EMA", "e40", ["x10", "x20", "x30"], id="stacked-emas-a-fourth"),
    pytest.param(program([HI20, HI55], "const up = bar.close > u20 && bar.close > u55"),
                 program([HI20, HI55, HI100], "const up = bar.close > u20 && bar.close > u55"),
                 "put a 100 bar high band on as well", "h100", ["u20", "u55"], id="upper-bands-breakout"),
    pytest.param(program([LO10, LO20], "const up = bar.close < d10 || bar.close < d20", rule_out="paint: up ? '#ef4444' : null,"),
                 program([LO10, LO20, LO50], "const up = bar.close < d10 || bar.close < d20",
                         rule_out="paint: up ? '#ef4444' : null,"),
                 "add a 50 bar low band", "l50", ["d10", "d20"], id="lower-bands-short-side"),
    pytest.param(program([DH, WH], "const up = bar.close > dhi && bar.close > whi"),
                 program([DH, WH, MH], "const up = bar.close > dhi && bar.close > whi"),
                 "add the monthly high as a line", "mh", ["dhi", "whi"], id="long-side-breakout-levels"),
    pytest.param(program([R1, R2], "const up = rsi60 > 50 && rsiD > 50"),
                 program([R1, R2, R3], "const up = rsi60 > 50 && rsiD > 50"),
                 "add the weekly RSI", "rW", ["rsi60", "rsiD"], id="rsi-on-each-timeframe"),
    pytest.param(program([D, W], "if (bar.close > a && bar.close > b) bar.alert('above', 'Above both')",
                         rule_out="paint: null,"),
                 program([D, W, H4], "if (bar.close > a && bar.close > b) bar.alert('above', 'Above both')",
                         rule_out="paint: null,"),
                 ADD_THIRD, "e4", ["a", "b"], id="an-alert-rule-with-no-name"),
]


@pytest.fixture(autouse=True)
def switched_on(monkeypatch):
    monkeypatch.delenv(dep.ENV, raising=False)


# ------------------------------------------------------------------------------------------------------- the rule
@pytest.mark.parametrize("prior, edited, words, key, kept", LEFT_BEHIND)
def test_THE_RULE_a_line_added_beside_a_rule_over_every_line_is_named(prior, edited, words, key, kept):
    found = dep.findings(prior, edited, words)
    assert [f["key"] for f in found] == [key] and found[0]["kept_vars"] == kept and found[0]["code"] == dep.CODE
    note = dep.repair_note(found)
    assert note.startswith(f"[js:{dep.CODE}]") and f"`{found[0]['var']}`" in note and all(f"`{v}`" in note for v in kept)
    assert len(note.split()) - 1 < 40                       # under 40 words after its tag


def test_the_finding_names_what_the_member_sees():
    f, = dep.findings(PRIOR, LEFT_OUT, ADD_THIRD)
    assert (f["label"], f["kept"], f["used_by"], f["rule"]) == ("4-hour EMA", ["Daily EMA", "Weekly EMA"], ["Above all"], "up")
    assert dep.member_line([f]) == ("I added the 4-hour EMA; the Above all rule still uses only the Daily EMA and Weekly "
                                    "EMA: tell me if you want it to include the new line too.")
    assert dep.repair_note([f]) == ("[js:edit-not-propagated] You added the 4-hour EMA (`c`), but `up` still names only "
                                    "`a` and `b`. Apply the same rule to `c` there, or say in `reply` why it stays out.")


ELSEWHERE = program([D, W, H4], ABOVE_2.replace("const up", "const ok"), rule_out="paint: ok ? '#22c55e' : null,")
#: (prior, edited, the member's words): each must stay silent
SILENT = [
    pytest.param(PRIOR, REACHED, ADD_THIRD, id="the-edit-reached-the-rule"),
    pytest.param(PRIOR, program([D, W, ("vw", "VWAP", "c", "bar.vwap()")], ABOVE_2), "add the VWAP", id="another-kind-of-line"),
    pytest.param(PRIOR, program([D, W, ("e4", "4-hour close", "c", "bar.tf('240').close")], ABOVE_2), "add the 4h close",
                 id="another-call-family"),
    pytest.param(PRIOR, program([D, W], ABOVE_2, extra_outputs="    x: { type: 'marker', label: 'Cross' },\n",
                                rule_out="paint: up ? '#22c55e' : null, x: up,"),
                 "mark the crosses", id="a-new-block-that-is-no-line"),
    pytest.param(PRIOR, PRIOR.replace("default: 20", "default: 21"), "use the 21 instead of the 20", id="a-default-changed"),
    pytest.param(PRIOR, PRIOR.replace("#22c55e", "#16a34a"), "make the candles darker green", id="a-colour-changed"),
    pytest.param(PRIOR, LEFT_OUT, "add the 240 minute 50 EMA, but keep the candle rule on the first two", id="kept-by-words"),
    pytest.param(PRIOR, LEFT_OUT, "add the 240 EMA, only on the daily rule nothing else", id="only-on-the-daily"),
    pytest.param(PRIOR, LEFT_OUT, "add the 240 EMA separately", id="added-separately"),
    pytest.param(PRIOR, LEFT_OUT, "add the 240 EMA, don't change the candle colouring", id="do-not-change-the-colouring"),
    pytest.param(program([D, W], "const up = bar.close > a && bar.close > 0"),
                 program([D, W, H4], "const up = bar.close > a && bar.close > 0"), ADD_THIRD, id="a-rule-over-one-line"),
    pytest.param(program([D], "const up = a !== null && bar.close > a"),
                 program([D, H4], "const up = a !== null && bar.close > a"), "add a second line", id="one-line-before"),
    pytest.param(PRIOR, program([D, W, H4], "// const up = bar.close > a && bar.close > b\n    const up = bar.close > c"),
                 ADD_THIRD, id="the-old-rule-only-in-a-comment"),
    pytest.param(program([D, W, H4], ABOVE_2), program([D, W, ("e4h", "4h EMA", "c", H4[3])], ABOVE_2),
                 "call the 4 hour line 4h EMA", id="a-line-under-a-new-key-is-not-added"),
    pytest.param(PRIOR, program([D, W, H4], "const up = a !== null && b !== null"), ADD_THIRD, id="a-rule-with-no-comparison"),
    pytest.param(PRIOR, ELSEWHERE.replace("bar.close > a && bar.close > b", "bar.close > a && bar.close > b && bar.close > c"),
                 ADD_THIRD, id="renamed-rule-that-reached"),
    pytest.param(PRIOR, "indicator({ compute(bar) { return { ed: 1 } } })", ADD_THIRD, id="a-program-it-cannot-read"),
    pytest.param(PRIOR, PRIOR, ADD_THIRD, id="nothing-changed"),
]


@pytest.mark.parametrize("prior, edited, words", SILENT)
def test_CONTROL_these_edits_are_never_a_finding(prior, edited, words):
    assert dep.findings(prior, edited, words) == []


def test_CONTROL_the_controls_are_not_vacuous():
    """The scoped and renamed controls use the very programs that fire, so they test the words and the rename."""
    assert dep.findings(PRIOR, LEFT_OUT, "add the 240 minute 50 EMA") and dep.findings(PRIOR, ELSEWHERE, ADD_THIRD)


def test_CONTROL_never_on_a_first_build_and_never_when_off(monkeypatch):
    assert dep.findings(None, LEFT_OUT, ADD_THIRD) == [] and dep.findings("", LEFT_OUT, ADD_THIRD) == []
    monkeypatch.setenv(dep.ENV, "off")
    assert dep.findings(PRIOR, LEFT_OUT, ADD_THIRD) == []


@pytest.mark.parametrize("words", ["just add a 40 EMA", "add the 200 day too", "also show the weekly, just like the others"])
def test_CONTROL_just_and_also_are_not_scoping_words(words):
    assert not dep.scoped(words)


@pytest.mark.parametrize("words", ["only on the daily", "just the upper band", "keep the candle rule as it is",
                                   "leave the colouring alone", "don't include it in the candle rule",
                                   "add it separately", "add it on its own"])
def test_scoping_words_are_read(words):
    assert dep.scoped(words)


@pytest.mark.parametrize("reply, says", [
    ("Added a third line. The green candles still follow only the first two lines.", True),
    ("Added the 4-hour EMA. I left the candle rule on the daily and weekly lines because they set the trend.", True),
    ("Added a cyan 50 EMA of the 240-minute bars.", False),
    ("Added the line; you can change its length in the settings.", False),
])
def test_a_reply_that_says_the_rule_was_kept(reply, says):
    assert dep.reply_says(reply, dep.findings(PRIOR, LEFT_OUT, ADD_THIRD)) is says


# ------------------------------------------------------------------------------------------------------- the edit task
def test_the_edit_task_carries_one_short_fact_on_the_javascript_lane_only(monkeypatch):
    carried = {"source": PRIOR, "name": "Lines"}
    assert len(dep.EDIT_FACT.split()) < 30
    assert dep.EDIT_FACT in sc.edit_text(carried, "js") and sc.EDIT_TASK in sc.edit_text(carried, "js")
    assert dep.EDIT_FACT not in sc.edit_text(carried, "pine") and sc.edit_text(None, "js") == ""
    monkeypatch.setenv(dep.ENV, "off")
    assert dep.EDIT_FACT not in sc.edit_text(carried, "js") and sc.EDIT_TASK in sc.edit_text(carried, "js")


# ------------------------------------------------------------------------------------------------------- the turn
def _turn(model, answers, words=ADD_THIRD, trace=None):  # noqa: F811
    model["answers"] += [{"disposition": "script", "name": "Lines", "source": source, "reply": reply}
                         for source, reply in answers]
    return sjs.js_turn(words, user_id="u1", chart={"sym": "AAPL", "tf": "60"}, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace if trace is not None else {},
                       prior={"source": PRIOR, "name": "Lines"})


def _sent(messages) -> str:
    return " ".join(str(m["content"]) for m in messages)


LEFT_SAID = re.escape("tell me if you want it to include the new line too")


def test_THE_TURN_a_left_out_line_gets_one_repair_and_the_reached_rule_ships(model):  # noqa: F811
    trace = {}
    out = _turn(model, [(LEFT_OUT, "Added a third line."), (REACHED, "Added a third line; the candles need all three.")],
                trace=trace)
    assert out["ok"] and out["script"]["source"] == REACHED and len(model["messages"]) == 2
    assert f"[js:{dep.CODE}] You added the 4-hour EMA (`c`)" in _sent(model["messages"][1][-1:])
    assert dep.EDIT_FACT in _sent(model["messages"][0])
    assert trace["js"]["edit_propagated"] is True and not trace["js"].get("edit_unpropagated_said")
    assert "js:edit_propagated" in dconv.routes_of(trace) and not re.search(LEFT_SAID, out["reply"])


def test_THE_TURN_with_no_room_for_a_call_the_edit_ships_and_says_what_was_left(model, monkeypatch):  # noqa: F811
    monkeypatch.setattr(dconv, "another_call_fits", lambda *a, **k: False)
    trace = {}
    out = _turn(model, [(LEFT_OUT, "Added a third line.")], trace=trace)
    assert out["ok"] and out["script"]["source"] == LEFT_OUT and len(model["messages"]) == 1
    assert re.search(LEFT_SAID, out["reply"]) and "the Above all rule still uses only the Daily EMA" in out["reply"]
    assert trace["js"]["edit_unpropagated_said"] is True and "js:edit_unpropagated_said" in dconv.routes_of(trace)


def test_THE_TURN_a_repair_that_keeps_the_rule_without_a_word_ships_with_the_sentence(model):  # noqa: F811
    trace = {}
    out = _turn(model, [(LEFT_OUT, "Added a third line."), (LEFT_OUT.replace("#2962ff", "#06b6d4"), "Added a cyan line.")],
                trace=trace)
    assert len(model["messages"]) == 2 and re.search(LEFT_SAID, out["reply"])
    assert not trace["js"].get("edit_propagated")


def test_THE_TURN_a_repair_that_says_why_the_rule_stays_is_accepted(model):  # noqa: F811
    trace = {}
    why = "Added a cyan line. I kept the candle rule on the daily and weekly lines: the 4-hour line is for reference."
    out = _turn(model, [(LEFT_OUT, "Added a third line."), (LEFT_OUT.replace("#2962ff", "#06b6d4"), why)], trace=trace)
    assert len(model["messages"]) == 2 and not re.search(LEFT_SAID, out["reply"])
    assert not trace["js"].get("edit_unpropagated_said") and not trace["js"].get("edit_propagated")


def test_CONTROL_THE_TURN_switched_off_is_master(model, monkeypatch):  # noqa: F811
    monkeypatch.setenv(dep.ENV, "off")
    trace = {}
    out = _turn(model, [(LEFT_OUT, "Added a third line.")], trace=trace)
    assert out["ok"] and out["script"]["source"] == LEFT_OUT and len(model["messages"]) == 1
    assert dep.EDIT_FACT not in _sent(model["messages"][0]) and not re.search(LEFT_SAID, out["reply"])
    assert not trace["js"].get("edit_unpropagated_said") and "edit_unpropagated" not in trace["js"]


def test_CONTROL_THE_TURN_a_clean_edit_costs_no_call(model):  # noqa: F811
    trace = {}
    out = _turn(model, [(REACHED, "Added a third line; the candles need all three.")], trace=trace)
    assert out["ok"] and len(model["messages"]) == 1 and "edit_unpropagated" not in trace["js"]
