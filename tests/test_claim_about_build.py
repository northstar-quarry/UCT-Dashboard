"""⭐⭐ (2026-12-22) A sentence about the BUILD is no claim that UCT lacks a series (`claim_about_build`, read by
`data_catalogue.false_claims`), a repair that adds a series is told not to require a short one on every bar, and a lint
the draft carries rides the repair of a gate asked before the self-check (`door_repair_carry`). The sentences and
scripts below are written for this file."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services import claim_about_build as about
from api.services import data_catalogue as dc
from api.services import door_lints
from api.services import door_repair_carry as carry

#: how the build works: its rule set, what it does with a number, where it draws nothing
ABOUT_THE_BUILD = [
    "All four numbers are settings, and UCT's RS rating is not one of the rules.",
    "UCT's RS Rating isn't among the seven conditions of this template.",
    "UCT's RS Rating is not a rule here.",
    "The share count is not capped by the account here, so the 20% flag is what warns you.",
    "Sessions UCT did not record, or with no call open interest, show as gaps.",
    "It averages the last 50 days that have a spread, skipping days with no implied-volatility reading.",
]
#: what UCT holds, said as an absence: every one a false claim before and after
DENIALS = [
    "UCT has no RS Rating.",
    "This chart does not read the RS rating.",
    "The RS rating is not one of the rules because UCT has no RS rating data.",
    "UCT does not hold open interest.",
    "Open interest is not available here.",
    "Short interest is not served by UCT.",
    "UCT has no share count data, so the size is not capped.",
    "Sessions with no call open interest show as gaps, since UCT has no open interest data.",
    "UCT keeps no record of days with no open interest.",
    "The share count is not a series UCT holds.",
]


@pytest.fixture(autouse=True)
def switches(monkeypatch):
    monkeypatch.delenv("DOOR_CLAIM_ABOUT_BUILD", raising=False)
    monkeypatch.delenv("DOOR_REPAIR_CARRY", raising=False)


@pytest.mark.parametrize("sentence", ABOUT_THE_BUILD)
def test_a_sentence_about_the_build_is_no_claim_about_ucts_data(sentence, monkeypatch):
    assert dc.false_claims(sentence) == []
    monkeypatch.setenv("DOOR_CLAIM_ABOUT_BUILD", "off")                   # the fixture can tell: it was one before
    assert [c["sentence"] for c in dc.false_claims(sentence)] == [sentence]


@pytest.mark.parametrize("sentence", DENIALS)
def test_CONTROL_a_denial_of_what_uct_holds_is_still_a_false_claim(sentence, monkeypatch):
    now = [(c["ticker"], c["keep"], c["cut"]) for c in dc.false_claims(sentence)]
    assert now
    monkeypatch.setenv("DOOR_CLAIM_ABOUT_BUILD", "off")
    assert [(c["ticker"], c["keep"], c["cut"]) for c in dc.false_claims(sentence)] == now      # word for word as before


def test_CONTROL_a_denial_after_a_rule_set_sentence_is_the_claim_and_the_true_clause_stays():
    got = dc.false_claims("The RS Rating is not one of the rules: UCT does not serve an RS Rating.")
    assert [(c["ticker"], c["keep"]) for c in got] == [("EV-FRR-D0", "The RS Rating is not one of the rules.")]


def test_a_series_that_is_not_one_of_the_rules_gets_ucts_offer_not_a_correction():
    text = "Seven rules on price and its averages. UCT's RS rating is not one of the rules."
    left = dc.left_out_by_choice(text)
    assert [c["ticker"] for c in left] == ["EV-FRR-D0"]


def test_CONTROL_the_two_readers_agree_on_a_denial():
    assert dc.left_out_by_choice("UCT has no RS Rating, so it is not one of the rules.") == []


def test_the_parts_alone():
    assert about.not_among_the_rules(" is not one of the rules")
    assert about.not_among_the_rules(" are not among its eight conditions")
    assert not about.not_among_the_rules(" is not one of the rules", holding=True)
    assert not about.not_among_the_rules(" is not available, and is not one of the rules")    # the FIRST absence is judged
    assert not about.not_among_the_rules(" is not one of the series")
    assert about.how_it_is_built("The ", " is not capped by the account")
    assert not about.how_it_is_built("There is no ", " is not capped by the account")         # a "no" before the name
    assert not about.how_it_is_built("The ", " is not shown")                                 # no build verb
    held = dc._HOLDING
    assert not about.how_it_is_built("UCT has the ", " and it is not capped", held)
    assert not about.how_it_is_built("The ", " is not capped by the data", held)
    assert about.how_it_is_built("Days with no ", " are skipped", held)
    assert about.how_it_is_built("It averages the days that have a spread, skipping days with no ", " reading", held)
    assert not about.how_it_is_built("Skipping days UCT has with no ", " reading", held)        # a holding word beside it
    assert not about.how_it_is_built("Days with no ", " are skipped, as UCT has none", held)
    assert not about.how_it_is_built("There is no ", " on those days")
    assert not about.how_it_is_built(None, 3) and not about.not_among_the_rules(None)


def test_a_repair_that_adds_a_series_is_told_not_to_require_a_short_one_on_every_bar(monkeypatch):
    claims = dc.false_claims("UCT has no RS Rating.")
    note = dc.repair_note(claims)
    assert "never say UCT does not have it." in note
    assert "only recent sessions" in note and "every bar must pass by default" in note
    assert "only on the bars where it has a value" in note and "which bars it does not cover" in note
    monkeypatch.setenv("DOOR_CLAIM_ABOUT_BUILD", "off")
    assert dc.repair_note(claims).endswith("never say UCT does not have it.")


# ------------------------------------------------------------------------------------ a lint rides an earlier repair

def program(lengths: str, inputs: str = "") -> str:
    return ("indicator({ name: 'Averages', pane: 'price',\n"
            f"  inputs: {{ {inputs} }},\n"
            "  outputs: { fast: { type: 'line', label: 'Fast' }, slow: { type: 'line', label: 'Slow' } },\n"
            f"  compute(bar) {{ return {{ {lengths} }} }} }})")


FIXED = program("fast: bar.ta.sma('close', 50), slow: bar.ta.sma('close', 200)")
SET = program("fast: bar.ta.sma('close', bar.input.fast), slow: bar.ta.sma('close', bar.input.slow)",
              "fast: { type: 'int', default: 50, min: 1, label: 'Fast length' }, "
              "slow: { type: 'int', default: 200, min: 1, label: 'Slow length' }")
ASK = "the 50 and 200 day averages"
NOTE = "[js:data] \"UCT has no RS Rating.\" is false: UCT serves EV-FRR-D0."


def test_the_fixture_a_fixed_length_is_a_lint_and_a_setting_is_not():
    assert [x.code for x in door_lints.lints("js", FIXED, ASK, "D")] == ["hardcoded-length"]
    assert door_lints.lints("js", SET, ASK, "D") == []


def test_a_draft_lint_rides_the_repair_note():
    trace = {}
    sent = carry.with_draft_lints(NOTE, "js", FIXED, ASK, "D", trace)
    assert sent.startswith(NOTE + " ALSO, in the same answer: its lengths ")
    assert "fixed in the code, not a setting" in sent and door_lints.REPAIRS["hardcoded-length"] in sent
    assert sent.count("[js:") == 1                                        # one request, under one lead
    assert trace == {"repair_carried_lints": ["hardcoded-length"]}


def test_CONTROL_a_clean_draft_leaves_the_note_as_it_was(monkeypatch):
    trace = {}
    assert carry.with_draft_lints(NOTE, "js", SET, ASK, "D", trace) == NOTE and trace == {}
    assert carry.with_draft_lints(NOTE, "js", None, ASK, "D") == NOTE
    assert carry.with_draft_lints(NOTE, "js", "", ASK) == NOTE
    monkeypatch.setenv("DOOR_REPAIR_CARRY", "off")
    assert carry.with_draft_lints(NOTE, "js", FIXED, ASK, "D", trace) == NOTE and trace == {}


def test_CONTROL_a_failing_lint_never_breaks_the_note(monkeypatch):
    monkeypatch.setattr(door_lints, "lints", lambda *a, **k: 1 / 0)
    assert carry.with_draft_lints(NOTE, "js", FIXED, ASK, "D") == NOTE


# --------------------------------------------------------------------------------------------------- the JS lane's turn

@pytest.fixture
def model(monkeypatch):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dcon
    from api.services import door_self_verify as dsv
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
    monkeypatch.setattr(dcon, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dcon, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dcon, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: [])
    return seen


def turn(message=ASK):
    from api.services import script_js_conversation as sjs
    return sjs.js_turn(message, user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1")


def answer(source, reply):
    return {"disposition": "script", "name": "Averages", "source": source, "reply": reply}


DRAWS = "Two lines over the candles: the 50-day and the 200-day average."


def repairs_sent(model):
    return [m[-1]["content"][0]["content"] for m in model["messages"][1:]]


def test_THE_TURN_a_false_claim_repair_carries_the_drafts_lint_and_the_short_history_rule(model):
    model["answers"] += [answer(FIXED, DRAWS + " UCT has no RS Rating."), answer(SET, DRAWS)]
    r = turn()
    sent = repairs_sent(model)
    assert r["ok"] and len(sent) == 1 and sent[0].startswith("[js:data]")
    assert "every bar must pass by default" in sent[0]
    assert "ALSO, in the same answer: its lengths" in sent[0] and "not a setting" in sent[0]
    assert r["script"]["source"] == SET


def test_THE_TURN_CONTROL_a_false_claim_repair_of_a_draft_with_no_lint_says_nothing_more(model):
    model["answers"] += [answer(SET, DRAWS + " UCT has no RS Rating."), answer(SET, DRAWS)]
    turn()
    sent = repairs_sent(model)
    assert len(sent) == 1 and sent[0].startswith("[js:data]") and "ALSO" not in sent[0]


def test_THE_TURN_CONTROL_switched_off_the_note_is_as_it_was(model, monkeypatch):
    monkeypatch.setenv("DOOR_REPAIR_CARRY", "off")
    model["answers"] += [answer(FIXED, DRAWS + " UCT has no RS Rating."), answer(SET, DRAWS)]
    turn()
    sent = repairs_sent(model)
    assert len(sent) == 1 and sent[0].startswith("[js:data]") and "ALSO" not in sent[0]


def test_THE_TURN_a_rule_set_sentence_is_not_sent_back_for_the_data(model):
    model["answers"] += [answer(SET, DRAWS + " UCT's RS rating is not one of the rules."), answer(SET, DRAWS)]
    turn()
    assert not any(s.startswith("[js:data]") for s in repairs_sent(model))


def test_THE_TURN_CONTROL_the_same_sentence_was_sent_back_before(model, monkeypatch):
    monkeypatch.setenv("DOOR_CLAIM_ABOUT_BUILD", "off")
    model["answers"] += [answer(SET, DRAWS + " UCT's RS rating is not one of the rules."), answer(SET, DRAWS)]
    turn()
    assert repairs_sent(model)[0].startswith("[js:data]")
