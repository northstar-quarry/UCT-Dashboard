"""Cards: every existing gateway kind, listed for discovery and DISPLAY ONLY (grain `card`), from `gateway.describe()`
(its first production-path caller). A card is run by its own capability, never by the study executor. It inherits
its kind's arming (`kind:<name>`: listed in UCT_AGENT_DATA_KINDS, and for a model-isolated kind its own
UCT_AGENT_ISOLATED_KINDS entry) and its licensing. The kind's description is NOT copied: it is free text that can
carry limits and numbers (AUDIT Q-A3); the id names the kind.
"""
from __future__ import annotations

from api.services.uct_agent.study.catalog import DatasetSpec

#: the study layer's own kinds are not cards
OWN_PREFIXES = ("catalog.", "study.")
#: MD-1 class -> the basis a card states (a periodic panel shows its latest finished build)
_BASIS = {"live": "live", "delayed": "delayed", "periodic": "final", "historical": "historical"}


def register(reg) -> None:
    from api.services.uct_agent.marketdata import gateway as gw
    for d in gw.describe():
        name = d["kind"]
        if name.startswith(OWN_PREFIXES):
            continue
        k = gw.registry().get(name)
        reg.register(DatasetSpec(
            id=f"card:{name}", family="card", title="An existing UCT Agent data panel", grain="card", keys=(),
            fields=lambda: [], alignment="none", history=lambda: {"since_year": None},
            cadence="as its panel states", freshness={"md1": d["freshness"], "basis": _BASIS[d["freshness"]]},
            source=("uct", "card"), member_source_name="UCT", gate=(f"kind:{name}",),
            ops=frozenset({"show"}), member_only=bool(k and k.model_isolated),
            derived_from="api.services.uct_agent.marketdata.gateway.REGISTRARS (gateway.describe kinds)"))
