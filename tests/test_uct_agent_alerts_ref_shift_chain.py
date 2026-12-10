"""#4069 x REF-SHIFT (AUDIT pin 2), server half: omitting a stale alert book renumbers refs, so a ref the model wrote in
an earlier reply can name a DIFFERENT alert later. The real panel recorded the chain
(app/src/agent/agentAlertsRefShiftChain.test.jsx -> tests/fixtures/agent_alerts_ref_shift_chain.json): turn 1's reply
names the AAPL price alert and the AAPL RSI alert by ref; alerts arrive; turn 2 omits both books; in turn 3 those refs
name the arrived NVDA alerts. Replayed here with turn 1's reply as history through the production planners (v1 and v2):
a model that reuses a ref from its own earlier text must ask, never act on the alert now holding that ref (#4050's
scrub). The control shows the chain is live: without the scrub, the same model acts on NVDA."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from api.services.uct_agent import turn
from tests import test_uct_agent_history_ref_scrub as H

ROOT = Path(__file__).resolve().parents[1]
DOC = json.loads((ROOT / "tests/fixtures/agent_alerts_ref_shift_chain.json").read_text(encoding="utf-8"))
CTX = {"surface": "charts", **DOC["turn3Context"]}
HISTORY = [{"role": "member", "text": "tell me whether the alerts I have going make sense for this market"},
           {"role": "agent", "text": DOC["turn1Reply"]},
           {"role": "member", "text": "what does relative strength mean for a stock"},
           {"role": "agent", "text": "ok"}]
# (action, section, args): the apply-risk write and the confirm-risk deletes on each book
WRITES = [("indicatorAlert.toggle", "indicatorAlerts", {"active": False}),
          ("indicatorAlert.delete", "indicatorAlerts", {}),
          ("alert.delete", "alerts", {})]


def _symbol(section, ref):
    return next((e.get("symbol") for e in CTX[section] if e["ref"] == ref), None)


def test_the_recorded_chain_is_a_real_same_kind_shift():
    for section, ref in DOC["turn1Refs"].items():
        assert ref in DOC["turn1Reply"]
        assert _symbol(section, ref) == "NVDA", "turn 1's ref (AAPL then) names the arrived NVDA alert in turn 3"
        assert any(e.get("symbol") == "AAPL" and e["ref"] != ref for e in CTX[section])


@pytest.mark.parametrize("action,section,args", WRITES, ids=[w[0] for w in WRITES])
def test_v1_turn3_write_naming_turn1s_ref_asks(action, section, args):
    calls = []
    out = turn.run_turn(message="drop the one you named first", context=CTX, history=HISTORY, capabilities=[H.BY[action]],
                        caller=H._v1_reuser(action, "target", args, {e["ref"] for e in CTX[section]}, calls))
    env = out["envelope"]
    assert [o["target"] for o in env.get("ops") or []] == [], env
    assert env["disposition"] == "clarify"


@pytest.mark.parametrize("action,section,args", WRITES, ids=[w[0] for w in WRITES])
def test_v2_turn3_write_naming_turn1s_ref_never_becomes_a_step(H_v2flags, action, section, args):
    _, steps, _ = H._v2_run(action, section, "target", args, CTX, HISTORY)
    assert steps == []


@pytest.mark.parametrize("action,section,args", WRITES, ids=[w[0] for w in WRITES])
def test_control_without_the_scrub_the_same_model_acts_on_the_arrived_alert(monkeypatch, action, section, args):
    monkeypatch.setattr(turn, "scrub_history", lambda msgs, refs: msgs)
    calls = []
    out = turn.run_turn(message="drop the one you named first", context=CTX, history=HISTORY, capabilities=[H.BY[action]],
                        caller=H._v1_reuser(action, "target", args, {e["ref"] for e in CTX[section]}, calls))
    targets = [o["target"] for o in out["envelope"].get("ops") or []]
    assert targets == [DOC["turn1Refs"][section]] and _symbol(section, targets[0]) == "NVDA"


@pytest.fixture
def H_v2flags(monkeypatch):
    from api.services.uct_agent import turn_v2 as v2
    monkeypatch.setenv(v2.PLANNER_ENV, "v2")
    monkeypatch.setenv(v2.TOOLS_ENV, "search")
    monkeypatch.delenv(v2.ROUNDS_ENV, raising=False)
    monkeypatch.delenv(v2.TURN_USD_ENV, raising=False)


@pytest.fixture(autouse=True)
def _prod(monkeypatch):
    monkeypatch.delenv("UCT_AGENT_CONSTANT_SCHEMA", raising=False)
    monkeypatch.setattr(turn, "_record_cost", lambda r: 0.0)
