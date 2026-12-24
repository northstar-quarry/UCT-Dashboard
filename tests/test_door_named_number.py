"""(2026-12-23) A NUMBER THE MEMBER NAMED, FIXED IN THE SCRIPT, GETS ONE REPAIR (`door_named_number`).

The finding "the number 52 you named is fixed in the script, not a setting" shipped unrepaired whenever the turn's calls
were spent (a shape repair took the second), and the writer's "every length can be changed in the settings" stood beside
it. The builds and replies below are written for this test.
"""
from types import SimpleNamespace

import pytest

from api.services import definition_concierge as dc
from api.services import definition_conversation as dconv
from api.services import door_named_number as nn
from api.services import door_self_verify as sv
from api.services import script_js_conversation as sjs
from api.services.catalyst import cost_guard

ASK = "Table with RSI 14 and the distance from the 52 week high, green within 10% of it"
FINDING = sv.Finding("hardcoded-asked", "", "the number 52 you named is fixed in the code, not a setting")
DRAFT = """indicator({ name: 'Off high', pane: 'price',
  inputs: { near: { type: 'float', default: 10, label: 'Near the high %' } },
  outputs: { d: { type: 'line', label: 'Off high %' } },
  compute(bar) {
    const h = bar.ta.highest('high', 52 * 5)
    return { d: h ? (h - bar.close) / h * 100 : null }
  } })"""
FIXED = DRAFT.replace("inputs: { near:", "inputs: { weeks: { type: 'int', default: 52, label: 'High lookback (weeks)' }, near:") \
             .replace("52 * 5", "bar.input.weeks * 5")
RECORD = {"outputs": {"d": {"type": "line", "finite": 200, "distinct": 180}}, "drawings": None}
MOVED = {"outputs": {"d": {"type": "line", "finite": 150, "distinct": 140}}, "drawings": None}
CLAIM = "Every length and threshold can be changed in the settings."


def _verdict(record, findings=()):
    return sv.Verdict(ran=True, record=record, findings=list(findings),
                      facts={"last_values": [{"label": "Off high %", "value": 4.2}]})


@pytest.fixture
def model(monkeypatch):
    seen = {"messages": [], "answers": [], "verdicts": {}}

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
    monkeypatch.setattr(sv, "verify_js", lambda source, *a, **k: seen["verdicts"][source])
    monkeypatch.delenv(nn.ENV, raising=False)
    return seen


def _clock(monkeypatch, spent):
    """The turn has run ``spent`` seconds of its ceiling."""
    monkeypatch.setattr(dconv, "turn_seconds_left", lambda: dconv.TURN_CEILING_S - spent)


def _answer(source, reply="A line of how far the close is under the 52-week high. " + CLAIM):
    return {"disposition": "script", "name": "Off high", "source": source, "reply": reply}


def _turn(trace):
    return sjs.js_turn(ASK, user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace)


def _said_to_model(model, i):
    return " ".join(str(m["content"]) for m in model["messages"][i][-1:])


# ── in the turn ─────────────────────────────────────────────────────────────────────────────────────────────────────
def test_THE_CASE_past_the_hint_budget_the_named_number_gets_its_one_repair(model, monkeypatch):
    _clock(monkeypatch, 31.0)
    assert not dconv.soft_repair_fits("js_repair") and dconv.another_call_fits("js_repair")
    model["answers"] += [_answer(DRAFT), _answer(FIXED, "A line of how far the close is under the high. "
                                                        "High lookback (weeks) holds the 52.")]
    model["verdicts"].update({DRAFT: _verdict(RECORD, [FINDING]), FIXED: _verdict(RECORD)})
    trace = {}
    out = _turn(trace)
    assert out["script"]["source"] == FIXED and len(model["messages"]) == 2
    assert trace["js"]["named_number_repair"] is True and trace["js"]["verify_repaired"] == ["hardcoded-asked"]
    note = _said_to_model(model, 1)
    assert "you named" in note and "lift each number" in note and "the same values on every bar" in note
    assert "js:named_number_repair" in dconv.routes_of(trace)
    assert "fixed in the script" not in out["reply"]


def test_THE_CASE_after_a_shape_repair_spent_the_second_call_it_is_the_one_call_past_them(model, monkeypatch):
    _clock(monkeypatch, 40.0)
    broken = "const x = 1"                                   # never calls indicator(): a shape repair
    model["answers"] += [_answer(broken), _answer(DRAFT), _answer(FIXED, "A line under the high. The lookback is a setting.")]
    model["verdicts"].update({DRAFT: _verdict(RECORD, [FINDING]), FIXED: _verdict(RECORD)})
    trace = {}
    out = _turn(trace)
    assert len(model["messages"]) == 3 and out["script"]["source"] == FIXED
    assert trace["js"]["shape"] and trace["js"]["named_number_repair"] is True


def test_A_REPAIR_THAT_MOVES_THE_RUN_is_not_kept_the_draft_ships_with_its_sentence(model, monkeypatch):
    _clock(monkeypatch, 31.0)
    model["answers"] += [_answer(DRAFT), _answer(FIXED)]
    model["verdicts"].update({DRAFT: _verdict(RECORD, [FINDING]), FIXED: _verdict(MOVED)})
    trace = {}
    out = _turn(trace)
    assert out["script"]["source"] == DRAFT and trace["js"]["named_number_kept_draft"] is True
    assert "js:named_number_kept_draft" in dconv.routes_of(trace)


def test_A_REPAIR_THAT_LEAVES_THE_NUMBER_FIXED_is_not_kept(model, monkeypatch):
    _clock(monkeypatch, 31.0)
    again = DRAFT.replace("'Off high'", "'Off high 2'")
    model["answers"] += [_answer(DRAFT), _answer(again)]
    model["verdicts"].update({DRAFT: _verdict(RECORD, [FINDING]), again: _verdict(RECORD, [FINDING])})
    trace = {}
    out = _turn(trace)
    assert out["script"]["source"] == DRAFT and trace["js"]["named_number_kept_draft"] is True


def test_WHEN_IT_SHIPS_UNREPAIRED_the_false_every_length_sentence_goes(model, monkeypatch):
    _clock(monkeypatch, 72.0)                                # no room for any repair
    assert not dconv.another_call_fits("js_repair")
    model["answers"] += [_answer(DRAFT)]
    model["verdicts"].update({DRAFT: _verdict(RECORD, [FINDING])})
    trace = {}
    out = _turn(trace)
    assert len(model["messages"]) == 1 and "named_number_repair" not in trace["js"]
    assert CLAIM not in out["reply"] and "under the 52-week high" in out["reply"]
    assert trace["js"]["named_number_claim_cut"] is True


def test_CONTROL_no_finding_starts_no_call_and_cuts_nothing(model, monkeypatch):
    _clock(monkeypatch, 31.0)
    model["answers"] += [_answer(FIXED)]
    model["verdicts"].update({FIXED: _verdict(RECORD)})
    trace = {}
    out = _turn(trace)
    assert len(model["messages"]) == 1 and "named_number_repair" not in trace["js"] and CLAIM in out["reply"]


def test_CONTROL_the_kill_switch_restores_the_turn_as_it_was(model, monkeypatch):
    monkeypatch.setenv(nn.ENV, "off")
    _clock(monkeypatch, 31.0)
    model["answers"] += [_answer(DRAFT)]
    model["verdicts"].update({DRAFT: _verdict(RECORD, [FINDING])})
    trace = {}
    out = _turn(trace)
    assert len(model["messages"]) == 1 and out["script"]["source"] == DRAFT and CLAIM in out["reply"]
    assert not any(k.startswith("named_number") for k in trace["js"])


def test_CONTROL_inside_the_hint_budget_the_turns_own_repair_carries_it_as_before(model):
    model["answers"] += [_answer(DRAFT), _answer(FIXED)]
    model["verdicts"].update({DRAFT: _verdict(RECORD, [FINDING]), FIXED: _verdict(RECORD)})
    trace = {}
    out = _turn(trace)
    assert out["script"]["source"] == FIXED and "named_number_repair" not in trace["js"]


# ── the parts ───────────────────────────────────────────────────────────────────────────────────────────────────────
def test_the_false_claim_is_one_sentence_and_only_while_a_fixed_length_stands():
    standing, clear = _verdict(RECORD, [FINDING]), _verdict(RECORD)
    reply = f"It plots the distance. {CLAIM} Want an alert?"
    assert nn.without_false_claim(reply, standing) == "It plots the distance. Want an alert?"
    assert nn.without_false_claim(reply, clear) == reply
    length = _verdict(RECORD, [sv.Finding("hardcoded-length", "", "its length x is fixed in the code, not a setting")])
    assert nn.without_false_claim("All lengths, thresholds and colours are adjustable. Done.", length) == "Done."
    for keep in ("Every threshold and colour can be changed in the settings.",   # not a length
                 "The lookback length is a setting.",                            # not every one
                 "Every length is drawn in grey.",                               # not a claim of settings
                 "All three lengths can be changed in the settings.",            # the lengths it listed
                 "You can change all these numbers in the settings.",
                 "UCT's check on 260 AAPL daily bars: every length is a setting? no."):  # the door's own line
        assert nn.without_false_claim(f"A line. {keep}", standing) == f"A line. {keep}"
    assert nn.without_false_claim(CLAIM, standing) == CLAIM                    # never the whole reply


def test_the_run_must_read_the_same_to_keep_a_repair():
    draft = _verdict(RECORD, [FINDING])
    assert nn.keeps_repair(draft, _verdict(RECORD))
    assert not nn.keeps_repair(draft, _verdict(MOVED))
    assert not nn.keeps_repair(draft, _verdict(RECORD, [FINDING]))
    newest = _verdict(RECORD)
    newest.facts = {"last_values": [{"label": "Off high %", "value": 9.9}]}
    assert not nn.keeps_repair(draft, newest)
    assert not nn.keeps_repair(draft, sv.Verdict(ran=False))


def test_every_new_route_name_is_storable():
    for k in ("named_number_repair", "named_number_kept_draft", "named_number_claim_cut", "named_number_with_shape"):
        assert k in dconv.JS_STEP_FLAGS and f"js:{k}" in dconv.route_names()


# ── (2026-12-24) the shape repair carries it ────────────────────────────────────────────────────────────────────────
#: refused for its shape (it reads a data series it never lists), and the named 52 written bare: the stored turns' draft
REFUSED = DRAFT.replace("bar.ta.highest('high', 52 * 5)", "bar.data('EV-X') && bar.ta.highest('high', 52 * 5)")


def test_THE_MISS_a_refused_draft_with_the_bare_number_gets_its_repair_in_the_shape_call(model, monkeypatch):
    """The stored turns: the first call ran long, the draft was refused for its shape and wrote 52 bare; two calls left
    no room for a third, so the repair must ride the shape repair or it never runs."""
    _clock(monkeypatch, 50.0)
    assert not sjs.named_extra_fits(False, False)              # no call past the two: the path the drives never reached
    model["answers"] += [_answer(REFUSED), _answer(FIXED, "A line under the high. High lookback (weeks) holds the 52.")]
    model["verdicts"].update({FIXED: _verdict(RECORD)})
    trace = {}
    out = _turn(trace)
    assert len(model["messages"]) == 2 and out["script"]["source"] == FIXED
    note = _said_to_model(model, 1)
    assert "[js:shape]" in note and "ALSO, in the same answer" in note
    assert "the number 52 you named is fixed in the code" in note and "lift each number" in note
    assert trace["js"]["shape"] and trace["js"]["named_number_with_shape"] is True
    assert "js:named_number_with_shape" in dconv.routes_of(trace)


def test_CONTROL_a_refused_draft_with_no_bare_named_number_keeps_the_shape_note_as_it_was(model, monkeypatch):
    _clock(monkeypatch, 50.0)
    held = REFUSED.replace("inputs: { near:", "inputs: { weeks: { type: 'int', default: 52, label: 'High lookback (weeks)' }, near:") \
                  .replace("52 * 5", "bar.input.weeks * 5")
    model["answers"] += [_answer(held), _answer(FIXED)]
    model["verdicts"].update({FIXED: _verdict(RECORD)})
    trace = {}
    _turn(trace)
    note = _said_to_model(model, 1)
    assert "[js:shape]" in note and "ALSO" not in note and "you named" not in note
    assert "named_number_with_shape" not in trace["js"]


def test_CONTROL_the_kill_switch_keeps_the_shape_note_as_it_was(model, monkeypatch):
    monkeypatch.setenv(nn.ENV, "off")
    _clock(monkeypatch, 50.0)
    model["answers"] += [_answer(REFUSED), _answer(FIXED)]
    model["verdicts"].update({FIXED: _verdict(RECORD)})
    trace = {}
    _turn(trace)
    assert "you named" not in _said_to_model(model, 1) and "named_number_with_shape" not in trace["js"]


def test_the_shape_note_part_alone():
    note = "[js:shape] it reads a series it does not list."
    said = nn.with_shape_repair(note, REFUSED, ASK)
    assert said.startswith(note) and "52 you named" in said and said.count("lift each number") == 1
    assert nn.with_shape_repair(note, REFUSED, "Distance from the high, green within 10%") == note   # 52 not named
    assert nn.with_shape_repair(note, None, ASK) == note
