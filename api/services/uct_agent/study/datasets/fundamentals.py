"""fundamentals.quarterly and fundamentals.annual: one company's reported results period by period (inventory rows 18, 21).

Two sources, licensed separately, PER FIELD (FieldSpec.source):

* **Financial statements** (inventory row 18): `financial_statements`' own curated FMP schema
  (`_LICENSED_INCOME` / `_LICENSED_BALANCE` / `_LICENSED_CASHFLOW`, the payload keys the Financials panel reads), plus
  the margins the payload names in `meta.calculated_in_client`, each defined exactly as the panel derives it
  (`DockFinancials.jsx`: numerator ÷ revenue × 100; a zero or missing revenue is blank). Source ("fmp", "fundamentals"),
  register row T-33 (LA, member display); AI use T-44 (U). Quarterly and annual. The source carries no filing
  date, so a period's date is its period end only. A stored copy built from the Yahoo Finance fallback is
  ("yahoo", "fundamentals"), which has no licensing row (U), so the read refuses it and never shows it.
* **SEC filings, point in time** (inventory row 21): every READY quarterly SEC metric in the canonical PIT
  catalogue (`fundamentals_pit.catalog.V1`: `source == "sec_xbrl"`, `cadence == "quarterly"`, a stored series),
  keyed `sec.<stored series id>`, with the catalogue's own name, unit and category. Source ("sec_edgar",
  "fundamentals"), register row T-83 (A: public domain). Each value carries the date its 10-Q or 10-K became public,
  and a period whose figure changed in a later filing is flagged as restated. Quarterly only: the store holds
  standalone quarters and trailing-twelve-month series, not fiscal-year rows, so the annual dataset is statements only.

The `sec.` prefix keeps the two sources apart where both use a word (cash, equity). Statement labels are the
payload key written out (the Python store has no labels; the panel's copy lives in the client).

ai_use is `none` for both sources (policy.AI_USE; default-deny): the model gets handles only.
Arming: `kind:fundamentals` (the statements kind) for the dataset; SEC fields also need the PIT route's own switch
(FUNDAMENTALS_PIT_ENABLED), checked by the read, never worked around.
"""
from __future__ import annotations

from api.services.uct_agent.study.catalog import DatasetSpec, FieldSpec

STATEMENTS_SOURCE = ("fmp", "fundamentals")
SEC_SOURCE = ("sec_edgar", "fundamentals")
SEC_PREFIX = "sec."
QUARTERLY, ANNUAL = "fundamentals.quarterly", "fundamentals.annual"
PERIOD_TYPE = {QUARTERLY: "quarterly", ANNUAL: "annual"}
#: the deepest history each source holds per company (financial_statements: 24 quarters / 12 fiscal years)
MAX_LAST = {QUARTERLY: 24, ANNUAL: 12}
MAX_SYMBOLS = 4
MAX_FIELDS = 8

#: margin -> (numerator, denominator), the panel's own `derive` pairs (DockFinancials.jsx; fcf_margin's rowValue).
#: Keys must be the names `financial_statements` lists in `meta.calculated_in_client` (pinned by test).
MARGINS = {
    "gross_margin": ("gross_profit", "revenue"),
    "operating_margin": ("operating_income", "revenue"),
    "ebitda_margin": ("ebitda", "revenue"),
    "net_margin": ("net_income", "revenue"),
    "fcf_margin": ("free_cash_flow", "revenue"),
}
#: S1b: the registries the fields are derived from (named when the pinned catalog index drifts)
_FROM = ("api.services.financial_statements._LICENSED_INCOME/_BALANCE/_CASHFLOW + MARGINS"
         " + api.services.fundamentals_pit.catalog.V1 (sec_xbrl, quarterly)")
_STATEMENT_GROUPS = (("income", "_LICENSED_INCOME"), ("balance", "_LICENSED_BALANCE"), ("cashflow", "_LICENSED_CASHFLOW"))


def _unit(key: str) -> str:
    if key.startswith("eps_"):
        return "per_share"
    if key.startswith("shares_"):
        return "shares"
    return "reporting_currency"


def statement_keys() -> list:
    """[(payload key, statement)] in the payload's own order; a key two statements share (net_income) is the first one's."""
    from api.services import financial_statements as fs
    seen, out = set(), []
    for stmt, attr in _STATEMENT_GROUPS:
        for key, _src in getattr(fs, attr):
            if key not in seen:
                seen.add(key)
                out.append((key, stmt))
    return out


def _label(key: str) -> str:
    return key.replace("_", " ").strip().capitalize()


def _statement_fields() -> list:
    out = [FieldSpec(key=k, label=_label(k), type="number", unit=_unit(k), domain="signed" if k != "revenue" else "any",
                     source=STATEMENTS_SOURCE, group=stmt) for k, stmt in statement_keys()]
    out += [FieldSpec(key=m, label=_label(m), type="percent", unit="percent", domain="signed", source=STATEMENTS_SOURCE,
                      group="margins") for m in MARGINS]
    return out


def sec_metrics() -> list:
    """The PIT catalogue entries the quarterly dataset carries (derived, never hand-listed)."""
    from api.services.fundamentals_pit import catalog as C
    stored = C.stored_series_ids()
    return [m for m in C.V1 if m.status == "READY" and m.source == "sec_xbrl" and m.cadence == "quarterly"
            and m.series and m.series in stored]


def _since(m) -> int | None:
    y = str(m.history_since or "")[:4]
    return int(y) if y.isdigit() else None


def _sec_fields() -> list:
    return [FieldSpec(key=SEC_PREFIX + m.series, label=m.name, type="percent" if m.unit == "percent" else "number",
                      unit=m.unit, domain="any", source=SEC_SOURCE, group=m.category, since_year=_since(m))
            for m in sec_metrics()]


def quarterly_fields() -> list:
    return _statement_fields() + _sec_fields()


def annual_fields() -> list:
    return _statement_fields()


def _history() -> dict:
    years = [y for y in (_since(m) for m in sec_metrics()) if y]
    return {"since_year": min(years) if years else None}


_OPS = frozenset({"read_periods", "period_change", "rank", "filter", "exclude", "join", "stats"})


def register(reg) -> None:
    reg.register(DatasetSpec(
        id=QUARTERLY, family="fundamentals", title="Company results by fiscal quarter (statements and SEC filings)",
        grain="table", keys=({"name": "symbol", "type": "ticker"},), fields=quarterly_fields, alignment="as_of",
        history=_history, cadence="quarterly; each company's own fiscal quarters; up to six years held",
        freshness={"md1": "periodic", "basis": "final"},
        source=STATEMENTS_SOURCE, member_source_name="UCT financial statements",
        gate=("kind:fundamentals",), loader="api.services.uct_agent.study.periods.load",
        ops=_OPS, inventory_rows=(18, 21),
        limits={"max_last": MAX_LAST[QUARTERLY], "max_symbols": MAX_SYMBOLS, "max_fields": MAX_FIELDS},
        derived_from=_FROM,
        # KNOWABILITY: placed in time only through period_events, by the filing day (the session after it), never here
        known_after_close=False))
    reg.register(DatasetSpec(
        id=ANNUAL, family="fundamentals", title="Company results by fiscal year (financial statements)",
        grain="table", keys=({"name": "symbol", "type": "ticker"},), fields=annual_fields, alignment="as_of",
        history=lambda: {"since_year": None}, cadence="annual; each company's own fiscal years; up to twelve years held",
        freshness={"md1": "periodic", "basis": "final"},
        source=STATEMENTS_SOURCE, member_source_name="UCT financial statements",
        gate=("kind:fundamentals",), loader="api.services.uct_agent.study.periods.load",
        ops=_OPS, inventory_rows=(18,),
        limits={"max_last": MAX_LAST[ANNUAL], "max_symbols": MAX_SYMBOLS, "max_fields": MAX_FIELDS},
        derived_from=_FROM,
        # KNOWABILITY: placed in time only through period_events, by the filing day (the session after it), never here
        known_after_close=False))
