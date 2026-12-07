# ROUTING BUDGET 59 (UCT_AGENT_ROUTING_59_ENABLED, app/src/agent/routing59.js; owner 12-07 S4, #4153): OFF by default, and while off
# the config body is the base's (the key is ABSENT), so the browser keeps the contract's budget and never registers the
# gated chart actions. On, the config says `routing_59: true`.
import json
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]


def test_routing_59_is_off_by_default_and_absent_from_the_config(monkeypatch):
    from api.routers import uct_agent as router
    monkeypatch.delenv(router.ROUTING_59_ENV, raising=False)
    assert router.ROUTING_59_ENV == "UCT_AGENT_ROUTING_59_ENABLED"
    assert router.routing_59_enabled() is False
    assert "routing_59" not in router.agent_config(user={"id": 1})
    for off in ("", "0", "false", "off", "no", "maybe", "59"):
        monkeypatch.setenv(router.ROUTING_59_ENV, off)
        assert router.routing_59_enabled() is False
        assert "routing_59" not in router.agent_config(user={"id": 1})


def test_routing_59_on_says_so_in_the_config(monkeypatch):
    from api.routers import uct_agent as router
    for on in ("1", "true", "on", "yes", " TRUE "):
        monkeypatch.setenv(router.ROUTING_59_ENV, on)
        assert router.agent_config(user={"id": 1})["routing_59"] is True


def test_routing_59_flag_is_in_the_ledger_pending_and_default_off():
    ledger = json.loads((REPO / "docs" / "feature_flags.json").read_text(encoding="utf-8"))
    entry = dict(ledger["flags"])["UCT_AGENT_ROUTING_59_ENABLED"] if isinstance(ledger["flags"], list) else ledger["flags"]["UCT_AGENT_ROUTING_59_ENABLED"]
    assert entry["status"] == "pending"
    assert "off" in entry["default"]


def test_the_59_budget_fits_under_the_servers_per_request_ceiling():
    contract = json.loads((REPO / "app" / "src" / "agent" / "contract" / "manifest.contract.json").read_text(encoding="utf-8"))
    src = (REPO / "app" / "src" / "agent" / "routing59.js").read_text(encoding="utf-8")
    assert "export const ROUTING_59_BUDGET = 59" in src
    assert contract["routingThreshold"] < 59 <= contract["limits"]["maxCapabilities"]
