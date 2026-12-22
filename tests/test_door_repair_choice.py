"""⭐⭐ (2026-12-21) One rule for the turn's one repair call (`door_repair_choice`): a setting read through another name
is the member's own level all the same (so that draft is never sent back), a repair of the reply's wording carries the
draft's self-check findings, a self-check repair that comes back worse is not shipped, and a cancel that arms again at
once is repaired whenever a call fits. The scripts and asks below are written for this file."""
from __future__ import annotations

import datetime as dt
from types import SimpleNamespace

import pytest

from api.services import door_repair_choice as choice
from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl

quickjs = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
CHART = {"sym": "AAPL", "tf": "D"}
ASK = "a dot on days the stock trades over 9 million shares, and a line of the volume"


def _bars(n=120, vol=lambda i: 4e7 + (i % 5) * 1e6):
    d0 = dt.date(2025, 6, 2)
    out = []
    for i in range(n):
        c = 50 + (i % 9) - 4
        d = d0 + dt.timedelta(days=i)
        out.append({"t": d.year * 10000 + d.month * 100 + d.day, "o": c, "h": c + 1, "l": c - 1, "c": c, "v": vol(i)})
    return out


HEAVY = _bars()                                            # every day trades over 9 million shares


def program(body: str, default: float = 9000000, bar: str = "bar") -> str:
    return ("indicator({ name: 'Heavy days', pane: 'own',\n"
            f"  inputs: {{ level: {{ type: 'float', default: {default}, min: 0, label: 'Heavy volume shares' }} }},\n"
            "  outputs: { heavy: { type: 'marker', label: 'Heavy day', position: 'value', shape: 'circle' },\n"
            "             vol: { type: 'histogram', label: 'Volume', format: 'volume' } },\n"
            f"  compute({bar}) {{\n{body}\n  }} }})")


SPELLED = program("    const on = bar.volume > bar.input.level\n    return { heavy: on ? 1 : null, vol: bar.volume }")
ALIASED = program("    const i = bar.input, prev = bar.past('volume', 1)\n    const on = bar.volume > i.level\n"
                  "    return { heavy: on ? 1 : null, vol: bar.volume }")
UNPACKED = program("    const { level } = bar.input\n    const on = bar.volume > level\n"
                   "    return { heavy: on ? 1 : null, vol: bar.volume }")
RENAMED_BAR = program("    const I = b.input\n    const on = b.volume > I.level\n"
                      "    return { heavy: on ? 1 : null, vol: b.volume }", bar="b")
CROSSING = program("    const pv = bar.past('volume', 1)\n    const on = pv !== null && pv <= bar.input.level && bar.volume > bar.input.level\n"
                   "    return { heavy: on ? 1 : null, vol: bar.volume }")
ALWAYS_ON = program("    const i = bar.input\n    const on = bar.volume > i.level || bar.close > 0\n"
                    "    return { heavy: on ? 1 : null, vol: bar.volume }")


def codes(fs):
    return [f.code for f in fs]


# ------------------------------------------------------------------------------- a setting read through another name

@pytest.mark.parametrize("source", [ALIASED, UNPACKED, RENAMED_BAR])
def test_a_setting_read_through_another_name_is_spelled_out(source):
    assert "bar.volume > bar.input.level" in choice.settings_spelled_out(source)


def test_CONTROL_spelling_out_leaves_everything_else_as_written():
    assert choice.settings_spelled_out(SPELLED) == SPELLED
    other = program("    const cfg = { level: 3 }\n    const on = bar.volume > cfg.level\n    return { heavy: on ? 1 : null, vol: bar.volume }")
    assert choice.settings_spelled_out(other) == other                  # an object of the script's own is no setting
    assert "inputs: { level: {" in choice.settings_spelled_out(UNPACKED)   # the declaration keeps its key
    assert choice.settings_spelled_out(None) is None and choice.settings_spelled_out(7) == 7


@quickjs
@pytest.mark.parametrize("source", [ALIASED, UNPACKED, RENAMED_BAR])
def test_THE_RUN_the_members_own_level_is_advice_however_the_setting_is_read(source):
    v = dsv.verify_js(source, ASK, CHART, bars=HEAVY)
    assert v.ran and "fires-every-bar" not in codes(v.findings), v.findings
    assert dsv.LEVEL_EVERY_BAR in codes(v.advice)


@quickjs
def test_CONTROL_an_aliased_setting_that_is_not_what_marks_every_bar_is_still_a_finding():
    v = dsv.verify_js(ALWAYS_ON, ASK, CHART, bars=HEAVY)                # the mark stays when the level is moved away
    assert "fires-every-bar" in codes(v.findings) and dsv.LEVEL_EVERY_BAR not in codes(v.advice)
    theirs = program("    const i = bar.input\n    const on = bar.volume > i.level\n    return { heavy: on ? 1 : null, vol: bar.volume }",
                     default=1000000)
    v = dsv.verify_js(theirs, "a dot on the heavy volume days", CHART, bars=HEAVY)   # a number the member never wrote
    assert "fires-every-bar" in codes(v.findings)


# ---------------------------------------------------------------------------------------- which build is the worse one

F = lambda code: dsv.Finding(code, "k", "said")           # noqa: E731


@pytest.mark.parametrize("draft, repaired, worse", [
    (["fires-every-bar"], ["never-fires"], True),          # shows too much -> shows nothing
    (["hardcoded-length"], ["plots-empty"], True),
    (["state-rearms"], ["state-rearms", "inert-setting"], True),
    (["fires-every-bar"], [], False),                      # repaired clean
    (["never-fires"], ["never-fires"], False),             # no better, no worse: the repair stands
    (["never-fires"], ["fires-every-bar"], False),
    (["plots-empty", "never-fires"], ["never-fires"], False),
    ([], ["never-fires"], False),                          # nothing stood against the draft: not a self-check repair
])
def test_a_repair_is_worse_only_when_more_stands_against_it(draft, repaired, worse):
    assert choice.repair_is_worse([F(c) for c in draft], [F(c) for c in repaired]) is worse


def test_what_the_member_cannot_see_weighs_more_than_what_shows_too_much():
    assert choice.weight([F("never-fires")]) > choice.weight([F("fires-every-bar")])
    assert choice.weight([]) == 0 and choice.weight(None) == 0 and choice.weight([object()]) == 0


def test_a_cancel_that_arms_again_at_once_is_repaired_whenever_a_call_fits():
    assert dsv.must_repair([F("state-rearms")]) and dsv.must_repair([F("trade-hand-kept")])
    assert not dsv.must_repair([F("hardcoded-length")]) and not dsv.must_repair([F("fires-every-bar")])
    assert not dsv.must_repair([])


def test_one_request_holds_the_wording_and_the_self_check():
    wording = "[js:reply-fidelity] The reply says \"a histogram\", but the program declares no histogram output."
    check = "[js:verify] UCT ran this on 120 AAPL daily bars and it does not do what was asked: `Buy` never fired. Fix exactly that."
    both = choice.with_self_check(wording, check)
    assert both.startswith(wording) and "`Buy` never fired" in both
    assert both.count("[js:") == 1                                       # one request, under one lead
    assert choice.with_self_check(wording, "") == wording and choice.with_self_check(wording, None) == wording


# --------------------------------------------------------------------------------------------------- the JS lane's turn

MARKS = "Marks the days."
QUIET = """indicator({ name: 'Quiet', pane: 'price', inputs: {},
  outputs: { hit: { type: 'marker', label: 'Hit' } },
  compute(bar) { return { hit: bar.close > 1e9 } } })"""
LOUD = """indicator({ name: 'Loud', pane: 'price', inputs: {},
  outputs: { hit: { type: 'marker', label: 'Hit' } },
  compute(bar) { return { hit: bar.close > 0 } } })"""
SOME = """indicator({ name: 'Some', pane: 'price', inputs: {},
  outputs: { hit: { type: 'marker', label: 'Hit' } },
  compute(bar) { return { hit: bar.index % 20 === 4 } } })"""


@pytest.fixture
def model(monkeypatch):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    from api.services import script_js_conversation as sjs
    seen = {"messages": [], "answers": []}

    def fake(messages):
        seen["messages"].append(messages)
        block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=seen["answers"].pop(0), id="toolu_1")
        return SimpleNamespace(content=[block], usage=SimpleNamespace(
            input_tokens=10, output_tokens=20, cache_read_input_tokens=0, cache_creation_input_tokens=0)), 10, 20
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(HEAVY))
    return seen


def turn(message="mark the days worth a look"):
    from api.services import script_js_conversation as sjs
    return sjs.js_turn(message, user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1")


def answer(source, reply=MARKS):
    return {"disposition": "script", "name": "Days", "source": source, "reply": reply}


def repair_sent(model):
    return model["messages"][1][-1]["content"][0]["content"]


@quickjs
def test_THE_TURN_a_repair_that_comes_back_worse_is_not_shipped(model):
    model["answers"] += [answer(LOUD), answer(QUIET)]
    r = turn()
    assert r["ok"] and len(model["messages"]) == 2 and "[js:verify]" in repair_sent(model)
    assert r["script"]["source"] == LOUD                                  # the draft, not the build that shows nothing
    assert r["verified"]["findings"] == ["fires-every-bar"] and "nearly every bar" in r["reply"]
    assert "never fired" not in r["reply"]


@quickjs
def test_THE_TURN_CONTROL_a_repair_that_comes_back_clean_ships(model):
    model["answers"] += [answer(LOUD), answer(SOME)]
    r = turn()
    assert len(model["messages"]) == 2 and r["script"]["source"] == SOME and r["verified"]["ok"]


@quickjs
def test_THE_TURN_CONTROL_a_repair_no_worse_than_the_draft_ships(model):
    model["answers"] += [answer(QUIET), answer(LOUD)]
    r = turn()
    assert len(model["messages"]) == 2 and r["script"]["source"] == LOUD
    assert r["verified"]["findings"] == ["fires-every-bar"]


@quickjs
def test_THE_TURN_the_members_level_read_through_another_name_is_never_sent_back(model):
    model["answers"] += [answer(ALIASED, "A dot marks each day over 9 million shares, with volume as bars below.")]
    r = turn(ASK)
    assert r["ok"] and len(model["messages"]) == 1                        # no repair call
    assert r["script"]["source"] == ALIASED and r["verified"]["ok"]
    assert "9,000,000 you named" in r["reply"]


@quickjs
def test_THE_TURN_a_wording_repair_carries_the_drafts_self_check(model):
    claims = "A histogram in its own pane shows the hits."                # the program is on the price pane, no histogram
    model["answers"] += [answer(QUIET, claims), answer(SOME)]
    r = turn()
    assert len(model["messages"]) == 2
    sent = repair_sent(model)
    assert sent.startswith("[js:reply-fidelity]") and "`Hit` never fired" in sent and "ALSO" in sent
    assert r["script"]["source"] == SOME and r["verified"]["ok"]


@quickjs
def test_THE_TURN_CONTROL_a_wording_repair_of_a_clean_draft_says_nothing_more(model):
    claims = "A histogram in its own pane shows the hits."
    model["answers"] += [answer(SOME, claims), answer(SOME)]
    turn()
    assert len(model["messages"]) == 2
    sent = repair_sent(model)
    assert sent.startswith("[js:reply-fidelity]") and "ALSO" not in sent and "verify" not in sent
