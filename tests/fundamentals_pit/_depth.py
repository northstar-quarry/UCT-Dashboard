"""Fundamentals depth (2026-11-30): the REAL-filings fixture (`fixtures/depth_<sym>.json`, EDGAR companyfacts +
submissions trimmed, values untouched) run through the store's own derivation (`series.build_series`, exactly as
`derive.build_company` runs it) and published as the artifact rows `publish.artifact` writes, then served by the
financial door (`pine_financial.build_fields`). Nothing here re-implements a rule: it only wires the real modules.

`served(sym)` is what `GET /api/pine/financial/<sym>` would hold for the fixture issuer, field by field."""
from __future__ import annotations

import json
from datetime import date
from functools import lru_cache
from pathlib import Path

from api.services.fundamentals_pit import facts as F, filings as FL, knowledge as K, splits as SP
from api.services.fundamentals_pit.series import GAP, build_series

FIX = Path(__file__).parent / "fixtures"
ISSUERS = ("AAPL", "MSFT", "NVDA")
#: Each issuer's forward splits (ex-date, ratio): the production ledger's rows for these names.
SPLITS = {"AAPL": [SP.Split(date(2020, 8, 31), 4.0)], "MSFT": [],
          "NVDA": [SP.Split(date(2021, 7, 20), 4.0), SP.Split(date(2024, 6, 10), 10.0)]}
#: The stored series the financial door reads for the fixture's tags.
SERIES = ("revenue_q", "revenue_ttm", "net_income_q", "net_income_ttm", "eps_diluted_q", "eps_diluted_ttm",
          "gross_margin_ttm", "operating_margin_ttm", "net_margin_ttm", "roe_ttm", "assets", "liabilities", "equity")


def fixture(sym: str) -> dict:
    return json.loads((FIX / f"depth_{sym.lower()}.json").read_text(encoding="utf-8"))


@lru_cache(maxsize=None)
def filings(sym: str) -> dict:
    return FL.parse_submission_pages([fixture(sym)["submissions_page"]])


@lru_cache(maxsize=None)
def artifact_metrics(sym: str) -> dict:
    """`{series: [[t_eff, v, period_end, method], ...]}` as the published artifact carries them (percent series x100,
    `publish.artifact`; a GAP's value null)."""
    from api.services.fundamentals_pit.catalog import PERCENT_SERIES
    d = fixture(sym)
    kb = K.build(F.parse_companyfacts(d["companyfacts"]), filings(sym))
    out = {}
    for m, pts in build_series(kb, list(SERIES), SP.Ledger(SPLITS[sym])).items():
        rows = []
        for p in pts:
            v = None if p.method == GAP else (p.v * 100.0 if m in PERCENT_SERIES else p.v)
            rows.append([int(p.t_eff.timestamp()), v, p.period_end.isoformat(), p.method])
        out[m] = rows
    return out


def store(sym: str) -> dict:
    return {"company": {"cik": fixture(sym)["cik"], "name": sym, "withheldSplitSensitive": False},
            "metrics": artifact_metrics(sym), "source": {"store": "fundamentals_pit"}, "symbol": sym}


@lru_cache(maxsize=None)
def served(sym: str) -> dict:
    from api.services import pine_financial as pf
    fields = pf.build_fields(store(sym))
    return {k: v for k, v in fields.items() if v.get("series") in SERIES}
