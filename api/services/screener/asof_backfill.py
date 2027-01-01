"""Fill the screener's history archive (asof_archive) for past sessions — the worker's job, run by hand.

    python -m api.services.screener.asof_backfill --since 2016-01-04 [--until 2026-11-26]
           [--workers 12] [--block N] [--max-sessions N] [--force] [--dry-run] [--no-upload]

Newest sessions first, resumable (a session already in either index is skipped unless --force), one
block of sessions at a time. For each session every name the Screener lists (`todays_names`) gets:
  • the nightly build's bar-derived row (`snapshot_builder.build_row` on bars cut at the session — the
    same builder tonight's row comes from; asof_scan._w_ticker_block);
  • POINT-IN-TIME FUNDAMENTALS from the SEC filings store, as public at that day's close
    (`fundamentals_pit`: `fund_trends.stock_trends` for the eight trend columns, `in_force` for EPS and
    sales growth, margins, returns, shares; market cap / P/E / P/S from that day's close);
  • RS RATINGS ranked across every stock that traded that day (`rs_history.compute_ratings`, the nightly
    rating's own function, over windows ending at the session).

⭐ A ROW ONCE BUILT STAYS (12-29, `asof_columns.KEEPS`) while the chart still has its price: only the names a day lacks are
built, and what is ranked across the day (RS places, UCT ratings) is worked out again over all of them. `_w_chunk` builds a
few names over a block of sessions, `_w_day` puts one session together and stores it.

⛔ Not on the web pod (its memory runs near the limit): this runs on the worker, which holds its own
bars.db, and ships each session to R2, where the web reads it. The web joins sector / industry / name
(today's classification) at query time.
"""
from __future__ import annotations

import argparse
import bisect
import datetime
import functools
import json
import logging
import math
import multiprocessing
import os
import pickle
import queue
import re
import shutil
import statistics
import tempfile
import threading
import time
from collections import Counter
from concurrent.futures import Future, ProcessPoolExecutor, ThreadPoolExecutor

import numpy as np

from . import asof_archive, asof_columns, asof_dividends, asof_mcap, asof_money, asof_scan, asof_traded
from .listed_share import NOTES

log = logging.getLogger(__name__)

#: SEC-store series the fundamentals pass reads (besides fund_trends' own).
FUND_SERIES = ("eps_growth_yoy_q", "revenue_growth_yoy_q", "gross_margin_ttm", "operating_margin_ttm",
               "net_margin_ttm", "roe_ttm", "roa_ttm", "shares_outstanding", "eps_diluted_ttm", "revenue_ttm",
               "equity", "cash", "assets", "fcf_ttm", "operating_cash_flow_ttm", "net_income_ttm",
               "dividends_per_share_ttm")
#: in_force series → screener column
FUND_COLUMNS = {"eps_growth_yoy_q": "eps_growth", "revenue_growth_yoy_q": "rev_growth",
                "gross_margin_ttm": "gross_margin", "operating_margin_ttm": "op_margin",
                "net_margin_ttm": "net_margin", "roe_ttm": "roe", "roa_ttm": "roa",
                "shares_outstanding": "shares_outstanding"}
#: rs_history rating keys → screener columns
RS_COLUMNS = {"ibd": "rs_rating_ibd", "m1": "rs_rating_1m", "m3": "rs_rating_3m", "m6": "rs_rating_6m",
              "m9": "rs_rating_9m", "m12": "rs_rating_12m", "score": "rs_rating_score"}
RS_CHG = (("rs_rating_chg_5", 5), ("rs_rating_chg_20", 20))
#: Price LEVELS and SHARE counts the bars store holds on TODAY's split basis (it is split-adjusted).
#: A past session shows them AS TRADED that day: a level times the later splits' factor, a share count
#: divided by it. Ratios, percents and dollar volume (price × shares) need nothing.
PRICE_LEVEL_COLUMNS = ("price", "base_pivot_px", "prev_day_open", "prev_day_high", "prev_day_low", "prev_day_close",
                       "live_base_close_1w", "live_base_close_1m", "live_base_close_3m", "live_base_close_6m",
                       "live_base_close_1y",
                       "live_base_prev_open", "live_base_prev_high", "live_base_prev_low",
                       # the candle context's mean body / range are dollar amounts too (candles.py), 12-03
                       "avg_body", "avg_range",
                       # per-share fundamentals: the SEC store's share counts are on today's basis too
                       "eps_ttm", "book_value_ps", "cash_ps", "revenue_ps", "fcf_ps")
SHARE_COUNT_COLUMNS = ("avg_volume_10d", "avg_volume_30d", "avg_volume_50d", "min_volume_3d_prior",
                       "live_base_min_volume_3d", "shares_outstanding")


def current_entry(entry) -> bool:
    """Is a backfill index entry built at this ROW_VERSION (or the nightly rows, which are never rebuilt)?"""
    if not isinstance(entry, dict):
        return False
    return entry.get("src") == "nightly" or int(entry.get("v") or 1) >= asof_columns.ROW_VERSION


def _written_over(night, rebuilt) -> bool:
    """Was this night's file replaced by a rebuilt one? Its rows are the rebuild's then, whatever the nights' index says."""
    return bool(rebuilt) and rebuilt.get("src") != "nightly" and (rebuilt.get("at") or 0) > ((night or {}).get("at") or 0)


def split_factor(splits, session: int):
    """How many of today's (split-adjusted) price units one as-traded unit was on `session`: the product of
    the ratio over every declared split AFTER the session. A stored ratio is FMP's numerator / denominator =
    new shares per old share (`bars_sanitize._fetch_meta`): NVDA's 10-for-1 is 10.0, DuPont's 1-for-3 reverse
    split 0.333. The price fell by that ratio at the split, so the as-traded level is today's level TIMES it.
    ⛔ Until 12-03 this divided (it took the ratio for the price step), so every archived level before a split
    was the square of the factor off (NVDA on 2020-10-21: x1/1600); ROW_VERSION 3 rebuilt them.
    None when the ticker's split list is unknown (the levels then stay on today's basis)."""
    if splits is None:
        return None
    f = 1.0
    for iso, ratio in splits:
        try:
            d = int(str(iso)[:10].replace("-", ""))
            r = float(ratio)
        except (TypeError, ValueError):
            continue
        if d > int(session) and r > 0:
            f *= r
    return f


def as_traded(row: dict, factor) -> None:
    """Convert a rebuilt row's price levels and share counts from today's split basis to the session's."""
    if not factor or abs(factor - 1.0) < 1e-12:
        return
    for c in PRICE_LEVEL_COLUMNS:
        if isinstance(row.get(c), (int, float)):
            row[c] = row[c] * factor
    for c in SHARE_COUNT_COLUMNS:
        if isinstance(row.get(c), (int, float)):
            row[c] = row[c] / factor


# ── worker-side steps ────────────────────────────────────────────────────────

def _w_fund_metrics(tickers: list, filed_by: dict | None = None) -> dict:
    """{TICKER: {series: points}} for the series the passes read, from the SEC store (one artifact read each),
    with FMP's statements spliced in BEFORE each series' first SEC point (fmp_history; SEC stays authoritative).
    `filed_by` is given {TICKER: cik}, the company whose statements they are."""
    from . import fmp_history, fund_trends
    want = set(FUND_SERIES) | set(fund_trends.SERIES_NEEDED) | {fmp_history.BESIDE, fmp_history.PAID}
    out = {}
    try:
        read, close, _tag = fund_trends.artifact_reader()
    except Exception:                                                  # noqa: BLE001
        log.warning("[asof-backfill] fundamentals store unavailable", exc_info=True)
        return out
    # the pre-SEC fill: None when SCREENER_HISTORY_FMP=0 or the worker holds no cache -- then this is the SEC
    # store alone, exactly as before
    fmp_base = fmp_history.active_root()
    fmp_rc: dict = {}
    try:
        for t in tickers:
            try:
                art, _found = read(t)
            except Exception:                                          # noqa: BLE001
                continue
            m = (art or {}).get("metrics") or {}
            if filed_by is not None and (art or {}).get("cik"):
                filed_by[t] = int(art["cik"])
            keep = {k: v for k, v in m.items() if k in want and v}
            if fmp_base:
                try:
                    keep = fmp_history.merged(t, keep, (art or {}).get("cik"), fmp_base, want, fmp_rc)
                except Exception:                                      # noqa: BLE001
                    fmp_rc["errors"] = fmp_rc.get("errors", 0) + 1
            if keep:
                out[t] = keep
    finally:
        try:
            close()
        except Exception:                                              # noqa: BLE001
            pass
    if fmp_base:
        log.info("[asof-backfill] FMP pre-SEC fill over %d tickers: %s", len(tickers), json.dumps(fmp_rc, sort_keys=True))
    return out


def fund_columns(metrics: dict, price, session: int, mcap=None) -> dict:
    """The point-in-time fundamentals columns for one ticker at one session (absent when unknown).
    `mcap`: the company market cap in force that day from the MCAP_V1 dataset (asof_mcap), which wins over the
    SEC-derived price x shares; the valuation ratios (P/S, P/B, P/FCF, FCF yield, P/OCF) divide by the same one."""
    from . import fund_trends
    from api.services import group_stats_calc
    from api.services.fundamentals_pit import asof
    if not metrics:
        return {"market_cap": mcap} if mcap else {}
    day = datetime.date(session // 10000, session // 100 % 100, session % 100)
    ref_ts = asof.close_utc(day).timestamp()
    out = {}
    try:
        out.update(fund_trends.stock_trends(metrics, ref_ts, day))
    except Exception:                                                  # noqa: BLE001
        pass
    vals = {}
    for series in FUND_SERIES:
        try:
            vals[series] = group_stats_calc.in_force(metrics.get(series), ref_ts, day)
        except Exception:                                              # noqa: BLE001
            vals[series] = None
    for series, col in FUND_COLUMNS.items():
        if vals.get(series) is not None:
            out[col] = vals[series]
    px = float(price) if price else None
    sh = vals.get("shares_outstanding")
    if not mcap and px and sh and sh > 0:
        mcap = px * sh
    if mcap:
        out["market_cap"] = mcap
        rev = vals.get("revenue_ttm")
        if rev and rev > 0:
            out["ps"] = round(mcap / rev, 4)
    eps = vals.get("eps_diluted_ttm")
    if px and eps and eps > 0:
        out["pe_ttm"] = round(px / eps, 4)
    out.update(fund_ratio_columns(metrics, vals, px, ref_ts, day, mcap=mcap))
    return out


def _nz(v):
    return isinstance(v, (int, float)) and v == v and v != 0


def _cagr(now, then, years: float):
    if not (isinstance(now, (int, float)) and isinstance(then, (int, float))) or now <= 0 or then <= 0:
        return None
    return round(((now / then) ** (1.0 / years) - 1.0) * 100.0, 2)


def fund_ratio_columns(metrics: dict, vals: dict, px, ref_ts: float, day, mcap=None) -> dict:
    """The fundamentals-bulk columns a past day can be given from the SEC store, each the vendor field's own
    definition (fundamentals_bulk RATIO_SPECS / KEY_METRIC_SPECS; units as the live columns: yields and the
    payout ratio in percent). A zero dividend is no dividend (the live spec refuses it). Per-share values are
    on today's share basis here and converted with the price levels (as_traded)."""
    from api.services import group_stats_calc
    out = {}
    sh = vals.get("shares_outstanding")
    eps, rev = vals.get("eps_diluted_ttm"), vals.get("revenue_ttm")
    eq, cash, fcf = vals.get("equity"), vals.get("cash"), vals.get("fcf_ttm")
    ocf, ni, dps = vals.get("operating_cash_flow_ttm"), vals.get("net_income_ttm"), vals.get("dividends_per_share_ttm")
    if not mcap:
        mcap = px * sh if (px and _nz(sh) and sh > 0) else None
    if isinstance(eps, (int, float)):
        out["eps_ttm"] = round(eps, 4)
        if px:
            out["earnings_yield"] = round(eps / px * 100.0, 4)
    if _nz(sh) and sh > 0:
        for col, v in (("book_value_ps", eq), ("cash_ps", cash), ("revenue_ps", rev), ("fcf_ps", fcf)):
            if isinstance(v, (int, float)):
                out[col] = round(v / sh, 4)
    if mcap:
        if _nz(eq):
            out["pb"] = round(mcap / eq, 4)
        if _nz(fcf):
            out["p_fcf"] = round(mcap / fcf, 4)
            out["fcf_yield"] = round(fcf / mcap * 100.0, 4)
        if _nz(ocf):
            out["p_ocf"] = round(mcap / ocf, 4)
    if _nz(ocf) and _nz(ni):
        out["income_quality"] = round(ocf / ni, 4)
    if _nz(dps) and dps > 0:
        if px:
            out["dividend_yield"] = round(dps / px * 100.0, 4)
        if _nz(eps):
            out["payout_ratio"] = round(dps / eps * 100.0, 4)
    year_ago = ref_ts - 365 * 86400
    try:
        a_then = group_stats_calc.in_force(metrics.get("assets"), year_ago, day - datetime.timedelta(days=365))
    except Exception:                                                  # noqa: BLE001
        a_then = None
    a_now = vals.get("assets")
    if _nz(rev) and isinstance(a_now, (int, float)) and isinstance(a_then, (int, float)) and a_now + a_then > 0:
        out["asset_turnover"] = round(rev / ((a_now + a_then) / 2.0), 4)
    five = ref_ts - 5 * 365.25 * 86400
    five_day = day - datetime.timedelta(days=round(5 * 365.25))
    for col, series, now in (("eps_past_5y_growth", "eps_diluted_ttm", eps), ("sales_past_5y_growth", "revenue_ttm", rev)):
        try:
            then = group_stats_calc.in_force(metrics.get(series), five, five_day)
        except Exception:                                              # noqa: BLE001
            then = None
        g = _cagr(now, then, 5.0)
        if g is not None:
            out[col] = g
    return out


def _save(path: str, what) -> None:
    tmp = asof_archive._tmp(path)
    with open(tmp, "wb") as f:
        pickle.dump(what, f, protocol=pickle.HIGHEST_PROTOCOL)
    os.replace(tmp, path)


def _load(path: str):
    with open(path, "rb") as f:                            # written by this run, in its own folder
        return pickle.load(f)


def _w_statements(tickers: list, folder: str, part: int) -> tuple:
    """These names' statements, left in the run's folder: (how many have any, {TICKER: the cik of the company they are of})."""
    filed_by: dict = {}
    got = _w_fund_metrics(tickers, filed_by)
    _save(os.path.join(folder, f"statements-{part}"), got)
    return len(got), filed_by


#: Two counts of a company's shares further apart than this are not of the same share.
SAME_SHARE = 1.5


#: The fifth letters Nasdaq gives to classes of the common share (Liberty Broadband's LBRDA and LBRDK, gone from the nights).
CLASSES = "ABK"


#: Two tickers of one company this near to each other in the middle night are at one price. Of one share they are .0008 apart at most
#: (a stored price is rounded), of two classes .0096 (Zillow's).
ONE_PRICE = 0.0015


def one_share(this: dict, other: dict) -> "bool | None":
    """Whether two tickers of one company (each as `todays_names` has it) are one share: at one price in the nights that list both, None
    where no night does. In the middle one of those nights: on the day of a split the two may be on either side of it.

    ⚰️ 2026-12-31: a company with a new ticker is in the nights kept under both, and only the old one has a size there. The new one
    was taken for a note beside it: Texas Capital (TXCP, before November 9 TCBI), Treeline and Slate had no size, no ratios and no
    ratings on any past day back to 2006."""
    ours, theirs = this.get("prices") or {}, other.get("prices") or {}
    apart = [abs(ours[s] / theirs[s] - 1.0) for s in ours.keys() & theirs.keys()]
    return statistics.median(apart) < ONE_PRICE if apart else None


def beside_the_share(names: dict, filed_by: dict) -> dict:
    """{TICKER: its own count, None where no night has one} of what companies have listed beside their common share: notes,
    preferred shares, a bank's notes that trade as a fund. `names`: `todays_names`. `filed_by`: {TICKER: cik}.

    ⚰️ The filings are the company's and count its common shares. Times the price of its preferred share that made Alphabet's
    $525 billion and STRC $37 billion on every past day (12-30), first in any list by size and rated among the companies.
    A second class of the common share has the company's count in the nights' table (GOOG and GOOGL, FOX and FOXA), and so
    has every symbol written with its class (BRK-B, BH.A); the largest of the others is the company's share. Where no night
    has a size of any, or none knows the name any more (INDV, the symbol Supernus' company had until it merged), a fifth letter
    tells: Nasdaq's, for what is no common share, but for CLASSES. A fund that is not alone in its company is a bank's note
    (VXX at $120 billion, Barclays' own shares) or one of several under one trust's count, unless it is the only one of them
    with a size (Diversified Healthcare, a company the nights take for a fund, and its two notes). The company's share under
    its new ticker, beside the old one, is no note (`one_share`), nor is the only one that came after its last night."""
    families: dict = {}
    for t, cik in filed_by.items():
        if t in names and not re.search(r"[-.]", t):
            families.setdefault(cik, []).append(t)
    out = {t: None for t in NOTES if t in names}
    for family in families.values():
        if len(family) < 2:
            continue
        sized = [t for t in family if names[t].get("size")]
        out.update({t: None for t in family if names[t].get("is_etf") and sized != [t]})
        shares = sorted(t for t in family if not names[t].get("is_etf"))
        share = max(shares, key=lambda t: names[t].get("size") or 0.0, default=None)
        its = names[share].get("count") if shares else None
        beside = {t: one_share(names[t], names[share]) for t in shares if t != share}
        since = [t for t, one in beside.items() if one is None and min(names[t].get("prices") or (0,)) > max(names[share].get("prices") or (math.inf,))]
        for t in shares:
            own, fifth = names[t].get("count"), len(t) == 5 and t[-1] not in CLASSES
            if beside.get(t) or since == [t] and not fifth:
                continue
            if not 1 / SAME_SHARE < own / its < SAME_SHARE if own and its else its and names[t].get("security_type") or fifth:
                out[t] = own
    return out


def _first_days(statics: dict, beside: dict) -> dict:
    """{TICKER: (its first day, the last its reports may miscount, today's count)}, for `asof_money.just_listed`."""
    out = {}
    for t, f in statics.items():
        if f.get("count") and not f.get("is_etf") and t not in beside and re.fullmatch(r"\d{4}-\d\d-\d\d", str(f.get("ipo_date") or "")):
            first = datetime.date.fromisoformat(f["ipo_date"])
            days = [int(d.strftime("%Y%m%d")) for d in (first, first + datetime.timedelta(days=asof_money.FIRST_DAYS))]
            if days[0] >= asof_money.LISTED:
                out[t] = (*days, f["count"])
    return out


#: A count within this of today's is the right one, whatever has been traded (Valhi, nine tenths in one hand).
SAME_COUNT = 1.1


def _known(facts: dict) -> dict:
    """`asof_money.facts` of a company, by what the nights know of it (`todays_names`)."""
    count, large = facts.get("count"), (facts.get("size") or 0.0) >= asof_money.LARGE_CAP
    return {**({asof_money.SHARES: count} if count else {}), **({asof_money.LARGE: 1} if large else {}),
            **({asof_money.RECEIPT: 1} if facts.get("security_type") == "ADR" else {})}


def _by_todays_count(session: int, facts: dict, close):
    """For `asof_traded._told`, by the chart's `close` that day: (what the company was worth by today's number of shares, or None,
    whether that may stand in for its size, whether the stock is a receipt)."""
    count, known = facts.get("count"), _known(facts)
    return close * count if close and count else None, asof_money.stands_in(session, known), asof_money.RECEIPT in known


def _believable(row: dict, facts: dict, close) -> bool:
    """`asof_money.believable` of a row with a size, by the chart's `close` that day and what the nights know of the company."""
    size, now, count = row["market_cap"], facts.get("size") or 0.0, facts.get("count")
    if not count and size > asof_money.UNHEARD_OF and (row.get("dollar_vol_30d") or 0.0) < asof_money.HARDLY * size:
        return False
    if now > asof_money.WITNESSED and count and close and 1 / SAME_COUNT < size / (close * count) < SAME_COUNT:
        return True
    known = {asof_money.LARGE: 1} if now >= asof_money.LARGE_CAP else {}
    return asof_money.believable(size, row.get("dollar_vol_30d"), row.get("price"), close, known)


def _corrected_charts() -> bool:
    """The charts' published corrections (`bars_corrections`), for this process: web, bars-api and the worker load them as they
    start, a process of its own has none and reads every chart as it is stored.

    ⚰️ The members' charts have them for 1,763 symbols and no day built before 12-31 had one: Cemig and Parke stood at $0.0003,
    Arrow and Commerce Bancshares on another scale, and 86,000 bars since 2005 are no day of the company at all."""
    from api.services import bars_corrections
    return bars_corrections.load_local()


def _charts(tickers: list, folder: str, part: int):
    """`asof_scan.served_daily` for every block of this run: read from the store once, then from the run's own folder.

    ⚰️ Each block needs every name's whole history, and the store's disk took 215 ms a name against 3 ms here: 200 of a
    block's 265 seconds (12-30), 147 blocks. A chart that could not be read, or is empty, is asked for again."""
    path = os.path.join(folder, f"charts-{part}")
    if not os.path.exists(path):
        kept = {}
        for t in tickers:
            try:
                bars = asof_scan.served_daily(t)
            except Exception:                                          # noqa: BLE001 - this name alone is read again
                continue
            if bars:
                kept[t] = pickle.dumps([tuple(b[c] for c in "tohlcv") for b in bars], protocol=pickle.HIGHEST_PROTOCOL)
        _save(path, kept)
    kept = _load(path)
    return lambda t: [dict(zip("tohlcv", b)) for b in pickle.loads(kept[t])] if t in kept else asof_scan.served_daily(t)


def _w_chunk(tickers: list, sessions: list, statics: dict, splits: dict, mcap_path, held: dict, folder: str, part: int,
             traded: str, filings: dict, dividends: dict) -> int:
    """These names' rows on each session, left in the run's folder: the bar-derived rows plus the point-in-time fundamentals,
    then the levels converted to as-traded. `held`: {session: {TICKER: the price its stored row has}}; such a row stays, and
    gets what it lacks, while the chart has that price (`asof_scan._w_ticker_block`). Where the price is not the one traded
    (`traded`: `asof_traded.put_closes`) or the price store's, or the filings were put on today's shares by other splits
    (`filings`), new row or stored, what puts it right is left beside them; so is the price paid on a day the chart has not
    (`bare`: another company had the ticker), and what a share was paid in the year to the day (`given`, by the record of
    `dividends`). Returns how many were built.
    ⚠️ ORDER: market cap / P/E / P/S are computed on the ADJUSTED price first —
    the SEC store's shares and EPS are on today's share basis too (fundamentals_pit/price_derived.py)."""
    now, more, built = {}, {}, 0
    for s, by_t in held.items():
        now[s] = {}
        for t, price in by_t.items():
            f = split_factor(splits.get(t), s)
            now[s][t] = price / f if price and f else None
    read, charted, begins, (days, line, closes) = _charts(tickers, folder, part), {}, {}, asof_traded.closes_of(traded)

    def chart(t):
        bars = read(t)
        begins[t] = bars[0]["t"] if bars else 99999999
        charted[t] = {b["t"]: b["c"] for b in bars if days[0] <= b["t"] <= days[-1]}
        return bars
    rows = asof_scan._w_ticker_block(tickers, sessions, statics, now, more, read=chart)
    mcaps, as_read = asof_mcap.read(mcap_path, tickers), _load(os.path.join(folder, f"statements-{part}"))
    fund = {t: asof_traded.cleaned(m, splits.get(t), filings.get(t), fund=bool((statics.get(t) or {}).get("is_etf"))) for t, m in as_read.items()}
    told, filings = set(), dict(filings)
    for t, facts in ((t, statics.get(t) or {}) for t in fund):
        if facts.get("security_type") != "ADR":                                      # its filings count the shares at home
            fund[t], lists = asof_traded.told_of(fund[t], splits.get(t), filings.get(t), facts.get("count"))
            if lists is not filings.get(t):
                told.add(t)
                filings[t] = lists
    for t in mcaps:
        if splits.get(t):
            mcaps[t] = asof_traded.one_basis(mcaps[t], {b["t"]: b["c"] for b in read(t)}, splits[t], lambda s, m=fund.get(t): _in_force(m, s))
    paid, slips, sized, stored = {}, {}, {}, asof_scan._closes(tickers, sessions)    # what the market values were worked out with
    first: dict = {}
    for t, by_day in charted.items():
        here = [s for s in sessions if t in rows[s] or t in more.get(s, ())]
        got = asof_traded.paid_on(here, days, line, closes, t, by_day, bool((statics.get(t) or {}).get("is_etf")))
        others = _others(t, here, by_day, read, mcaps.get(t), fund.get(t), statics.get(t) or {}, splits.get(t), filings.get(t), got)
        home = (statics.get(t) or {}).get("security_type") == "ADR"                  # its filings count the shares at home
        news = _first_said(t, fund.get(t), statics.get(t) or {})
        for s in here:
            f, lists = split_factor(splits.get(t), s), asof_traded.between(splits.get(t), filings.get(t), s)
            off = s in got and asof_traded.differs(got[s], by_day[s] * f)
            stray, late = asof_traded.strayed(stored.get((t, s)), by_day[s]), asof_traded.just_spun(filings.get(t), s)
            ours = asof_traded.filed(fund.get(t), s, filings.get(t), None if home else splits.get(t), got[s] / (by_day[s] * f) if off else 1.0) \
                if off or stray or late or t in told or abs(lists[0] - 1.0) > asof_traded.SAME else {}
            slip, its = (None, None) if fund.get(t) is as_read.get(t) else (_in_force(m, s) for m in (as_read[t], fund[t]))
            if slip and its and slip != its:                                         # a stored row goes by the one that was a slip,
                k = got[s] / (by_day[s] * f) if off else 1.0                         # where the price paid knows no such split, put on by the filings'
                ours = {asof_traded.COUNT: its / f / (lists[0] if lists[1] and asof_traded._near(lists[0], k, 1.015) else 1.0), **ours}
                late = late or slip / its                                            # and so may its size
            if off or stray or late or ours:
                near = _nearest(fund.get(t), s, splits.get(t), filings.get(t)) if off or stray else None
                paid.setdefault(s, {})[t] = (got[s] if off else None, lists, ours, stray and (stray * f, asof_traded.by_itself(fund.get(t), s)), late, near)
            for since, p in news:
                own = _until_said(fund.get(t), s, since, p, splits.get(t), filings.get(t), (statics.get(t) or {}).get("count"))
                if own is not None:
                    first.setdefault(s, {})[t] = (_of_the_day(p, s, splits.get(t), filings.get(t)), own)
            size, was = asof_mcap.value_at(mcaps.get(t), s), stored.get((t, s))
            if slip and slip != its and size and was and asof_traded._near(size / was, slip, asof_traded.TOLD):
                size = size * its / slip if its else None                            # the dataset goes by the same filings
            wrong = set()
            if home and size and s in others:                                        # the dataset's counts the shares at home as well (Honda)
                size, wrong = None, asof_money.of_a_slip(None)
            wrong = {*wrong, *_misfiled(fund.get(t), s, got[s] / f if off and f else by_day[s], size / was if size and was else None, splits.get(t),
                                        filings.get(t), others.get(s))}
            if slip and not its:
                wrong = {*wrong, *asof_money.of_a_slip(size)}
            if fund.get(t) is not as_read.get(t) and t in more.get(s, ()):           # and by a year from or to one
                grown = _grown(fund[t], s)
                wrong = {*wrong, *(("shares_chg_1y",) if grown is None else ())}
                more[s][t].update({} if grown is None else {"shares_chg_1y": grown})
            if wrong:
                slips.setdefault(s, {})[t] = wrong
            money = _uncounted(s, by_day[s], fund.get(t), statics.get(t) or {}, others.get(s), "shares_outstanding" in wrong)
            if money:
                sized.setdefault(s, {})[t] = money
    on = [(s, days.index(s)) for s in sessions if s in days]
    bare = {s: {t: float(closes[line[t], i]) for t in tickers if t in line and s not in charted.get(t, ()) and closes[line[t], i] > 0} for s, i in on}
    given = _given({s: [*rows[s], *held.get(s, ())] for s in sessions}, statics, splits, begins, dividends, fund, read)
    for s, by_t in rows.items():
        for t, r in by_t.items():
            r.update(fund_columns(fund.get(t), r.get("price"), s, mcap=asof_mcap.value_at(mcaps.get(t), s)))
            as_traded(r, split_factor(splits.get(t), s))
            built += 1
        if by_t or more.get(s) or bare.get(s):
            _save(os.path.join(folder, str(s), str(part)), {"rows": by_t, "more": more.get(s) or {}, "paid": paid.get(s) or {}, "bare": bare.get(s) or {},
                                                            "slips": slips.get(s) or {}, "sized": sized.get(s) or {}, "first": first.get(s) or {},
                                                            "given": given.get(s) or {}})
    return built


def _given(there: dict, statics: dict, splits: dict, begins: dict, dividends: dict, fund: dict, read) -> dict:
    """{session: {TICKER: `asof_dividends.put`'s (dollars a share, whether its earnings are for the listed share and in dollars)}} of the
    companies `there` ({session: tickers}). `begins`: {TICKER: the first day of its chart}: before it another company had the ticker,
    whose payments may be on record under the one it has now (Ingersoll-Rand's under Trane's): none there is not none."""
    from . import fmp_history
    out, payments = {s: {} for s in there}, {}
    for s, tickers in there.items():
        for t in tickers:
            facts, first = statics.get(t) or {}, begins.get(t, 0)
            if facts.get("is_etf"):
                continue
            its = facts.get("security_type") != "ADR" and facts.get(asof_money.SETTLED) in (None, "USD")
            # no night has the country of some that were bought or changed their ticker since (AvalonBay, Nathan's)
            american = facts.get("country") == "US" or its and not facts.get("country")
            if t not in payments:
                second = [r for r in asof_dividends.its_own(t, (fund.get(t) or {}).get(fmp_history.PAID), dividends, asof_dividends.SECOND)
                          if first <= asof_dividends.WHOLE or r[0] >= first]
                own, before = asof_dividends.whose(t, dividends, first, second)
                filed = asof_dividends.by_filings(fund.get(t)) if its else None
                try:
                    price = asof_dividends.before(read(t))
                except Exception:                                      # noqa: BLE001 - a row without a chart: not measured by the price
                    price = None
                payments[t] = (asof_dividends.together(own, second, splits.get(t), american, filed, price),
                               asof_dividends.together(before, [], None, american))
            own, before = payments[t]
            dollars = asof_dividends.a_year(before if s < first else own, s, splits.get(t), american)
            if not dollars and s < first:
                dollars = None
            out[s][t] = (dollars, its)
    return out


def _w_others(tickers: list, coming: dict, held: dict, folder: str, part: int) -> int:
    """What a run for some names gives the others, whose rows stay, on each session that holds them ({session: {TICKER: …}}): the
    Acc/Dis ratio, and what the table of reports says today. `coming`: {TICKER: its next report, as each night had it}.
    ⚰️ The first such run (2026-12-30, 459 names) left the grade on them alone: 145 of 3,500 stocks had one from 2025-11-05 on.
    ⚰️ The reaction to the last report is a column younger than their rows. The 1,040 names added to a day of 2025 had one and none
    of the 2,500 larger ones, so a filter on it left those out; and 47 (ACVA, CBZ, CUK) had no next report, 17 of them since 2008."""
    from . import earnings_history, technicals
    read, here = _charts(tickers, folder, f"{part}-others"), {s: {} for s in held}
    reports = earnings_history.read(tickers)
    for t in tickers:
        try:
            bars = read(t)
        except Exception:                                              # noqa: BLE001
            continue
        at, said = {b["t"]: i for i, b in enumerate(bars)}, reports.get(t)
        whole = technicals.usable_bars(bars) if said else []
        days, torn = [b["t"] for b in whole], bool(whole) and technicals.series_contradicts_itself(whole)[0]
        for s, them in held.items():
            if t not in them or s not in at:
                continue
            got = asof_columns.ratio(bars[max(0, at[s] - 299):at[s] + 1])
            if said:
                got.update(asof_columns.reported(whole[:bisect.bisect_right(days, s)], said, s, coming.get(t), torn))
            if got:
                here[s][t] = got
    for s, more in here.items():
        if more:
            _save(os.path.join(folder, str(s), f"{part}-others"), {"rows": {}, "more": more, "paid": {}, "bare": {}, "slips": {}, "sized": {}, "first": {}, "given": {}})
    return 0


#: The series `asof_money.misfiled` goes by.
SAID = ("eps_diluted_ttm", "net_income_ttm", "shares_outstanding", "eps_growth_yoy_q", "revenue_growth_yoy_q")
#: The sessions of `dollar_vol_30d`.
MONTH = 30


def _share_of(session: int, splits, filings) -> float:
    """How many of today's shares one share of a `session` is, by the declared `splits` or by those the filings' numbers were put on
    today's shares by, whichever makes more of a number filed."""
    return min(split_factor(splits, session) or 1.0, split_factor(filings or (), session))


def _in_force(metrics, session: int, series: str = "shares_outstanding"):
    """What a company's filings said by the close of a `session`."""
    from api.services import group_stats_calc
    from api.services.fundamentals_pit import asof
    day = datetime.date(session // 10000, session // 100 % 100, session % 100)
    return group_stats_calc.in_force((metrics or {}).get(series), asof.close_utc(day).timestamp(), day)


def _nearest(metrics, session: int, splits, filings):
    """How many of that day's shares a company had by the number nearest in time, on a `session` none is in force; else None."""
    if _in_force(metrics, session):
        return None
    day = asof_money._ordinal(session)
    said = [p for p in (metrics or {}).get("shares_outstanding") or () if p[1]]
    return said and _of_the_day(min(said, key=lambda p: abs(datetime.date.fromisoformat(p[2]).toordinal() - day)), session, splits, filings) or None


def _of_the_day(p, session: int, splits, filings) -> float:
    """The number of shares a filing's point says, on the shares of a `session`."""
    return p[1] / asof_traded.between(splits, filings, int(p[2].replace("-", "")))[0] / (split_factor(splits, session) or 1.0)


def _first_said(t: str, metrics, facts: dict) -> list:
    """[(the day a company listed, or a shell became it, the first point of its shares counted wholly after it)], the earliest first
    (`asof_money.counted_after`). None for a fund or a receipt, nor for the listings of the last year (`_first_days`). ⛔ Of a shell
    another vendor may have the shares of the business it took over later: only its own number of before that stands for it (Archer
    Aviation, and Opendoor three days before its merger)."""
    from . import fmp_history
    if facts.get("is_etf") or facts.get("security_type") == "ADR":
        return []
    points, days = (metrics or {}).get("shares_outstanding") or (), asof_money.shells().get(t, [])
    said = [(day, asof_money.counted_after(points, day)) for day in days]
    listed = str(facts.get("ipo_date") or "")
    if re.fullmatch(r"\d{4}-\d\d-\d\d", listed) and (day := int(listed.replace("-", ""))) < asof_money.LISTED:
        until = min((d for d in days if d > day), default=None)
        said.append((day, asof_money.counted_after(
            [p for p in points if not until or p[3] != fmp_history.METHOD and int(p[2].replace("-", "")) < until], day)))
    return sorted((day, p) for day, p in said if p)


def _until_said(metrics, session: int, listed: int, p, splits=None, filings=None, now=None):
    """On a `session` from the day a company `listed` (or a shell became it) to the one `p` was known: may `p` be the smaller number?
    Where the company itself says both that one and the one in force; and against another vendor's where its next report says as
    much and either today's, `now`, is nearer to it (Science Applications, 49 million in September 2013 for the 329 of the company
    it left), or the other was never put on fewer shares by the reverse splits since. None on any other day."""
    from api.services.fundamentals_pit import asof

    from . import fmp_history
    ref = asof.close_utc(datetime.date(session // 10000, session // 100 % 100, session % 100)).timestamp()
    if session < listed or p[0] <= ref:
        return None
    if p[3] == fmp_history.METHOD or asof_traded.by_itself(metrics, session):
        return p[3] != fmp_history.METHOD
    points = [q for q in (metrics or {}).get("shares_outstanding") or () if q[1]]
    after, stands = next((q for q in points if q[2] > p[2]), None), [q for q in points if q[0] <= ref][-1:]
    if not (after and stands and asof_traded._near(after[1], p[1], asof_money.MADE_ONE)):
        return False
    ours, theirs = (_of_the_day(q, 99991231, splits, filings) for q in (p, stands[0]))
    since = split_factor(splits, int(p[2].replace("-", ""))) or 1.0
    return bool(now and abs(math.log(ours / now)) < abs(math.log(theirs / now))
                or theirs >= asof_traded.ONE_OF * ours and since * theirs <= asof_traded.BEGINS * ours)


def _grown(metrics, session: int):
    """By how many percent a company's number of shares grew in the year before a `session`, or None."""
    from api.services.fundamentals_pit import asof

    from . import fund_trends
    day = datetime.date(session // 10000, session // 100 % 100, session % 100)
    return fund_trends.shares_change((metrics or {}).get("shares_outstanding"), asof.close_utc(day).timestamp(), day)


def _misfiled(metrics, session: int, price, own, splits, filings, other=None) -> tuple:
    """`asof_money.misfiled` of one stock on one session, by its filings, its splits and its `_others`."""
    if not metrics:
        return ()
    said = {c: _in_force(metrics, session, c) for c in SAID}
    shares = (*(_share_of(d, splits, filings) for d in (session, session - 10000)), _grown(metrics, session))
    return tuple(asof_money.misfiled(said, price, own, shares, other and other[:2]))


def _others(t: str, sessions: list, by_day: dict, read, caps, metrics, facts: dict, splits=None, filings=None, paid=None) -> dict:
    """{session: (how many shares a company had by its other numbers, how far off that a filed one may be (`asof_money.told`), the
    dollars of it traded a day over the month before)}, for the days the market-cap dataset has nothing of it, or counts a
    receipt's shares at home (`asof_money.at_home`), as the filings do: by its number of receipts then."""
    if facts.get("is_etf"):
        return {}
    known, out, bare = _known(facts), {}, {s for s in sessions if not asof_mcap.value_at(caps, s)}
    if not bare and asof_money.RECEIPT not in known:
        return {}
    theirs = functools.lru_cache(maxsize=None)(_beside(metrics if t not in asof_money.MISCOUNTED else None, known, splits, filings, facts.get("counted")))
    counts = lambda s: (asof_mcap.value_at(caps, s) or 0.0) / by_day[s] or _in_force(metrics, s)
    home = {s for s in sessions if asof_money.at_home(counts(s), theirs(s), known.get(asof_money.SHARES)) and not asof_money.reported(t, s, splits)} \
        if asof_money.RECEIPT in known and t not in asof_money.PART else set()
    todo = [s for s in sessions if s in home or s in bare]
    if not todo:
        return {}
    bars = read(t)
    filed = [(int(p[2].replace("-", "")), p[1]) for p in (metrics or {}).get("shares_outstanding") or ()]
    points, days = asof_money.share_counts(t, bars, caps, filed, known, facts.get("counted"), splits), [b["t"] for b in bars]
    then, numbers = lambda day: bars[max(bisect.bisect_right(days, day), 1) - 1]["c"], []
    for s in todo:
        i = bisect.bisect_right(days, s)
        traded = sum((b["c"] or 0.0) * (b["v"] or 0.0) for b in bars[max(0, i - MONTH):i]) / MONTH
        merged = (split_factor(splits, s) or 1.0) * asof_money.MADE_ONE <= 1.0
        in_force, at = _in_force(metrics, s), asof_money.counts_for(t, points, s)
        told = asof_money.told(at, s, known, in_force, by_day[s], traded, merged)
        n = None if asof_money.reported(t, s, splits) else theirs(s)
        # ... by what was paid over the chart's close, which carries the spin-offs since (Simon Property in 2013); one far under it was
        # put on fewer shares, as theirs are (SK Telecom)
        k = max((paid or {}).get(s, 0.0) / (by_day[s] * (split_factor(splits, s) or 1.0)), 1.0)
        if s in home:
            told = (n * k, asof_money.SLIPPED)
        elif n and not in_force and not asof_money.count_between(at, s, {}):                                  # nothing nearer
            told = (n * k, math.inf)
        elif n and in_force and asof_money.one_class(in_force, n, asof_money.by_profit(*(_in_force(metrics, s, c) for c in SAID[:2])), known):
            told = (n * k, asof_money.ONE_COUNT)
        if not (told or in_force) and facts.get("counted"):
            numbers = numbers or [*((d, n / asof_traded.between(splits, filings, d)[0], then(d)) for d, n in filed if n),      # on the chart's shares
                                  (facts["counted"], facts.get("count"), then(facts["counted"]))]
            n = asof_money.standing(numbers, s, by_day[s], traded, known)
            told = n and (n, math.inf)
        if told:
            out[s] = (*told, traded)
    return out


def _beside(metrics, known: dict, splits, filings, night=None):
    """What another vendor says of a company's number of shares: a function of the session, as `_in_force`, None where it may not
    stand for the company's own (`asof_money.vouched`). A receipt's has to go with its shares at home (`by_those_at_home`)."""
    from . import fmp_history
    theirs = (metrics or {}).get(fmp_history.BESIDE)
    if not theirs:
        return lambda session: None
    theirs = asof_traded.cleaned({"shares_outstanding": theirs}, splits, filings)["shares_outstanding"]
    theirs, both = {"shares_outstanding": asof_money.steady(theirs)}, []
    for p in metrics.get("shares_outstanding") or ():
        day = int(p[2].replace("-", ""))
        n = _in_force(theirs, day) if p[1] and p[3] != fmp_history.METHOD else None
        if n:                                 # ... as filed, or on the chart's shares: a list of splits of its own may have one there never was
            both.append((day, min((p[1], p[1] / asof_traded.between(splits, filings, day)[0]), key=lambda ours: abs(math.log(ours / n))), n))
    last = next((p[1] for p in reversed(theirs["shares_outstanding"]) if p[1]), None)
    split = asof_traded.last_split(splits, filings)

    def says(session: int):
        return _in_force(theirs, session) if last and asof_money.vouched(session, both, last, known, split) else None
    if asof_money.RECEIPT not in known:
        return says
    home, receipts = ([(asof_money._ordinal(int(p[2].replace("-", ""))), p[1]) for p in points if p[1]] for points in (
        [p for p in metrics.get("shares_outstanding") or () if p[3] != fmp_history.METHOD], theirs["shares_outstanding"]))

    def counted(session: int):                                # it reports twice a year, or once: between two of them no number is in force
        n = says(session) or (asof_money.count_between(receipts, session, {}) if last and asof_money.vouched(session, both, last, known, split) else None)
        return asof_money.by_those_at_home(session, n, home, known.get(asof_money.SHARES), night)
    return counted


def _uncounted(session: int, close: float, metrics, facts: dict, other, slipped: bool) -> dict:
    """What rests on a company's market value (`asof_money.SIZED`), by its `_others`, on a day neither the dataset has one nor a
    filing its number of shares: none, or a slip, or one from before it sold many more. ⛔ QXO truly had a 1,700th of today's in
    2021, as the software dealer it was: its profit and its earnings per share say so."""
    if not other:
        return {}
    (n, _off, traded), filed = other, _in_force(metrics, session)
    if filed and not slipped and not asof_money.outgrown(filed, n, close, traded):
        earned = asof_money.by_profit(*(_in_force(metrics, session, c) for c in ("eps_diluted_ttm", "net_income_ttm")))
        if asof_money.may_be(filed, _known(facts)) or asof_money._near(earned, filed, asof_money.ANOTHER):
            return {}
    got = fund_columns(metrics, close, session, mcap=close * n)
    return {c: got[c] for c in asof_money.SIZED if got.get(c) is not None}


def _stored(session: int, upload: bool):
    """The session's file as it is stored NOW (never this disk's copy of it), or None. Raises when it cannot be read."""
    if not upload:
        return asof_archive.load(session)
    raw, read = asof_archive._r2_get_checked(asof_archive.session_key(session))
    if not read:
        raise asof_archive.StoreUnavailable(f"{session} could not be read")
    return asof_archive.Session(raw) if raw else None


def rows_of(sess) -> dict:
    """A stored session's rows as they were built: {TICKER: {column: value}}, without what it holds no value of."""
    rows = [{} for _ in sess.tickers]
    for c in sess.columns:
        vals = sess.col(c)
        if isinstance(vals, np.ndarray):
            for i in np.flatnonzero(~np.isnan(vals)):
                rows[i][c] = float(vals[i])
        else:
            for i, v in enumerate(vals):
                if v is not None:
                    rows[i][c] = v
    return dict(zip(sess.tickers, rows))


_FACTS: dict = {}


#: A column that one in five of a day's new rows has and none of its stored rows (this many at least) came after those.
ENOUGH_ROWS, OFTEN = 100, 0.2


def _came_later(stored: dict, new: dict) -> set:
    """The columns the stored rows were built without. ⛔ They are no columns of that day: a filter on one would find the
    names added and no other."""
    if len(stored) < ENOUGH_ROWS:
        return set()
    known = set().union(*stored.values()) | {*asof_scan.STATIC_COLUMNS, "ipo_age_days", asof_columns.ACCDIS_RATIO}
    seen = Counter(c for r in new.values() for c in r if c not in known)
    return {c for c, n in seen.items() if n > OFTEN * len(new)}


def _w_day(session: int, folder: str, held: bool, upload: bool, keep_local: bool) -> dict:
    """One session put together: the rows it held, the ones built for it, what is ranked across all of them, and stored.
    {n, cols, uploaded} | {night: header} (⛔ a night's own rows are never replaced, whatever its index says).
    ⛔ A name the day has does not go because it left the lists since (GETY and VAL on 2026-12-01): its row stays."""
    if _FACTS.get("of") != folder:
        _FACTS.clear()
        _FACTS.update(_load(os.path.join(folder, "facts")), of=folder)
    statics, calendar = _FACTS["statics"], _FACTS["calendar"]
    was = _stored(session, upload)
    if was is not None and was.source == "nightly":
        return {"night": {"cols": len(was.columns), "n": len(was.tickers)}}
    if held and was is None:
        raise asof_archive.StoreUnavailable(f"{session} was stored and is not there now")
    rows, new = rows_of(was) if was is not None else {}, {}
    for r in rows.values():
        asof_columns.unrank(r)
        asof_columns.pivot_distance(r)
    place, paid, slips, sized, said, bare, given = os.path.join(folder, str(session)), {}, {}, {}, {}, {}, {}
    for part in os.listdir(place):
        got = _load(os.path.join(place, part))
        new.update(got["rows"])
        paid.update(got["paid"])
        slips.update(got["slips"])
        sized.update(got["sized"])
        said.update(got["first"])
        bare.update(got["bare"])
        given.update(got["given"])
        for t, r in got["more"].items():
            rows[t].update(r)
    left_out = _came_later(rows, new) if held else set()
    for r in new.values():
        for c in left_out:
            r.pop(c, None)
    rows.update(new)
    only = _FACTS["only"]                                  # a run for some names: of the others' rows only the ranks move
    asked = {t for t in rows if only is None or t in only}
    for t, wrong in slips.items():                         # first: much goes by the number of shares
        for c in wrong if t in asked else ():
            rows[t].pop(c, None)
    for t in asked & bare.keys():                          # the row it had stays: Western Gas stood at 1.11 times its price
        asof_traded.put_right(rows[t], bare[t], (1.0, False), {})
    chart = {t: rows[t]["price"] / (split_factor(splits, session) or 1.0) for t, splits in _FACTS["today"].items() if t in asked and rows[t].get("price")}
    as_held = {t: rows[t]["price"] * n for t, (_close, lists, *_) in paid.items()
               if t in chart and asof_traded.differs(lists[0], 1.0) and (n := rows[t].get(asof_traded.COUNT))}
    for t, (close, lists, ours, stray, late, near) in paid.items():
        asof_traded.put_right(rows[t], close, lists, ours, stray and (*stray, *_by_todays_count(session, _FACTS["sizes"].get(t) or {}, chart.get(t))), late, near)
    for t, money in sized.items():
        if t in asked:
            asof_money.uncounted(rows[t], money)
    for t, own in _FACTS["beside"].items():
        if t in asked:
            asof_money.own_security(rows[t], own)
    for t, close in chart.items():
        asof_money.as_both_say(rows[t], close, as_held.get(t), _FACTS["sizes"].get(t) or {})
    for t, (count, own) in said.items():
        asof_money.first_months(rows[t], count, own)
    for t, (first, last, count) in _FACTS["listed"].items():
        if t in chart and first <= session <= last:
            asof_money.just_listed(rows[t], chart[t], count)
    for t in _FACTS["doubted"]:
        if t in asked and rows[t].get("market_cap") and not _believable(rows[t], _FACTS["sizes"].get(t) or {}, chart.get(t)):
            asof_money.own_security(rows[t], None)
    for t, (dollars, own_books) in given.items():          # by the price that stands now, whatever the filings say
        if t in asked and t in _FACTS["beside"]:           # a note's own payments, with no earnings of its own; none known is not none
            rows[t].pop("payout_ratio", None)
            asof_dividends.put(rows[t], dollars or None, False)
        elif t in asked:
            asof_dividends.put(rows[t], dollars, own_books)
    for t in asked:
        asof_money.impossible(rows[t])
    i = calendar.index(session)
    ratings = {s: _load(os.path.join(folder, f"rs-{s}"))
               for s in (session, *(calendar[i - back] for _c, back in RS_CHG if i >= back))}
    for t, r in rows.items():
        r.update({c: v for c, v in (statics.get(t) or {}).items() if v is not None})
        r.update(rs_columns_for(t, session, ratings, calendar, _FACTS["rank_from_ibd"]))
    try:
        asof_columns.session_pass(session, rows, ratings[session], _FACTS["curated"])
    except Exception:                                                  # noqa: BLE001
        log.warning("[asof-backfill] session pass failed for %s", session, exc_info=True)
    for r in rows.values():                                # today's facts are joined when a day is read, never kept in it
        for c in (*asof_scan.STATIC_COLUMNS, "ipo_age_days", asof_columns.ACCDIS_RATIO):
            r.pop(c, None)
    done = {"n": len(rows), "new": len(new), "left_out": sorted(left_out)}
    if not rows or _FACTS["dry_run"]:
        return {**done, "cols": 0, "uploaded": False}
    return {**done, **asof_archive.publish(session, rows, "backfill", upload=upload, keep_local=keep_local,
                                           version=asof_columns.ROW_VERSION)}


def _fmp_prefetch(universe) -> None:
    """The pre-SEC fill's cache (fmp_history) is filled HERE, before any session is built: a rebuild that started
    without it would write 2006-2011 rows with no fundamentals and count them done. Resumable (a cached ticker is
    skipped), so only the first run pays (~15k FMP calls, ~20 min); later runs fetch new listings only. Off with
    SCREENER_HISTORY_FMP=0; no FMP key -> skipped (logged), the rows are then SEC-only as before."""
    from . import fmp_history
    if not fmp_history.enabled():
        return
    try:
        from api.services import fmp_client
        if not fmp_client.is_configured():
            log.warning("[asof-backfill] FMP not configured; the pre-SEC fill is skipped")
            return
        prev = os.environ.get("FMP_RESPONSE_CACHE")
        os.environ["FMP_RESPONSE_CACHE"] = "0"          # one-off history bodies must not churn the shared cache
        try:
            rc = fmp_history.fetch(universe)
        finally:
            if prev is None:
                os.environ.pop("FMP_RESPONSE_CACHE", None)
            else:
                os.environ["FMP_RESPONSE_CACHE"] = prev
        log.info("[asof-backfill] FMP pre-SEC cache: %s", json.dumps(rc, sort_keys=True))
    except Exception:                                                  # noqa: BLE001
        log.warning("[asof-backfill] FMP pre-SEC fetch failed; rows use what the cache holds", exc_info=True)


def _w_rs_series(tickers: list, end_ymd: int, depth: int, folder: str, part) -> dict:
    """{TICKER: [(ts_list, closes), …]} for the RS pass: the chart the rows are made of (`_charts`), then, for the days before it
    begins, the store's own bars (the row of a ticker's former owner stays, and is rated by that owner's prices).
    ⚰️ Until 2027-01-01 the store's alone, where a ticker that is used again has its former owner's prices: GOLD was rated by
    Barrick's, COHR by those of the Coherent that II-VI bought. 315,000 of 30 million ratings were off by ten points and more."""
    from . import rs_history
    out, read = {}, _charts(tickers, folder, part)
    for t in tickers:
        try:
            chart = [tuple(b[c] for c in "tohlcv") for b in read(t) if b["t"] <= end_ymd][-depth:]
            older = [] if len(chart) == depth else rs_history.default_bars_reader(t, depth, chart[0][0] - 1 if chart else end_ymd)
            both = [rs_history.closes_from_rows(bars) for bars in (chart, older)]
        except Exception:                                              # noqa: BLE001
            continue
        if both := [x for x in both if x[0]]:
            out[t] = both
    return out


# ── main-process steps ───────────────────────────────────────────────────────

def ratings_at(series: dict, etfs: set, session: int) -> dict:
    """{TICKER: ratings} for one session: the nightly rating's own window and function."""
    from . import rs_history
    closes_by_ticker, suspects = {}, set()
    for t, lives in series.items():
        b = None
        for ts_list, closes in lives:                          # the chart's bars, then the store's from before it began
            b = rs_history._window_bounds(ts_list, int(session), closes)
            if b is not None:
                break
        if b is None:
            continue
        win = closes[b[0]:b[1]]
        if rs_history.window_split_suspect(ts_list[b[0]:b[1]], win, None):
            suspects.add(str(t).upper())
        closes_by_ticker[t] = win
    return rs_history.compute_ratings(closes_by_ticker, etfs, suspects=suspects)


def rs_columns_for(ticker: str, session: int, ratings: dict, calendar: list, rank_from_ibd: bool) -> dict:
    r = (ratings.get(session) or {}).get(ticker) or {}
    if not r.get("bars"):
        return {}
    out = {col: r.get(k) for k, col in RS_COLUMNS.items() if r.get(k) is not None}
    i = calendar.index(session) if session in calendar else None
    for col, back in RS_CHG:
        if i is not None and i - back >= 0 and r.get("ibd") is not None:
            prev = (ratings.get(calendar[i - back]) or {}).get(ticker) or {}
            if prev.get("ibd") is not None:
                out[col] = r["ibd"] - prev["ibd"]
    if rank_from_ibd and r.get("ibd") is not None:
        out["rs_rank"] = r["ibd"]
    return out


def _split_lists(universe: list) -> dict:
    """{TICKER: [(iso_date, ratio)] | [] | None} — the declared split lists (the RS jobs' reader: a stored
    provider answer, the cache, then the provider), memoised in DATA_DIR/asof_backfill.db across runs."""
    import sqlite3
    from api.services import declared_splits
    from . import snapshot_db
    path = os.path.join(os.path.dirname(os.path.abspath(snapshot_db.get_db_path())), "asof_backfill.db")
    conn = sqlite3.connect(path, timeout=60)
    try:
        declared_splits.ensure_schema(conn)
        reader = declared_splits.DeclaredSplits(conn, budget=None, persist=True)
        out = asof_traded.announced({t: reader(t) for t in universe}, universe, 0)
    finally:
        conn.close()
    known = sum(1 for v in out.values() if v is not None)
    log.info("[asof-backfill] split lists known for %d of %d tickers", known, len(universe))
    return out


def _chunks(seq, n):
    return [seq[i:i + n] for i in range(0, len(seq), n)]


#: Names one process builds at a time.
NAMES_AT_ONCE = 30
#: The nights whose names a past day is rebuilt for (`todays_names`).
NIGHTS_READ = 40
#: (sessions since, how many of them in one block). A block costs every name's whole history once, however long it is; the
#: older the day, the fewer names it lacks. The newest days come in small blocks: they are there first.
BLOCKS = ((20210101, 20), (20130101, 40), (0, 80))


def todays_names(strict: bool) -> dict:
    """{TICKER: {security_type, is_etf, ipo_date, country, reporting_currency, size, count, prices, coming}}: whom a past day is rebuilt for, every name the Screener
    lists. The nights kept say who that is, the newest last word on what each is, on its market value and how many shares
    that is. `prices`: {night: its price}. `coming`: the next report as each night had it (`earnings_history._expected`).

    ⚰️ Until 12-29 this was `screener_universe.symbols()` alone. The worker has no copy of the Screener's list, so that
    answered the 3,639 names of `cap_universe.json`, and every past day lacked two names in three.
    ⛔ `strict` (a run that stores): without the newest night it raises. A short list would be stored as whole days."""
    from . import screener_universe
    types = screener_universe.types() or {}
    out = {t: {"security_type": types.get(t)} for t in screener_universe.symbols()}
    nights = sorted(int(k) for k in asof_archive.read_index("nightly", strict=strict))[-NIGHTS_READ:]
    for s in nights:
        sess = asof_archive.load(s)
        if sess is None:
            if strict and s == nights[-1]:
                raise asof_archive.StoreUnavailable(f"the night of {s} could not be read: whom to rebuild a day for is not known")
            continue
        kind, listed, report, when = (sess.col(c) for c in ("security_type", "ipo_date", "next_earnings_date", "earnings_session"))
        size, price, home, books = (sess.col(c) for c in ("market_cap", "price", "country", asof_money.SETTLED))
        for i, t in enumerate(sess.tickers):
            facts = out.setdefault(t, {})
            for c, vals in (("security_type", kind), ("ipo_date", listed), ("country", home), (asof_money.SETTLED, books)):
                if isinstance(vals, list) and vals[i]:
                    facts[c] = vals[i]
            if price is not None and price[i] > 0:
                facts.setdefault("prices", {})[s] = float(price[i])
                if size is not None and size[i] > 0:
                    facts["size"], facts["count"], facts["counted"] = float(size[i]), float(size[i] / price[i]), s
            if isinstance(report, list) and report[i]:
                facts.setdefault("coming", []).append((s, report[i], when[i] if isinstance(when, list) else None))
    if strict and not nights:
        raise asof_archive.StoreUnavailable("no night is kept: whom to rebuild a day for is not known")
    for f in out.values():
        f["is_etf"] = (f["security_type"] == "ETF") if f.get("security_type") else None
    return out


def _noon(session: int) -> float:
    return datetime.datetime(session // 10000, session // 100 % 100, session % 100, 12, tzinfo=datetime.timezone.utc).timestamp()


def _blocks(todo: list, block: int) -> list:
    """`todo` (newest first) in blocks of `block` sessions, or as `BLOCKS` has them (0)."""
    out, i = [], 0
    while i < len(todo):
        n = block or next(n for since, n in BLOCKS if todo[i] >= since)
        out.append(todo[i:i + n])
        i += n
    return out


def _run_folder() -> str:
    """This run's folder on the pod's own disk (gone with it on a deploy). A stopped run's is taken away first."""
    base = tempfile.gettempdir()
    for name in os.listdir(base):
        if name.startswith("screener_history_") and not os.path.exists(f"/proc/{name.split('_')[2]}") and os.path.isdir("/proc"):
            shutil.rmtree(os.path.join(base, name), ignore_errors=True)
    return tempfile.mkdtemp(prefix=f"screener_history_{os.getpid()}_")


#: How often a waiting piece looks at the pace again, and how often a pause is logged (a silent log reads as a hung run).
PACE_LOOK_S, PAUSE_SAID_S = 5.0, 900.0


class _Paced:
    """The processes of a run: as many as `asof_supervisor.pace` allows at the moment. When that changes, the pieces in progress
    end, the processes go and their memory with them, and the new number starts. At 0 nothing runs until it rises, and no work
    is lost. (12-29: the worker makes the charts' copies at night, in the same 32 GB.)"""

    def __init__(self, most: int):
        self.most, self.size, self.pool, self.busy, self.said, self.over = most, 0, None, 0, 0.0, False
        self.turn, self.line = threading.Condition(), queue.SimpleQueue()
        self.hand = threading.Thread(target=self._hand_out, name="asof-backfill-pace", daemon=True)
        self.hand.start()

    def submit(self, fn, *args) -> Future:
        piece = Future()
        self.line.put((piece, fn, args))
        return piece

    def _hand_out(self) -> None:
        while (item := self.line.get()) is not None:
            piece, fn, args = item
            try:
                with self.turn:
                    while not self.over and not self._room():
                        self.turn.wait(PACE_LOOK_S)
                    if self.over:
                        return
                    work = self.pool.submit(fn, *args)
                    self.busy += 1
            except Exception as e:                                     # noqa: BLE001 - a broken pool is the caller's to hear of
                piece.set_exception(e)
                continue
            work.add_done_callback(lambda done, piece=piece: self._ended(done, piece))

    def _room(self) -> bool:
        from . import asof_supervisor
        now = asof_supervisor.pace(self.most)
        if now != self.size and not self.busy:
            self._let_go()
            if now:
                self.pool = ProcessPoolExecutor(max_workers=now, mp_context=multiprocessing.get_context("spawn"), initializer=_corrected_charts)
            log.info("[asof-backfill] %d processes (at most %d; %s)", now, self.most, asof_supervisor.pace_path())
            self.size, self.said = now, time.monotonic()
        if not self.size and time.monotonic() - self.said > PAUSE_SAID_S:
            log.info("[asof-backfill] still paused by %s", asof_supervisor.pace_path())
            self.said = time.monotonic()
        return now == self.size and self.busy < now

    def _ended(self, work: Future, piece: Future) -> None:
        with self.turn:
            self.busy -= 1
            self.turn.notify_all()
        if work.cancelled():
            piece.cancel()
        elif work.exception() is not None:
            piece.set_exception(work.exception())
        else:
            piece.set_result(work.result())

    def _let_go(self) -> None:
        pool, self.pool = self.pool, None
        if pool is not None:
            pool.shutdown(wait=True, cancel_futures=True)

    def close(self) -> None:
        with self.turn:
            self.over = True
            self.turn.notify_all()
        self.line.put(None)
        self.hand.join()
        self._let_go()


def run(since: int, until: int | None, *, workers: int, block: int, max_sessions: int | None,
        force: bool, dry_run: bool, upload: bool, rank_from_ibd: bool, lag_sessions: int = 0,
        keep_local: bool = True, only=None) -> dict:
    """`only`: the names to build anew on every day that is rebuilt already, whatever their rows hold (their prices or their
    numbers have been put right since). The other names' rows stay as they are, but for their ranks."""
    from api.services import bars_sqlite
    from . import rs_history
    t_start = time.time()
    log.info("[asof-backfill] charts read %s their published corrections", "with" if _corrected_charts() else "WITHOUT")
    if upload and not dry_run and not asof_archive._r2_configured():
        # every session would be built and then fail to upload, again each pass: refuse loudly instead
        raise asof_archive.StoreUnavailable("R2 is not configured on this pod (DATA_SYNC_*); use --no-upload for a local run")
    end = int(until) if until else asof_scan.latest_session()
    calendar = [int(r[0]) for r in bars_sqlite._conn().execute(
        "SELECT ts FROM ohlcv WHERE ticker='SPY' AND tf='D' AND ts>=? AND ts<=? ORDER BY ts",
        (int(since) - 20000, end)).fetchall()]          # a year and more before `since`, for RS changes
    if lag_sessions and not until:
        # the newest sessions are the NIGHTLY archive's (web, 03:00 ET); the gap fill stays behind them so the
        # two never build the same day, and fills a day only once the nightly has clearly missed it
        calendar = calendar[:-int(lag_sessions)] if len(calendar) > int(lag_sessions) else []
        end = calendar[-1] if calendar else end
    wanted = [s for s in calendar if s >= int(since)]
    done = set()
    if not force:
        # STRICT: an R2 error stops the run here (StoreUnavailable). Read as empty, every session would look
        # missing, and the per-block nightly check below would let a rebuild replace the nightly rows.
        # a NIGHTLY session is done whatever it holds (the rows members saw); a backfilled one only when it was
        # built at this ROW_VERSION (an older one is rebuilt with the columns added since)
        nights, rebuilt = (asof_archive.read_index(k, strict=upload) for k in ("nightly", "backfill"))
        for k, e in rebuilt.items():
            if current_entry(e):
                done.add(int(k))
        # ⚰️ 2026-12-03 is a night a rebuild was written over (12-08), and what is there now is the rebuild's
        done.update(int(k) for k, e in nights.items() if not _written_over(e, rebuilt.get(k)))
        if upload:
            # an index entry counts only when R2 holds its file (an entry left by a failed upload is built again)
            done &= asof_archive.stored_sessions()
    if only:
        rebuilt = asof_archive.read_index("backfill", strict=upload)
        have = asof_archive.stored_sessions() if upload else set(wanted)
        wanted = [s for s in wanted if s in have and current_entry(rebuilt.get(str(s)) or {}) and rebuilt[str(s)].get("src") != "nightly"]
        done = set()
    todo = [s for s in reversed(wanted) if s not in done]          # newest first
    if max_sessions:
        todo = todo[:max_sessions]
    receipt = {"since": since, "until": end, "sessions_wanted": len(wanted), "already": len(done & set(wanted)),
               "todo": len(todo), "written": 0, "rows": 0, "dry_run": dry_run}
    if not todo:
        return receipt
    statics = todays_names(strict=upload and not dry_run)
    universe = sorted(statics)
    split_lists = _split_lists(universe)
    # ⛔ The list's own funds with them. This machine keeps no Screener table to read them from, knew 101 of 5,798 and ranked the
    # rest among the stocks (found 2026-12-30): over 1,000 stocks a day had a rank of 90 and more, where the nightly list has 600.
    etfs = set(rs_history.default_etf_tickers()) | {t for t, f in statics.items() if f.get("is_etf")}
    rs_targets = sorted({t for t in rs_history.ranking_universe()} | etfs)
    stored = {} if force else {int(k): e or {} for k, e in asof_archive.read_index("backfill", strict=upload).items()}
    log.info("[asof-backfill] %d sessions to fill (%s → %s), universe %d, RS population %d, %d workers",
             len(todo), todo[0], todo[-1], len(universe), len(rs_targets), workers)
    folder = _run_folder()
    parts = _chunks(universe, NAMES_AT_ONCE)
    asked = [(n, ch) for n, part in enumerate(parts) if (ch := [t for t in part if not only or t in only])]
    others = [(n, ch) for n, part in enumerate(parts) if only and (ch := [t for t in part if t not in only])]
    # the ratings read the charts the rows are made of, from the same files; those ranked with them that no list has get their own
    ranked = set(rs_targets)
    rated = [*asked, *((f"{n}-others", ch) for n, ch in others),
             *((f"{n}-ranked", ch) for n, ch in enumerate(_chunks(sorted(ranked - set(universe)), NAMES_AT_ONCE)))]
    pool, rating = _Paced(workers), threading.Lock()

    def before(s: int):
        """What the day has already: ({TICKER: price} of the rows of a build that knew what this one does, or None: build all of
        it; what goes into the index of a day that is finished, else None). In a run for some names every other row stays.
        ⛔ A run that is stopped (a deploy) has written days it had no time to index. Built again they would be put right twice."""
        sess = None if force else _stored(s, upload)
        if sess is None or sess.source != "backfill":
            return None, None
        if sess.version >= asof_columns.ROW_VERSION and not only:
            return None, {"n": len(sess.tickers), "cols": len(sess.columns), "uploaded": upload}
        e = stored.get(s) or {}
        if not only and (int(e.get("v") or 1) < asof_columns.KEEPS or not e.get("at") or e["at"] - _noon(s) < asof_columns.SETTLED_S):
            return None, None
        price = sess.col("price")
        return {t: None if price is None or price[i] != price[i] else float(price[i]) for i, t in enumerate(sess.tickers)
                if not only or t not in only}, None

    def build(blk: list) -> dict:
        t0, sessions = time.time(), sorted(blk)
        with ThreadPoolExecutor(max_workers=8) as io:
            seen = dict(zip(sessions, io.map(before, sessions)))
        finished = {s: rec for s, (_held, rec) in seen.items() if rec}
        if finished:
            log.info("[asof-backfill] %d days were finished before they were indexed: %s", len(finished), sorted(finished))
        sessions = [s for s in sessions if s not in finished]
        if not sessions:
            return finished
        held = {s: seen[s][0] for s in sessions if seen[s][0]}
        for s in sessions:
            os.makedirs(os.path.join(folder, str(s)), exist_ok=True)
        # RS: windows ending at each session of the block, plus 20 sessions earlier for the changes
        rs_sessions = calendar[max(0, calendar.index(sessions[0]) - 20):calendar.index(sessions[-1]) + 1]
        depth = rs_history.READ_BARS + len(rs_sessions) + 30
        around = calendar[max(0, calendar.index(sessions[0]) - asof_traded.AROUND):calendar.index(sessions[-1]) + asof_traded.AROUND + 1]
        traded = os.path.join(folder, f"traded-{sessions[0]}.npz")
        found = asof_traded.put_closes(traded, around)
        if found < 0.9 * len(around):
            raise asof_archive.StoreUnavailable(f"the traded closes of {sessions[0]} to {sessions[-1]}: only {found} days of {len(around)}")
        reads = [pool.submit(_w_rs_series, ch, sessions[-1], depth, folder, n) for n, ch in rated]
        rows = [pool.submit(_w_chunk, ch, sessions, {t: statics[t] for t in ch}, {t: split_lists.get(t) for t in ch}, mcap_path,
                            {s: {t: h[t] for t in ch if t in h} for s, h in held.items()}, folder, n, traded,
                            {t: filings[t] for t in ch if t in filings}, asof_dividends.of(ch, dividends)) for n, ch in asked]
        for n, rest in others:                                 # they stay as they are, and are ranked with them
            rows.append(pool.submit(_w_others, rest, {t: statics[t]["coming"] for t in rest if statics[t].get("coming")},
                                    {s: {t: h[t] for t in rest if t in h} for s, h in held.items()}, folder, n))
        series = {}
        for f in reads:
            series.update((t, v) for t, v in f.result().items() if t in ranked)
        with rating:                                           # the block after this one asks for its first 20 again
            for s in rs_sessions:
                path = os.path.join(folder, f"rs-{s}")
                if not os.path.exists(path):
                    _save(path, ratings_at(series, etfs, s))
        del series
        built = sum(f.result() for f in rows)
        days = {s: pool.submit(_w_day, s, folder, s in held, upload, keep_local) for s in sessions}
        out = {}
        for s, f in days.items():
            try:
                out[s] = f.result()
            except asof_archive.StoreUnavailable as e:
                log.warning("[asof-backfill] %s left for the next run: %s", s, e)
                out[s] = {"n": 0, "failed": True}
            shutil.rmtree(os.path.join(folder, str(s)), ignore_errors=True)
        os.remove(traded)
        log.info("[asof-backfill] block %s..%s: %d sessions in %.0fs (%d rows built, %d in all, %.0f min elapsed)%s",
                 sessions[0], sessions[-1], len(sessions), time.time() - t0, built, sum(d.get("n") or 0 for d in out.values()),
                 (time.time() - t_start) / 60,
                 "; left out, the stored rows have none: %s" % sorted({c for d in out.values() for c in d.get("left_out") or ()}))
        return {**out, **finished}

    try:
        _fmp_prefetch([t for t in universe if not statics[t]["is_etf"]])      # a fund files no statements
        read = [f.result() for f in [pool.submit(_w_statements, ch, folder, n) for n, ch in enumerate(parts)]]
        whose = {t: cik for _n, by in read for t, cik in by.items()}
        beside, filings = beside_the_share(statics, whose), asof_traded.filed_lists(universe, whose)
        dividends = asof_dividends.of(universe, asof_dividends.fetch(datetime.date(end // 10000, end // 100 % 100, end % 100)))
        log.info("[asof-backfill] fundamentals read for %d of %d tickers; %d are no company's common share: %s",
                 sum(n for n, _by in read), len(universe), len(beside), " ".join(sorted(beside)))
        # company market cap history (MCAP_V1, owner 12-03); off with SCREENER_HISTORY_MCAP_V1=0
        mcap_path = asof_mcap.snapshot(universe) if os.environ.get("SCREENER_HISTORY_MCAP_V1", "1") == "1" else None
        from api.services import cap_universe
        listed, turned = _first_days(statics, beside), {t for t, s in split_lists.items() if any(r < 1.0 for _day, r in s or ())}
        _save(os.path.join(folder, "facts"), {
            "statics": {t: {c: f.get(c) for c in ("security_type", "is_etf")} for t, f in statics.items()}, "calendar": calendar,
            "curated": set(cap_universe.symbols()), "beside": beside, "rank_from_ibd": rank_from_ibd, "dry_run": dry_run,
            "listed": listed, "today": {t: split_lists.get(t) for t, f in statics.items() if not f.get("is_etf")},
            "doubted": turned | {t for t, f in statics.items() if not f.get("count") and not f.get("is_etf")},
            "sizes": {t: {c: f.get(c) for c in ("size", "count", "security_type")} for t, f in statics.items() if f.get("size")},
            "only": set(only) if only else None})
        # two blocks at a time: the one behind fills the processes while the one ahead is put together
        cleared = len(calendar)
        with ThreadPoolExecutor(max_workers=2) as ahead:
            for out in ahead.map(build, _blocks(todo, block)):
                # ⚰️ 2026-12-30: an older block took them away when it was done, while the days of the one ahead were still to come.
                # The blocks are handed over in order: no newer one is at work now, and no older one reads these.
                for s in calendar[calendar.index(min(out)):cleared]:
                    try:
                        os.remove(os.path.join(folder, f"rs-{s}"))
                    except FileNotFoundError:
                        pass
                cleared, idx = calendar.index(min(out)), {}
                for s, got in out.items():
                    receipt["rows"] += got.get("n") or 0
                    if got.get("night"):
                        log.info("[asof-backfill] %s already holds the nightly rows; left alone", s)
                        # indexed as current, so a later pass does not pick it up again
                        idx[str(s)] = {**got["night"], "at": time.time(), "v": asof_columns.ROW_VERSION, "src": "nightly"}
                    elif dry_run or not got.get("n") or got.get("failed"):
                        receipt["upload_failed"] = receipt.get("upload_failed", 0) + bool(got.get("failed"))
                    elif upload and not got["uploaded"]:
                        receipt["upload_failed"] = receipt.get("upload_failed", 0) + 1       # not indexed: built again
                    else:
                        idx[str(s)] = {"cols": got["cols"], "n": got["n"], "at": time.time(), "v": asof_columns.ROW_VERSION}
                        receipt["written"] += 1
                if not dry_run and idx:
                    try:
                        # merged over R2's copy; on an R2 error the local copy holds `idx` and the next block's
                        # write uploads the union
                        asof_archive.write_index("backfill", idx, upload=upload)
                    except asof_archive.StoreUnavailable as e:
                        log.warning("[asof-backfill] index write deferred: %s", e)
    finally:
        pool.close()
        shutil.rmtree(folder, ignore_errors=True)
    receipt["minutes"] = round((time.time() - t_start) / 60, 1)
    return receipt


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Fill the screener history archive for past sessions (newest first).")
    ap.add_argument("--since", required=True, help="first session, YYYY-MM-DD")
    ap.add_argument("--until", default=None, help="last session, YYYY-MM-DD (default: the newest bar)")
    ap.add_argument("--workers", type=int, default=max(1, min(12, (os.cpu_count() or 2) - 2)))
    ap.add_argument("--block", type=int, default=0, help="sessions built together (0: as `BLOCKS` has it)")
    ap.add_argument("--max-sessions", type=int, default=None)
    ap.add_argument("--force", action="store_true", help="rebuild sessions already archived")
    ap.add_argument("--dry-run", action="store_true", help="build, write nothing")
    ap.add_argument("--no-upload", action="store_true", help="write locally only")
    ap.add_argument("--lag-sessions", type=int, default=0,
                    help="leave the newest N sessions to the nightly archive (the supervisor's gap fill uses 2)")
    ap.add_argument("--no-keep-local", action="store_true", help="drop each local copy once R2 holds it")
    ap.add_argument("--names", default="", help="A,B,C: build these names anew on every day that is rebuilt already, and leave the others' rows")
    ap.add_argument("--rs-rank-from-ibd", default=os.environ.get("RS_RANK_IBD_ENABLED", "0"),
                    help="1: rs_rank = the IBD-style rating (as the site does with RS_RANK_IBD_ENABLED=1)")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    for noisy in ("api.services.screener.snapshot_builder", "api.services.bars_fetch"):
        logging.getLogger(noisy).setLevel(logging.ERROR)
    rec = run(asof_scan.ymd_int(a.since), asof_scan.ymd_int(a.until) if a.until else None,
              workers=a.workers, block=a.block, max_sessions=a.max_sessions, force=a.force,
              dry_run=a.dry_run, upload=not a.no_upload, rank_from_ibd=str(a.rs_rank_from_ibd) == "1",
              lag_sessions=a.lag_sessions, keep_local=not a.no_keep_local, only={t.strip().upper() for t in a.names.split(",") if t.strip()})
    print(json.dumps(rec))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
