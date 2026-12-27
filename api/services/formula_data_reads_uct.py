"""⭐⭐ E106 Unit 2 (2026-11-28) -- UCT'S OWN BREADTH, REGIME AND SENTIMENT SERIES IN THE FORMULA DATA VOCABULARY.

The 45 UCT breadth pseudo-tickers (``breadth_symbols.SYMBOLS``: % of stocks above each moving average, new highs and
lows, momentum counts, up/down ratios, the McClellan oscillator, the A/D line, Stage 2 / 4 counts, the UCT Breadth Health
Score, the UCT Exposure Rating, CNN Fear & Greed, the CBOE put/call ratio, the AAII spread) are already served as daily
bars by ``/api/bars/<symbol>`` (``api/routers/bars.py``'s interception branch), one value per session (the 4:30pm ET
snapshot). A formula reads one exactly as it reads another symbol (``sym(<symbol>, close)``, the same bars path), on a
daily chart, the value of each session on that session's bar.

This module writes them into ``app/src/components/chart/engine/ast/formulaDataReadsUct.json``, the half of the formula
data vocabulary whose authority is on the server (the other half, ``formulaDataReads.json``, is generated from the
browser engine's own served lists). ⛔ NEVER HAND-TYPED:

    python -m api.services.formula_data_reads_uct --write     # regenerate from breadth_symbols.SYMBOLS
    python -m api.services.formula_data_reads_uct --check     # exit 1 when the committed file and the registry disagree

``tests/test_formula_data_reads_uct.py`` re-derives it both ways.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

from api.services import breadth_symbols

ROOT = Path(__file__).resolve().parents[2]
PATH = ROOT / "app" / "src" / "components" / "chart" / "engine" / "ast" / "formulaDataReadsUct.json"
DOC = ("E106 Units 2-4 (2026-11-28): UCT's own breadth, regime and sentiment series, and the Market Indicators "
       "library's published series (COT, Cboe volatility, AAII / NAAIM, exchange breadth, McClellan), and UCT's FRED "
       "list (2026-11-30, FRED:<ID>, each value from the session after ALFRED shows it published), a FORMULA may "
       "read as sym(<symbol>, close), each served by /api/bars/<symbol> from the day its value was public (UCT's own series as UCT published them, ?pit=1). GENERATED "
       "from api/services/breadth_symbols.py (SYMBOLS), api/services/market_indicators/registry.py (SERIES) and "
       "api/services/econ/fred.py (SERIES), and UCT's sector / industry / theme and volume breadth reads recorded each "
       "evening from the day the record began (api/services/universe_pit.py READS), and the screener's per-stock columns "
       "read on the chart's symbol from the screener history archive (api/services/screener_series.py READS) by "
       "api/services/formula_data_reads_uct.py (--write / --check); never hand-typed. (Lane D2, 2026-12-01) and UCT's "
       "economic series members see under Economic (ECON:<SYMBOL>, PIT class V or U only, api/services/econ/registry/"
       "series.json), served by /api/econ/bars/ECON:<SYMBOL>, never the stock bars route; and the "
       "Breadth Library's US: / NYSE: / NASDAQ: identities (api/services/breadth_symbols.py library_rows), each read "
       "over that session's own members (?pit=1), refused by name where not point in time or not published.")
_SOURCE_WORDS = {
    "uct_exposure": "the Morning Wire's published rating",
    "cnn_fear_greed": "CNN's index as UCT records it",
    "cboe_putcall": "Cboe's ratio as UCT records it",
    "aaii_spread": "the AAII survey as UCT records it",
    "rsp_spy_ratio": "UCT's calculation from the two funds' closes",
    "iwm_qqq_ratio": "UCT's calculation from the two funds' closes",
}


#: ⭐⭐ Unit 3/4 -- the Market Indicators library's PUBLISHED series (``market_indicators.registry``: COT positioning,
#: Cboe volatility indices, AAII / NAAIM sentiment, exchange breadth, McClellan), each served by /api/bars/<id> from its
#: PUBLIC date (``knowledge_semantics``: a COT report from its Friday release, a survey from its publication), so a bar
#: dated D carries the newest value public by D's close. A weekly series is served on daily and weekly charts.
_MI_WORDS = {
    "positioning": "the CFTC Commitments of Traders report, from its public Friday release",
    "volatility": "Cboe's end-of-day value",
    "sentiment": "the survey as of its publication",
    "breadth": "UCT's own exchange breadth calculation",
    "mcclellan": "UCT's own McClellan calculation",
}


#: ⭐⭐ (2026-12-07) A RELEASE-STEPPED SERIES IS MARKED BY ITS TRUE CADENCE: `"release": "week"` on every weekly series
#: (COT, AAII, NAAIM, and UCT's AAII spread, `_RELEASE_METRICS`), so the door's release-averaging rule
#: (`definition_conversation._release_cadences`) reads it as one and an N-bar average of it gets the release note. A
#: field, not words: a turn is handed only `words` (a bounded budget). A daily series (breadth, volatility) has none.
_WEEKLY_RELEASE = "week"
#: UCT's own breadth series that hold a weekly survey between releases
_RELEASE_METRICS = {"aaii_spread": _WEEKLY_RELEASE}


def _market_indicator_reads() -> List[Dict[str, Any]]:
    from api.services.market_indicators import registry as mi
    out = []
    for s in sorted(mi.SERIES.values(), key=lambda x: x.id):
        # ⭐⭐ (2026-12-01, lane D1) THE EXCHANGE BREADTH ROWS ARE WRITTEN WHATEVER THEIR STORED STATUS. NYMO / NYSI / NYAD /
        # NAMO / NASI / NAAD and the NYSE: / NASDAQ: ADR / ADP / UNCH / RHP / HLI rows are DORMANT in the table and published
        # exactly while `breadth_exchange_authority` serves their universe (`registry._effective`, live for members since
        # 2026-10-07). This generator runs where no authority is installed, so filtering on the stored status dropped every
        # one of them. They are written here, and each read is gated where it is READ (`unserved_now`), on the runtime row.
        # (2026-12-26) and the breadth creation engine's rows (`mi.HOUSE_SERIES_IDS`), published once their history is held.
        if s.status != "published" and s.id not in mi.EXCHANGE_SERIES_IDS | mi.HOUSE_SERIES_IDS:
            continue
        charts = ["D", "W"] if s.frequency == "weekly" else ["D"]
        shown = f" ({s.display_symbol})" if s.display_symbol else ""
        out.append({"ticker": s.id, "family": f"mi_{s.family}", "field": s.id, "period": None, "venue": "bars",
                    "words": f"{s.display}{shown} ({_MI_WORDS.get(s.family, 'UCT market data')})", "charts": charts,
                    **({"release": _WEEKLY_RELEASE} if s.frequency == "weekly" else {})})
    return out


#: ⭐⭐ (2026-12-01, lane D1) the sentence a read of an exchange breadth series answers while its universe's authority is
#: not serving a verified build: refused by name, never the last value served as if current.
EXCHANGE_NOT_VERIFIED = ("{ticker} ({display}) is UCT's own exchange breadth, published only while UCT's exchange "
                         "breadth build for {universe} is verified, and it is not verified right now, so nothing that "
                         "reads it is computed (never an old value shown as today's)")


#: (2026-12-26) the same refusal for a series of the breadth creation engine whose history is not held yet.
HOUSE_NOT_HELD = ("{ticker} ({display}) is made by UCT's breadth creation engine and its history is not built yet, so "
                  "nothing that reads it is computed")


def unserved_now(ticker: Any) -> Optional[str]:
    """⭐⭐ (2026-12-01, lane D1) Why a read of the UCT vocabulary is NOT served right now (a clause the member reads), or
    None. The exchange breadth series are asked of the runtime registry row (``registry.get``, the same predicate
    ``is_market_indicator`` gives ``/api/bars``): a series whose universe is not currently verified is refused by
    name. Any other ticker answers None (its own door decides)."""
    t = str(ticker or "").strip().upper()
    if t.startswith(CRYPTO_PREFIX):
        # ⭐⭐ (lane D1) Bitcoin is served only while `CRYPTO_BARS_ENABLED` is on (the switch its chart reads)
        from api import crypto_bars
        if crypto_bars.is_pair(t[len(CRYPTO_PREFIX):]) and crypto_bars.mode() == "off":
            return (f"{t} ({(crypto_bars.pair_info(t[len(CRYPTO_PREFIX):]) or {}).get('name')}) is not switched on for members right "
                    "now (UCT's Bitcoin chart is off), so nothing that reads it is computed")
        return None
    from api.services.market_indicators import registry as mi
    if t not in mi.EXCHANGE_SERIES_IDS | mi.HOUSE_SERIES_IDS:
        return None
    try:
        s = mi.get(t)
        live = s is not None and s.status == "published"
    except Exception:                                  # noqa: BLE001 -- an unreadable registry serves nothing
        s, live = None, False
    if live:
        return None
    display = (s.display_symbol or s.display) if s is not None else t
    if t in mi.HOUSE_SERIES_IDS:
        return HOUSE_NOT_HELD.format(ticker=t, display=display)
    universe = {"NYSE": "NYSE", "NASDAQ": "Nasdaq"}.get(t.split(":", 1)[0], t.split(":", 1)[0])
    return EXCHANGE_NOT_VERIFIED.format(ticker=t, display=display, universe=universe)


#: ⭐⭐ (2026-12-01, lane D1) THE RECORDED FEEDS WHOSE LIVENESS THE DOOR ASKS BEFORE IT OFFERS THEM. UCTPC (Cboe's equity
#: put/call ratio as UCT records it) is filled into the evening record by a job of its own (`breadth_putcall_backfill`),
#: not by the collector, and the Market Indicators registry recorded it QUARANTINED: a dead feed from 2026-08-07. A
#: reply is never "corrected" to say UCT holds it, and a formula is never built on it, while its newest published value
#: is past the day the next one was due (`data_freshness.due_of`, the rule its bars carry).
RECORDED_FEEDS = ("UCTPC",)
FEED_STALE = ("{ticker} ({name}) is not being updated: its newest published value is {last} and the next one was due "
              "by {due}, so nothing that reads it is built (never an old value shown as today's)")
FEED_UNKNOWN = ("{ticker} ({name}) could not be checked for an update right now, so nothing that reads it is built "
                "(never an old value shown as today's)")


def stale_feed(ticker: Any, today: Any = None, series: Any = None) -> Optional[str]:
    """⭐⭐ (2026-12-01, lane D1) Why a recorded feed (``RECORDED_FEEDS``) is not offered right now, or None: its newest
    value UCT published (``breadth_published.published_series``) is late by its own rule. ``series`` / ``today`` are
    the published ``[(date, value)]`` and the New York day (read when not given). Unreadable is not live."""
    t = str(ticker or "").strip().upper()
    if t not in RECORDED_FEEDS:
        return None
    spec = breadth_symbols.SYMBOLS.get(t) or {}
    name = spec.get("name") or t
    try:
        from datetime import datetime
        from zoneinfo import ZoneInfo
        from api.services import breadth_published, data_freshness
        pts = breadth_published.published_series(spec.get("metric")) if series is None else list(series)
        day = today or datetime.now(ZoneInfo("America/New_York")).date().isoformat()
        last = pts[-1][0] if pts else None
        due = data_freshness.due_of(data_freshness.RULE_DAILY, last) if last else None
    except Exception:                                  # noqa: BLE001 -- not read: not live
        return FEED_UNKNOWN.format(ticker=t, name=name)
    if not last or not due:
        return FEED_UNKNOWN.format(ticker=t, name=name)
    if str(day)[:10] >= due["lateFrom"]:
        return FEED_STALE.format(ticker=t, name=name, last=str(last)[:10], due=due["nextDue"])
    return None


#: ⭐⭐ (2026-11-30) FRED / ALFRED by series id (`api/services/econ/fred.py`, owner ruling 2026-11-30): UCT's own FRED
#: list (``fred.SERIES``), each served by /api/bars/FRED:<ID> (`api/services/fred_series.py`) point in time: a value from
#: the session after the day ALFRED shows it published. A weekly series is served on daily and weekly charts, a monthly
#: one on monthly charts too.
_FRED_CHARTS = {"D": ["D"], "W": ["D", "W"], "BW": ["D", "W"]}
#: ⭐⭐ (lane D2) a weekly / monthly / quarterly series says it is one value per release, so the door's release-averaging
#: rule (`definition_conversation._release_cadences`) reads it as one
_FRED_RELEASE = {"W": "each week's release held until the next; ", "BW": "each release held until the next; ",
                 "M": "each month's release held until the next; ", "Q": "each quarter's release held until the next; "}


def _fred_reads() -> List[Dict[str, Any]]:
    from api.services.econ import fred
    out = []
    for sid, (freq, words) in sorted(fred.SERIES.items()):
        out.append({"ticker": f"FRED:{sid}", "family": "fred", "field": f"FRED:{sid}", "period": None, "venue": "bars",
                    "words": (f"{words} (FRED series {sid}, {_FRED_RELEASE.get(freq, '')}from the St. Louis Fed's "
                              "ALFRED vintages: each value from "
                              "the session after the day it was published, never a later revision on an earlier "
                              "date)"),
                    "charts": _FRED_CHARTS.get(freq, ["D", "W", "M"])})
    return out


#: ⭐⭐ (2026-12-02, owner ruling) VIX SPOT, read by a formula as `sym('CBOE:VIX', close)` from EXACTLY the bars the VIX
#: chart is served (`api/index_bars.py`, through `index_bars.index_alias` in `/api/bars`), so a formula never disagrees
#: with the chart the member sees. Its own entry: the Market Indicators registry's CBOE:VIX producer stays dormant.
VIX_SPOT_READ = {"ticker": "CBOE:VIX", "family": "mi_volatility", "field": "CBOE:VIX", "period": None, "venue": "bars",
                 "words": ("Cboe Volatility Index (VIX) spot, the members' VIX or ^VIX (the same bars as UCT's VIX chart, "
                           "Cboe's index level)"),
                 # ⭐⭐ (2026-12-01, lane D1) an index's daily row is keyed by the UNIX UTC MIDNIGHT of its session date,
                 # so it matched no stock bar (keyed by the date) and every value was blank: placed by its session date
                 # (`otherSymbols.js::placeDataReadRows`). Not on a weekly chart: the index's weekly row is keyed by its
                 # Monday and a stock's week by its Friday, so no week would match (served on D and M only).
                 "charts": ["D", "M"], "placement": "session-date"}

#: ⭐⭐ (2026-12-01, lane D1) THE CASH INDEXES, read by a formula from EXACTLY the bars their charts are served
#: (`api/index_bars.py::INDEX_MAP`, through `index_bars.index_alias` in every bars door), placed by session date as VIX
#: spot is (a value of session D on the chart bar of D: the index's close is known at that session's close, as the
#: stock's own close is). DECIDED, never an unchecked fetch: SPX, NDX and RUT are reads; DJX (Cboe's Dow index, the Dow
#: Jones Industrial Average over 100, the only Dow series UCT serves) is a read and says so; XSP and XND are the S&P 500
#: over 10 and the Nasdaq-100 over 100, the same series as SPX and NDX scaled, so they are not reads: their bare
#: spellings are ambiguous (`crossContext.json::ambiguousBare`) and the door names the read to use instead.
CASH_INDEX_READS = {
    "SPX": "the S&P 500 index (SPX)",
    "NDX": "the Nasdaq-100 index (NDX)",
    "RUT": "the Russell 2000 index (RUT)",
    "DJX": "Cboe's Dow Jones index (DJX, the Dow Jones Industrial Average divided by 100)",
}
CASH_INDEX_PREFIX = "INDEX:"
#: The spellings that are NOT reads, and the read that is (said by name wherever one is asked for).
CASH_INDEX_SCALED = {"XSP": ("INDEX:SPX", 10), "XND": ("INDEX:NDX", 100)}


def _cash_index_reads() -> List[Dict[str, Any]]:
    from api import index_bars
    out = []
    for sym, words in sorted(CASH_INDEX_READS.items()):
        if sym not in index_bars.INDEX_MAP:                     # the chart's own map is the authority
            continue
        out.append({"ticker": CASH_INDEX_PREFIX + sym, "family": "index", "field": CASH_INDEX_PREFIX + sym,
                    "period": None, "venue": "bars",
                    "words": (f"{words}, the same daily bars as UCT's {sym} chart, each session's close on that "
                              "session's bar"),
                    "charts": ["D", "M"], "placement": "session-date"})
    return out


#: ⭐⭐ (2026-12-01, lane D1; owner said "you decide", ruled YES under OR-2026-11-30-ALL-DATA) BITCOIN, read by a formula
#: as `sym('CRYPTO:BTCUSD', close)` from EXACTLY the bars UCT's BTCUSD chart is served (`api/crypto_bars.py`, FMP, through
#: `crypto_bars.pair_alias` in every bars door), only while `CRYPTO_BARS_ENABLED` serves it (`unserved_now`). A Bitcoin
#: day is a UTC day, closing at 19:00 / 20:00 New York, AFTER the stock session of the same date: on a stock chart each
#: session reads the newest UTC day closed BEFORE it (`placement: next-session`), never one closed after it.
CRYPTO_PREFIX = "CRYPTO:"


def _crypto_reads() -> List[Dict[str, Any]]:
    from api import crypto_bars
    out = []
    for pair, spec in sorted(crypto_bars.PAIRS.items()):
        out.append({"ticker": CRYPTO_PREFIX + pair, "family": "crypto", "field": CRYPTO_PREFIX + pair, "period": None,
                    "venue": "bars", "pair": pair,
                    "words": (f"{spec['name']} in US dollars ({pair}, the same daily bars as UCT's {pair} chart, from "
                              "FMP; a day is a UTC day, so on a stock chart each session reads the newest day that "
                              "closed before it)"),
                    "charts": ["D"], "placement": "next-session"})
    return out


#: ⭐⭐ LANE D2 (2026-12-01, the data-reach audit #3) UCT's ECONOMIC SERIES (``econ/registry/series.json``): every series a
#: member sees under Add indicator > Economic (enabled) whose PIT class is V or U, read as ``sym('ECON:<SYMBOL>', close)``
#: from ``/api/econ/bars/ECON:<SYMBOL>`` (`api/services/econ/formula_bars.py`, the econ door, never the stock bars route),
#: each value from the session its release became public. ⛔ An L- or X-class series is never written here: it is refused
#: by name wherever it is asked (`econ_refusal`).
def _econ_reads() -> List[Dict[str, Any]]:
    from api.services.econ import fred, formula_bars
    # and the FRED copy (ALFRED's vintages) of each L-class series members see, so it is readable point in time after all
    return formula_bars.reads() + formula_bars.fred_reads(held=fred.SERIES)


def econ_refusal(ticker: Any) -> Optional[str]:
    """⭐⭐ (lane D2) Why an ``ECON:`` ticker is NOT a formula read (an L- or X-class series, one not shown to members, an
    unknown or malformed id), as a clause the member reads; None for a read, and for any ticker not ``ECON:``."""
    from api.services.econ import formula_bars
    return formula_bars.refusal(ticker)


#: ⭐⭐ LANE D2 (2026-12-01, the data-reach audit #4) THE BREADTH LIBRARY'S OTHER UNIVERSES: every identity members can
#: see in breadth search and charts (``breadth_symbols.library_rows``: US: / NYSE: / NASDAQ: x every metric) whose
#: universe's membership is point in time (``breadth_universes`` source ``pit``), read as ``sym('US:A50', close)`` from
#: ``/api/bars/<id>?pit=1`` (`breadth_published.build_library_bars`): each session's value over that session's own
#: members. Written whatever the deploy publishes; gated where it is READ (`breadth_published.library_refusal`: not
#: published right now, or NYSE / Nasdaq while the exchange authority does not serve them, is refused by name).
BREADTH_LIBRARY_FAMILY = "breadth_library"


def _metric_meaning(metric: Any) -> str:
    """The metric's one member-facing sentence (`breadth_metrics.DESCRIPTIONS`), its full stop dropped; '' if none."""
    from api.services import breadth_metrics
    return str(breadth_metrics.DESCRIPTIONS.get(str(metric or ""), "") or "").strip().rstrip(".")


def _breadth_library_reads() -> List[Dict[str, Any]]:
    from api.services import breadth_universes as bu
    out = []
    for row in breadth_symbols.library_rows():
        sym, uni = (row.get("symbol") or "").upper(), bu.normalize(row["universe"])
        if not sym or sym in breadth_symbols.SYMBOLS or uni == bu.DEFAULT_UNIVERSE or not bu.is_pit(uni):
            continue
        out.append({"ticker": sym, "family": BREADTH_LIBRARY_FAMILY, "field": row["metric"], "period": None,
                    "venue": "bars",
                    # ⭐⭐ (2026-12-04, capability matrix A1974 A2057 A1862 A2768) and WHAT THE NUMBER COUNTS, inside
                    # the bracket (a name match never reads it): "Up-Volume Issues" was read as up VOLUME and stood in
                    # by total volume or by plain decliners, a different measure
                    "words": (f"{row['name']} over {row['universe_label']} ({bu.DESCRIPTIONS.get(uni, '')} Each "
                              "session's value is measured over that session's own members, never today's list run "
                              "back over the past"
                              + (f"; the number: {_metric_meaning(row['metric'])}" if _metric_meaning(row['metric'])
                                 else "") + ")"),
                    "charts": ["D"]})
    return out


def breadth_refusal(ticker: Any) -> Optional[str]:
    """⭐⭐ (lane D2) Why a Breadth Library read is NOT served right now (a clause the member reads), or None."""
    from api.services import breadth_published
    return breadth_published.library_refusal(str(ticker or ""))


def derive() -> List[Dict[str, Any]]:
    reads = []
    for symbol, spec in sorted(breadth_symbols.SYMBOLS.items()):
        metric = spec.get("metric")
        name = spec.get("name") or symbol
        source = _SOURCE_WORDS.get(metric, "UCT's own breadth calculation")
        reads.append({
            "ticker": symbol, "family": "uct_breadth", "field": metric, "period": None, "venue": "bars",
            # ⭐ (2026-11-29, point in time) a formula reads the series AS UCT PUBLISHED IT (`breadth_published`,
            # `/api/bars/<symbol>?pit=1`): each session's own value from that session, never a reconstructed or rebuilt one
            "words": (f"{name} (UCT's own score: UCT keeps no record of the score it published, so each session's "
                      "value is the current formula over that session's live record, never a reconstructed one)"
                      if metric == "breadth_score" else
                      f"{name} ({source}, each session's value as UCT published it that session, never a "
                      "reconstructed or rebuilt value)"),
            "charts": ["D"],
            **({"release": _RELEASE_METRICS[metric]} if metric in _RELEASE_METRICS else {}),
        })
    have = {r["ticker"] for r in reads}
    reads.extend(r for r in _market_indicator_reads() if r["ticker"] not in have)
    have = {r["ticker"] for r in reads}
    if VIX_SPOT_READ["ticker"] not in have:
        reads.append(dict(VIX_SPOT_READ))
    have = {r["ticker"] for r in reads}
    reads.extend(r for r in _cash_index_reads() + _crypto_reads() if r["ticker"] not in have)   # (lane D1)
    have = {r["ticker"] for r in reads}
    reads.extend(r for r in _fred_reads() if r["ticker"] not in have)
    have = {r["ticker"] for r in reads}
    reads.extend(r for r in _econ_reads() if r["ticker"] not in have)    # (lane D2) the econ registry, V/U only
    # ⭐⭐ (2026-11-30, gaps #5 + #8) the sector / industry / theme reads and UCT's volume breadth, point in time from
    # the evening record (`api/services/universe_pit.py::READS`)
    from api.services import universe_pit
    have = {r["ticker"] for r in reads}
    reads.extend(r for r in universe_pit.formula_reads() if r["ticker"] not in have)
    # ⭐⭐ (2026-12-01, D3-A) the screener's per-stock columns, each session's value from the screener history archive
    # (`api/services/screener_series.py::READS`), read on the chart's own symbol
    from api.services import screener_series
    have = {r["ticker"] for r in reads}
    reads.extend(r for r in screener_series.formula_reads() if r["ticker"] not in have)
    have = {r["ticker"] for r in reads}
    reads.extend(r for r in _breadth_library_reads() if r["ticker"] not in have)   # (lane D2) PIT-membership universes
    return sorted(reads, key=lambda r: r["ticker"])


def render(reads: List[Dict[str, Any]]) -> str:
    return json.dumps({"_": DOC, "reads": reads}, indent=2, ensure_ascii=False) + "\n"


def main(argv: List[str]) -> int:
    want = render(derive())
    if "--write" in argv:
        tmp = PATH.with_suffix(".json.tmp")
        tmp.write_text(want, encoding="utf-8", newline="\n")
        os.replace(tmp, PATH)
        print(f"formula_data_reads_uct: wrote {PATH.name} ({len(derive())} reads)")
        return 0
    have = PATH.read_text(encoding="utf-8") if PATH.exists() else ""
    if have != want:
        print("formula_data_reads_uct: the committed file and breadth_symbols.SYMBOLS disagree; run --write")
        return 1
    print("formula_data_reads_uct: agrees")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
