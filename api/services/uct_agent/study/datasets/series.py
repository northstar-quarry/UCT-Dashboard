"""The series families the study engines already read (`series_adapters.research_catalog()` and friends).

* cot.positioning (inventory row 103): markets and trader groups from `research_catalog()["cot"]`, which reads the
  market_indicators registry (the chart's own membership authority).
* econ.series (row 110): every SERVABLE econ registry entry (`research_catalog()["econ"]` over
  `econ/registry/series.json` + `publish.servable`), one field per series, licensing per series from the registry's
  own class (GREEN = public domain -> A). Off while `econ.latest` is off and the local econ source is unset (O-8).
* fundamental.pit (row 21) and market_cap.pit (row 22): listed with their gates; fundamentals expose only metrics the
  fundamentals catalog marks `formula_eligible` (none today), so the dataset is honest about having no fields yet. Both are
  available only on a LOCAL source (FUNDAMENTALS_PIT_SOURCE=db|local, MCAP_PIT_SOURCE=local): their loaders refuse the
  production cloud read, so a cloud-sourced server never lists them as available.
"""
from __future__ import annotations

from api.services.uct_agent.study.catalog import DatasetSpec, FieldSpec


def _rc() -> dict:
    from api.services.market_intel import series_adapters as sa
    return sa.research_catalog()


# ── COT ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def _cot_keys() -> tuple:
    f = _rc()["cot"]["fields"]
    return ({"name": "market", "enum": tuple(f["market"])}, {"name": "group", "enum": tuple(f["group"])})


def _cot_fields() -> list:
    return [FieldSpec(key="net", label="Net positions (contracts)", type="count", unit="count", domain="signed")]


def _cot_history() -> dict:
    from api.services.market_indicators import registry as r
    years = [int(str(s.history_start)[:4]) for i, s in r.SERIES.items()
             if i.startswith("COT:") and s.history_start and str(s.history_start)[:4].isdigit()]
    return {"since_year": min(years) if years else None}


# ── econ ────────────────────────────────────────────────────────────────────────────────────────────────────────

_ECON_CLASS = {"GREEN": ("econ", "public_domain")}


def _econ_entries() -> list:
    from api.services.econ import publish as P, registry as R
    servable = set(_rc()["econ"]["fields"]["symbol"])
    return [e for e in R.load_registry() if e.get("symbol") in servable and P.servable(e)[0]]


def _econ_fields() -> list:
    out = []
    for e in _econ_entries():
        lic = (e.get("licensing") or {}).get("class")
        start = str(e.get("history_start") or "")[:4]
        out.append(FieldSpec(key=e["symbol"], label=e.get("name") or e["symbol"], type="number",
                             unit=(e.get("units") or {}).get("display"), domain="any",
                             source=_ECON_CLASS.get(lic, ("econ", "unclassified")), group=e.get("category"),
                             since_year=int(start) if start.isdigit() else None))
    return out


# ── fundamentals / market cap (SEC, point in time) ──────────────────────────────────────────────────────────────

def _fund_fields() -> list:
    from api.services.fundamentals_pit import catalog as C
    stored = C.stored_series_ids()
    return [FieldSpec(key=m.id, label=m.name, type="percent" if m.unit == "percent" else "number", unit=m.unit,
                      domain="any", group=m.category)
            for m in C.V1 if m.formula_eligible and m.series and m.series in stored]


def register(reg) -> None:
    reg.register(DatasetSpec(
        id="cot.positioning", family="positioning", title="Futures positioning by trader group (CFTC, weekly)",
        grain="series", keys=_cot_keys(), fields=_cot_fields, alignment="as_of", history=_cot_history,
        cadence="weekly; dated by the public release day",
        freshness={"md1": "periodic", "basis": "final"},
        source=("cftc", "cot"), member_source_name="CFTC Commitments of Traders",
        gate=("kind:cot.positioning",), loader="api.services.market_intel.series_adapters.load",
        ops=frozenset({"read", "find", "values_at", "compare", "forward", "backward", "stats"}),
        inventory_rows=(103,), derived_from="api.services.market_indicators.registry.SERIES (research_catalog cot)",
        # KNOWABILITY: each row is dated by its CFTC public release day (cot_release.available_day: public by that close)
        known_after_close=False))
    reg.register(DatasetSpec(
        id="econ.series", family="macro", title="Economic series, point in time by release",
        grain="series", keys=({"name": "symbol", "type": "econ_symbol"},), fields=_econ_fields, alignment="as_of",
        history=lambda: {"since_year": None},
        cadence="per agency release; first-release vintages",
        freshness={"md1": "periodic", "basis": "final"},
        source=("econ", "public_domain"), member_source_name="UCT economic data",
        gate=("kind:econ.latest", "envin:ECON_SERVING_SOURCE=db|local"),
        loader="api.services.market_intel.series_adapters.load",
        ops=frozenset({"read", "find", "values_at", "compare", "forward", "backward", "stats"}),
        inventory_rows=(110,), derived_from="api.services.econ.registry (series.json) + econ.publish.servable",
        # KNOWABILITY: each value is dated by the session whose close first knew its release (series_adapters.session_of)
        known_after_close=False))
    reg.register(DatasetSpec(
        id="fundamental.pit", family="fundamentals", title="Company fundamentals as known at each filing",
        grain="series", keys=({"name": "symbol", "type": "ticker"},), fields=_fund_fields, alignment="as_of",
        history=lambda: {"since_year": None},
        cadence="per filing; effective when the filing became public",
        freshness={"md1": "periodic", "basis": "final"},
        source=("sec_edgar", "fundamentals"), member_source_name="UCT fundamentals",
        # the loader reads a LOCAL source only (series_adapters._fund_load refuses the production r2 read): without this gate the
        # dataset would be LISTED in prod while every read is refused (AUDIT 11-29). `enveq:`, not `envin:`: the loader compares the
        # RAW env value (serving._mode()), so the gate must too — "LOCAL" or " local" is refused there, so it is closed here
        gate=("flag:FUNDAMENTALS_PIT_ENABLED", "enveq:FUNDAMENTALS_PIT_SOURCE=db|local"),
        loader="api.services.market_intel.series_adapters.load",
        ops=frozenset({"read", "values_at", "compare"}),
        inventory_rows=(21,), derived_from="api.services.fundamentals_pit.catalog.V1",
        # KNOWABILITY: each value takes effect at the session whose close first knew its filing (series_adapters.session_of)
        known_after_close=False))
    reg.register(DatasetSpec(
        id="market_cap.pit", family="fundamentals", title="Company market cap, point in time",
        grain="series", keys=({"name": "symbol", "type": "ticker"},),
        fields=lambda: [FieldSpec(key="market_cap", label="Market cap", type="number", unit="usd", domain="nonneg")],
        alignment="session", history=lambda: {"since_year": None},
        cadence="daily; shares as known at each filing times the close",
        freshness={"md1": "periodic", "basis": "final"},
        source=("sec_edgar", "fundamentals"), member_source_name="UCT market cap history",
        gate=("flag:MCAP_PIT_ENABLED", "envin:MCAP_PIT_SOURCE=local"),
        loader="api.services.market_intel.series_adapters.load",
        ops=frozenset({"read", "values_at", "compare"}),
        inventory_rows=(22,), derived_from="api.services.market_intel.series_adapters (market_cap)",
        # KNOWABILITY: share state from each filing's acceptance time (marketcap gate D, no lookahead) times that close
        known_after_close=False))
