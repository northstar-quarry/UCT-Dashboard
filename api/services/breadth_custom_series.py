"""(owner 2026-12-10, step 5) OUTSIDE DATA IN A CUSTOM COLUMN: any series UCT already serves as daily bars.

A formula column may read `{"series": "<TICKER>"}`: that series' daily close on each session. Anything
`/api/bars/<TICKER>` (or, for an economic release, `/api/econ/bars/ECON:<SYMBOL>`) serves, with the same point-in-time
rules as a chart formula's `sym(<TICKER>, close)`:

  * any stock / ETF / index: sector ETFs (XLK …), TLT, UUP, GLD, USO, HYG, INDEX:SPX …;
  * UCT's FRED list (FRED:DGS10, FRED:BAMLH0A0HYM2 …), each value from the session after it was public;
  * the economic releases members see (ECON:USCPIYOY …), from their release day;
  * the Market Indicators library: COT positioning (COT:ES:LARGE …), Cboe volatility (CBOE:VIX3M, CBOE:SKEW …),
    AAII / NAAIM, exchange breadth, McClellan;
  * UCT's sector / industry / theme breadth reads (SECTOR:A50 …), crypto (CRYPTO:BTCUSD).

The ONE catalog of non-stock names is the formula data vocabulary (`formulaDataReadsUct.json`, generated from the
registries by `formula_data_reads_uct.py`), so a name a chart formula can read, a column can read. Refused: a member's
own series (`MY:`), and a screener column or own-sector read on a chart's symbol (`SCR:`, `SECTOR:` …), which have
no meaning without a chart.

`closes(ticker)` → {"YYYY-MM-DD": close}; cached per ticker for a few minutes (every member's columns share it).
"""
from __future__ import annotations

import json
import re
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]
CATALOG = ROOT / "app" / "src" / "components" / "chart" / "engine" / "ast" / "formulaDataReadsUct.json"
STOCK = re.compile(r"[A-Z]{1,5}(?:\.[A-Z])?")
REFUSED_PREFIXES = ("MY:", "SCR:", "SECTOR:", "INDUSTRY:", "THEME:")   # read on a chart's symbol
BARS = 7000                      # ~28 years of sessions: every series' whole history
TTL_S = 600
MAX_SERIES = 4                   # distinct series one formula reads
_ET = ZoneInfo("America/New_York")

_cat_lock = threading.Lock()
_catalog: Optional[dict] = None
_cache: dict = {}
_cache_lock = threading.Lock()


def catalog() -> dict:
    """{ticker: words} for every non-stock series a formula may read (the generated vocabulary)."""
    global _catalog
    with _cat_lock:
        if _catalog is None:
            try:
                d = json.loads(CATALOG.read_text(encoding="utf-8"))
                reads = d.get("reads", d) if isinstance(d, dict) else d
                _catalog = {r["ticker"]: str(r.get("words") or "") for r in reads
                            if isinstance(r, dict) and isinstance(r.get("ticker"), str)
                            and not r["ticker"].startswith(REFUSED_PREFIXES)}
            except Exception as e:  # noqa: BLE001 - no catalog: stocks / ETFs still work
                print(f"[breadth_custom_series] catalog unreadable: {e}")
                _catalog = {}
        return _catalog


def normalize(ticker) -> Optional[str]:
    """The canonical name of a readable series, or None."""
    if not isinstance(ticker, str):
        return None
    t = ticker.strip().upper()
    if t.startswith("$"):
        t = t[1:]
    if not t or len(t) > 40 or t.startswith(REFUSED_PREFIXES):
        return None
    if STOCK.fullmatch(t) or t in catalog():
        return t
    if t.startswith(("INDEX:", "CRYPTO:", "FRED:", "ECON:")) and re.fullmatch(r"[A-Z]+:[A-Z0-9_.]{1,30}", t):
        return t                 # served by name; an id UCT does not hold answers empty (and is said so)
    return None


def _day(t) -> Optional[str]:
    if isinstance(t, str):
        return t[:10] if re.fullmatch(r"\d{4}-\d{2}-\d{2}.*", t) else None
    if isinstance(t, (int, float)) and t > 0:
        sec = t / 1000.0 if t > 1e11 else float(t)
        return datetime.fromtimestamp(sec, tz=timezone.utc).astimezone(_ET).date().isoformat()
    return None


def _body(resp) -> dict:
    """A bars builder's answer (a dict, or a JSON / payload response) as a dict."""
    if isinstance(resp, dict):
        return resp
    payload = getattr(resp, "payload", None)
    if isinstance(payload, dict):
        return payload
    body = getattr(resp, "body", None)
    if isinstance(body, (bytes, bytearray)) and body:
        try:
            return json.loads(body)
        except Exception:  # noqa: BLE001
            return {}
    return {}


def _fetch(ticker: str) -> dict:
    """The series' daily bars from the same builders `/api/bars` uses, point in time."""
    if ticker.startswith("ECON:"):
        from api.services.econ import formula_bars
        return _body(formula_bars.build_bars(ticker, "D", BARS))
    from api.routers import bars as B
    fam, t = B.serve_family(ticker, local=False)
    if fam in ("unserved", "theme_index", "member", "screener"):
        return {}
    if fam == "fred":
        return _body(B._fred_response(t, "D", BARS))
    if fam == "universe":
        return _body(B._universe_response(t, "D", BARS))
    if fam == "breadth_published":
        return _body(B._breadth_published_response(t, "D", BARS))
    if fam == "crypto":
        from api.routers import crypto
        return _body(crypto.pair_bars_response(t, "D", BARS))
    return _body(B.serve_bars(t, "D", BARS))


def closes(ticker: str) -> dict:
    """{"YYYY-MM-DD": close} for a normalized ticker; {} when UCT holds nothing for it."""
    now = time.monotonic()
    with _cache_lock:
        hit = _cache.get(ticker)
        if hit and now - hit[0] < TTL_S:
            return hit[1]
    out: dict = {}
    try:
        for b in _fetch(ticker).get("bars") or []:
            d, c = _day(b.get("t") if isinstance(b, dict) else None), b.get("c") if isinstance(b, dict) else None
            if d and isinstance(c, (int, float)) and not isinstance(c, bool) and c == c:
                out[d] = float(c)
    except Exception as e:  # noqa: BLE001 - a series that fails reads as no value, never breaks the column
        print(f"[breadth_custom_series] {ticker} failed: {e}")
    with _cache_lock:
        _cache[ticker] = (now, out)
    return out


def for_rule(rule: dict) -> dict:
    """{"series:<T>": {date: close}} for every series a formula reads."""
    from api.services import breadth_custom as bc
    return {f"series:{t}": closes(t) for t in bc.formula_series(rule)}


def reset_for_tests() -> None:
    global _catalog
    with _cache_lock:
        _cache.clear()
    with _cat_lock:
        _catalog = None
