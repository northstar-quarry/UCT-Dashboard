"""breadth.daily: the canonical finalized daily breadth series, US / NYSE / Nasdaq (inventory rows 58, 66).

Derived from `breadth_reads.SLICE1_UNIVERSES` / `SLICE1_METRICS` (what the Agent may read), `breadth_metrics.get()`
(label, unit, domain) and `breadth_universes.HISTORY_FLOOR` (the enforced history start per universe).
"""
from __future__ import annotations

from api.services.uct_agent.study.catalog import DatasetSpec, FieldSpec

#: breadth_metrics unit -> catalog field type
_TYPE = {"percent": "percent", "count": "count", "ratio": "ratio"}

#: DERIVED fields (breadth thrust, P3 2026-12-04), computed by study/series.py from two SLICE1 metrics of the same
#: universe (advancing, declining), point in time: each session's value uses that session (and, for the EMA, earlier
#: sessions) only. Same source as the dataset: no new licensed input.
DERIVED = (
    FieldSpec(key="adv_share", label="Advancers' share (advancers / (advancers + decliners))", type="ratio",
              unit="ratio", domain="ratio"),
    FieldSpec(key="adv_share_ema", label="Advancers' share, N-session EMA", type="ratio", unit="ratio",
              domain="ratio", params=("ema",)),
)


def _fields() -> list:
    from api.services import breadth_metrics as bm
    from api.services.market_intel import breadth_reads as br
    out = []
    for m in br.SLICE1_METRICS:
        meta = bm.get(m) or {}
        out.append(FieldSpec(key=m, label=meta.get("name") or m, type=_TYPE.get(meta.get("unit"), "number"),
                             unit=meta.get("unit"), domain=meta.get("domain")))
    return out + list(DERIVED)


def _history() -> dict:
    from api.services import breadth_universes as bu
    from api.services.market_intel import breadth_reads as br
    by = {u: int(str(bu.HISTORY_FLOOR[u])[:4]) for u in br.SLICE1_UNIVERSES if u in bu.HISTORY_FLOOR}
    return {"since_year": min(by.values()) if by else None, "since_year_by_key": by}


def _keys() -> tuple:
    from api.services.market_intel import breadth_reads as br
    return ({"name": "universe", "enum": tuple(br.SLICE1_UNIVERSES)},)


def register(reg) -> None:
    reg.register(DatasetSpec(
        id="breadth.daily", family="breadth", title="Daily market breadth by universe (finalized sessions)",
        grain="series", keys=_keys(), fields=_fields, alignment="session", history=_history,
        cadence="end of day; finalized the evening after each session",
        freshness={"md1": "periodic", "basis": "final"},
        source=("massive", "derived_analytics"), member_source_name="UCT breadth",
        gate=(), loader="api.services.market_intel.breadth_reads.sealed_series",
        ops=frozenset({"read", "find", "values_at", "compare", "forward", "backward", "stats", "similar"}),
        inventory_rows=(58, 66),
        derived_from="api.services.market_intel.breadth_reads.SLICE1_METRICS + api.services.breadth_metrics",
        # KNOWABILITY: a session's breadth is finalized and published the evening AFTER that session's close
        known_after_close=True))
