"""price.daily: completed-session daily prices per symbol, and the technical series derived from them (inventory row 1).

Fields: the loader's own columns (`price_reads.daily_open_close`: open, close) plus every technical indicator the
study engines already compute (`series_adapters._TECH`: label template, unit, domain, whether it takes a period).
The label is the template with the symbol dropped and the period written as N, so no bound or default leaks out.
History start: not stated here until bars_fetch exports its floor as a constant; the pre-Massive era (yfinance
graft, licensing T-71 X) is excluded from research pending owner decision O-5.
"""
from __future__ import annotations

from api.services.uct_agent.study.catalog import DatasetSpec, FieldSpec

_TYPE = {"percent_change": "percent", "index": "number", "percent_b": "ratio", "price_units": "number"}


def _label(tmpl: str) -> str:
    return tmpl.replace("{sym} ", "").replace("{sym}", "").replace("{n}", "N").strip()


def _fields() -> list:
    from api.services.market_intel import series_adapters as sa
    out = [FieldSpec(key="open", label="Open", type="number", unit="price_units", domain="nonneg"),
           FieldSpec(key="close", label="Close", type="number", unit="price_units", domain="nonneg")]
    for ind, (tmpl, unit, dom, bounds) in sa._TECH.items():
        out.append(FieldSpec(key=ind, label=_label(tmpl), type=_TYPE.get(unit, "number"), unit=unit, domain=dom,
                             params=("period",) if bounds else None))
    return out


def register(reg) -> None:
    reg.register(DatasetSpec(
        id="price.daily", family="prices", title="Daily prices and technicals per symbol (completed sessions)",
        grain="panel", keys=({"name": "symbol", "type": "ticker"},), fields=_fields, alignment="session",
        history=lambda: {"since_year": None},
        cadence="end of day; completed sessions only",
        freshness={"md1": "historical", "basis": "final"},
        source=("massive", "bars"), member_source_name="UCT price history",
        gate=("kind:bars.daily",), loader="api.services.market_intel.series_adapters.load",
        ops=frozenset({"read", "find", "values_at", "compare", "forward", "backward", "stats", "event_study",
                       "calendar_events"}),
        inventory_rows=(1,), derived_from="api.services.market_intel.series_adapters._TECH",
        # KNOWABILITY: completed sessions only; a close (and every technical computed from closes) is known at that close
        known_after_close=False))
