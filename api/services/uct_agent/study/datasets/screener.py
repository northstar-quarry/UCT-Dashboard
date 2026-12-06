"""screener.snapshot and earnings.dates: the nightly screener snapshot (inventory rows 128, 23, 28).

Fields: `screener.filters.field_catalog()` (the filter registry itself) MINUS
  * the Agent's hidden keys (`scan.hidden.hidden_keys()`: F-16 ratings and proprietary scores, flow),
  * fields the registry marks `agent_omit`,
  * the `relative_strength` category: RS and its kin stay absent until the owner rules on O-2 (AUDIT Q-A1, D6),
plus `live` from `filters.live_field_keys()`. Source per field: `source_map.json` (the one hand-kept mapping).
earnings.dates is the snapshot's own earnings-calendar fields (category `events`, key naming earnings).
"""
from __future__ import annotations

import functools
import json
from pathlib import Path

from api.services.uct_agent.study.catalog import DatasetSpec, FieldSpec

SOURCE_MAP_PATH = Path(__file__).resolve().parents[1] / "source_map.json"
PENDING_CATEGORIES = frozenset({"relative_strength"})
_FROM = "api.services.screener.filters.FILTERS (field_catalog) + api.services.uct_agent.scan.hidden"
_TYPE = {"range": "number", "bool": "bool", "enum": "enum"}


@functools.lru_cache(maxsize=1)
def source_map() -> dict:
    return json.loads(SOURCE_MAP_PATH.read_text(encoding="utf-8"))


def source_for(key: str, category: str) -> tuple:
    m = source_map()
    s = m["fields"].get(key) or m["categories"].get(category) or ["uct", "screener"]
    return (s[0], s[1])


def _unit(u):
    return u if isinstance(u, str) and u.isascii() else ("x" if u else None)


def agent_fields() -> list:
    """The catalog rows the Agent may see, in registry order. Pure (a dict walk)."""
    from api.services.screener import filters as f
    from api.services.uct_agent.scan import hidden as h
    hidden = h.hidden_keys()
    live = set(f.live_field_keys())
    out = []
    for row in f.field_catalog():
        k, cat = row["key"], row.get("category")
        if k in hidden or row.get("agent_omit") or cat in PENDING_CATEGORIES:
            continue
        out.append(FieldSpec(key=k, label=row.get("label") or k, type=_TYPE.get(row.get("type"), "number"),
                             unit=_unit(row.get("unit")), group=cat, source=source_for(k, cat), live=k in live))
    return out


def _snapshot_fields() -> list:
    return agent_fields()


def _earnings_fields() -> list:
    return [x for x in agent_fields() if x.group == "events" and "earnings" in x.key]


def register(reg) -> None:
    reg.register(DatasetSpec(
        id="screener.snapshot", family="screener", title="Screener snapshot: every stock, latest build",
        grain="table", keys=({"name": "symbol", "type": "ticker"},), fields=_snapshot_fields, alignment="snapshot",
        history=lambda: {"since_year": None},
        cadence="nightly build, with an intraday overlay on live fields",
        freshness={"md1": "periodic", "basis": "final"},
        source=("uct", "screener"), member_source_name="UCT Screener",
        gate=("kind:screen.run", "scan"), loader="api.services.screener.query.run_scan",
        ops=frozenset({"scan", "rank", "filter", "exclude", "top", "metric"}),
        inventory_rows=(128, 23), derived_from=_FROM,
        # KNOWABILITY: today's snapshot only, never a dated history (its steps can't take dates: plan.validate)
        known_after_close=False))
    reg.register(DatasetSpec(
        id="earnings.dates", family="earnings", title="Next earnings date and session per stock",
        grain="events", keys=({"name": "symbol", "type": "ticker"},), fields=_earnings_fields, alignment="snapshot",
        history=lambda: {"since_year": None},
        cadence="nightly, forward window only",
        freshness={"md1": "periodic", "basis": "final"},
        source=("fmp", "earnings"), member_source_name="UCT Screener",
        gate=("kind:screen.run", "scan"), loader="api.services.screener.query.run_scan",
        ops=frozenset({"filter", "exclude", "join"}),
        inventory_rows=(28,), derived_from=_FROM,
        # KNOWABILITY: the next earnings date per stock from today's snapshot, never a dated history
        known_after_close=False))
