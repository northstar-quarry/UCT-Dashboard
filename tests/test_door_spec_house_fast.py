"""door_spec, round 2 (2026-12-10): the spec call is HOUSE cost, a FAST path skips it, edits and answers carry their
context, and the lane hint reads the capability registry.

Every rule has a CONTROL, so a rule that fires on everything (or on nothing) cannot pass.

Mutants this file must kill:
  DH-1 the spec call charges the member's concierge allowance    -> test_the_spec_call_is_house_cost_never_the_members
  DH-2 a house call is missing from usage.calls / per_call       -> test_house_calls_are_listed_in_usage_apart
  DH-3 house cost counted in the member's usd                    -> test_house_calls_are_listed_in_usage_apart
  DH-4 the fast path skips a turn that adds a part               -> test_the_fast_path_never_skips_a_new_part
  DH-5 the fast path never fires                                 -> test_the_fast_path_skips_small_edits_and_one_study
  DH-6 the question's choices never reach the next spec          -> test_the_question_asked_is_read_with_its_choices
  DH-7 the working formula never reaches the spec                -> test_the_working_formula_is_in_the_spec_context
  DH-8 a fast turn still makes a call                            -> test_a_fast_turn_makes_no_call_and_no_house_row
"""
import types

import pytest

from api.services import door_spec
from api.services.catalyst import cost_guard

GOOD = door_spec.EXAMPLES[0]["spec"]


class _Usage:
    input_tokens = 120
    output_tokens = 60
    cache_read_input_tokens = 30
    cache_creation_input_tokens = 0


class _Client:
    def __init__(self, seen):
        self.seen = seen
        self.messages = types.SimpleNamespace(create=self._create)

    def with_options(self, **_):
        return self

    def _create(self, **kwargs):
        self.seen.append(kwargs)
        block = types.SimpleNamespace(type="tool_use", name=door_spec.TOOL_NAME, input=GOOD)
        return types.SimpleNamespace(content=[block], usage=_Usage(), stop_reason="tool_use")


@pytest.fixture
def ledger(monkeypatch):
    """A fake ledger: every `cost_guard.record` and every member spend is written down, nothing touches a store."""
    from api.services import engine
    from api.services import definition_concierge as dc
    book = types.SimpleNamespace(rows=[], member_spend=[], seen=[])
    monkeypatch.setattr(engine, "_get_anthropic_client", lambda: _Client(book.seen))
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda *_a, **_k: True)
    monkeypatch.setattr(cost_guard, "may_synthesize", lambda *_a, **_k: True)

    def record(market_date, ticker, model, ins, outs, **_k):
        book.rows.append(ticker)
        return 0.02
    monkeypatch.setattr(cost_guard, "record", record)
    monkeypatch.setattr(dc, "spend_for", lambda *_a, **_k: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda user_id, *_a, **_k: book.member_spend.append(user_id))
    return book


def _charged_the_member(book) -> bool:
    """The rail's one question: did anything land on a member's allowance?"""
    return bool(book.member_spend) or any(str(t).startswith("concierge:") for t in book.rows)


# ── cost ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_spec_call_is_house_cost_never_the_members(ledger):
    out = door_spec.compute("4% breakout on rising volume", user_id=7, cap_usd=1.0)
    assert out["status"] == "ok" and out["usd"] == 0.02 and len(ledger.seen) == 1
    assert ledger.rows == [door_spec.HOUSE_TICKER]
    assert cost_guard.lane_kind(door_spec.HOUSE_TICKER) == cost_guard.BACKGROUND     # never the members' reservation
    assert not _charged_the_member(ledger)
    # CONTROL: the door's own member call, through the SAME fake ledger, is seen as a member charge by the same rail
    from api.services import definition_conversation as dconv
    msg = types.SimpleNamespace(usage=_Usage())
    dconv._account_call(msg, 120, 60, 7, "2026-12-10", [], {"input": 0, "output": 0}, [])
    assert _charged_the_member(ledger)


def test_house_calls_are_listed_in_usage_apart():
    from api.services import definition_conversation as dconv
    member = [{"input_tokens": 1000, "output_tokens": 400, "cache_read_tokens": 0, "cache_creation_tokens": 0,
               "usd": 0.05}]
    house = [{"door": "spec", "house": True, "input_tokens": 120, "output_tokens": 60, "cache_read_tokens": 30,
              "cache_creation_tokens": 0, "usd": 0.02}]
    u = dconv._account(1, None, list(member), outcome="patch", admin=False, cap_usd=1.0, house=house)
    assert u["calls"] == 2 and u["per_call"][-1]["house"] is True and u["house_calls"] == 1
    assert u["usd"] == 0.05 and u["input_tokens"] == 1000          # the member's own: no house cost in them
    assert u["house_usd"] == 0.02
    plain = dconv._account(1, None, list(member), outcome="patch", admin=False, cap_usd=1.0)   # control: no house
    assert plain["calls"] == 1 and "house_usd" not in plain and "house_calls" not in plain


def test_the_house_cost_field_passes_the_telemetry_allowlist():
    from api.services import indicator_telemetry as it
    props = it.sanitize_props("converse_turn", {"house_usd": 0.02, "usd": 0.05})
    assert props.get("house_usd") == 0.02 and props.get("usd") == 0.05
    assert "zqzq" not in it.sanitize_props("converse_turn", {"zqzq": 1})              # control: unknown is dropped


def test_a_pending_spec_is_listed_and_a_landed_one_priced(ledger):
    h = door_spec.Handle("x", view=None, chart=None, script=None, user_id=1, cap_usd=1.0,
                         compute_fn=lambda *a, **k: {"spec": GOOD, "status": "ok", "usd": 0.03, "input_tokens": 9,
                                                     "output_tokens": 4, "cache_read_tokens": 0,
                                                     "cache_creation_tokens": 0})
    assert door_spec.house_calls(h)[0]["pending"] is True          # not started: listed, unpriced
    h.start().wait(5)
    row = door_spec.house_calls(h)[0]
    assert row["usd"] == 0.03 and row["input_tokens"] == 9 and "pending" not in row
    assert door_spec.house_calls(None) == []


# ── the fast path ─────────────────────────────────────────────────────────────────────────────────────────────────────

ON_CHART = {"empty": False}
EMPTY = {"empty": True}


@pytest.mark.parametrize("words,view,want", [
    ("make the 21 orange and thicker", ON_CHART, "small-edit"),
    ("make the line dashed", ON_CHART, "small-edit"),
    ("use 50 day", ON_CHART, "small-edit"),
    ("change the length to 30", ON_CHART, "small-edit"),
    ("RSI 14", EMPTY, "single-part"),
    ("Plot the 50 day SMA", EMPTY, "single-part"),
    ("undo that", ON_CHART, "undo"),
])
def test_the_fast_path_skips_small_edits_and_one_study(words, view, want):
    assert door_spec.fast_path(words, view=view) == want


@pytest.mark.parametrize("words,view", [
    ("add a horizontal level at 4", ON_CHART),                       # adds a part
    ("make it orange and add an alert", ON_CHART),                   # a restyle AND a new part
    ("change the lengths to 8, 13, 21, 34 and 55", ON_CHART),        # five numbers, not one
    ("Plot the 10 week SMA on the daily chart", EMPTY),              # another timeframe
    ("RSI 14 with a 50 level", EMPTY),                                # two parts
    ("Mark a 4% breakout day on rising volume", EMPTY),              # a rule, no named study
    ("use 50 day", EMPTY),                                            # nothing on the chart to edit
    ("make it orange", None),                                        # ... the same: no artifact
])
def test_the_fast_path_never_skips_a_new_part(words, view):
    assert door_spec.fast_path(words, view=view) is None


def test_a_fast_turn_makes_no_call_and_no_house_row(monkeypatch, ledger):
    monkeypatch.setenv(door_spec.MODE_ENV, "shadow")
    h = door_spec.start_for_turn("make the line orange", view=ON_CHART, chart=None, script=None, user_id=1,
                                 cap_usd=1.0)
    assert h is not None and h.fast == "small-edit" and h.done and h.spec is None
    assert ledger.seen == [] and door_spec.house_calls(h) == []
    assert h.summary()["status"] == "fast"
    slow = door_spec.start_for_turn("add an alert when it crosses 70", view=ON_CHART, chart=None, script=None,
                                    user_id=1, cap_usd=1.0)                                       # control
    assert slow.fast is None and slow.wait(5) == GOOD and len(ledger.seen) == 1


# ── the context: the working formula and the question asked ───────────────────────────────────────────────────────────

WORKING = {"plots": [{"key": "ext", "label": "ATR extension", "style": "line"}],
           "inputs": [{"key": "len", "type": "int", "default": 50}, {"key": "c", "type": "color", "default": "#fff"}],
           "compute": {"sources": {"ext": "(close - sma(close, $len)) / atr(14)"}}}


def test_the_working_formula_is_in_the_spec_context():
    text = door_spec.request_messages("make it 4 ATR", view=ON_CHART, working=WORKING)[0]["content"]
    assert "<working_formula>" in text and "(close - sma(close, $len)) / atr(14)" in text and "len=50" in text
    assert "#fff" not in text                                        # a colour setting is not a number to keep
    assert "<working_formula>" not in door_spec.request_messages("x", view=ON_CHART)[0]["content"]   # control


def test_a_working_tree_without_its_source_is_written_out():
    w = {"plots": [{"key": "a", "label": "A"}], "compute": {"trees": {"a": {
        "type": "call", "name": "ema", "args": [{"type": "series", "name": "close"}, {"type": "num", "value": 21}]}}}}
    assert "ema(close, 21)" in door_spec.working_text(w)
    assert door_spec.working_text({"no": "plots"}) == ""


QUESTION = {"ok": True, "turn": "question", "envelope": {"questions": [
    {"id": "sellrule", "text": "What should count as a sell signal?",
     "choices": ["Close crosses below the 50-day average", "RSI(14) crosses back below 70"]}]}}


def test_the_question_asked_is_read_with_its_choices():
    door_spec.remember_asked(5, "auth_aaa", QUESTION)
    asked = door_spec.asked_for(5, "auth_aaa", {"openQuestions": [{"id": "sellrule",
                                                                   "text": "What should count as a sell signal?"}]})
    text = door_spec.request_messages("the second one", asked=asked)[0]["content"]
    assert "<asked_last_turn>" in text and "B. RSI(14) crosses back below 70" in text
    assert door_spec.asked_for(5, "auth_aaa") == []                  # taken once
    door_spec.remember_asked(5, "auth_bbb", QUESTION)
    assert door_spec.asked_for(6, "auth_bbb") == []                  # control: another member's conversation
    assert door_spec.asked_for(5, "auth_ccc") == []                  # control: another conversation


def test_the_docks_own_choices_win_and_an_answer_is_never_fast(monkeypatch, ledger):
    sent = {"openQuestions": [{"text": "Which pivot?", "choices": ["Swing pivots", "Classic pivot point"]}]}
    assert door_spec.asked_for(1, None, sent)[0]["choices"] == ["Swing pivots", "Classic pivot point"]
    monkeypatch.setenv(door_spec.MODE_ENV, "shadow")
    h = door_spec.start_for_turn("RSI 14", view=EMPTY, chart=None, script=None, user_id=1, cap_usd=1.0,
                                 authoring=sent)
    assert h.fast is None                                            # an answer is read whole, never fast
    h.wait(5)
    assert "A. Swing pivots" in ledger.seen[0]["messages"][0]["content"]


# ── the lane hint reads the registry ──────────────────────────────────────────────────────────────────────────────────

def test_the_lane_hint_falls_back_when_the_registry_cannot_be_read(monkeypatch):
    from api.services import capability_registry
    spec = {**GOOD, "needs_state": True, "visuals": [{"kind": "box"}]}
    assert door_spec.lane_of(spec) == "js"
    monkeypatch.setattr(capability_registry, "registry", lambda: {})
    assert door_spec.formula_draws({"kind": "box"}) is None
    assert door_spec.lane_of(spec) == "js"                                         # the old rule: state + a drawing
    assert door_spec.lane_of({**GOOD, "needs_state": True}) == "formula"           # control: state alone
