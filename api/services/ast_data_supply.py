"""⭐⭐ E106 Unit 8 + C9 (2026-11-29) -- THE SERVER'S SUPPLY OF UCT DATA READS: THE PYTHON TWIN OF THE CHART'S.

A formula reads UCT's own data as ``sym('<ticker>', close)`` (the vocabulary, ``engine/ast/formulaDataReads*.json``).
The member's chart places each read point in time from its own supplies; until this module the server lanes (alerts,
the silent-alert diagnosis, scans, screen backtests) were handed none of them and refused every read by name
(``ast_interpret._assert_sym_placement``). This module hands them the SAME series the chart reads, placed by the SAME
rules, so an alert computes the value the member's chart draws on the same bars.

THE TWO SUPPLIES, EACH A PORT OF THE CHART'S
  ``bars`` venue (UCT breadth / regime / sentiment, the Market Indicators library: COT, Cboe volatility, AAII / NAAIM,
    exchange breadth, McClellan). The chart reads ``/api/bars/<ticker>`` (``secondaryBars.js::_read``), whose answer is
    built by ``breadth_symbols.build_breadth_bars`` / ``market_indicators.series.build_bars``; this module calls those
    same builders, so the rows are the rows. Each answer's ``freshness`` block (``data_freshness.block``) rides the
    series (``otherSymbols.js::dataFreshnessRecordOf`` / ``markDataFreshness``): a bar dated on or after ``lateFrom``
    is WITHHELD (``ast_interpret.sym_alignment_mask``, the port of ``interpret.js::symAlignmentMasks``' late arm), so a
    feed that stopped never fires an alert off its last value.
  ``@event`` venue, the UCT fields of the financial door (the options log's ATM IV and front straddle, the market
    tide, FINRA short interest / days to cover / short volume ratio). The chart reads the financial document
    ``/api/pine/financial/<symbol>`` (``pine_financial.read``) and places one field on its bars
    (``pineFinancial.js::placeFinancial``, through ``otherSymbols.js::financialDecision``); ``place_financial`` below is
    that function, line for line, for the reads a formula spells (``-D0``: daily period, ``gaps_off``).

HELD EQUAL BY GENERATED FIXTURES: ``tests/fixtures/ast/unit8_server_families_parity.json`` is written by the browser
engine itself (``app/src/components/chart/engine/serverFamiliesParity.test.js``, ``WRITE_UNIT8_PARITY=1``) and read
back by ``tests/test_ast_data_supply.py``: one case per family, the chart's column and this lane's, exact.

  ⭐⭐ COMPANY FILINGS (2026-11-30): the financial door's filing fields (``EV-F<code>-Q0`` / ``T0`` / ``Y0`` and the lag
    forms ``QB1..QB8`` / ``TB1..TB8`` / ``YB1..YB3``: revenue, diluted EPS, net income, ...) are read from the SAME
    document and placed by the SAME function: each figure lands on the first session whose close is at or after its
    FILING's public instant (``knownFrom``), never its period end. A lag form is ``lag_financial_field`` first, the port
    of ``pineFinancial.js::lagFinancialField``: a point reads the figure ``k`` periods before ITS OWN period, matched by
    period end, among points published no later than itself (a later restatement never rewrites a drawn bar). Held
    equal to the chart's lane on the real-filings fixtures: ``tests/test_ast_data_supply_filings.py`` writes the
    server's columns (``app/src/components/chart/engine/serverFilingsParity.json``) and
    ``serverFilingsParity.test.js`` holds the chart's ``financialDecision`` to them, bar for bar.

WHAT STAYS REFUSED, BY NAME (``lane_refusal``): every vocabulary read outside ``SERVER_BARS_FAMILIES`` and
``server_financial_fields()`` (earnings, dividends, splits, the USI breadth spellings, and the families other lanes are
adding); any read on a timeframe other than the daily one (the chart serves weekly for some, a later unit); and in a
universe sweep (scans, screen backtests) every financial-door read, company filings included, whose documents a sweep
would read once per symbol of the universe (``is_sweepable``).
"""
from __future__ import annotations

import calendar
import re
import threading
import time
from datetime import date
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

#: The vocabulary families of the ``bars`` venue the server supplies (``formula_data_reads_uct.derive``'s families).
SERVER_BARS_FAMILIES = frozenset(("uct_breadth", "mi_positioning", "mi_volatility", "mi_sentiment", "mi_breadth",
                                  "mi_mcclellan"))
#: The financial door's stores whose fields the server supplies (``pineDataCatalog.json``, ``financial.fields[*].store``).
#: ``FILINGS_STORE`` names the company filing fields: a catalog field with no ``store`` of its own, read from the
#: point-in-time fundamentals store (``pine_financial.build_fields``).
FILINGS_STORE = "company_filings"
SERVER_FINANCIAL_STORES = frozenset(("iv_history", "options_straddle", "market_tide", "short_data", FILINGS_STORE))
#: The chart timeframes this lane supplies a read on.
SERVER_TIMEFRAMES = ("D",)
#: Rows asked of a ``bars`` venue builder (the chart's own secondary window is the same order).
BARS_WANT = 5000

#: The refusal codes this module names.
NOT_ON_SERVER = "data-read:not-on-server"
TIMEFRAME = "data-read:timeframe"
UNAVAILABLE = "data-read:unavailable"
SWEEP = "data-read:per-symbol-in-sweep"

_ISO = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_EPOCH_ORDINAL = date(1970, 1, 1).toordinal()
_FIN_TICKER = re.compile(r"^EV-F([A-Z]{2})-([QTYHD][01]|X[SCAP]|[QT]B[1-8]|YB[1-3])$")
#: ``pineFinancial.js::LAG_FORM`` / ``LAG_MONTHS``: the lag form's period letter and depth, and the months between periods.
_LAG_FORM = re.compile(r"^([QT])B([1-8])$|^(Y)B([1-3])$")
_LAG_MONTHS = {"Q": 3, "T": 3, "Y": 12}
#: ``pineFinancial.js::MATCH_DAYS``: fiscal periods end on varying days (52/53-week years).
MATCH_DAYS = 20


class DataSeries(list):
    """A supplied UCT data series: the rows, plus what the chart marks on its own copy (``interpret.js``'s non-enumerable
    keys). ``freshness`` -- ``SERIES_FRESHNESS`` (``{ticker, family, words, rule, lastUpdated, historyBegins, nextDue,
    lateFrom}``); ``unknown_before_first`` -- ``SERIES_UNKNOWN_BEFORE_FIRST`` (a placed financial read: a chart bar
    before its first row is unknown, never ``na``); ``record`` -- what it was placed from, for the member's sentence."""

    freshness: Optional[dict] = None
    unknown_before_first: bool = False
    record: Optional[dict] = None


# ─── the vocabulary, read ────────────────────────────────────────────────────────────────────────────────────────────

def _reads() -> Dict[str, dict]:
    from api.services import ast_interpret
    return ast_interpret._formula_data_reads()


def read_of(ticker: Any) -> Optional[dict]:
    """The vocabulary entry for ``ticker`` (upper-cased), or None when it is not a data read."""
    return _reads().get(str(ticker or "").strip().upper())


_FIN_FIELDS: Optional[Dict[str, str]] = None


def server_financial_fields() -> Dict[str, str]:
    """``{field id: store}`` for every financial-door field the server supplies, read from the catalog."""
    global _FIN_FIELDS
    if _FIN_FIELDS is None:
        from api.services import pine_data_catalog as cat
        fields = cat.families(None)["financial"].get("fields") or {}
        out = {}
        for fid, spec in fields.items():
            if fid.startswith("_") or not isinstance(spec, dict):
                continue
            # a field with no store of its own is a company filing figure (``pine_financial.build_fields``)
            store = spec.get("store") or (FILINGS_STORE if not spec.get("formulaOnly") else None)
            if store in SERVER_FINANCIAL_STORES:
                out[fid] = store
        _FIN_FIELDS = out
    return _FIN_FIELDS


def financial_read_of(ticker: Any) -> Optional[dict]:
    """``{field, period, gaps, store, lag, lagMonths}`` for a financial-door read the server supplies, or None.
    The ticker shape is ``pineFinancial.js::FINANCIAL_TICKER``'s; ``gaps`` is its ``m[2][1] === '1'``; ``lag`` and
    ``lagMonths`` its ``LAG_FORM`` (None for a period's own read). A UCT store's field is read on its daily period
    (``-D0``); a company filing figure on the period the vocabulary names (``FQ``, ``TTM``, ``FY``), lag forms included."""
    r = read_of(ticker)
    if not r or r.get("family") != "financial":
        return None
    m = _FIN_TICKER.match(str(ticker).strip().upper())
    if not m or m.group(2).startswith("X"):
        return None
    field = r.get("field")
    store = server_financial_fields().get(field)
    if not store:
        return None
    form = m.group(2)
    if (form[0] == "D") != (store != FILINGS_STORE):
        return None
    lag_m = _LAG_FORM.match(form)
    lag = int(lag_m.group(2) or lag_m.group(4)) if lag_m else None
    lag_months = _LAG_MONTHS[lag_m.group(1) or lag_m.group(3)] if lag_m else None
    return {"field": field, "period": r.get("period") or "D", "gaps": (not lag_m) and form[1] == "1", "store": store,
            "lag": lag, "lagMonths": lag_months}


def is_server_read(ticker: Any) -> bool:
    """Does the server supply this vocabulary read (on a daily chart)?"""
    r = read_of(ticker)
    if not r:
        return False
    if r.get("venue") == "bars":
        return r.get("family") in SERVER_BARS_FAMILIES
    return financial_read_of(ticker) is not None


def is_sweepable(ticker: Any) -> bool:
    """Can a universe sweep (a scan, a screen backtest) read this server read? Only UCT's own ``bars`` venue series: one
    series for the whole market, loaded once per sweep. A financial-door read is placed from one document per symbol
    (the market tide too: it rides each symbol's document), which a sweep would read for every symbol of the universe."""
    r = read_of(ticker)
    return bool(r and r.get("venue") == "bars" and r.get("family") in SERVER_BARS_FAMILIES)


def data_reads_in(tickers: Sequence[str]) -> Tuple[str, ...]:
    """The tickers of ``tickers`` that are vocabulary reads."""
    reads = _reads()
    return tuple(t for t in tickers if str(t).strip().upper() in reads)


def lane_refusal(ticker: Any, tf: Any = None, *, sweep: bool = False) -> Optional[Tuple[str, str]]:
    """``(code, sentence)`` when the server cannot supply ``ticker`` here, or None. ``tf``: the lane's timeframe, or
    None when it is not known yet (admission); ``sweep``: a universe sweep (scans, screen backtests)."""
    t = str(ticker or "").strip().upper()
    r = read_of(t)
    if not r:
        return None
    what = "`sym('%s', close)` is %s" % (t, r.get("words") or "UCT data")
    if not is_server_read(t):
        return (NOT_ON_SERVER, "%s, which the chart computes from UCT's own data; alerts, scans and backtests do not "
                               "read it yet, so this answers nothing rather than a value nobody measured" % what)
    if tf is not None and str(tf).strip().upper() not in SERVER_TIMEFRAMES and str(tf).strip().upper() != "1D":
        return (TIMEFRAME, "%s; alerts, scans and backtests read it on a daily chart only (asked on `%s`), so this "
                           "answers nothing there rather than a value placed on bars nobody checked" % (what, tf))
    if sweep and not is_sweepable(t):
        return (SWEEP, "%s, placed from one document per symbol; a scan or a screen backtest would read it for every "
                       "symbol of the universe, so a sweep does not read it yet (an alert on one symbol does)" % what)
    return None


# ─── the bars venue ──────────────────────────────────────────────────────────────────────────────────────────────────

_CACHE_TTL_S = 20.0
_CACHE_MAX = 128
_CACHE: Dict[tuple, tuple] = {}
_LOCK = threading.Lock()


def _cached(key: tuple, build):
    now = time.monotonic()
    with _LOCK:
        hit = _CACHE.get(key)
        if hit is not None and now - hit[0] < _CACHE_TTL_S:
            return hit[1]
    value = build()
    with _LOCK:
        if len(_CACHE) >= _CACHE_MAX:
            _CACHE.clear()
        _CACHE[key] = (now, value)
    return value


def clear_cache() -> None:
    with _LOCK:
        _CACHE.clear()


def bars_payload(ticker: str) -> dict:
    """The ``/api/bars/<ticker>`` answer (daily) for a ``bars`` venue read, from the route's own builders."""
    t = str(ticker).strip().upper()

    def build() -> dict:
        from api.services import breadth_symbols
        if breadth_symbols.is_breadth_symbol(t):
            return breadth_symbols.build_breadth_bars(t, "D", BARS_WANT) or {}
        from api.services.market_indicators import registry, series
        if registry.is_market_indicator(t):
            return series.build_bars(t, "D", BARS_WANT) or {}
        return {}
    return _cached(("bars", t), build)


def freshness_record_of(ticker: str, payload: Mapping[str, Any]) -> Optional[dict]:
    """The port of ``otherSymbols.js::dataFreshnessRecordOf``: the payload's ``freshness`` block with the read's words,
    or None. ⛔ A block whose days cannot be read is no record: no late bar is decided from a guess."""
    f = payload.get("freshness") if isinstance(payload, Mapping) else None
    if not isinstance(f, Mapping):
        return None
    if not _ISO.match(str(f.get("lateFrom") or "")) or not _ISO.match(str(f.get("lastUpdated") or "")):
        return None
    t = str(ticker).strip().upper()
    r = read_of(t) or {}
    return {"ticker": t, "family": r.get("family"), "words": r.get("words"), "rule": f.get("rule") or None,
            "lastUpdated": f["lastUpdated"],
            "historyBegins": f.get("historyBegins") if _ISO.match(str(f.get("historyBegins") or "")) else None,
            "nextDue": f.get("nextDue") if _ISO.match(str(f.get("nextDue") or "")) else None,
            "lateFrom": f["lateFrom"]}


def _key_like(iso: str, sample: Any) -> Any:
    """``iso`` (a row's ``YYYY-MM-DD``) spelled as the chart bars key a day (``sample``: one chart bar's ``t``), so
    ``sym``'s exact-``t`` alignment holds: the store's ``YYYYMMDD`` int, or the chart's ISO string."""
    if isinstance(sample, bool):
        return None
    if isinstance(sample, int):
        return int(iso.replace("-", ""))
    if isinstance(sample, str) and len(sample) == 8 and sample.isdigit():
        return iso.replace("-", "")
    if isinstance(sample, str) and _ISO.match(sample[:10]):
        return iso
    return None


def bars_series(ticker: str, bars: Sequence[Mapping[str, Any]], payload: Optional[Mapping[str, Any]] = None):
    """A ``bars`` venue read's series keyed as ``bars`` key a day, marked with its freshness, or ``(code, sentence)``."""
    from api.services.ast_interpret import _iso_day
    t = str(ticker).strip().upper()
    payload = bars_payload(t) if payload is None else payload
    rows = payload.get("bars") if isinstance(payload, Mapping) else None
    if not isinstance(rows, list) or not rows:
        return (UNAVAILABLE, "`sym('%s', close)` reads %s, and UCT holds no rows for it just now, so this answers "
                             "nothing rather than a value nobody measured" % (t, (read_of(t) or {}).get("words")))
    sample = next((b.get("t") for b in bars if isinstance(b, Mapping)), None)
    out = DataSeries()
    for row in rows:
        if not isinstance(row, Mapping):
            continue
        iso = _iso_day(row.get("t"))
        key = _key_like(iso, sample) if iso else None
        if key is None:
            continue
        out.append({"t": key, "o": row.get("o"), "h": row.get("h"), "l": row.get("l"), "c": row.get("c"),
                    "v": row.get("v")})
    out.freshness = freshness_record_of(t, payload)
    return out


# ─── the financial door ──────────────────────────────────────────────────────────────────────────────────────────────

def _first_where(n: int, pick) -> int:
    """``pineFinancial.js::firstWhere``: the first index in ``[0, n)`` where ``pick`` holds (a binary search)."""
    lo, hi = 0, n
    while lo < hi:
        mid = (lo + hi) >> 1
        if pick(mid):
            hi = mid
        else:
            lo = mid + 1
    return lo


def _finite(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and v not in (float("inf"), float("-inf"))


def _day_num(iso: str) -> int:
    """``pineFinancial.js::dayNum``: days since 1970-01-01 of an ISO day."""
    return date.fromisoformat(str(iso)[:10]).toordinal() - _EPOCH_ORDINAL


def _months_before(iso: str, months: int) -> str:
    """``pineFinancial.js::monthsBefore``: the same day of the month ``months`` earlier, clamped to that month's end."""
    d = date.fromisoformat(str(iso)[:10])
    y, mo = divmod(d.year * 12 + (d.month - 1) - months, 12)
    return date(y, mo + 1, min(d.day, calendar.monthrange(y, mo + 1)[1])).isoformat()


def lag_financial_field(field: Mapping[str, Any], lag: int, months: int = 3) -> dict:
    """⭐⭐ THE PORT OF ``pineFinancial.js::lagFinancialField``, line for line: each point of the field (one per filing,
    in publication order) carries the figure for the fiscal period ``months * lag`` months before ITS OWN period, as
    UCT held it AT THAT POINT'S publication: the newest point published no later (``publicAt``), holding a number, whose
    period ends within ``MATCH_DAYS`` of that date. Matched by PERIOD END, never by counting points (an amended filing
    is one more point for the same period). A period UCT did not hold is a gap (``v`` None, ``staleFrom`` None)."""
    raw = field.get("points") if isinstance(field.get("points"), list) else []
    pts = [p for p in raw if isinstance(p, Mapping) and isinstance(p.get("periodEnd"), str) and _ISO.match(p["periodEnd"])]
    out = []
    for p in pts:
        target = _day_num(_months_before(p["periodEnd"], months * lag))
        best = None
        for q in pts:
            if not _finite(q.get("v")):
                continue
            if not (_finite(q.get("publicAt")) and _finite(p.get("publicAt")) and q["publicAt"] <= p["publicAt"]):
                continue
            if abs(_day_num(q["periodEnd"]) - target) > MATCH_DAYS:
                continue
            if best is None or q["publicAt"] >= best["publicAt"]:
                best = q
        v = best["v"] if best is not None else None
        out.append({**p, "v": v, "method": "gap" if v is None else p.get("method"),
                    "staleFrom": None if v is None else p.get("staleFrom"),
                    "lagPeriodEnd": best["periodEnd"] if best is not None else None})
    return {**field, "points": out}


def place_financial(field: Mapping[str, Any], bars: Sequence[Mapping[str, Any]], gaps: bool = False) -> dict:
    """⭐⭐ THE PORT OF ``pineFinancial.js::placeFinancial`` on a DAILY chart (each bar's session opens and closes on its
    own day): ``{series, from, unknown}`` (rows keyed by the chart bars' own ``t``, from the bar after the chart's last
    UNKNOWN bar on), or ``{why}`` when a bar's day cannot be read. A bar is UNKNOWN before the first figure lands, when
    the figure in force is a GAP (``v`` null), or when its session is on or after the figure's ``staleFrom``."""
    from api.services.ast_interpret import _iso_day
    days: List[str] = []
    for b in bars:
        d = _iso_day(b.get("t")) if isinstance(b, Mapping) else None
        if not d:
            return {"why": "a chart bar's date cannot be read"}
        days.append(d)
    n = len(days)
    pts = [p for p in (field.get("points") if isinstance(field.get("points"), list) else [])
           if isinstance(p, Mapping) and isinstance(p.get("knownFrom"), str) and _ISO.match(p["knownFrom"])]
    landed = [-1] * n
    for k, p in enumerate(pts):
        i = _first_where(n, lambda j, kf=p["knownFrom"]: days[j] >= kf)
        if i < n:
            landed[i] = k
    vals: List[Any] = [None] * n
    cur = -1
    last = -1
    unknown = None
    for i in range(n):
        stepped = landed[i] >= 0 and (i > 0 or pts[landed[i]]["knownFrom"] >= days[0])
        if landed[i] >= 0:
            cur = landed[i]
        p = pts[cur] if cur >= 0 else None
        known = p is not None and _finite(p.get("v"))
        why = None
        if p is None:
            why = "before"
        elif (stepped and not known) if gaps else (not known):
            why = "gap"
        elif (not gaps and isinstance(p.get("staleFrom"), str) and _ISO.match(p["staleFrom"])
              and days[i] >= p["staleFrom"]):
            why = "stale"
        if why:
            last = i
            unknown = {"why": why, "day": days[i]}
            continue
        vals[i] = float("nan") if (gaps and not stepped) else p["v"]
    start = last + 1
    series = DataSeries({"t": bars[i]["t"], "o": vals[i], "h": vals[i], "l": vals[i], "c": vals[i], "v": 0}
                        for i in range(start, n))
    return {"series": series, "from": start, "unknown": unknown}


def financial_document(symbol: str) -> Optional[dict]:
    """The financial document the chart reads for ``symbol`` (``pine_financial.read``: a held copy, never a store read
    on this thread; a miss queues ONE refresh and answers ``pending``)."""
    from api.services import pine_financial
    if pine_financial.stage() == "off":
        return None
    return pine_financial.read(str(symbol).strip().upper())


def financial_series(ticker: str, bars: Sequence[Mapping[str, Any]], symbol: Optional[str],
                     doc: Optional[Mapping[str, Any]] = None):
    """The port of ``otherSymbols.js::financialDecision`` for a server financial read: the placed, marked series, or
    ``(code, sentence)`` (a document not in hand, a field the store does not yield, a bar that cannot be placed)."""
    t = str(ticker).strip().upper()
    read = financial_read_of(t)
    words = (read_of(t) or {}).get("words")
    if read is None:
        return lane_refusal(t) or (NOT_ON_SERVER, "`sym('%s', close)` is not a read the server supplies" % t)
    if doc is None:
        if not symbol:
            return (UNAVAILABLE, "`sym('%s', close)` reads %s for the chart's own symbol, and this run names no "
                                 "symbol, so it answers nothing" % (t, words))
        doc = _cached(("fin", str(symbol).strip().upper()), lambda: financial_document(symbol))
    if not isinstance(doc, Mapping) or doc.get("state") != "ready":
        return (UNAVAILABLE, "UCT is gathering %s's figures for `sym('%s', close)`; until they land this answers "
                             "nothing rather than a value nobody measured" % (symbol or "this symbol", t))
    if doc.get("familyState") == "refused":
        return (UNAVAILABLE, "%s is not available on this server (the family is refused), so this answers nothing" % t)
    if read["store"] == FILINGS_STORE and doc.get("familyState") == "none":
        # the chart's words (``otherSymbols.js::financialDecision``, ``FINANCIAL_NONE``)
        return (UNAVAILABLE, "UCT holds no figures from company filings for %s (it reads US company filings; a fund or "
                             "a company filing in another format has none there), so `sym('%s', close)` answers "
                             "nothing" % (symbol or "this symbol", t))
    if symbol and isinstance(doc.get("symbol"), str) and doc["symbol"].strip().upper() != str(symbol).strip().upper():
        return (UNAVAILABLE, "the figures in hand are another symbol's, so `sym('%s', close)` answers nothing" % t)
    fields = doc.get("fields") if isinstance(doc.get("fields"), Mapping) else {}
    field = fields.get("%s:%s" % (read["field"], read["period"]))
    if isinstance(field, Mapping) and field.get("state") == "withheld":
        # the chart's words (``otherSymbols.js::financialDecision``, ``FINANCIAL_WITHHELD``)
        return (UNAVAILABLE, "%s's split history could not be verified, so UCT withholds its per-share figures and "
                             "share counts, and `sym('%s', close)` answers nothing" % (symbol or "this symbol", t))
    if not isinstance(field, Mapping) or field.get("state") != "ok" or not isinstance(field.get("points"), list):
        state = field.get("state") if isinstance(field, Mapping) else "unread"
        return (UNAVAILABLE, "UCT holds no `%s` for %s just now (%s), so `sym('%s', close)` answers nothing"
                % (read["field"], symbol or "this symbol", state, t))
    if read.get("lag"):
        # ⭐⭐ a lag form reads the figure k periods before the latest one, point in time (``lag_financial_field``)
        field = lag_financial_field(field, read["lag"], read["lagMonths"])
    placed = place_financial(field, bars, read["gaps"])
    if "why" in placed:
        return (UNAVAILABLE, "`sym('%s', close)` cannot be placed: %s" % (t, placed["why"]))
    series = placed["series"]
    series.unknown_before_first = True
    series.record = {"ticker": t, "family": "financial", "field": read["field"], "period": read["period"],
                     "knownFrom": field.get("knownFrom"), "unknown": placed["unknown"]}
    return series


# ─── the one entry point ─────────────────────────────────────────────────────────────────────────────────────────────

def supply(tickers: Sequence[str], bars: Sequence[Mapping[str, Any]], *, tf: Any, symbol: Optional[str] = None,
           sweep: bool = False) -> Tuple[Dict[str, DataSeries], Dict[str, Tuple[str, str]]]:
    """``(symbols, refused)`` for the vocabulary reads ``tickers`` on ``bars``: ``symbols[ticker]`` the series the
    evaluator aligns (``opts["symbols"]``), ``refused[ticker]`` ``(code, sentence)`` for each read it cannot supply."""
    symbols: Dict[str, DataSeries] = {}
    refused: Dict[str, Tuple[str, str]] = {}
    for ticker in tickers:
        t = str(ticker).strip().upper()
        why = lane_refusal(t, tf if tf is not None else "", sweep=sweep)
        if why:
            refused[t] = why
            continue
        r = read_of(t) or {}
        got = bars_series(t, bars) if r.get("venue") == "bars" else financial_series(t, bars, symbol)
        if isinstance(got, tuple):
            refused[t] = got
        else:
            symbols[t] = got
    return symbols, refused


def late_sentence(series: Any, bars: Sequence[Mapping[str, Any]]) -> Optional[str]:
    """The member's words (``interpret.js::dataLateSentence``) when the newest of ``bars`` is on or after the series'
    ``lateFrom``, or None: the alert stays silent because the feed is late, never because the market moved."""
    from api.services.ast_interpret import _iso_day
    r = getattr(series, "freshness", None)
    if not isinstance(r, Mapping) or not bars:
        return None
    day = _iso_day(bars[-1].get("t")) if isinstance(bars[-1], Mapping) else None
    if day is None or day < r["lateFrom"]:
        return None
    what = "%s (`%s`)" % (r.get("words"), r.get("ticker")) if r.get("words") else "`%s`" % r.get("ticker")
    return ("Not computed from %s: %s last updated %s, and its next update was due by %s. UCT has not received it, "
            "so the values this indicator reads from it there are withheld, never computed from the last one as if "
            "it were current." % (r["lateFrom"], what, r.get("lastUpdated"), r.get("nextDue") or "an earlier day"))
