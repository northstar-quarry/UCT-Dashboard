"""SC-1 scan kinds (owner: agent-sc), registered into the MD-1 gateway with category "scan".

screen.run / screen.count take exactly one of `spec`, `saved_id` (the member's own) or `text` (the
screener's criteria language, deterministic — scan/sources.py). All three kinds need UCT_AGENT_DATA=1 and UCT_AGENT_SCAN=1 (the gateway enforces it), count as the turn's one
scan read (MAX_SCANS_PER_TURN), and wrap the canonical screener — never /api/screener or /api/candidates.
screen.explain (SC-3, explain.py) is a fourth: one ticker against one screen, model-isolated, the same rules plus
UCT_AGENT_ISOLATED and its own UCT_AGENT_ISOLATED_KINDS entry.
"""
from __future__ import annotations


def register(registry) -> None:
    from api.services.uct_agent.marketdata.gateway import Kind
    from api.services.uct_agent.scan import screen
    from api.services.uct_agent.scan import sources

    registry.register(Kind(
        name="screen.run", fn=screen.run, freshness="periodic", category="scan", owner="agent-sc", validate=sources.precheck,
        description="Run a screener spec: up to 50 rows (symbol + requested fields), total matches, coverage."))
    registry.register(Kind(
        name="screen.count", fn=screen.count, freshness="periodic", category="scan", owner="agent-sc", validate=sources.precheck,
        description="How many rows a screener spec matches, with its coverage receipt."))
    registry.register(Kind(
        name="screen.saved", fn=screen.saved, freshness="periodic", category="scan", owner="agent-sc",
        description="The member's own saved screens (read-only), each marked runnable or not with a reason."))
    # SC-3 (gap G3): one stock against one screen's conditions. MODEL-ISOLATED (ADR-005): the row's values are vendor
    # values study/policy.py AI_USE has not cleared for a model, so the member sees them (local-only capability
    # screener.explain) and a model never does. Dormant until armed on its own: UCT_AGENT_DATA_KINDS +
    # UCT_AGENT_ISOLATED + UCT_AGENT_ISOLATED_KINDS + UCT_AGENT_SCAN. Not in production's lists.
    from api.services.uct_agent.scan import explain
    registry.register(Kind(
        name="screen.explain", fn=explain.explain, freshness="periodic", category="scan", owner="agent-sc",
        validate=explain.precheck, model_isolated=True, max_symbols=1,
        description="One stock against one screen's conditions: in the results or not, each condition's verdict, "
                    "the stock's value and the margin to each threshold (shown to the member only)."))
    # SC-4: the stocks that almost made a screen. MODEL-ISOLATED and scan-gated for the same reason and by the same five
    # switches (its own UCT_AGENT_DATA_KINDS + UCT_AGENT_ISOLATED_KINDS entries). Not in production's lists.
    from api.services.uct_agent.scan import nearmiss
    registry.register(Kind(
        name="screen.nearMisses", fn=nearmiss.near_misses, freshness="periodic", category="scan", owner="agent-sc",
        validate=nearmiss.precheck, model_isolated=True,
        description="The stocks that miss one (or up to K) of a screen's conditions, grouped by the condition they "
                    "miss and ranked inside it by how far short they are (shown to the member only)."))
