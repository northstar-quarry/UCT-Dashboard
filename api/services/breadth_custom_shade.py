"""(owner 2026-12-10) HOW A CUSTOM COLUMN IS SHADED: which way is good, and what counts as an extreme.

The Monitor shades a cell by how RARE its reading is (notable / strong / extreme = the top or bottom 25 / 10 / 3 %),
colored by what it MEANS (bull green, bear red), not by up / down (breadth/shading.js). A custom column follows the
same rule (customColumns.shadeOf); this module says, per column:

  tone   "higher" | "lower": which end is bullish; "neutral": rarity only, no good / bad claim (a yield, the
         dollar, COT positioning, an inflation print: an extreme there matters, but which way is "good" depends on
         the market's regime). The member's own `better` always wins.
  window None = rank against the column's whole history; N = against the N sessions before each day. ⛔ A column
         that reads outside data uses 756 sessions (3 years): an ETF's price, a yield, the Fed balance sheet or M2
         trends for decades, so against its whole history today is always "extreme". Rolling, each day is ranked
         only against the days before it, so a past day's color never changes.
  floors well-known trader levels ({"high": X, "low": Y}, in the column's units): a reading at or past one is at
         least Strong even when it is not rare (the Monitor's VIX ≥ 30). Only on a bare series with no `over`.

Direction of a formula = the sum of its parts' leanings: a series' (SERIES_LEAN / by family), a Monitor column's
(shadeSpec.json `bull`), with `sub` / `div` flipping the right-hand side and a negative constant flipping a product.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Optional

ROOT = Path(__file__).resolve().parents[2]
SPEC = ROOT / "app" / "src" / "pages" / "breadth" / "shadeSpec.json"
OUTSIDE_WINDOW = 756

#: +1 = higher is risk-on (bullish for stocks), −1 = higher is risk-off, 0 = no honest direction (rarity only).
SERIES_LEAN = {
    # volatility
    **{f"CBOE:{k}": -1 for k in ("VIX", "VIX9D", "VIX3M", "VIX6M", "VVIX", "VXN", "RVX")}, "CBOE:SKEW": 0,
    "VIXY": -1, "UVXY": -1, "VXX": -1, "SVXY": 1,
    # inverse / short funds
    **{k: -1 for k in ("SH", "PSQ", "SDS", "QID", "SQQQ", "SPXU", "SPXS", "RWM", "TZA", "DOG", "SOXS")},
    # safe havens, rates, the dollar, commodities whose direction depends on the regime
    **{k: 0 for k in ("TLT", "IEF", "SHY", "IEI", "TLH", "GOVT", "BIL", "SGOV", "TIP", "GLD", "IAU", "SLV", "UUP",
                      "UDN", "FXY", "FXE", "USO", "UNG", "BNO", "DBC", "DBA")},
    # credit and financial conditions: wider / tighter-than-average is risk-off
    "FRED:BAMLH0A0HYM2": -1, "FRED:BAMLC0A0CM": -1, "FRED:BAMLH0A3HYC": -1, "FRED:NFCI": -1, "FRED:STLFSI4": -1,
    # liquidity
    "FRED:WALCL": 1, "ECON:USFEDBAL": 1, "ECON:USFEDUST": 1, "ECON:USRESBAL": 1, "FRED:M2SL": 1,
    "FRED:BOGMBASE": 1, "ECON:USRRP": -1, "FRED:RRPONTSYD": -1, "ECON:USTGA": -1, "ECON:USTGAFED": -1,
    # growth
    "FRED:PAYEMS": 1, "FRED:JTSJOL": 1, "FRED:RSAFS": 1, "FRED:GDP": 1, "FRED:GDPC1": 1, "FRED:PCE": 1,
    "FRED:A191RL1Q225SBEA": 1, "FRED:GACDISA066MSFRBNY": 1,
    # sentiment: the Monitor's convention (CNN Fear & Greed high = bull): the reading's own meaning
    "AAII:BULLS": 1, "AAII:BEARS": -1, "AAII:NEUTRAL": 0, "SENT:NAAIM": 1,
    # UCT volume breadth
    "VOL:UVOL": 1, "VOL:DVOL": -1, "VOL:UDR": 1, "VOL:TRIN": -1,
}
#: prefixes with no honest direction: yields, inflation, policy rates, positioning
NEUTRAL_PREFIXES = ("ECON:", "FRED:", "COT:")
#: a family that reads like breadth: higher is risk-on unless its words say low / decline / down
BREADTH_PREFIXES = ("NYSE:", "NASDAQ:", "US:", "UCT")
FLOORS = {"CBOE:VIX": {"high": 30.0}, "CBOE:VXN": {"high": 35.0}}

_spec: Optional[dict] = None


def _monitor_bull() -> dict:
    global _spec
    if _spec is None:
        try:
            _spec = json.loads(SPEC.read_text(encoding="utf-8")).get("cols") or {}
        except Exception as e:  # noqa: BLE001 - no spec: Monitor columns read neutral
            print(f"[breadth_custom_shade] shadeSpec unreadable: {e}")
            _spec = {}
    return _spec


def series_lean(t: str) -> int:
    if t in SERIES_LEAN:
        return SERIES_LEAN[t]
    if t.startswith(NEUTRAL_PREFIXES):
        return 0
    if t.startswith(BREADTH_PREFIXES):
        from api.services import breadth_custom_series as bcs
        words = (bcs.catalog().get(t) or "").lower()
        return -1 if any(w in words for w in (" low", "declin", "down", "new low")) else 1
    if t.startswith(("INDEX:", "CRYPTO:")):
        return 1
    if ":" in t:
        return 0
    return 1                                         # a stock / ETF / fund price: up is risk-on


def col_lean(key: str) -> int:
    bull = (_monitor_bull().get(key) or {}).get("bull")
    return 1 if bull == "high" else -1 if bull == "low" else 0


def expr_lean(e: dict) -> int:
    (k, v), = e.items()
    if k == "num":
        return 0
    if k == "series":
        return series_lean(v)
    if k == "col":
        return col_lean(v) if not v.startswith("custom:") else 0
    a, b = v
    if k == "add":
        return expr_lean(a) + expr_lean(b)
    if k in ("sub", "div"):
        if k == "div" and "num" in b:
            return expr_lean(a) * (1 if b["num"] >= 0 else -1)
        return expr_lean(a) - expr_lean(b)
    # mul: a constant scales (a negative one flips); two readings lean together
    if "num" in a:
        return expr_lean(b) * (1 if a["num"] >= 0 else -1)
    if "num" in b:
        return expr_lean(a) * (1 if b["num"] >= 0 else -1)
    return expr_lean(a) + expr_lean(b)


def _over_flip(over: Optional[dict]) -> int:
    """A count of days BELOW a level ("streak": ["<", X], "days": [N, "<", X]) reads the other way up."""
    if not over:
        return 1
    (k, v), = over.items()
    op = v[0] if k == "streak" else v[1] if k == "days" else None
    return -1 if op in ("<", "<=") else 1


def shade_of(rule: dict) -> dict:
    """{"tone": "higher"|"lower"|"neutral", "window": int|None, "floors": dict|None} for a validated rule."""
    from api.services import breadth_custom as bc
    series = bc.formula_series(rule)
    window = OUTSIDE_WINDOW if series else None
    floors = None
    if rule.get("better") in bc.BETTER:
        tone = rule["better"]
    elif rule.get("measure") == "formula":
        lean = expr_lean(rule["expr"]) * _over_flip(rule.get("over"))
        tone = "higher" if lean > 0 else "lower" if lean < 0 else "neutral"
    else:
        tone = bc.better_of(rule)
    if rule.get("measure") == "formula" and not rule.get("over") and "series" in rule["expr"]:
        floors = FLOORS.get(rule["expr"]["series"])
    return {"tone": tone, "window": window, "floors": floors}
