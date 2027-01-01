"""A ZERO THAT SPELLS OR GUARDS "NO VALUE" IS NOT A SETTING: one rule, in the door and in the window.

The settings panel (`derivedSettings.js`, `fixedZero`) does not offer the zeros of `0 / 0` (`na`), nor a zero compared in
the condition of a choice whose other arm is "no value" (a sign guard: "a year-ago figure of zero or a loss shows no
value"). Before this rule the starter EPS and Sales Growth (4Q) showed eight "Close above 0" settings and nothing else.
The door's adjustable-claim gate (`definition_conversation.check_adjustable_claims`) reads the same rule
(`fixed_zero`), so a number the member will not see as a setting is never called adjustable.

TWO IMPLEMENTATIONS OF ONE RULE ARE HELD TOGETHER BY ONE LIST OF CASES: `tests/fixtures/authoring/fixed_zeros.json`,
WRITTEN from the door's answer (`FIXED_ZEROS_WRITE=1 python -m pytest tests/test_fixed_zeros.py`). This file fails when
it is stale; the window's test (`derivedSettings.test.js`) answers the same cases. The answers known by construction are
also written out by hand below, so the fixture is not only the door agreeing with itself.
"""
from __future__ import annotations

import io
import json
import os
import pathlib

import pytest

from api.services import definition_conversation as dc

ROOT = pathlib.Path(__file__).resolve().parent.parent
FIXTURE = ROOT / "tests" / "fixtures" / "authoring" / "fixed_zeros.json"
HOUSE = ROOT / "app" / "src" / "components" / "chart" / "house" / "houseIndicators.json"
CLOSE = {"type": "series", "name": "close"}


def num(v):
    return {"type": "num", "value": v}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def sym(ticker):
    return {"type": "sym", "value": ticker, "args": [CLOSE]}


NA = op("/", num(0), num(0))
HOUR, MINUTE = {"type": "series", "name": "hour"}, {"type": "series", "name": "minute"}
GROWTH = op("*", op("-", op("/", sym("EV-FED-Q0"), sym("EV-FED-QB4")), num(1)), num(100))
GUARDED = op("?:", op(">", sym("EV-FED-QB4"), num(0)), GROWTH, NA)


def _eps_starter_trees():
    doc = json.loads(io.open(HOUSE, encoding="utf-8").read())
    item = next(i for i in doc["indicators"] if i["slug"] == "eps_sales_growth_4q")
    return item["definition"]["compute"]["trees"]


CASES = [
    ("a year-ago growth rate, guarded against a loss (the EPS starter's shape)", GUARDED),
    ("the guard written the other way round", op("?:", op("<", num(0), sym("EV-FED-QB4")), GROWTH, NA)),
    ("the guard as not-equal, the no-value arm first", op("?:", op("!=", sym("EV-FED-QB4"), num(0)), NA, GROWTH)),
    ("two guards joined by and", op("?:", op("&&", op(">", sym("EV-FED-QB4"), num(0)), op(">=", CLOSE, num(0))), GROWTH, NA)),
    ("a guard under not", op("?:", op("!", op("<=", sym("EV-FED-QB4"), num(0))), GROWTH, NA)),
    # CONTROLS: a level is a setting; a zero with no "no value" arm is a setting; a zero in an arm is a setting
    ("a level, not a zero, guarding no value", op("?:", op(">", call("rsi", CLOSE, num(14)), num(50)), CLOSE, NA)),
    ("a zero line with no no-value arm", op("?:", op(">", call("dpo", CLOSE, num(21)), num(0)), num(1), num(2))),
    ("a zero compared outside a choice", op(">", call("dpo", CLOSE, num(21)), num(0))),
    ("a zero compared in an ARM, not the condition", op("?:", op(">", CLOSE, num(5)), op(">", CLOSE, num(0)), NA)),
    ("a zero in arithmetic beside no value", op("?:", op(">", CLOSE, num(3)), op("-", num(0), CLOSE), NA)),
    ("a comparison under arithmetic in the condition", op("?:", op("*", op(">", CLOSE, num(0)), num(2)), CLOSE, NA)),
    # (2027-01-01) the clock's own arithmetic, either way round, and its controls
    ("minutes since the open", op("<", op("-", op("+", op("*", HOUR, num(60)), MINUTE), num(570)), num(15))),
    ("a time of day, the other way round", op(">=", op("+", MINUTE, op("*", num(60), HOUR)), num(900))),
    ("sixty bars and a price of 570", op(">", call("sma", CLOSE, num(60)), num(570))),
    ("sixty times a price", op("-", op("*", CLOSE, num(60)), num(570))),
    ("570 taken from the other side", op("-", num(570), op("+", op("*", HOUR, num(60)), MINUTE))),
    # (2027-01-01) an engine search bound, and a window the member owns
    ("the last breakout day's low", op("<", CLOSE, call("valuewhen", op(">", CLOSE, call("highest", CLOSE, num(20))), CLOSE, num(300)))),
    ("bars since, within a window", op("<", call("barssince", op(">", CLOSE, num(7)), num(20)), num(9))),
] + [(f"EPS and Sales Growth (4Q): {key}", tree) for key, tree in sorted(_eps_starter_trees().items())]


def number_paths(tree):
    found, stack = [], [(tree, [])]
    while stack:
        node, at = stack.pop()
        if not isinstance(node, dict):
            continue
        if node.get("type") == "num":
            found.append(at)
        for i, child in enumerate(node.get("args") or []):
            stack.append((child, at + [i]))
    return sorted(found)


def answered():
    cases = []
    for name, tree in CASES:
        fixed, other = [], []
        for path in number_paths(tree):
            why = (dc.fixed_zero(tree, path) or dc.clock_number(tree, path)
                   or ("search-bound" if dc.search_bound(tree, path) else None))
            (fixed.append({"path": path, "why": why}) if why else other.append(path))
        cases.append({"name": name, "tree": tree, "fixed": fixed, "other": other})
    return {"_": ("GENERATED by tests/test_fixed_zeros.py from the door's own answer (FIXED_ZEROS_WRITE=1). Each case is "
                  "a formula and, for every plain number in it, whether it is a zero spelling or guarding no value, the clock's own arithmetic or an engine search bound "
                  "(`fixed`: its path and why) or an ordinary number (`other`). The door's test fails when this is stale; "
                  "the window's test (derivedSettings.test.js) answers the same cases."),
            "contract": "uct.fixed-zeros/1", "cases": cases}


def test_the_shared_cases_are_what_the_door_answers():
    doc = answered()
    text = json.dumps(doc, indent=1, ensure_ascii=False) + "\n"
    if os.environ.get("FIXED_ZEROS_WRITE") == "1":
        io.open(FIXTURE, "w", encoding="utf-8", newline="\n").write(text)
    on_file = json.loads(io.open(FIXTURE, encoding="utf-8").read())
    assert on_file == doc, "stale: FIXED_ZEROS_WRITE=1 python -m pytest tests/test_fixed_zeros.py"
    whys = {p["why"] for c in doc["cases"] for p in c["fixed"]}
    assert whys == {"no-value", "sign-guard", "hour", "open", "search-bound"}
    assert sum(len(c["other"]) for c in doc["cases"]) > 20 and sum(len(c["fixed"]) for c in doc["cases"]) > 20


def test_the_answers_known_by_construction():
    z = dc.fixed_zero
    assert z(GUARDED, [0, 1]) == "sign-guard"
    assert z(GUARDED, [2, 0]) == "no-value" and z(GUARDED, [2, 1]) == "no-value"
    assert z(GUARDED, [1, 1]) is None and z(GUARDED, [1, 0, 1]) is None        # the 100 and the 1 are not zeros
    level = CASES[5][1]
    assert [p for p in number_paths(level) if z(level, p)] == [[2, 0], [2, 1]]   # the 50 and the 14 stay settings
    for case in CASES[6:11]:
        tree = case[1]
        assert [p for p in number_paths(tree) if z(tree, p) == "sign-guard"] == [], case[0]
    for nowhere in ([9], [0, "n"], [0, 1, 0], [], [True]):
        assert z(GUARDED, nowhere) is None
    for not_a_tree in (None, 3, "x", []):
        assert z(not_a_tree, [0]) is None


def test_the_eps_starter_has_eight_sign_guards_and_no_other_zero_setting():
    guards = [(k, p) for k, t in _eps_starter_trees().items() for p in number_paths(t) if dc.fixed_zero(t, p) == "sign-guard"]
    assert len(guards) == 8


def _env(reply, tree):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "reply": reply,
            "ops": [{"op": "create", "name": "x", "placement": "pane", "outputs": [{"key": "a", "label": "A", "tree": tree}]}]}


def test_a_reply_calling_the_guard_zero_adjustable_is_refused():
    with pytest.raises(dc._Refused) as r:
        dc.check_adjustable_claims(_env("Growth is shown only when the year-ago figure is above 0, which is adjustable.",
                                        GUARDED), {"empty": True})
    assert r.value.gate == "envelope:adjustable-claim" and "says 0 is adjustable" in r.value.detail


def test_control_a_level_guarding_no_value_is_still_adjustable():
    dc.check_adjustable_claims(_env("Shows the close only while RSI is above 50, which is adjustable.", CASES[5][1]),
                               {"empty": True})
