"""D3-A (2026-12-01) -- THE SCREENER'S PER-STOCK COLUMNS, AS A FORMULA READ ON THE CHART'S OWN SYMBOL.

"IV rank above 50", "the earnings surprise", "a beat streak of 3", "insider buying cluster", "fund adds", "beta",
"stage 2", "forward PE", "PEG": each a screener column (``app/src/pages/screener/columnDefs.js``) a member SEES on the
Screener, and each now a formula read, ``sym('SCR:IV_RANK', close)``, on a daily chart. The chart asks
``/api/bars/SCR:IV_RANK@AAPL`` (``memberSeries.js::ownDataFetchSymbol``, the chart-scoped wire form).

⛔⛔ POINT IN TIME FROM THE ARCHIVE ONLY. Every value is read from the screener's HISTORY ARCHIVE
(``screener/asof_archive.py``: one file per market session, the rows of that session as the nightly build showed them,
or as the history backfill rebuilt them point in time). A session's value is first drawn on the NEXT session's bar
(``next_session``): the nightly build describing session T lands around 03:00 the next morning, so it is public in
T+1 (UCT's rule: a value sits on the session it became public), never earlier.
Nothing here computes a column: a session file that does not hold a column holds no value for it
(``asof_columns``: "a column a past day cannot hold stays absent"), so its bar has none. Each series says, by name,
where its history begins, and whether that is the archive's first session.

THE INDEX. Reading every session file per request is ruled out (~5,000 sessions since 2006, ~1 MB each). The index is
built INCREMENTALLY (``update_index``, run by the worker): one panel per (column, calendar year), each ticker's values
for that year compressed on their own, so a read decompresses only its own ticker's rows. A session is indexed once
(re-indexed only when the archive republished it), and its year's panel is rewritten with it. Panels and the manifest
are written locally (tmp + ``os.replace``) and uploaded to R2 (``screener_series/v1/``); the web reads R2, keeping a
local copy.

TEXT COLUMNS. A letter grade or a rotation quadrant is stored as a number whose meaning the read's words say
(``READS``): A to E as 5 to 1, ER grade A+ to F as 12 to 0 (``setup_grade.LETTER_THRESHOLDS``), the quadrant by its
place in ``relative_strength.RRG_QUADRANT_NAMES``. A value outside the ladder is no value, never a guess.

REFUSED BY NAME (``REFUSALS``): a column that only exists during the live session (``snapshot_db.LIVE_ONLY_COLUMNS``,
never archived: "current-only"), a column of names (``TEXT_ONLY``), and any other column (not one of these reads).
"""
from __future__ import annotations

import json
import logging
import math
import os
import re
import struct
import threading
import time
import zlib
from datetime import date, timedelta
from typing import Any, Callable, Dict, Iterable, List, Mapping, Optional, Tuple

import numpy as np

_log = logging.getLogger("screener_series")

PREFIX = "screener_series/v1"
MANIFEST_KEY = f"{PREFIX}/manifest.json"
FORMAT = b"UCTS1"
#: ``SCR:IV_RANK`` and its chart-scoped wire form ``SCR:IV_RANK@AAPL``.
TICKER_RE = re.compile(r"^SCR:([A-Z0-9_]{2,40})(?:@([A-Z][A-Z0-9.\-]{0,9}))?$")
FAMILY = "uct_screener_symbol"

_AS_SHOWN = ("as UCT's screener held it for that session (the nightly screener build, which lands around 03:00 the "
             "next morning, or the history backfill's point-in-time rebuild of that day), each session's value first "
             "drawn on the NEXT session's bar, the session it became public, and never earlier")

#: column -> (kind, words). kind: ``num`` (the stored number), ``letter5`` (A..E -> 5..1), ``grade`` (A+..F -> 12..0),
#: ``quadrant`` (Leading 1, Weakening 2, Lagging 3, Improving 4). ⭐ THE ONE LIST: the formula vocabulary, the route and
#: the index are derived from it.
READS: Dict[str, Tuple[str, str]] = {
    "uct_composite": ("num", "the UCT Composite rating, 1-99 (the house composite of the EPS, RS, growth, SMR, "
                             "accumulation/distribution and value ratings; a rebuilt past session has no value leg, so "
                             "it renormalises over the rest)"),
    "rating_eps": ("num", "the EPS rating, 1-99 (earnings growth ranked against every rated company)"),
    "rating_growth": ("num", "the growth rating, 1-99 (the blend of earnings and sales growth ranked against every rated "
                             "company)"),
    "rating_value": ("num", "the value rating, 1-99, higher is cheaper"),
    "rating_smr": ("num", "the SMR rating, 1-99 (sales growth, margins and return on equity)"),
    "sponsorship": ("letter5", "the sponsorship grade (institutional ownership graded in fifths), A=5, B=4, C=3, D=2, "
                               "E=1"),
    "accdis": ("letter5", "the accumulation/distribution grade (A/D rating: up-day over down-day volume, 65 sessions), "
                          "A=5, B=4, C=3, D=2, E=1"),
    "sector_rs_pct": ("num", "the sector RS rank, 1-99 (relative strength ranked within the stock's own sector)"),
    "iv_rank": ("num", "the IV rank, 0-100 (where the latest implied volatility sits between its 52-week low and "
                       "high)"),
    "iv_percentile": ("num", "the IV percentile, 0-100 (the share of the past year's sessions with lower implied "
                             "volatility)"),
    "implied_move_pct": ("num", "the options-implied earnings move, in percent, of an upcoming report"),
    "eps_surprise_last": ("num", "the earnings surprise of the newest report, in percent (EPS surprise: reported EPS "
                                 "against the consensus)"),
    "eps_beat_streak": ("num", "the earnings beat streak: reported quarters in a row that beat the EPS consensus"),
    "insider_buys_30d": ("num", "insider buying: Form 4 open-market purchases filed in the last 30 days (a count)"),
    "insider_buy_value_30d": ("num", "insider buying in dollars: the value of Form 4 open-market purchases filed in "
                                     "the last 30 days"),
    "insider_cluster_days": ("num", "the insider buying cluster: days in the window on which insiders bought (an "
                                    "insider cluster buy)"),
    "fund_net_adds": ("num", "fund adds: funds adding to or opening a stake less funds cutting or selling out, from "
                             "13F filings (the fund adds count)"),
    "inst_pct": ("num", "institutional ownership, percent of the company held by institutions"),
    "insider_own_pct": ("num", "insider ownership, percent of the company held by insiders"),
    "stage2": ("num", "the Weinstein stage 2 flag, 1 in stage 2 (close above the 50, 150 and 200-day averages in "
                      "order, the 200-day rising), else 0"),
    "stage4": ("num", "the Weinstein stage 4 flag, 1 in stage 4 (the mirror of stage 2), else 0"),
    "pattern_engine_conf": ("num", "the pattern engine's confidence, 0-100, of its best active detection (a raw "
                                   "detector score)"),
    "pattern_engine_dir": ("num", "the direction of the pattern engine's best active detection: 1 bullish, -1 "
                                  "bearish, 0 neutral"),
    "pattern_engine_vcp": ("num", "the pattern engine's VCP flag, 1 with an active VCP detection, else 0"),
    "pattern_engine_flat_base": ("num", "the pattern engine's flat base flag, 1 with an active flat-base detection, "
                                        "else 0"),
    "base_relation_count": ("num", "the base count of named structures (Darvas box, green line breakout, pocket "
                                   "pivot, power play) that fired beyond the base shape"),
    "base_pivot_px": ("num", "the base pivot price of the stock's current base structure"),
    "rrg_quadrant": ("quadrant", "the RRG rotation quadrant against SPY: 1 Leading, 2 Weakening, 3 Lagging, 4 "
                                 "Improving"),
    "earnings_setup_grade": ("grade", "the earnings setup grade (ER grade), A+=12, A=11, A-=10, B+=9, B=8, B-=7, "
                                      "C+=6, C=5, C-=4, D+=3, D=2, D-=1, F=0"),
    "pe_fwd": ("num", "the forward PE (forward P/E: price over the consensus forward earnings estimate)"),
    "peg": ("num", "the PEG ratio (P/E divided by the earnings growth rate)"),
    "eps_next_y_growth": ("num", "the analysts' EPS growth estimate for the coming fiscal period (EPS next Y), in percent "
                                 "(an estimate)"),
    "eps_next_5y_growth": ("num", "the analysts' long-term EPS growth estimate (EPS next 5Y, per annum), in percent (an "
                                  "estimate)"),
    "beta": ("num", "the beta: sensitivity to the broad market (1.0 moves with it)"),
    "index_sp500": ("num", "S&P 500 membership, 1 a member of the S&P 500 index, else 0"),
    "index_ndx": ("num", "Nasdaq-100 membership, 1 a member of the Nasdaq-100 index, else 0"),
    "days_to_lockup": ("num", "the days to the IPO lockup expiry"),
    "seas_month_avg": ("num", "the seasonality average: the stock's average return in this calendar month over past "
                              "years, in percent"),
    "seas_month_up_pct": ("num", "the seasonality up percent: the share of past years the stock rose in this "
                                 "calendar month"),
    "seas_month_years": ("num", "the seasonality years: how many past years the seasonality figures rest on"),
    "opt_net_premium_1d": ("num", "the options flow net premium of the stock's newest session in dollars (bullish less "
                                  "bearish premium of the session's classified flow)"),
    "opt_bull_pct_1d": ("num", "the options flow bullish percent of the stock's newest session (bullish premium as a "
                               "percent of its classified premium)"),
    "opt_net_premium_5d": ("num", "the options flow net premium of the stock's five newest sessions in dollars "
                                  "(bullish less bearish premium)"),
    "factor_mkt": ("num","the factor loading on the market (SPY)"),
    "factor_size": ("num", "the factor loading on size"),
    "factor_growth": ("num", "the factor loading on the growth factor (growth stocks over value stocks)"),
    "factor_mom": ("num", "the factor loading on momentum"),
    "factor_r2": ("num", "the factor R squared: the share of the stock's moves the factors explain"),
}

#: ⭐⭐ (2026-12-27) MORE OF THE SCREENER AS READS: the numbers a member sees on the Screener that no other read holds
#: and no formula can build (the enterprise value ratios, the debt, liquidity and spending ratios, the float and short
#: interest as a percent of it, the estimate, guidance and sales-surprise figures, the RS rating over other windows).
#: Each is the archive's own cell, placed as every read above is (the next session).
#: ⛔ ONE INDEXER PER COLUMN. These are indexed by the metric history job (``metric_history.indexed_columns``, which
#: keeps its record per column and year, so a column added here later gets its whole history, the newest year first),
#: never by ``update_index`` below: two jobs rewriting one panel is a lost update waiting for its night. ``series``
#: reads their record there (``_shared_manifest``), and says so while a column's earlier years are still being indexed.
#: ⛔ NOT HERE, each for its reason: a number another read already holds from a dated source (the margins, ROE, EPS,
#: shares outstanding, the RS Rating, UCT 20 membership, dark-pool prints, price target, days to cover, days to
#: earnings: ``EV-F...`` reads); a number a formula builds exactly from the chart's own close and a filed figure, on
#: the bar itself and not a session later (market cap, P/E, P/S, P/B, P/FCF, the earnings and cash flow yields, ROA,
#: asset turnover, growth against the year-ago quarter, the margin changes); a number a formula computes from the
#: chart's own bars (ADR, ATR, relative volume, historical volatility, the RS line flags, pocket pivots); a column
#: whose own name is an everyday word of a request, which the turn matcher would hand to unrelated asks (min, profit,
#: working, cycle, quality, prior, div); per-share figures and share counts
#: (the archive keeps those as traded, so a split would draw a cliff that never happened); the five-year growth rates
#: (two definitions meet under one name where the rebuilt history joins the nightly one); and columns the archive does
#: not store (the group rank, IPO age).
SHARED_READS: Dict[str, Tuple[str, str]] = {
    # float and short interest
    "float_pct": ("num", "the float as a percent of shares outstanding (float percent, free float percent)"),
    "short_float_pct": ("num", "the shares sold short as a percent of the float (short float, short interest "
                               "percent of float), from FINRA's short interest reports, so it changes only with a "
                               "new report"),
    "short_interest_chg_pct": ("num", "the percent change in shares sold short since the previous FINRA short "
                                      "interest report (short interest change): above zero is more shares short"),
    # valuation
    "p_ocf": ("num", "the price to operating cash flow ratio (P/OCF, price to cash flow): market value divided by "
                     "trailing twelve month operating cash flow, a ratio and not a percent"),
    "ev_sales": ("num", "the enterprise value to sales ratio (EV/Sales, EV/revenue): enterprise value divided by "
                        "trailing twelve month revenue, a ratio and not a percent"),
    "ev_ebitda": ("num", "the enterprise value to EBITDA ratio (EV/EBITDA): enterprise value divided by trailing "
                         "twelve month EBITDA, a ratio and not a percent"),
    "ev_fcf": ("num", "the enterprise value to free cash flow ratio (EV/FCF): enterprise value divided by trailing "
                      "twelve month free cash flow, a ratio and not a percent"),
    "enterprise_value": ("num", "the enterprise value in dollars (EV): market value plus debt less cash, the data "
                                "vendor's figure; a dollar figure, never in millions"),
    "dividend_yield": ("num", "the dividend yield in percent: trailing twelve month dividends per share divided by "
                              "the share price; a stock with no dividend reads zero on recent sessions and has no "
                              "value on older rebuilt sessions"),
    "payout_ratio": ("num", "the dividend payout ratio in percent: trailing twelve month dividends divided by "
                            "earnings"),
    # profitability, balance sheet and cash
    "ebitda_margin": ("num", "the EBITDA margin in percent: trailing twelve month EBITDA divided by revenue"),
    "ebit_margin": ("num", "the EBIT margin in percent: trailing twelve month earnings before interest and taxes "
                           "divided by revenue"),
    "roic": ("num", "the return on invested capital in percent (ROIC), the data vendor's figure"),
    "roce": ("num", "the return on capital employed in percent (ROCE), the data vendor's figure"),
    "debt_to_equity": ("num", "the debt to equity ratio (D/E): total debt divided by shareholders' equity, a ratio "
                              "and not a percent"),
    "current_ratio": ("num", "the current ratio: current assets divided by current liabilities, a ratio and not a "
                             "percent"),
    "quick_ratio": ("num", "the quick ratio: liquid current assets divided by current liabilities, a ratio and not "
                           "a percent; the data vendor's figure"),
    "cash_ratio": ("num", "the cash ratio: cash and equivalents divided by current liabilities, a ratio and not a "
                          "percent; the data vendor's figure"),
    "interest_coverage": ("num", "the interest coverage ratio: operating earnings divided by interest expense, a "
                                 "ratio and not a percent; the data vendor's figure"),
    "net_debt_to_ebitda": ("num", "the net debt to EBITDA ratio: total debt less cash, divided by trailing twelve "
                                  "month EBITDA, a ratio and not a percent"),
    "tax_rate": ("num", "the effective tax rate in percent: trailing twelve month income tax divided by pretax "
                        "income; the data vendor's figure"),
    "capex_to_revenue": ("num", "the capital spending as a percent of revenue (capex to revenue), trailing twelve "
                                "month, the data vendor's figure"),
    "rnd_to_revenue": ("num", "the research and development spending as a percent of revenue (R&D to revenue), "
                              "trailing twelve month; no value, never zero, for a company that reports none"),
    "sbc_to_revenue": ("num", "the stock compensation as a percent of revenue (SBC to revenue), trailing twelve "
                              "month"),
    "lt_debt_to_capital": ("num", "the long-term debt to capital ratio: long-term debt divided by total capital, a "
                                  "fraction and not a percent"),
    # growth, from filings
    "blended_growth": ("num", "the blended growth rate in percent: the screener's blend of quarterly EPS growth and "
                              "quarterly sales growth, each against the same quarter twelve months earlier, EPS "
                              "weighing more"),
    "rev_accel_q": ("num", "the count of quarters in a row in which sales growth against the same quarter twelve "
                           "months earlier was above the quarter before it (sales acceleration); zero when the "
                           "newest quarter did not accelerate"),
    "eps_streak_25": ("num", "the count of quarters in a row, from the newest reported quarter, with diluted EPS up "
                             "a quarter or more against the same quarter twelve months earlier (EPS growth streak)"),
    "shares_chg_1y": ("num", "the percent change in shares outstanding against about twelve months earlier, "
                             "split-adjusted (share count change, dilution, buyback)"),
    # growth, estimates and surprises, from the earnings record
    "eps_yoy_last": ("num", "the EPS growth in percent of the newest earnings report against the same quarter "
                            "twelve months earlier, on the analyst basis (EPS growth of the newest report); no "
                            "value when the earlier quarter was under zero"),
    "eps_yoy_low_3": ("num", "the weakest EPS growth in percent among the newest three earnings reports, each "
                             "against the same quarter twelve months earlier, on the analyst basis; no value until "
                             "all three reports hold a growth figure"),
    "eps_accel_reports": ("num", "the count of earnings reports in a row in which EPS growth against the same "
                                 "quarter twelve months earlier was above the report before it (EPS acceleration); "
                                 "zero when the newest report did not accelerate"),
    "sales_yoy_last": ("num", "the sales growth in percent of the newest earnings report against the same quarter "
                              "twelve months earlier (sales growth of the newest report)"),
    "sales_yoy_low_3": ("num", "the weakest sales growth in percent among the newest three earnings reports, each "
                               "against the same quarter twelve months earlier; no value until all three reports "
                               "hold a growth figure"),
    "sales_accel_reports": ("num", "the count of earnings reports in a row in which sales growth against the same "
                                   "quarter twelve months earlier was above the report before it (sales "
                                   "acceleration); zero when the newest report did not accelerate"),
    "eps_growth_next_q": ("num", "the EPS growth in percent that the analyst consensus for the next quarter implies "
                                 "against the same quarter twelve months earlier (next quarter EPS growth "
                                 "estimate); an estimate, never a reported figure"),
    "sales_growth_next_q": ("num", "the sales growth in percent that the analyst consensus for the next quarter "
                                   "implies against the same quarter twelve months earlier (next quarter sales "
                                   "growth estimate); an estimate, never a reported figure"),
    "guide_eps_vs_est": ("num", "the company's own EPS guidance for the next quarter against the analyst consensus, "
                                "as a percent of the consensus (EPS guidance against the estimate)"),
    "sales_surprise_last": ("num", "the revenue surprise in percent of the newest earnings report: reported revenue "
                                   "against the analyst consensus (sales surprise, revenue beat)"),
    "sales_beat_streak": ("num", "the sales beat streak: earnings reports in a row in which revenue beat the "
                                 "analyst consensus"),
    # relative strength over other windows, and the leaders list
    "rs_rating_1m": ("num", "the one month relative strength rating, 1-99 (the one month price return ranked "
                            "against every rated stock) (RS 1M); not the RS Rating itself (EV-FRR-D0)"),
    "rs_rating_3m": ("num", "the three month relative strength rating, 1-99 (the price return over one, two and "
                            "three months ranked against every rated stock) (RS 3M); not the RS Rating itself "
                            "(EV-FRR-D0)"),
    "rs_rating_6m": ("num", "the six month relative strength rating, 1-99 (the three and six month price return "
                            "ranked against every rated stock, the newest three months weighing more) (RS 6M); not "
                            "the RS Rating itself (EV-FRR-D0)"),
    "rs_rating_9m": ("num", "the nine month relative strength rating, 1-99 (the three, six and nine month price "
                            "return ranked against every rated stock, the newest three months weighing more) (RS "
                            "9M); not the RS Rating itself (EV-FRR-D0)"),
    "rs_leaders_member": ("num", "UCT RS Leaders list membership, 1 on a session the stock is on UCT's RS Leaders "
                                 "list, else 0"),
    # after a report, and index membership
    "post_earn_drift_5d": ("num", "the post earnings drift in percent: the price change over the five sessions "
                                  "after the newest earnings report's first session; no value until the fifth "
                                  "session after it"),
    "index_dow": ("num", "Dow Jones Industrial Average membership (the Dow, DJIA), 1 a member of the index, else 0"),
    "index_r2k": ("num", "Russell 2000 membership (R2K, the small-cap index), 1 a member of the Russell 2000 index, "
                         "else 0"),
}
assert not (set(READS) & set(SHARED_READS))
#: Every screener read: the ones indexed here, then the shared ones.
ALL_READS: Dict[str, Tuple[str, str]] = {**READS, **SHARED_READS}

#: Columns of names, never one number a formula compares.
TEXT_ONLY = {
    "pattern_engine_ids": "SCR:PATTERN_ENGINE_VCP / SCR:PATTERN_ENGINE_FLAT_BASE / SCR:PATTERN_ENGINE_DIR",
    "base_shape": "SCR:BASE_RELATION_COUNT / SCR:BASE_PIVOT_PX",
    "base_shape_label": "SCR:BASE_RELATION_COUNT / SCR:BASE_PIVOT_PX",
    "base_matches": "SCR:BASE_RELATION_COUNT",
    "base_render": "SCR:BASE_RELATION_COUNT",
}

REFUSALS = {
    "screener:unknown": "is not one of the screener columns a formula reads",
    "screener:current-only": "is a current-only screener column",
    "screener:text": "is a screener column of names, not one number",
    "screener:needs-chart": "is read on a chart's own symbol",
    "screener:timeframe": "is a daily series",
}


class ScreenerRefused(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def current_only() -> frozenset:
    """The columns a past day cannot hold: the live session's own (``snapshot_db.LIVE_ONLY_COLUMNS``: the live relative
    volume and the premarket price and change, never archived). Derived, never typed here."""
    from api.services.screener import snapshot_db
    return frozenset(snapshot_db.LIVE_ONLY_COLUMNS)


def ticker_of(column: str) -> str:
    return "SCR:" + column.upper()


# ── values (text columns as numbers) ─────────────────────────────────────────────────────────────────────────────────

_LETTER5 = {"A": 5.0, "B": 4.0, "C": 3.0, "D": 2.0, "E": 1.0}


def _grade_ladder() -> Dict[str, float]:
    from api.services import setup_grade
    letters = [ltr for _t, ltr in setup_grade.LETTER_THRESHOLDS]
    n = len(letters)
    out = {ltr: float(n - i) for i, ltr in enumerate(letters)}
    out[setup_grade.FLOOR_LETTER] = 0.0
    return out


def _quadrants() -> Dict[str, float]:
    from api.services import relative_strength as rs
    return {name: float(i + 1) for i, name in enumerate(rs.RRG_QUADRANT_NAMES)}


def coder(kind: str) -> Callable[[Any], Optional[float]]:
    """The function turning one stored cell of a ``kind`` column into the read's number, or None (no value)."""
    if kind == "num":
        def num(v):
            if isinstance(v, bool):
                return float(v)
            if isinstance(v, (int, float, np.floating, np.integer)):
                f = float(v)
                return f if math.isfinite(f) else None
            return None
        return num
    table = {"letter5": _LETTER5, "grade": _grade_ladder() if kind == "grade" else {},
             "quadrant": _quadrants() if kind == "quadrant" else {}}[kind]

    def text(v):
        return table.get(str(v).strip()) if isinstance(v, str) else None
    return text


# ── the store ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def cache_dir() -> str:
    d = os.environ.get("SCREENER_SERIES_DIR")
    if not d:
        base = os.environ.get("DATA_DIR") or ("/data" if os.path.isdir("/data") else os.path.join(
            os.path.dirname(os.path.abspath(__file__)), "..", "..", "data"))
        d = os.path.join(base, "screener_series")
    os.makedirs(d, exist_ok=True)
    return d


def panel_key(column: str, year: int) -> str:
    return f"{PREFIX}/{column}/{int(year)}.bin"


def _local(key: str) -> str:
    path = os.path.join(cache_dir(), *key[len(PREFIX) + 1:].split("/"))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    return path


def _write_local(key: str, data: bytes) -> None:
    path = _local(key)
    tmp = f"{path}.{os.getpid()}.{threading.get_ident()}.part"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)


def _read_local(key: str) -> Optional[bytes]:
    try:
        with open(_local(key), "rb") as f:
            return f.read()
    except FileNotFoundError:
        return None


def _r2_get(key: str) -> Optional[bytes]:
    from api.services.screener import asof_archive
    return asof_archive._r2_get(key)


def _r2_put(key: str, data: bytes, content_type: str) -> bool:
    from api.services.screener import asof_archive
    return asof_archive._r2_put_retrying(key, data, content_type)


def encode_panel(column: str, year: int, sessions: List[int], rows: Mapping[str, np.ndarray]) -> bytes:
    """One (column, year) panel: ``sessions`` ascending, ``rows`` {TICKER: float32 array aligned to sessions, NaN =
    no value}. A ticker with no value all year is left out."""
    body = bytearray()
    index = {}
    for t in sorted(rows):
        arr = np.asarray(rows[t], dtype=np.float32)
        if arr.shape != (len(sessions),) or not np.isfinite(arr).any():
            continue
        blob = zlib.compress(arr.tobytes(), 6)
        index[t] = [len(body), len(blob)]
        body += blob
    head = json.dumps({"column": column, "year": int(year), "sessions": [int(s) for s in sessions],
                       "rows": index}).encode()
    return FORMAT + struct.pack(">I", len(head)) + head + bytes(body)


class Panel:
    def __init__(self, data: bytes):
        if not data or data[:5] != FORMAT:
            raise ValueError("not a screener series panel")
        (hlen,) = struct.unpack(">I", data[5:9])
        head = json.loads(data[9:9 + hlen].decode())
        self._body = memoryview(data)[9 + hlen:]
        self.column = head["column"]
        self.year = int(head["year"])
        self.sessions: List[int] = [int(s) for s in head["sessions"]]
        self._rows = head["rows"]

    def tickers(self) -> List[str]:
        return list(self._rows)

    def row(self, ticker: str) -> Optional[np.ndarray]:
        meta = self._rows.get(ticker)
        if not meta:
            return None
        off, ln = meta
        return np.frombuffer(zlib.decompress(bytes(self._body[off:off + ln])), dtype=np.float32,
                             count=len(self.sessions))

    def rows(self) -> Dict[str, np.ndarray]:
        return {t: self.row(t).copy() for t in self._rows}


def _empty_manifest() -> dict:
    return {"version": 1, "sessions": {}, "panels": {}, "begins": {}, "archive_begins": None, "updated": None}


def _parse_manifest(raw: Optional[bytes]) -> Optional[dict]:
    if not raw:
        return None
    try:
        m = json.loads(raw.decode())
        return m if isinstance(m, dict) and m.get("version") == 1 else None
    except Exception:                                                  # noqa: BLE001
        return None


# ── the index, built incrementally (the worker) ──────────────────────────────────────────────────────────────────────

#: Columns indexed per read of a year's sessions (bounds the pass's memory: group x tickers x sessions float32).
COLUMN_GROUP = 12


def _load_once(session: int):
    """``asof_archive.load`` without keeping the session in its in-memory LRU (an index pass reads each session once)."""
    from api.services.screener import asof_archive
    sess = asof_archive.load(session)
    with asof_archive._LOAD_LOCK:
        asof_archive._LOADED.pop(int(session), None)
    return sess


def update_index(load: Optional[Callable[[int], Any]] = None, sessions: Optional[Iterable[int]] = None,
                 at_map: Optional[Mapping[int, float]] = None, *, upload: bool = True,
                 columns: Optional[Iterable[str]] = None, max_sessions: Optional[int] = None) -> dict:
    """Index every archived session not indexed yet (or republished since), into the (column, year) panels.

    ``load(session)`` -> an ``asof_archive.Session`` (or None: not readable now, left for the next pass);
    ``sessions``: the archive's sessions; ``at_map``: {session: when it was published}. ⛔ A session's values are
    written only into ITS OWN year's panel at ITS OWN place: an indexed session is never touched again unless the
    archive republished it. ``max_sessions`` bounds one pass (the oldest first), so a first build resumes."""
    from api.services.screener import asof_archive
    load = load or _load_once
    if sessions is None:
        sessions = asof_archive.available_sessions(force=True)
        at_map = dict(asof_archive._AVAIL.get("at_map") or {})
    at_map = dict(at_map or {})
    cols = [c for c in (columns or READS) if c in READS]
    manifest = (_parse_manifest(_r2_get(MANIFEST_KEY)) if upload else None) \
        or _parse_manifest(_read_local(MANIFEST_KEY)) or _empty_manifest()
    done: Dict[str, float] = manifest["sessions"]
    todo = sorted(int(s) for s in sessions
                  if str(int(s)) not in done or float(at_map.get(int(s)) or 0.0) > float(done[str(int(s))] or 0.0))
    if max_sessions is not None:
        todo = todo[:int(max_sessions)]
    if not todo:
        return {"indexed": 0, "sessions": len(done)}
    coders = {c: coder(READS[c][0]) for c in cols}
    by_year: Dict[int, List[int]] = {}
    for s in todo:
        by_year.setdefault(s // 10000, []).append(s)
    indexed, failed, written = set(), set(), 0
    for year, new in sorted(by_year.items()):
        # ⛔ a column group at a time, each session read once per group: a year's sessions are never held together
        for g in range(0, len(cols), COLUMN_GROUP):
            group = cols[g:g + COLUMN_GROUP]
            state = {}
            for col in group:
                key = panel_key(col, year)
                raw = _read_local(key) or (_r2_get(key) if upload else None)
                try:
                    old = Panel(raw) if raw else None
                except ValueError:
                    old = None
                old_sessions = old.sessions if old else []
                all_sessions = sorted(set(old_sessions) | set(new))
                place = {s: i for i, s in enumerate(all_sessions)}
                rows: Dict[str, np.ndarray] = {}
                if old:
                    where = np.array([place[s] for s in old_sessions], dtype=np.int64)
                    for t, arr in old.rows().items():
                        full = np.full(len(all_sessions), np.nan, dtype=np.float32)
                        full[where] = arr
                        rows[t] = full
                for t in rows:                           # a republished session: its old values go, never kept
                    for s in new:
                        rows[t][place[s]] = np.nan
                state[col] = (key, all_sessions, place, rows)
            for s in new:
                sess = load(s)
                if sess is None:
                    failed.add(s)
                    continue
                indexed.add(s)
                for col in group:
                    vals = sess.col(col)
                    if vals is None:
                        continue
                    _key, all_sessions, place, rows = state[col]
                    i, code = place[s], coders[col]
                    for j, t in enumerate(sess.tickers):
                        x = code(vals[j])
                        if x is None:
                            continue
                        if t not in rows:
                            rows[t] = np.full(len(all_sessions), np.nan, dtype=np.float32)
                        rows[t][i] = x
                del sess
            for col, (key, all_sessions, place, rows) in state.items():
                if not rows:
                    continue
                data = encode_panel(col, year, all_sessions, rows)
                _write_local(key, data)
                if upload and not _r2_put(key, data, "application/octet-stream"):
                    raise RuntimeError(f"screener series panel {key} upload failed")
                manifest["panels"].setdefault(col, {})[str(year)] = time.time()
                written += 1
                firsts = [int(np.argmax(np.isfinite(r))) for r in rows.values() if np.isfinite(r).any()]
                if firsts:
                    first = all_sessions[min(firsts)]
                    b = manifest["begins"].get(col)
                    manifest["begins"][col] = first if b is None else min(int(b), first)
    # a session is indexed when every column group read it (a later group's failed read leaves it for the next pass,
    # which writes the same values again: indexing a session twice gives the same panel)
    for s in sorted(indexed - failed):
        done[str(s)] = time.time()
    manifest["archive_begins"] = min(int(k) for k in done) if done else None
    manifest["updated"] = time.time()
    data = json.dumps(manifest, sort_keys=True).encode()
    _write_local(MANIFEST_KEY, data)
    if upload and not _r2_put(MANIFEST_KEY, data, "application/json"):
        raise RuntimeError("screener series manifest upload failed")
    _forget()
    return {"indexed": len(indexed - failed), "skipped": len(failed), "panels": written, "sessions": len(done)}


# ── the reads (the web) ──────────────────────────────────────────────────────────────────────────────────────────────

_MANIFEST = {"at": 0.0, "m": None}
MANIFEST_TTL_S = 300.0
_PANELS: Dict[Tuple[str, int], Tuple[float, Panel]] = {}
_PANELS_MAX = 64
_LOCK = threading.Lock()


def _forget() -> None:
    with _LOCK:
        _MANIFEST["at"], _MANIFEST["m"] = 0.0, None
        _SHARED["at"], _SHARED["m"] = 0.0, None
        _PANELS.clear()


def manifest() -> dict:
    now = time.time()
    with _LOCK:
        if _MANIFEST["m"] is not None and now - _MANIFEST["at"] < MANIFEST_TTL_S:
            return _MANIFEST["m"]
    m = _parse_manifest(_r2_get(MANIFEST_KEY))
    if m is not None:
        _write_local(MANIFEST_KEY, json.dumps(m, sort_keys=True).encode())
    else:
        m = _parse_manifest(_read_local(MANIFEST_KEY)) or _empty_manifest()
    with _LOCK:
        _MANIFEST["at"], _MANIFEST["m"] = now, m
    return m


def _panel(column: str, year: int, published: float) -> Optional[Panel]:
    k = (column, int(year))
    with _LOCK:
        hit = _PANELS.get(k)
        if hit is not None and hit[0] >= published:
            _PANELS.pop(k)
            _PANELS[k] = hit
            return hit[1]
    key = panel_key(column, year)
    path = _local(key)
    raw = None
    if os.path.exists(path) and os.path.getmtime(path) >= published:
        raw = _read_local(key)
    if raw is None:
        raw = _r2_get(key)
        if raw:
            _write_local(key, raw)
        else:
            raw = _read_local(key)
    if not raw:
        return None
    try:
        p = Panel(raw)
    except ValueError:
        return None
    with _LOCK:
        _PANELS[k] = (published, p)
        while len(_PANELS) > _PANELS_MAX:
            _PANELS.pop(next(iter(_PANELS)))
    return p


def _iso(session: int) -> str:
    s = str(int(session))
    return f"{s[:4]}-{s[4:6]}-{s[6:]}"


def next_session(session: int) -> Optional[str]:
    """The ISO day of the first market session AFTER ``session`` (YYYYMMDD), or None when none follows within the
    calendar's search window. ⛔ UCT's point-in-time rule: a value is placed on the session it became public, and the
    nightly screener build describing session T lands around 03:00 the next morning, so T's value is public in T+1."""
    from api.services import pine_financial as pf
    d = date.fromisoformat(_iso(session)) + timedelta(days=1)
    for _ in range(pf._SESSION_SEARCH_DAYS):
        if pf._session_close_utc(d) is not None:
            return d.isoformat()
        d += timedelta(days=1)
    return None


#: a session published (indexed) within this long of its own close is the NIGHTLY build's; later, a backfill's rebuild
NIGHTLY_WINDOW_S = 4 * 86400.0


def knowable_session(session: int, published: Any = None) -> Optional[str]:
    """⭐⭐ (2026-12-08 maint1, 5) The ISO day a session's value is FIRST drawn on: the next session (``next_session``),
    or LATER when the nightly build that holds it was published after that session's close. Measured: the oracle's
    knowable-from check found the NEWEST screener row (1 value of 1,498) one session early: its nightly build landed
    after the next session's close, and ``next_session`` alone drew it on that session. ``published``: when the index
    took the session (unix seconds; the manifest's ``sessions``), read only within ``NIGHTLY_WINDOW_S`` of the
    session's close; a backfill's point-in-time rebuild (published long after) keeps the next-session rule. Never
    earlier than ``next_session``."""
    day = next_session(session)
    if day is None:
        return None
    try:
        at = float(published) if published is not None else 0.0
        if at <= 0:
            return day
        from api.services import pine_financial as pf
        close = pf._session_close_utc(date.fromisoformat(_iso(session)))
        if close is None or at - close.timestamp() > NIGHTLY_WINDOW_S:
            return day
        known = pf.known_from(at)
        return known if known and known > day else day
    except Exception:  # noqa: BLE001 -- the next-session rule stands
        return day


def series(column: str, symbol: str, m: Optional[dict] = None) -> dict:
    """``{bars, begins, first_session, column_begins, archive_begins}``: the symbol's value of one column on every
    archived session that holds it, each drawn on the NEXT session's bar (``next_session``); ``first_session`` is the
    archive session the first value describes."""
    shared = column in SHARED_READS
    m = m or (_shared_manifest() if shared else manifest())
    bars = []
    for year, published in sorted(((int(y), float(at or 0.0)) for y, at in (m["panels"].get(column) or {}).items())):
        p = _panel(column, year, published)
        if p is None:
            continue
        row = p.row(symbol)
        if row is None:
            continue
        for s, v in zip(p.sessions, row):
            f = float(v)
            if not math.isfinite(f):
                continue
            if shared:
                # ⛔ a panel holds single precision: a market value of 3.5 trillion comes back as 3,499,999,887,360.
                # A shared read is said to the seven digits the store holds (the small numbers above are exact)
                f = float(f"{f:.7g}")
            day = knowable_session(s, (m.get("sessions") or {}).get(str(int(s))))
            if day is None:
                continue
            # ⛔ ONE BAR A DAY, AND IT IS THE NEWEST SESSION KNOWN THAT DAY. A session published late lands on a later
            # day than the next session; a newer session known by then stands in its place (two bars on one day, or an
            # older session drawn after a newer one, is a chart that cannot be drawn and a value that went backwards)
            while bars and bars[-1]["t"] >= day:
                bars.pop()
            bars.append({"t": day, "o": f, "h": f, "l": f, "c": f, "v": 0, "session": _iso(s)})
    out = {"bars": bars, "begins": bars[0]["t"] if bars else None,
           "first_session": bars[0]["session"] if bars else None,
           "column_begins": _iso(m["begins"][column]) if m["begins"].get(column) else None,
           "archive_begins": _iso(m["archive_begins"]) if m.get("archive_begins") else None}
    if shared:
        # ⛔ a shared column's years are indexed newest first: until every year holds it, where it "begins" is only
        # where the index has reached, and the history says so (never "the first session the archive holds")
        years = m.get("years") or {}
        out["indexing"] = not years or any(column not in (rec.get("columns") or []) for rec in years.values())
    return out


#: The metric history job's record (``metric_history.MANIFEST_KEY``: kept per column and year).
#: ⛔ READ BY ITS KEY, NEVER BY IMPORTING THAT MODULE: this file is what the bars service runs, and that service is
#: restarted for exactly the files it imports (``tools/bars_api_closure.py``).
SHARED_MANIFEST_KEY = f"{PREFIX}/metric-history-manifest.json"
_SHARED = {"at": 0.0, "m": None}


def _shared_manifest() -> dict:
    """A shared column's record, in the shape ``series`` reads: its panels, where each column begins, when each session
    was first read, and every year's own column list."""
    now = time.time()
    with _LOCK:
        if _SHARED["m"] is not None and now - _SHARED["at"] < MANIFEST_TTL_S:
            return _SHARED["m"]
        last = _SHARED["m"]
    own = _parse_manifest(_r2_get(SHARED_MANIFEST_KEY)) or _parse_manifest(_read_local(SHARED_MANIFEST_KEY))
    if own is None and last is not None:
        return last                                  # unreadable just now: the record last read stands
    own = own or {}
    years = own.get("years") or {}
    sessions: Dict[str, float] = {}
    for rec in years.values():
        sessions.update(rec.get("sessions") or {})
    built = {"panels": own.get("panels") or {}, "begins": own.get("begins") or {}, "sessions": sessions,
             "years": years, "archive_begins": manifest().get("archive_begins")}
    with _LOCK:
        _SHARED["at"], _SHARED["m"] = now, built
    return built


def parse_ticker(ticker: Any) -> Tuple[str, Optional[str]]:
    """``(column, symbol)`` or ScreenerRefused, each refusal by name."""
    t = str(ticker or "").strip().upper()
    mt = TICKER_RE.match(t)
    if not mt:
        raise ScreenerRefused("screener:unknown", f"{t} {REFUSALS['screener:unknown']}.")
    col, symbol = mt.group(1).lower(), mt.group(2)
    name = ticker_of(col)
    if col in current_only():
        raise ScreenerRefused("screener:current-only",
                              f"{name} {REFUSALS['screener:current-only']}: it exists only for the live session and "
                              "the screener's history archive keeps no dated record of it, so a formula cannot read it "
                              "on past bars.")
    if col in TEXT_ONLY:
        raise ScreenerRefused("screener:text", f"{name} {REFUSALS['screener:text']}, so a formula cannot compare it; "
                                               f"read {TEXT_ONLY[col]} instead.")
    if col not in ALL_READS:
        raise ScreenerRefused("screener:unknown", f"{name} {REFUSALS['screener:unknown']}.")
    if symbol is None:
        raise ScreenerRefused("screener:needs-chart",
                              f"{name} {REFUSALS['screener:needs-chart']}: it reads that stock's own screener row, so "
                              "it is drawn on a chart and never read alone.")
    return col, symbol


def is_ticker(ticker: Any) -> bool:
    """Is this a screener read (any ``SCR:`` name: the route answers each, a refusal by name included)?"""
    return bool(TICKER_RE.match(str(ticker or "").strip().upper()))


def _history(col: str, symbol: str, got: dict) -> str:
    name = f"{ticker_of(col)} on {symbol}"
    arch = got.get("archive_begins")
    if got.get("indexing"):
        if not got["begins"]:
            return (f"{name} holds no values yet: UCT is still indexing this column's history from its screener "
                    "archive, so no bar is drawn until that reaches this stock.")
        return (f"{name} begins {got['begins']} for now: UCT is still indexing this column's earlier history from its "
                "screener archive (the newest years first), so earlier bars may follow (each session's value is drawn "
                "from the next session, when the nightly build made it public).")
    if not got["begins"]:
        return (f"{name} holds no values yet: UCT's screener history archive holds no session with this column for "
                f"{symbol}" + (f" (the archive begins {arch})" if arch else "") + ", so no bar is drawn.")
    first = got.get("first_session")
    if first == arch:
        return (f"{name} begins {got['begins']}, the session after {first}, the first session of UCT's screener history "
                "archive (each session's value is drawn from the next session, when the nightly build made it public): "
                "the archive holds no earlier session, so no earlier bar is drawn.")
    return (f"{name} begins {got['begins']}, the session after {first}, the first session UCT's screener history "
            f"archive holds this column for {symbol} (each session's value is drawn from the next session, when the "
            f"nightly build made it public; the archive begins {arch}; it first kept this column on "
            f"{got.get('column_begins')}); no earlier bar is drawn and no value is carried back.")


def build_bars(ticker: str, tf: str = "D", bars: int = 5000) -> dict:
    """``/api/bars/SCR:<COLUMN>@<SYMBOL>``. A refusal is an empty series with its sentence (``note``) and code
    (``refusal``). Never raises."""
    t = str(ticker or "").strip().upper()
    out: dict = {"ticker": t, "tf": tf, "bars": [], "pit": True}
    try:
        col, symbol = parse_ticker(t)
        if (tf or "D").strip().upper() not in ("D", "1D"):
            raise ScreenerRefused("screener:timeframe",
                                  f"{ticker_of(col)} {REFUSALS['screener:timeframe']}: it is read on daily charts.")
    except ScreenerRefused as e:
        out["note"], out["refusal"] = e.message, e.code
        return out
    try:
        got = series(col, symbol)
    except Exception as exc:  # noqa: BLE001 -- said, never a crash of the bars route
        _log.warning("[screener-series] %s could not be read (%s)", t, type(exc).__name__)
        out["note"] = f"{ticker_of(col)} could not be read just now."
        return out
    rows = [{k: v for k, v in b.items() if k != "session"} for b in got["bars"]]
    if bars and len(rows) > int(bars):
        rows = rows[-int(bars):]
    out["bars"] = rows
    out["history"] = _history(col, symbol, got)
    if rows:
        from api.services import data_freshness as df
        due = df.member_due(rows[-1]["t"], 1)
        if due:
            out["freshness"] = {"rule": df.RULE_DAILY, "lastUpdated": rows[-1]["t"], "historyBegins": got["begins"],
                                **due, "historyBasis": "recorded", "historyFrom": out["history"]}
    return out


class SweepReader:
    """A universe sweep's reader: ``build_bars`` over one manifest read (the panels are cached across symbols)."""

    def __init__(self):
        self.memo: dict = {}

    def build_bars(self, ticker: str, tf: str = "D", bars: int = 5000) -> dict:
        return build_bars(ticker, tf, bars)

    def close(self) -> None:
        pass


def formula_reads() -> List[dict]:
    """The rows ``formula_data_reads_uct`` writes into the formula vocabulary."""
    return [{"ticker": ticker_of(c), "family": FAMILY, "field": c, "period": None, "venue": "bars",
             "words": f"{words}, the chart symbol's own screener value, {_AS_SHOWN}", "charts": ["D"]}
            for c, (_k, words) in sorted(ALL_READS.items())]


# ── the worker's job ─────────────────────────────────────────────────────────────────────────────────────────────────

def enabled() -> bool:
    return os.environ.get("SCREENER_SERIES_INDEX_ENABLED", "1").strip() not in ("0", "false", "off", "")


INTERVAL_S = 6 * 3600
#: Sessions one pass indexes at most (the first build walks the archive in such steps; each pass is a child process).
PASS_SESSIONS = 400


def run_pass() -> dict:
    """One pass in a child process (memory stays the child's): ``python -m api.services.screener_series --update``."""
    import subprocess
    import sys
    cmd = [sys.executable, "-m", "api.services.screener_series", "--update", "--max", str(PASS_SESSIONS)]
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=3 * 3600)
    except subprocess.TimeoutExpired:
        return {"ok": False, "why": "timeout"}
    last = (p.stdout or "").strip().splitlines()[-1:] or [""]
    try:
        got = json.loads(last[0])
    except ValueError:
        got = {"stderr": (p.stderr or "")[-400:]}
    return {"ok": p.returncode == 0, **got}


def start_worker_job(boot_delay: float = 900.0) -> bool:
    """The worker's thread: one pass after boot, then every ``INTERVAL_S`` (a pass that indexed a full step runs again
    at once, so a first build catches up). Never raises into the worker."""
    if not enabled():
        _log.info("[screener-series] index job off (SCREENER_SERIES_INDEX_ENABLED)")
        return False

    def loop():
        time.sleep(boot_delay)
        while True:
            try:
                got = run_pass()
                _log.info("[screener-series] pass: %s", got)
                if got.get("ok") and int(got.get("indexed") or 0) >= PASS_SESSIONS:
                    continue
            except Exception as exc:  # noqa: BLE001 -- the schedule outlives any surprise
                _log.warning("[screener-series] pass failed (%s)", type(exc).__name__)
            time.sleep(INTERVAL_S)
    from api.services import bars_cpu_pin as _cpu_pin   # the job's thread leaves the serving CPU (census)
    threading.Thread(target=_cpu_pin.bg(loop), daemon=True, name="screener-series").start()
    return True


def main(argv: List[str]) -> int:
    if "--update" in argv:
        logging.basicConfig(level=logging.INFO)
        mx = int(argv[argv.index("--max") + 1]) if "--max" in argv else None
        print(json.dumps(update_index(upload="--no-upload" not in argv, max_sessions=mx)))
        return 0
    print("usage: python -m api.services.screener_series --update [--max N] [--no-upload]")
    return 2


if __name__ == "__main__":
    import sys
    sys.exit(main(sys.argv[1:]))
