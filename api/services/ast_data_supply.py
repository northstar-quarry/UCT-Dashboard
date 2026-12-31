"""⭐⭐ E106 Unit 8 + C9 (2026-11-29) -- THE SERVER'S SUPPLY OF UCT DATA READS: THE PYTHON TWIN OF THE CHART'S.

A formula reads UCT's own data as ``sym('<ticker>', close)`` (the vocabulary, ``engine/ast/formulaDataReads*.json``).
The member's chart places each read point in time from its own supplies; until this module the server lanes (alerts,
the silent-alert diagnosis, scans, screen backtests) were handed none of them and refused every read by name
(``ast_interpret._assert_sym_placement``). This module hands them the SAME series the chart reads, placed by the SAME
rules, so an alert computes the value the member's chart draws on the same bars.

THE TWO SUPPLIES, EACH A PORT OF THE CHART'S
  ``bars`` venue (UCT breadth / regime / sentiment, the Market Indicators library: COT, Cboe volatility, AAII / NAAIM,
    exchange breadth, McClellan; and since 2026-12-27 the Breadth Library, UCT's economic series and FRED). The chart
    reads ``/api/bars/<ticker>`` (``secondaryBars.js::_read``); this module asks that route which family it serves the
    ticker from (``bars.serve_family``) and reads that family's ONE producer (``bars.formula_read_payload``), so the
    rows are the rows. (Until 2026-12-28 one exception, behind ``UCT_BREADTH_AS_PUBLISHED``, now on:) a UCT breadth series was
    still read as reconstructed, which is not the published series the chart draws. Each answer's ``freshness`` block (``data_freshness.block``) rides the
    series (``otherSymbols.js::dataFreshnessRecordOf`` / ``markDataFreshness``): a bar dated on or after ``lateFrom``
    is WITHHELD (``ast_interpret.sym_alignment_mask``, the port of ``interpret.js::symAlignmentMasks``' late arm), so a
    feed that stopped never fires an alert off its last value.
  ``@event`` venue, the UCT fields of the financial door: EVERY field the catalog serves the chart, since 2026-12-27
    (the options log's ATM IV and front straddle, the market tide, FINRA short interest; and RS Rating, the gamma
    levels and their daily record, dark pool, analysts, insiders, 13F, each earnings report and the reports before it,
    open interest, Treasury yields, UCT 20 membership, UCT's exposure ...). The chart reads the financial document
    ``/api/pine/financial/<symbol>`` (``pine_financial.read``) and places one field on its bars
    (``pineFinancial.js::placeFinancial``, through ``otherSymbols.js::financialDecision``); ``place_financial`` below is
    that function, line for line, for the reads a formula spells (``-D0``: daily period, ``gaps_off``), with the
    chart's own steps before and after it (``report_lag_field``, ``derive_report_field``, ``derive_days_since``).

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

  ⭐⭐ THE SWEEPS READ THEM TOO (2026-11-30): UCT's evening record (``universe_pit``) is served to every lane, its
    volume breadth (``VOL:*``) as one market series and its sector / industry / theme reads (``SECTOR:ETF`` ...) on the
    chart's own symbol (``SECTOR:ETF@<symbol>``, the route's own ``build_bars``). A universe sweep (scans, screen
    backtests) places the per-symbol ones on each symbol's own bars (``SweepSupply``): a company's filings from the copy
    UCT ALREADY HOLDS (``pine_financial.held``: never gathered for the sweep, a symbol without one is that row's named
    refusal ``NOT_HELD``, counted), cut at the first session the copy cannot speak for (``held_through``); the record's
    reads through one ``universe_pit.SweepReader`` per sweep. Held equal to the alert lane and to the chart's parity
    fixture on the #3491 filings by ``tests/test_sweep_reads_everything.py``.

WHAT STAYS REFUSED, BY NAME (``lane_refusal`` / ``sweep_refusal``): every vocabulary read outside the families above and
``server_financial_fields()`` and the five event reads (the USI breadth spellings, whose door is staged by role; a
crypto pair, served only to a caller its switch admits); any read on a timeframe other than the daily one (the chart serves weekly for some, a later
unit); and in a universe sweep a symbol's daily document fields (a held copy proves nothing about the sessions after
it was gathered) and a member's private series (``PRIVATE``). A UCT series and a financial document in
one formula are read, each placed on its own (⚰️ refused as ``data-read:mixed-venues`` until the chart drew them, 2026-12-12).
"""
from __future__ import annotations

import calendar
import contextlib
import contextvars
import re
import threading
import time
from datetime import date
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

#: The vocabulary families of the ``bars`` venue the server supplies (``formula_data_reads_uct.derive``'s families).
#: ⭐⭐ (2026-12-27) and every other market-wide series the chart's own route answers from this pod's stores: the Breadth
#: Library (another universe's breadth, point in time by membership), UCT's economic series (``ECON:*``) and the FRED
#: identities (``FRED:*``). ⚰️ Until now a formula reading one drew on the chart and was refused in alerts, scans and
#: backtests (``data-read:not-on-server``): 258 of the vocabulary's reads.
ROUTE_SERIES_FAMILIES = frozenset(("breadth_library", "econ", "econ_fred", "fred"))
#: ⭐⭐ (2026-12-28) A CASH INDEX (``INDEX:SPX``, ``INDEX:NDX``, ``INDEX:RUT``, ``INDEX:DJX``): the daily bars this server
#: already HOLDS for the index's own chart (``index_bars.held_index_bars``: memory, then disk, its unsettled newest bar
#: withheld as the chart's is, never a vendor call from an alert), each session's close on that session's bar.
#: ⚰️ Refused until now because the index door answers with no freshness block, so an alert could not tell a stopped
#: feed from a quiet day. ``index_payload`` dates it (a daily feed: ``data_freshness.RULE_DAILY``), and a session the
#: held copy does not reach is UNKNOWN on its bar, never the session before carried forward (``sym_alignment_mask``).
INDEX_FAMILY = "index"
SERVER_BARS_FAMILIES = frozenset(("uct_breadth", "mi_positioning", "mi_volatility", "mi_sentiment", "mi_breadth",
                                  "mi_mcclellan", INDEX_FAMILY)) | ROUTE_SERIES_FAMILIES
#: The route families (``api.routers.bars.serve_family``) whose answer is such a series, each from ONE producer
#: (``bars.formula_read_payload``).
ROUTE_PRODUCED = ("breadth_published", "breadth", "market_indicator", "econ", "fred")
#: ⭐⭐ (2026-12-28, the owner delegated the call) A UCT BREADTH SERIES IS READ HERE AS THE CHART READS IT: AS UCT
#: PUBLISHED IT (``uct_breadth``: UCTA50, UCTHS, ...; ``secondaryBars.js`` asks ``pit=1``, this lane asks the same
#: producer, ``breadth_published``). ⚰️ Until that day this lane read the RECONSTRUCTED series
#: (``breadth_symbols.build_breadth_bars``). MEASURED on production 2026-12-27: UCTA50 published 193 sessions (from
#: 2026-03-20), reconstructed 4,776 (from 2008-01-02), and 139 of the 193 shared sessions differ (2026-12-23: 40.0
#: published, 40.9 reconstructed); UCTHS 174 of 193 differ. So an alert could fire on a number its own chart did not
#: draw, and a screen backtest ran years on values the chart says are never read (rebuilt after the fact, not what
#: anyone could have known that day). WHY PUBLISHED: one number per product, and point in time. WHAT IT COSTS, said
#: plainly: a backtest reading UCT breadth has it from the first published session only; earlier bars answer nothing.
#: False is the rollback (one line, both ways tested, ``tests/test_ast_data_supply.py``).
UCT_BREADTH_AS_PUBLISHED = True
#: ⭐⭐ (2026-11-30) UCT's evening record (``universe_pit.READS``): its volume breadth (``VOL:*``, one series for the
#: whole market) and its sector / industry / theme reads (``SECTOR:ETF`` ..., read on the chart's OWN symbol, which the
#: chart asks as ``SECTOR:ETF@<symbol>``). The route's own builder (``universe_pit.build_bars``) answers both lanes.
UNIVERSE_SYMBOL_FAMILY = "uct_universe_symbol"
#: ⭐⭐ (2026-12-01, D3-A) the screener's per-stock columns (``screener_series.READS``: ``SCR:IV_RANK`` ...), read on the
#: chart's OWN symbol as ``SCR:IV_RANK@<symbol>``, answered by the route's own builder (``screener_series.build_bars``).
SCREENER_SYMBOL_FAMILY = "uct_screener_symbol"
CHART_SCOPED_FAMILIES = frozenset((UNIVERSE_SYMBOL_FAMILY, SCREENER_SYMBOL_FAMILY))
SERVER_UNIVERSE_FAMILIES = frozenset(("uct_volume_breadth", UNIVERSE_SYMBOL_FAMILY, SCREENER_SYMBOL_FAMILY))
#: The financial door's stores whose fields the server supplies (``pineDataCatalog.json``, ``financial.fields[*].store``).
#: ``FILINGS_STORE`` names the company filing fields: a catalog field with no ``store`` of its own, read from the
#: point-in-time fundamentals store (``pine_financial.build_fields``).
FILINGS_STORE = "company_filings"
#: ⭐⭐ (2026-12-27) THE ALERT LANE READS EVERY FIELD OF THE FINANCIAL DOOR THE CHART READS: the catalog is the one list
#: (``server_financial_fields``). ⚰️ This was a hand-kept list of five stores, so every store added to the chart after it
#: (RS Rating, the gamma levels and their daily record, dark pool, analysts, insiders, 13F, each earnings report, open
#: interest, Treasury yields ...: 72 of the vocabulary's reads) drew on the chart and was refused in an alert
#: (``data-read:not-on-server``), and nothing forced the list to follow. The five it named are kept below for ONE reader:
#: the door's own check of a build reads these through the alert lane and every other from the document itself
#: (``door_chart_reads``: its own rules for a figure the document says it has none of), exactly as it did before.
DOOR_CHECK_LANE_STORES = frozenset(("iv_history", "options_straddle", "market_tide", "short_data", FILINGS_STORE))
#: The chart timeframes this lane supplies a read on.
SERVER_TIMEFRAMES = ("D",)
#: Rows asked of a ``bars`` venue builder (the chart's own secondary window is the same order).
BARS_WANT = 5000

#: The refusal codes this module names.
NOT_ON_SERVER = "data-read:not-on-server"
TIMEFRAME = "data-read:timeframe"
UNAVAILABLE = "data-read:unavailable"
SWEEP = "data-read:per-symbol-in-sweep"
#: ⭐⭐ (2026-11-30) a sweep row whose per-symbol figures UCT does not hold in hand (``SweepSupply``): that ROW is not
#: computed, by name, and counted; a sweep never gathers a document for every symbol of the universe
NOT_HELD = "data-read:not-held"

_ISO = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_EPOCH_ORDINAL = date(1970, 1, 1).toordinal()
_FIN_TICKER = re.compile(r"^EV-F([A-Z]{2})-([QTYHD][01]|X[SCAP]|[QT]B[1-8]|YB[1-3]|DB[1-7])$")
#: ``pineFinancial.js::LAG_FORM`` / ``LAG_MONTHS``: the lag form's period letter and depth, and the months between periods
#: (a report-by-report lag, ``DB<k>``, has none: it counts reports, ``report_lag_field``).
_LAG_FORM = re.compile(r"^([QT])B([1-8])$|^(Y)B([1-3])$|^(D)B([1-7])$")
_LAG_MONTHS = {"Q": 3, "T": 3, "Y": 12}
#: ``pineFinancial.js::LATEST_ONLY_SERIES`` / ``FINANCIAL_DERIVES``
LATEST_ONLY_SERIES = "latest_report_day"
FINANCIAL_DERIVES = ("daysSince", "gap")
#: ``pineFinancial.js::deriveReportField``'s bound: calendar days a hole is looked for across
_GAP_DAYS = 15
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


def _catalog_fields() -> Dict[str, dict]:
    from api.services import pine_data_catalog as cat
    fields = cat.families(None)["financial"].get("fields") or {}
    return {fid: spec for fid, spec in fields.items() if not fid.startswith("_") and isinstance(spec, dict)}


def server_financial_fields() -> Dict[str, str]:
    """``{field id: store}`` for every financial-door field the server supplies: EVERY field the catalog serves the
    chart (``pineDataCatalog.json``, ``financial.fields``), so a field added there is read here with no second list."""
    global _FIN_FIELDS
    if _FIN_FIELDS is None:
        out = {}
        for fid, spec in _catalog_fields().items():
            # a field with no store of its own is a company filing figure (``pine_financial.build_fields``)
            store = spec.get("store") or (FILINGS_STORE if not spec.get("formulaOnly") else None)
            if store:
                out[fid] = store
        _FIN_FIELDS = out
    return _FIN_FIELDS


def server_financial_stores() -> frozenset:
    """Every store behind ``server_financial_fields`` (the catalog's own names, and ``FILINGS_STORE``)."""
    return frozenset(server_financial_fields().values())


def financial_read_of(ticker: Any) -> Optional[dict]:
    """``{field, period, gaps, store, lag, lagMonths, reportLag, derive, latestOnly}`` for a financial-door read the
    server supplies, or None. The port of ``pineFinancial.js::financialReadOf`` for the reads a formula spells: the
    ticker shape is ``FINANCIAL_TICKER``'s; ``gaps`` is its ``m[2][1] === '1'``; ``lag`` and ``lagMonths`` its
    ``LAG_FORM`` (None for a period's own read). A UCT store's field is read on its daily period (``-D0``, and
    ``-DB<k>`` for a field read one earnings report at a time: ``reportLag``, as far back as the catalog serves it); a
    company filing figure on the period the vocabulary names (``FQ``, ``TTM``, ``FY``), lag forms included.
    ``derive``: the value is computed on the chart's own daily bars (``derive_report_field`` / ``derive_days_since``);
    ``latestOnly``: the field holds ONE point, and the bars before it are known ``na`` (``place_financial``)."""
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
    lag = int(lag_m.group(2) or lag_m.group(4) or lag_m.group(6)) if lag_m else None
    lag_months = _LAG_MONTHS.get(lag_m.group(1) or lag_m.group(3)) if lag_m else None
    spec = _catalog_fields().get(field) or {}
    report_lag = spec.get("reportLag") if isinstance(spec.get("reportLag"), int) and not isinstance(
        spec.get("reportLag"), bool) else None
    # a report-by-report lag only of a field read one report at a time, and only as far back as the catalog serves it
    if lag is not None and form[0] == "D" and not (report_lag is not None and lag <= report_lag):
        return None
    period = r.get("period") or "D"
    return {"field": field, "period": period, "gaps": (not lag_m) and form[1] == "1", "store": store,
            "lag": lag, "lagMonths": lag_months, "reportLag": report_lag,
            "derive": spec.get("derive") if spec.get("derive") in FINANCIAL_DERIVES else None,
            "latestOnly": (spec.get("periods") or {}).get(period) == LATEST_ONLY_SERIES}


def is_server_read(ticker: Any) -> bool:
    """Does the server supply this vocabulary read (on a daily chart)?"""
    r = read_of(ticker)
    if not r:
        return False
    if r.get("venue") == "bars":
        return r.get("family") in SERVER_BARS_FAMILIES or r.get("family") in SERVER_UNIVERSE_FAMILIES
    return financial_read_of(ticker) is not None or event_read_of(ticker) is not None


def is_market_series(ticker: Any) -> bool:
    """Is this server read ONE series for the whole market (UCT breadth, the Market Indicators library, UCT's volume
    breadth), loaded once per sweep and aligned on every symbol's bars?"""
    r = read_of(ticker)
    return bool(r and r.get("venue") == "bars" and (r.get("family") in SERVER_BARS_FAMILIES
                                                    or r.get("family") == "uct_volume_breadth"))


def per_symbol_sweep_kind(ticker: Any) -> Optional[str]:
    """⭐⭐ (2026-11-30) ``"filings"`` / ``"universe"`` for a per-symbol read a sweep places on each symbol's OWN bars
    (``SweepSupply``), else None: a company's filing figures (``EV-F..-Q0`` ..., from the financial document UCT already
    holds for that symbol, never gathered for the sweep) and the sector / industry / theme reads (``SECTOR:ETF`` ...,
    from the evening record). A symbol's daily options and short figures are NOT one: a held copy proves nothing about
    the sessions after it was gathered (their figures arrive after the close), so a sweep still refuses them."""
    r = read_of(ticker)
    if not r:
        return None
    if r.get("venue") == "bars":
        return "universe" if r.get("family") in CHART_SCOPED_FAMILIES else None
    fin = financial_read_of(ticker)
    return "filings" if fin is not None and fin["store"] == FILINGS_STORE else None


def door_check_reads_through_lane(ticker: Any) -> bool:
    """Does the door's own check of a build read this financial read through the alert lane (``DOOR_CHECK_LANE_STORES``)?
    Every other financial read it answers itself (``door_chart_reads``) or does not run, as before 2026-12-27."""
    fin = financial_read_of(ticker)
    return fin is not None and fin["store"] in DOOR_CHECK_LANE_STORES


def is_sweepable(ticker: Any) -> bool:
    """Can a universe sweep (a scan, a screen backtest) read this server read? UCT's market-wide series (loaded once per
    sweep), and the per-symbol reads ``per_symbol_sweep_kind`` names (each placed on its symbol's own bars from what UCT
    already holds). A symbol's daily options / short / market-tide document fields are not."""
    return is_market_series(ticker) or per_symbol_sweep_kind(ticker) is not None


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
    # ⭐⭐ (2026-12-01, lane D1) an exchange breadth series whose universe is not verified right now: by name, never stale
    from api.services.formula_data_reads_uct import unserved_now
    unserved = unserved_now(t)
    if unserved:
        return (UNAVAILABLE, "`sym('%s', close)`: %s" % (t, unserved))
    if not is_server_read(t):
        return (NOT_ON_SERVER, "%s, which the chart computes from UCT's own data; alerts, scans and backtests do not "
                               "read it yet, so this answers nothing rather than a value nobody measured" % what)
    if tf is not None and str(tf).strip().upper() not in SERVER_TIMEFRAMES and str(tf).strip().upper() != "1D":
        return (TIMEFRAME, "%s; alerts, scans and backtests read it on a daily chart only (asked on `%s`), so this "
                           "answers nothing there rather than a value placed on bars nobody checked" % (what, tf))
    if sweep and not is_sweepable(t):
        return (SWEEP, "%s, a symbol's own daily figure from the document UCT keeps for its chart; a scan or a screen "
                       "backtest reads a symbol's company filings and its sector, industry and theme record, but a held "
                       "copy of a daily document proves nothing about the sessions after it was gathered, so a sweep "
                       "does not read it yet (an alert on one symbol does)" % what)
    return None


#: ⭐⭐ (2026-11-30) a member's own data (``MY:<NAME>``, ``MY:OWN_*``) named by a universe sweep: a saved scan or a screen
#: backtest is computed for the whole universe and its results are shared by every member who saved the same formula,
#: so it never reads one member's private series
PRIVATE = "data-read:private-in-sweep"


def sweep_refusal(tickers: Sequence[str]) -> Optional[Tuple[str, str]]:
    """⭐⭐ (2026-11-30) ``(code, sentence)`` for the first read of ``tickers`` (a tree's ``sym`` values) a universe sweep
    cannot read, or None: a member's private series (``PRIVATE``), or a vocabulary read ``lane_refusal`` refuses in a sweep.
    ⚰️ (2026-12-12) A UCT series and a symbol's financial document in ONE formula were refused (``data-read:mixed-venues``)
    while the chart refused them; the chart draws them now, and ``SweepSupply`` places each read on the symbol's bars on its
    own, so the mix is each part's column (``test_sweep_reads_everything.py``)."""
    data = []
    for raw in tickers:
        t = str(raw or "").strip().upper()
        if t.startswith("MY:"):
            return (PRIVATE, "`sym('%s', close)` is a member's own data series, which only that member's chart and "
                             "alerts read; a saved scan or a screen backtest is computed for the whole universe and "
                             "shared by every member who saved the same formula, so it never reads one member's "
                             "private data" % t)
        if read_of(t):
            why = lane_refusal(t, "D", sweep=True)
            if why:
                return why
            data.append(t)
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


def universe_wire_ticker(ticker: str, symbol: Optional[str]) -> Optional[str]:
    """The ticker the chart asks the bars route for (``memberSeries.js::ownDataFetchSymbol``): ``SECTOR:ETF@AAPL`` for a
    read on the chart's own symbol, the ticker itself for a market-wide one; None when a chart-scoped read has no
    symbol to be read on."""
    t = str(ticker).strip().upper()
    if (read_of(t) or {}).get("family") not in CHART_SCOPED_FAMILIES:
        return t
    s = str(symbol or "").strip().upper()
    return "%s@%s" % (t, s) if re.match(r"^[A-Z][A-Z0-9.\-]{0,9}$", s) else None


def bars_payload(ticker: str, symbol: Optional[str] = None) -> dict:
    """The ``/api/bars/<ticker>`` answer (daily) for a ``bars`` venue read, from the route's own builders. ``symbol``:
    the chart's symbol, for a read on it (``SECTOR:ETF@<symbol>``); without one such a read has no rows."""
    t = str(ticker).strip().upper()
    if (read_of(t) or {}).get("family") in SERVER_UNIVERSE_FAMILIES:
        wire = universe_wire_ticker(t, symbol)
        if wire is None:
            return {}

        def build_universe() -> dict:
            from api.services import screener_series, universe_pit
            if screener_series.is_ticker(wire):
                return screener_series.build_bars(wire, "D", BARS_WANT) or {}
            return universe_pit.build_bars(wire, "D", BARS_WANT) or {}
        return _cached(("bars", wire), build_universe)

    def build() -> dict:
        # ⭐⭐ (2026-12-27) THE ROUTE'S OWN ANSWER, by the route's own dispatch: the family ``/api/bars/<ticker>`` serves
        # the chart from, and that family's one producer. ⚰️ This held a dispatch of its own, which read two families
        # and refused the rest. The one read it still makes its own way is named above (``UCT_BREADTH_AS_PUBLISHED``).
        if not UCT_BREADTH_AS_PUBLISHED and (read_of(t) or {}).get("family") == "uct_breadth":
            from api.services import breadth_symbols
            return breadth_symbols.build_breadth_bars(t, "D", BARS_WANT) or {}
        from api.routers import bars as bars_route
        fam, name = bars_route.serve_family(t)
        if fam == INDEX_FAMILY and (read_of(t) or {}).get("family") == INDEX_FAMILY:
            return index_payload(name)
        if fam not in ROUTE_PRODUCED:
            return {}
        return bars_route.formula_read_payload(fam, name, "D", BARS_WANT) or {}
    return _cached(("bars", t), build)


def index_payload(name: str) -> dict:
    """⭐⭐ (2026-12-28) A cash index's daily bars as this server HOLDS them, with the freshness block the index door does
    not carry: its newest held session, and the day a chart bar is late for want of the next one (a daily feed, one
    session of slack, as every daily series here). ``{}`` when none are held: the read says so by name
    (``bars_series``), and nothing is fetched for an alert."""
    from api import index_bars
    from api.services import data_freshness
    from api.services.ast_interpret import _iso_day
    rows = [r for r in (index_bars.held_index_bars(name, "D", BARS_WANT) or []) if isinstance(r, Mapping)]
    days = [d for d in (_iso_day(r.get("t")) for r in rows) if d]
    if not days:
        return {}
    out = {"ticker": name, "tf": "D", "bars": rows}
    fresh = data_freshness.block(data_freshness.RULE_DAILY, max(days), min(days))
    if fresh:
        out["freshness"] = fresh
    return out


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


def bars_series(ticker: str, bars: Sequence[Mapping[str, Any]], payload: Optional[Mapping[str, Any]] = None,
                symbol: Optional[str] = None):
    """A ``bars`` venue read's series keyed as ``bars`` key a day, marked with its freshness, or ``(code, sentence)``.
    ``symbol``: the chart's symbol, for a read on it (``SECTOR:ETF`` ...)."""
    from api.services.ast_interpret import _iso_day
    t = str(ticker).strip().upper()
    if payload is None and universe_wire_ticker(t, symbol) is None:
        return (UNAVAILABLE, "`sym('%s', close)` reads %s for the chart's own symbol, and this run names no symbol, so "
                             "it answers nothing" % (t, (read_of(t) or {}).get("words")))
    payload = bars_payload(t, symbol) if payload is None else payload
    rows = payload.get("bars") if isinstance(payload, Mapping) else None
    if not isinstance(rows, list) or not rows:
        said = payload.get("note") or payload.get("history") if isinstance(payload, Mapping) else None
        return (UNAVAILABLE, "`sym('%s', close)` reads %s, and UCT holds no rows for it just now%s, so this answers "
                             "nothing rather than a value nobody measured"
                % (t, (read_of(t) or {}).get("words"), " (%s)" % str(said).rstrip(".") if said else ""))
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


def _number(v: Any) -> bool:
    """JS ``typeof v === 'number'`` (a bool is not one)."""
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def report_lag_field(field: Mapping[str, Any], lag: int) -> dict:
    """⭐⭐ THE PORT OF ``pineFinancial.js::reportLagField``, line for line (``EV-F<code>-DB<k>``): each point of a field
    read one earnings report at a time carries the value of the report ``lag`` reports before it, counted by REPORT (in
    publication order, then by report date), never by fiscal period. A report with fewer than ``lag`` before it in UCT's
    record is a GAP (withheld by name), never a neighbour."""
    import functools
    raw = field.get("points") if isinstance(field.get("points"), list) else []
    pts = [p for p in raw if isinstance(p, Mapping) and isinstance(p.get("knownFrom"), str) and _ISO.match(p["knownFrom"])]

    def order(a, b):
        # JS: `(a.publicAt - b.publicAt) || (a.periodEnd < b.periodEnd ? -1 : a.periodEnd > b.periodEnd ? 1 : 0)`
        if _finite(a.get("publicAt")) and _finite(b.get("publicAt")) and a["publicAt"] != b["publicAt"]:
            return -1 if a["publicAt"] < b["publicAt"] else 1
        ea, eb = str(a.get("periodEnd")), str(b.get("periodEnd"))
        return -1 if ea < eb else 1 if ea > eb else 0
    pts = sorted(pts, key=functools.cmp_to_key(order))
    out = []
    for j, p in enumerate(pts):
        src = pts[j - lag] if j - lag >= 0 else None
        v = src["v"] if src is not None and _finite(src.get("v")) else None
        out.append({**p, "v": v, "method": "gap" if v is None else p.get("method"),
                    "lagPeriodEnd": src.get("periodEnd") if src is not None else None})
    return {**field, "points": out}


def derive_report_field(field: Mapping[str, Any], bars: Sequence[Mapping[str, Any]], derive: Optional[str],
                        days: List[str]) -> Mapping[str, Any]:
    """⭐⭐ THE PORT OF ``pineFinancial.js::deriveReportField`` (``derive: 'gap'``): each report's value is the percent
    from the last close BEFORE its report date to the first open AFTER it, on the chart's own DAILY bars. A report whose
    two bars are not both in hand, or whose bars skip a session between them, is a GAP: never a move measured across a
    missing day. ``days``: ``bar_days(bars)``."""
    if derive != "gap":
        return field
    from datetime import timedelta
    from api.services.session_calendar import is_trading_day
    n = len(days)
    held = set(days)
    out = []
    for p in (field.get("points") if isinstance(field.get("points"), list) else []):
        d = p.get("periodEnd") if isinstance(p, Mapping) and isinstance(p.get("periodEnd"), str) and _ISO.match(
            p["periodEnd"]) else None
        v = None
        if d:
            b = _first_where(n, lambda j: days[j] > d)
            a = _first_where(n, lambda j: days[j] >= d) - 1
            if a >= 0 and b < n and b - a <= 2:
                # every session strictly between the two bars other than the report date itself must be in hand
                whole = True
                x = date.fromisoformat(days[a]) + timedelta(days=1)
                k = 1
                while x.isoformat() < days[b] and k < _GAP_DAYS:
                    iso = x.isoformat()
                    if iso != d and is_trading_day(x) and iso not in held:
                        whole = False
                    x += timedelta(days=1)
                    k += 1
                c, o = bars[a].get("c"), bars[b].get("o")
                if whole and _number(c) and c > 0 and _finite(o):
                    v = (o / c - 1) * 100
        out.append({**p, "v": v, "method": "gap" if v is None else p.get("method")})
    return {**field, "points": out}


def derive_days_since(series: "DataSeries", days: List[str], start: int) -> "DataSeries":
    """⭐⭐ THE PORT OF ``pineFinancial.js::deriveDaysSince`` on a DAILY chart: a placed report series carries its report
    date's day number (days since 1970-01-01, ``pine_financial_uct.report_points``); each bar reads the calendar days
    from that date to its own day. ``days[start + k]`` is the day of the series' row ``k``."""
    import math
    for k, row in enumerate(series):
        v = row.get("c")
        # JS `Math.round` (half up), never Python's half-to-even
        d = float(math.floor(_day_num(days[start + k]) - v + 0.5)) if _finite(v) else float("nan")
        row["o"] = row["h"] = row["l"] = row["c"] = d
    return series


def bar_days(bars: Sequence[Mapping[str, Any]]) -> Optional[List[str]]:
    """Each bar's ISO day, or None when one cannot be read. A sweep reads them once per symbol, for all its reads."""
    from api.services.ast_interpret import _iso_day
    days: List[str] = []
    for b in bars:
        d = _iso_day(b.get("t")) if isinstance(b, dict) or isinstance(b, Mapping) else None
        if not d:
            return None
        days.append(d)
    return days


def place_financial(field: Mapping[str, Any], bars: Sequence[Mapping[str, Any]], gaps: bool = False,
                    days: Optional[List[str]] = None, latest_only: bool = False) -> dict:
    """⭐⭐ THE PORT OF ``pineFinancial.js::placeFinancial`` on a DAILY chart (each bar's session opens and closes on its
    own day): ``{series, from, unknown}`` (rows keyed by the chart bars' own ``t``, from the bar after the chart's last
    UNKNOWN bar on), or ``{why}`` when a bar's day cannot be read. A bar is UNKNOWN before the first figure lands, when
    the figure in force is a GAP (``v`` null), or when its session is on or after the figure's ``staleFrom``.
    ``days``: ``bar_days(bars)``, when the caller already read them (a sweep, once per symbol). ``latest_only``
    (``opts.latestOnly``): the field holds ONE point by definition, so the bars before it are KNOWN ``na`` (a series
    that starts late), never withheld as unknown."""
    days = bar_days(bars) if days is None else days
    if days is None or len(days) != len(bars):
        return {"why": "a chart bar's date cannot be read"}
    n = len(days)
    pts = [p for p in (field.get("points") if isinstance(field.get("points"), list) else [])
           if isinstance(p, Mapping) and isinstance(p.get("knownFrom"), str) and _ISO.match(p["knownFrom"])]
    landed = [-1] * n
    for k, p in enumerate(pts):
        i = _first_where(n, lambda j, kf=p["knownFrom"]: days[j] >= kf)
        if i < n:
            landed[i] = k
    # each point's two facts, read once (a property of the point, not of the bar)
    finite = [_finite(p.get("v")) for p in pts]
    stale_from = [p["staleFrom"] if isinstance(p.get("staleFrom"), str) and _ISO.match(p["staleFrom"]) else None
                  for p in pts]
    vals: List[Any] = [None] * n
    cur = -1
    last = -1
    unknown = None
    for i in range(n):
        stepped = landed[i] >= 0 and (i > 0 or pts[landed[i]]["knownFrom"] >= days[0])
        if landed[i] >= 0:
            cur = landed[i]
        p = pts[cur] if cur >= 0 else None
        known = p is not None and finite[cur]
        why = None
        if p is None and latest_only:
            vals[i] = float("nan")
            continue
        if p is None:
            why = "before"
        elif (stepped and not known) if gaps else (not known):
            why = "gap"
        elif not gaps and stale_from[cur] is not None and days[i] >= stale_from[cur]:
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


#: how the sentence for figures NOT IN HAND YET begins (a held copy is being fetched: the next ask may have it).
#: `indicator_scan.columns_on` never holds an answer that carries it (`is_gathering`).
GATHERING = "UCT is gathering"


def is_gathering(sentence: Any) -> bool:
    """Is this refusal the passing kind (figures on their way), which a cache must not hold?"""
    return isinstance(sentence, str) and GATHERING in sentence


def financial_document(symbol: str) -> Optional[dict]:
    """The financial document the chart reads for ``symbol`` (``pine_financial.read``: a held copy, never a store read
    on this thread; a miss queues ONE refresh and answers ``pending``)."""
    from api.services import pine_financial
    if pine_financial.stage() == "off":
        return None
    return pine_financial.read(str(symbol).strip().upper())


def _level_on_its_way(read: Mapping[str, Any], doc: Any, symbol: str) -> bool:
    """True when ``read`` is a current level this ready document does not hold and UCT is working it out."""
    from api.services import level_asks
    group = level_asks.group_of_field(_catalog_fields().get(read["field"]))
    if group is None or not isinstance(doc, Mapping) or doc.get("state") != "ready":
        return False
    held = (doc.get("fields") or {}).get("%s:%s" % (read["field"], read["period"]))
    return not (isinstance(held, Mapping) and held.get("state") == "ok") and level_asks.ask(symbol, (group,))


def financial_series(ticker: str, bars: Sequence[Mapping[str, Any]], symbol: Optional[str],
                     doc: Optional[Mapping[str, Any]] = None, days: Optional[List[str]] = None):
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
        # ⭐⭐ (2026-12-30) a current level an alert reads and UCT does not hold is worked out because it reads it
        # (`level_asks`), never only when some member's overlay happened to be open; a sweep passes its own ``doc``
        if _level_on_its_way(read, doc, symbol):
            return (UNAVAILABLE, GATHERING + " %s's current levels for `sym('%s', close)`; until they land this answers "
                                 "nothing rather than a value nobody measured" % (symbol, t))
    if not isinstance(doc, Mapping) or doc.get("state") != "ready":
        return (UNAVAILABLE, GATHERING + " %s's figures for `sym('%s', close)`; until they land this answers "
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
    # the chart's own order (``otherSymbols.js::financialDecision``): derived on the chart's daily bars, then lagged (by
    # REPORT for a field read one report at a time, else by fiscal period, point in time), then placed
    if read.get("derive") == "gap":
        days = bar_days(bars) if days is None else days
        if days is None or len(days) != len(bars):
            return (UNAVAILABLE, "`sym('%s', close)` cannot be placed: a chart bar's date cannot be read" % t)
        field = derive_report_field(field, bars, "gap", days)
    if read.get("lag"):
        field = (report_lag_field(field, read["lag"]) if read.get("reportLag")
                 else lag_financial_field(field, read["lag"], read["lagMonths"] or 3))
    placed = place_financial(field, bars, read["gaps"], days, latest_only=bool(read.get("latestOnly")))
    if "why" in placed:
        return (UNAVAILABLE, "`sym('%s', close)` cannot be placed: %s" % (t, placed["why"]))
    series = placed["series"]
    if read.get("derive") == "daysSince":
        # the days since a report: each bar's own day less the report date carried there
        derive_days_since(series, bar_days(bars) if days is None else days, placed["from"])
    series.unknown_before_first = True
    series.record = {"ticker": t, "family": "financial", "field": read["field"], "period": read["period"],
                     "knownFrom": field.get("knownFrom"), "unknown": placed["unknown"]}
    return series


# ─── the events door (2026-12-28) ───────────────────────────────────────────────────────────────────

#: ⭐⭐ THE CHART SYMBOL'S OWN EARNINGS, DIVIDENDS AND SPLITS (``EV-EA-00``, ``EV-EE-00``, ``EV-DG-00``, ``EV-SN-00``,
#: ``EV-SD-00``: the vocabulary's five event reads, each the newest event carried forward), read by an alert as the
#: chart reads them: the document of ``GET /api/pine/events/<symbol>`` (``pine_events.read``: a held copy, never a
#: vendor call on this thread), placed by the port of ``pineEvents.js::placeEvents``. ``<field code>: (family, the
#: row's value key, stored as single precision)``.
EVENT_READS = {"EA": ("earnings", "actual", False), "EE": ("earnings", "estimate", False),
               "DG": ("dividends", "gross", True), "SN": ("splits", "numerator", False),
               "SD": ("splits", "denominator", False)}
#: Only the pairing the vocabulary holds: no gaps (the newest event is carried), read on the session AFTER its date.
_EVENT_TICKER = re.compile(r"^EV-(EA|EE|DG|SN|SD)-00$")
EVENT_VENUE = "@event"
EVENT_DATE_KEY = {"earnings": "date", "dividends": "exDate", "splits": "date"}
#: ``pineEvents.js::EARNINGS_WINDOW_FROM``: earnings are drawn from this day on, whatever UCT holds before it.
EARNINGS_WINDOW_FROM = "2003-01-01"


def event_read_of(ticker: Any) -> Optional[dict]:
    """``{family, value, float32}`` for a vocabulary event read this lane supplies, else None."""
    t = str(ticker or "").strip().upper()
    m = _EVENT_TICKER.match(t)
    if not m or (read_of(t) or {}).get("venue") != EVENT_VENUE:
        return None
    family, value, f32 = EVENT_READS[m.group(1)]
    return {"family": family, "value": value, "float32": f32}


def _fround(v: float) -> float:
    """JavaScript's ``Math.fround``: the nearest single-precision number, as a double."""
    import struct
    return struct.unpack("f", struct.pack("f", v))[0]


def place_events(read: Mapping[str, Any], rows: Sequence[Any], known_from: Any, bars: Sequence[Mapping[str, Any]],
                 coverage_start: bool = False, days: Optional[List[str]] = None) -> dict:
    """⭐⭐ THE PORT OF ``pineEvents.js::placeEvents`` for the one pairing this lane reads (no gaps, no lookahead) on a
    DAILY chart: ``{series, from}``, or ``{why}``. An event lands on the first bar whose session opens AFTER its date
    (the next session), is carried from there, and the series begins at our first landed event (or, where our record
    begins before our first event, at the record's first day). An event dated before ``known_from`` is not ours."""
    days = bar_days(bars) if days is None else days
    if days is None or len(days) != len(bars):
        return {"why": "a chart bar's date cannot be read"}
    n = len(days)
    key, value = EVENT_DATE_KEY[read["family"]], read["value"]
    known = isinstance(known_from, str) and bool(_ISO.match(known_from))
    held = []
    for r in rows if isinstance(rows, (list, tuple)) else []:
        day = r.get(key) if isinstance(r, Mapping) else None
        if not isinstance(day, str) or not _ISO.match(day[:10]):
            continue
        if isinstance(known_from, str) and day[:10] < known_from:
            continue
        held.append((day[:10], r.get(value)))
    held.sort(key=lambda e: e[0])
    unset = object()
    landed: List[Any] = [unset] * n
    for day, v in held:
        i = _first_where(n, lambda j, d=day: days[j] > d)
        if i >= n:
            continue
        landed[i] = (_fround(v) if read.get("float32") else v) if _finite(v) else float("nan")
    first_land = next((i for i in range(n) if landed[i] is not unset), n)
    start = n
    if known and coverage_start:
        start = _first_where(n, lambda j: days[j] >= known_from)
    elif known:
        start = first_land
    series = DataSeries()
    carried: Any = float("nan")
    for i in range(n):
        if landed[i] is not unset:
            carried = landed[i]
        if i < start:
            continue
        series.append({"t": bars[i]["t"], "o": carried, "h": carried, "l": carried, "c": carried, "v": 0})
    return {"series": series, "from": start}


def events_document(symbol: str) -> Optional[dict]:
    """The events document the chart reads for ``symbol`` (``pine_events.read``: a held copy; a miss queues ONE refresh
    and answers ``pending``). None while the door is off."""
    from api.services import pine_events
    if pine_events.stage() == "off":
        return None
    return pine_events.read(str(symbol).strip().upper())


def event_series(ticker: str, bars: Sequence[Mapping[str, Any]], symbol: Optional[str],
                 doc: Optional[Mapping[str, Any]] = None):
    """The port of ``otherSymbols.js::eventDecision`` for a server event read on a daily chart: the placed, marked
    series, or ``(code, sentence)``. ⛔ Every state the chart refuses is refused here by name: a document not in
    hand, a family UCT could not refresh (its kept copy is NOT read), a symbol with no such event, a dividend
    declared in another currency."""
    t = str(ticker).strip().upper()
    read = event_read_of(t)
    if read is None:
        return lane_refusal(t) or (NOT_ON_SERVER, "`sym('%s', close)` is not a read the server supplies" % t)
    family = read["family"]
    if doc is None:
        if not symbol:
            return (UNAVAILABLE, "`sym('%s', close)` reads %s for the chart's own symbol, and this run names no "
                                 "symbol, so it answers nothing" % (t, (read_of(t) or {}).get("words")))
        doc = _cached(("events", str(symbol).strip().upper()), lambda: events_document(symbol))
    who = symbol or "this symbol"
    if not isinstance(doc, Mapping) or doc.get("state") != "ready":
        return (UNAVAILABLE, GATHERING + " %s's %s for `sym('%s', close)`; until it lands this answers nothing "
                             "rather than a value nobody measured" % (who, family, t))
    if symbol and isinstance(doc.get("symbol"), str) and doc["symbol"].strip().upper() != str(symbol).strip().upper():
        return (UNAVAILABLE, "the %s in hand is another symbol's, so `sym('%s', close)` answers nothing" % (family, t))
    fams = doc.get("families") if isinstance(doc.get("families"), Mapping) else {}
    fam = fams.get(family) if isinstance(fams.get(family), Mapping) else None
    state = fam.get("state") if fam and isinstance(fam.get("state"), str) else "missing"
    if state == "refused":
        return (UNAVAILABLE, "%s data is not available on this server, so `sym('%s', close)` answers nothing" % (family, t))
    if state in ("empty", "missing"):
        one = {"earnings": "earnings report", "dividends": "dividend", "splits": "split"}[family]
        return (UNAVAILABLE, "UCT holds no %s for %s, so `sym('%s', close)` answers nothing" % (one, who, t))
    rows = fam.get("rows")
    if state != "ok" or not isinstance(rows, list) or not isinstance(fam.get("knownFrom"), str):
        return (UNAVAILABLE, "UCT could not refresh %s's %s just now, so `sym('%s', close)` answers nothing rather than "
                             "a value from a copy it could not confirm" % (who, family, t))
    if family == "dividends":
        foreign = next((r["currency"].strip().upper() for r in rows
                        if isinstance(r, Mapping) and isinstance(r.get("currency"), str) and r["currency"].strip()
                        and r["currency"].strip().upper() != "USD"), None)
        if foreign:
            return (UNAVAILABLE, "%s declares dividends in %s, and UCT reads dividends in US dollars only, so "
                                 "`sym('%s', close)` answers nothing" % (who, foreign, t))
    # (the chart's own order) earnings are drawn from the window's cut on; a record that begins before its first held
    # event is a coverage start (nothing happened before it), the cut and a first held event are not
    cut = EARNINGS_WINDOW_FROM if family == "earnings" and fam["knownFrom"] < EARNINGS_WINDOW_FROM else None
    known_from = cut or fam["knownFrom"]
    key = EVENT_DATE_KEY[family]
    dated = sorted(r[key] for r in rows if isinstance(r, Mapping) and isinstance(r.get(key), str))
    coverage_start = not cut and bool(dated) and fam["knownFrom"] < dated[0][:10]
    placed = place_events(read, rows, known_from, bars, coverage_start)
    if "why" in placed:
        return (UNAVAILABLE, "`sym('%s', close)` cannot be placed: %s" % (t, placed["why"]))
    series = placed["series"]
    series.unknown_before_first = True
    series.record = {"ticker": t, "family": family, "symbol": who, "knownFrom": known_from}
    return series


# ─── the one entry point ─────────────────────────────────────────────────────────────────────────────────────────────

#: The series a sweep already placed on the bars being computed (``placed_series``), by upper-cased ticker.
_PLACED: contextvars.ContextVar = contextvars.ContextVar("ast_data_supply_placed", default=None)


@contextlib.contextmanager
def placed_series(series: Optional[Mapping[str, "DataSeries"]]):
    """Every ``supply`` asked inside answers a ticker ``series`` holds with that series: a scan or a backtest placed it on
    these same bars from what UCT already holds, and what the program uses (a saved formula, a saved program, at any depth)
    must read that one, never gather its own for every stock or read a figure a sweep would withhold."""
    held = _PLACED.set(series)
    try:
        yield
    finally:
        _PLACED.reset(held)


def supply(tickers: Sequence[str], bars: Sequence[Mapping[str, Any]], *, tf: Any, symbol: Optional[str] = None,
           sweep: bool = False) -> Tuple[Dict[str, DataSeries], Dict[str, Tuple[str, str]]]:
    """``(symbols, refused)`` for the vocabulary reads ``tickers`` on ``bars``: ``symbols[ticker]`` the series the
    evaluator aligns (``opts["symbols"]``), ``refused[ticker]`` ``(code, sentence)`` for each read it cannot supply."""
    symbols: Dict[str, DataSeries] = {}
    refused: Dict[str, Tuple[str, str]] = {}
    placed = _PLACED.get() or {}
    for ticker in tickers:
        t = str(ticker).strip().upper()
        if t in placed:
            symbols[t] = placed[t]
            continue
        why = lane_refusal(t, tf if tf is not None else "", sweep=sweep)
        if why:
            refused[t] = why
            continue
        r = read_of(t) or {}
        got = (bars_series(t, bars, symbol=symbol) if r.get("venue") == "bars"
               else event_series(t, bars, symbol) if event_read_of(t) is not None
               else financial_series(t, bars, symbol))
        if isinstance(got, tuple):
            refused[t] = got
        else:
            symbols[t] = got
    return symbols, refused


# ─── the sweeps: per-symbol reads, from what UCT holds ───────────────────────────────────────────────────────────────

def held_through(doc: Mapping[str, Any]) -> Optional[str]:
    """⭐⭐ The first session a held financial copy CANNOT speak for, or None when it names no instant. A copy gathered at
    instant R holds every filing public before R, so a session whose close is before R reads it point in time; the
    session whose close is at or after R (``pine_financial.known_from(R)``) could have taken a filing published between
    R and its close, which the copy never saw. A copy kept over a failed refresh speaks for its ``staleSince``, never for
    the later ``refreshedAt`` the failure stamped on it."""
    from api.services import pine_financial
    instant = doc.get("staleSince") if doc.get("familyState") == "unavailable" else doc.get("refreshedAt")
    if doc.get("familyState") == "unavailable" and not _finite(instant):
        instant = doc.get("refreshedAt")
    if not _finite(instant) or instant <= 0:
        return None
    return pine_financial.known_from(float(instant))


def _held_document(symbol: str) -> Optional[dict]:
    """The financial copy UCT holds for ``symbol`` (``pine_financial.held``: never a store read, never a refresh queued,
    and the members' in-process copies left where they are), or None."""
    from api.services import pine_financial, pine_financial_warm
    held = pine_financial.held(str(symbol).strip().upper(), remember=False)
    # ⭐⭐ (2026-11-30) the scan universe's filings copy, warmed by the worker (dark: `PINE_FINANCIAL_SWEEP_WARM_ENABLED`): the
    # copy gathered later wins; with the flag off this is the held copy alone, exactly as before
    if not pine_financial_warm.enabled():
        return held
    return pine_financial_warm.freshest(held, pine_financial_warm.sweep_copy(symbol))


def _cut_from(series: "DataSeries", day: str, days: List[str], n: int) -> "DataSeries":
    """``series`` (``place_financial``'s: one row per bar of the LAST ``len(series)`` of ``n`` bars, whose ISO days are
    ``days``) without its rows on or after ``day``, its marks kept: a bar past the series' last row is withheld by the
    alignment (``ast_interpret.sym_alignment_mask``), never carried."""
    start = n - len(series)
    out = DataSeries(r for k, r in enumerate(series) if days[start + k] < day)
    out.freshness = series.freshness
    out.unknown_before_first = series.unknown_before_first
    out.record = dict(series.record or {}, heldThrough=day)
    return out


class SweepSupply:
    """⭐⭐ (2026-11-30) THE PER-SYMBOL READS OF A UNIVERSE SWEEP (a scan, a screen backtest), placed on each symbol's own
    bars by the SAME functions the alert lane uses, from what UCT ALREADY HOLDS:

      * a company's filing figures (``EV-F..-Q0`` / ``QB4`` / ``Y0`` ...): the financial copy held for that symbol
        (``pine_financial.held``), placed by ``place_financial`` / ``lag_financial_field`` (``financial_series``), and
        CUT at the first session the copy cannot speak for (``held_through``). ⛔ No copy is gathered for the sweep:
        a symbol with none is that row's named refusal (``NOT_HELD``), counted, never a value and never a silent drop.
      * the sector / industry / theme reads (``SECTOR:ETF`` ...): the bars route's own answer for ``<read>@<symbol>``
        (``universe_pit.SweepReader``: the whole-market inputs read once per sweep), keyed on the bars as the chart keys
        them, a bar before the symbol's record begins UNKNOWN (never a comparison's confident 0 in a backtest).

    ``for_symbol`` answers ``(series, None)`` or ``(None, (code, sentence))``: ONE read not in hand and the symbol is
    not computed, as the alert lane answers nothing when one read is missing. ``summary`` is the sweep's account."""

    def __init__(self, tickers: Sequence[str], *, held_doc=None, universe_reader=None):
        self.tickers = tuple(sorted({str(t).strip().upper() for t in tickers if per_symbol_sweep_kind(t)}))
        self._held_doc = held_doc or _held_document
        self._reader = universe_reader
        self._own_reader = universe_reader is None
        self.supplied = 0
        self.refused: Dict[str, int] = {}
        self.first: Dict[str, str] = {}
        self.seconds = 0.0

    def __bool__(self) -> bool:
        return bool(self.tickers)

    def _screener(self):
        if getattr(self, "_scr_reader", None) is None:
            from api.services import screener_series
            self._scr_reader = screener_series.SweepReader()
        return self._scr_reader

    def _universe(self):
        if self._reader is None:
            from api.services import universe_pit
            self._reader = universe_pit.SweepReader()
        return self._reader

    def _one(self, t: str, symbol: str, bars: Sequence[Mapping[str, Any]], docs: dict):
        if per_symbol_sweep_kind(t) == "universe":
            wire = universe_wire_ticker(t, symbol)
            if wire is None:
                return bars_series(t, bars, symbol=None)
            from api.services import screener_series
            reader = self._screener() if screener_series.is_ticker(wire) else self._universe()
            got = bars_series(t, bars, reader.build_bars(wire, "D", BARS_WANT))
            if not isinstance(got, tuple):
                got.unknown_before_first = True
            return got
        from api.services import pine_financial
        if pine_financial.stage() == "off":
            return (UNAVAILABLE, "company filing figures are switched off on this server, so `sym('%s', close)` "
                                 "answers nothing" % t)
        if "doc" not in docs:
            docs["doc"] = self._held_doc(symbol)
        doc = docs["doc"]
        if not isinstance(doc, Mapping):
            return (NOT_HELD, "UCT holds no copy of %s's company filings on this server just now, and a scan or a "
                              "screen backtest reads only the figures UCT already holds (it never gathers them for "
                              "every symbol it sweeps), so `sym('%s', close)` is not computed for it; opening its "
                              "chart gathers them" % (symbol, t))
        cut = held_through(doc)
        if cut is None:
            return (NOT_HELD, "the copy of %s's company filings UCT holds names no time it was gathered, so no session "
                              "can be read from it and `sym('%s', close)` is not computed for it" % (symbol, t))
        if "days" not in docs:
            docs["days"] = bar_days(bars)
        got = financial_series(t, bars, symbol, doc={**doc, "state": "ready"}, days=docs["days"])
        return got if isinstance(got, tuple) else _cut_from(got, cut, docs["days"], len(bars))

    def for_symbol(self, symbol: str, bars: Sequence[Mapping[str, Any]]):
        started = time.perf_counter()
        try:
            out: Dict[str, DataSeries] = {}
            docs: dict = {}
            sym = str(symbol).strip().upper()
            for t in self.tickers:
                got = self._one(t, sym, bars, docs)
                if isinstance(got, tuple):
                    self.refused[got[0]] = self.refused.get(got[0], 0) + 1
                    self.first.setdefault(got[0], got[1])
                    return None, got
                out[t] = got
            self.supplied += 1
            return out, None
        finally:
            self.seconds += time.perf_counter() - started

    def summary(self) -> dict:
        """``{reads, supplied, refused: {code: n}, first: {code: sentence}, seconds}``: the sweep's account of them."""
        return {"reads": list(self.tickers), "supplied": self.supplied, "refused": dict(sorted(self.refused.items())),
                "first": dict(sorted(self.first.items())), "seconds": round(self.seconds, 4)}

    def close(self) -> None:
        if self._own_reader and self._reader is not None:
            self._reader.close()
            self._reader = None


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
