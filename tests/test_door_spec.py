"""door_spec (plan step 1, UNDERSTAND): the intent spec of a /converse turn, behind DOOR_SPEC.

Mutants this file must kill:
  DS-1 `modes()` reads any value as on                         -> test_modes_are_read_from_the_switch
  DS-2 the schema accepts a parameter with no provenance        -> test_the_schema_refuses_a_number_with_no_provenance
  DS-3 an invalid spec is returned as a spec                    -> test_an_invalid_spec_is_not_a_spec
  DS-4 the call is made with the house budget spent             -> test_no_call_when_the_house_budget_is_spent
  DS-5 a material ambiguity WITH a default reads as clarify     -> test_act_of_asks_only_without_a_default
  DS-6 shadow records before the turn is answered               -> test_the_record_waits_for_both_halves
  DS-7 the switch off still starts a call                       -> test_off_starts_nothing
"""
import json
import types

import pytest

from api.services import door_spec


class _Usage:
    input_tokens = 100
    output_tokens = 50
    cache_read_input_tokens = 0
    cache_creation_input_tokens = 0


class _Client:
    timeout = None

    def __init__(self, seen, answer):
        self.seen, self.answer = seen, answer
        self.messages = types.SimpleNamespace(create=self._create)

    def with_options(self, **_):
        return self

    def _create(self, **kwargs):
        self.seen.append(kwargs)
        block = types.SimpleNamespace(type="tool_use", name=door_spec.TOOL_NAME, input=self.answer)
        return types.SimpleNamespace(content=[block], usage=_Usage(), stop_reason="tool_use")


GOOD = door_spec.EXAMPLES[0]["spec"]


@pytest.fixture
def model(monkeypatch):
    """A mocked door client answering with `state["answer"]`; the ledger is stubbed so nothing is written."""
    seen = []
    state = {"answer": GOOD}
    from api.services import engine
    from api.services import definition_concierge as dc
    from api.services.catalyst import cost_guard
    monkeypatch.setattr(engine, "_get_anthropic_client", lambda: _Client(seen, state["answer"]))
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda *_a, **_k: True)
    monkeypatch.setattr(cost_guard, "may_synthesize", lambda *_a, **_k: True)
    monkeypatch.setattr(cost_guard, "record", lambda *_a, **_k: 0.01)
    monkeypatch.setattr(dc, "spend_for", lambda *_a, **_k: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *_a, **_k: None)
    return types.SimpleNamespace(seen=seen, state=state)


@pytest.mark.parametrize("raw,want", [("", set()), ("off", set()), ("shadow", {"shadow"}),
                                      ("check", {"check"}), (" Shadow , describe ", {"shadow", "describe"}),
                                      ("1", set()), ("true", set())])
def test_modes_are_read_from_the_switch(monkeypatch, raw, want):
    monkeypatch.setenv(door_spec.MODE_ENV, raw)
    assert door_spec.modes() == frozenset(want)


def test_every_worked_example_is_a_valid_spec():
    for ex in door_spec.EXAMPLES:
        assert door_spec.validate(ex["spec"]) == [], ex["turn"]


def test_the_schema_refuses_a_number_with_no_provenance():
    bad = json.loads(json.dumps(GOOD))
    del bad["parts"][0]["parameters"][0]["provenance"]
    assert door_spec.validate(bad)
    bad2 = json.loads(json.dumps(GOOD))
    bad2["parts"][0]["parameters"][0]["provenance"] = "guessed"
    assert door_spec.validate(bad2)


def test_one_call_with_the_doors_model_and_a_forced_tool(model):
    from api.services import definition_concierge as dc
    out = door_spec.compute("4% breakout on rising volume", user_id=1, cap_usd=1.0, chart={"sym": "AAPL", "tf": "D"})
    assert out["status"] == "ok" and out["spec"] == GOOD and out["usd"] == 0.01
    assert len(model.seen) == 1
    call = model.seen[0]
    assert call["model"] == dc.MODEL
    assert call["tool_choice"] == {"type": "tool", "name": door_spec.TOOL_NAME}
    assert "4% breakout" in call["messages"][0]["content"] and "AAPL D" in call["messages"][0]["content"]


def test_an_invalid_spec_is_not_a_spec(model):
    model.state["answer"] = {"kind": "new"}
    out = door_spec.compute("x", user_id=1, cap_usd=1.0)
    assert out["status"] == "invalid" and out["spec"] is None and out["errors"]


def test_no_call_when_the_house_budget_is_spent(model, monkeypatch):
    from api.services.catalyst import cost_guard
    monkeypatch.setattr(cost_guard, "may_synthesize", lambda *_a, **_k: False)
    out = door_spec.compute("x", user_id=1, cap_usd=1.0)
    assert out["status"] == "cap" and model.seen == []
    monkeypatch.setattr(cost_guard, "may_synthesize", lambda *_a, **_k: True)       # control: room, one call
    assert door_spec.compute("x", user_id=1, cap_usd=1.0)["status"] == "ok" and len(model.seen) == 1


def test_a_failed_call_never_raises(monkeypatch):
    from api.services import engine
    monkeypatch.setattr(engine, "_get_anthropic_client", lambda: (_ for _ in ()).throw(RuntimeError("down")))
    assert door_spec.compute("x", user_id=1, cap_usd=1.0)["status"] in ("failed", "cap")


def _amb(material, default):
    return {**GOOD, "ambiguities": [{"question": "q", "material": material, "standard_default": default}]}


def test_act_of_asks_only_without_a_default():
    assert door_spec.act_of(_amb(True, None)) == "clarify"
    assert door_spec.act_of(_amb(True, "SMA")) == "build"          # control: a default settles it
    assert door_spec.act_of(_amb(False, None)) == "build"          # control: not material
    assert door_spec.act_of({**GOOD, "kind": "question"}) == "answer"
    assert door_spec.act_of(None) is None


def test_lane_of_follows_the_shape():
    assert door_spec.lane_of(GOOD) == "formula"
    # (2026-12-10) the formula lane's drawing is READ from the capability registry: state alone is no script
    assert door_spec.lane_of({**GOOD, "needs_state": True}) == "formula"
    assert door_spec.lane_of({**GOOD, "visuals": [{"kind": "box"}]}) == "js"                 # formula: no box
    assert door_spec.lane_of({**GOOD, "visuals": [{"kind": "table"}]}) == "formula"          # formula: yes
    assert door_spec.lane_of({**GOOD, "visuals": [{"kind": "gradient", "where": "price"}]}) == "js"
    assert door_spec.lane_of({**GOOD, "visuals": [{"kind": "gradient", "where": "pane"}]}) == "formula"
    assert door_spec.lane_of({**GOOD, "lane_requested": "pine", "needs_state": True}) == "pine"
    assert door_spec.lane_of({**GOOD, "kind": "edit"}, current="pine") == "pine"


def test_router_and_disagreement():
    assert door_spec.router_of({"ok": True, "turn": "js"}) == {"act": "build", "lane": "js", "turn": "js"}
    assert door_spec.router_of({"ok": True, "turn": "question"})["act"] == "clarify"
    assert door_spec.router_of({"ok": False, "gate": "cost:user"})["act"] == "answer"
    d = door_spec.disagreement(_amb(True, None), {"ok": True, "turn": "patch"})
    assert d["act_differs"] is True and d["lane_differs"] is False
    d = door_spec.disagreement(GOOD, {"ok": True, "turn": "script"})
    assert d["act_differs"] is False and d["lane_differs"] is True
    d = door_spec.disagreement(GOOD, {"ok": True, "turn": "patch"})
    assert not d["act_differs"] and not d["lane_differs"]


def test_off_starts_nothing(monkeypatch, model):
    monkeypatch.delenv(door_spec.MODE_ENV, raising=False)
    assert door_spec.start_for_turn("x", view=None, chart=None, script=None, user_id=1, cap_usd=1.0) is None
    monkeypatch.setenv(door_spec.MODE_ENV, "shadow")
    assert door_spec.start_for_turn("x", view=None, chart=None, script=None, user_id=1, cap_usd=1.0,
                                    image={"data": "x"}) is None
    assert model.seen == []


def test_the_record_waits_for_both_halves(monkeypatch, tmp_path):
    log = tmp_path / "spec.jsonl"
    monkeypatch.setenv(door_spec.LOG_ENV, str(log))
    import threading
    gate = threading.Event()

    def slow(*_a, **_k):
        gate.wait(5)
        return {"spec": GOOD, "status": "ok", "errors": [], "usd": 0.0, "ms": 1}

    h = door_spec.Handle("zqzq member words", view=None, chart=None, script=None, user_id=1, cap_usd=1.0,
                         compute_fn=slow).start()
    h.finish({"result": {"ok": True, "turn": "script"}})
    assert not log.exists()                            # the spec is still being written: nothing recorded yet
    gate.set()
    assert h.wait(5) == GOOD
    # (2026-12-11, #4826 ejected twice from the queue) the writer opens the file for append and THEN writes the row:
    # `log.exists()` can be true while the row is not yet in it, so wait for a whole line, not for the file
    for _ in range(100):
        if log.exists() and log.read_text(encoding="utf-8").endswith("\n"):
            break
        threading.Event().wait(0.05)
    rows = [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]
    assert len(rows) == 1 and rows[0]["disagreement"]["lane_differs"] is True
    assert "zqzq" not in log.read_text(encoding="utf-8")   # the member's words are never in the row


def test_bound_makes_the_handle_current_on_the_thread_that_runs():
    h = door_spec.Handle("x", view=None, chart=None, script=None, user_id=1, cap_usd=1.0,
                         compute_fn=lambda *a, **k: {"spec": None, "status": "ok"})
    assert door_spec.current() is None
    seen = []
    door_spec.bound(h, lambda: seen.append(door_spec.current()))()
    assert seen == [h] and door_spec.current() is None
    assert door_spec.bound(None, len) is len
