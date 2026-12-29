"""Fill the screener's history archive (asof_archive) for past sessions — the worker's job, run by hand.

    python -m api.services.screener.asof_backfill --since 2016-01-04 [--until 2026-11-26]
           [--workers 12] [--block 10] [--max-sessions N] [--force] [--dry-run] [--no-upload]

Newest sessions first, resumable (a session already in either index is skipped unless --force), one
block of sessions at a time. For each session every screener-universe ticker gets:
  • the nightly build's bar-derived row (`snapshot_builder.build_row` on bars cut at the session — the
    same builder tonight's row comes from; asof_scan._w_ticker_block);
  • POINT-IN-TIME FUNDAMENTALS from the SEC filings store, as public at that day's close
    (`fundamentals_pit`: `fund_trends.stock_trends` for the eight trend columns, `in_force` for EPS and
    sales growth, margins, returns, shares; market cap / P/E / P/S from that day's close);
  • RS RATINGS ranked across every stock that traded that day (`rs_history.compute_ratings`, the nightly
    rating's own function, over windows ending at the session).

⛔ Not on the web pod (its memory runs near the limit): this runs on the worker, which holds its own
bars.db, and ships each session to R2, where the web reads it. The web joins sector / industry / name
(today's classification) at query time.
"""
from __future__ import annotations

import argparse
import datetime
import json
import logging
import multiprocessing
import os
import time
from concurrent.futures import ProcessPoolExecutor

from . import asof_archive, asof_columns, asof_mcap, asof_scan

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

def _w_fund_metrics(tickers: list) -> dict:
    """{TICKER: {series: points}} for the series the passes read, from the SEC store (one artifact read each),
    with FMP's statements spliced in BEFORE each series' first SEC point (fmp_history; SEC stays authoritative)."""
    from . import fmp_history, fund_trends
    want = set(FUND_SERIES) | set(fund_trends.SERIES_NEEDED)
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


def _w_chunk(tickers: list, sessions: list, statics: dict, fund: dict, splits: dict, mcap_path=None) -> dict:
    """{session: {TICKER: row}}: the bar-derived rows plus the point-in-time fundamentals, then the levels
    converted to as-traded. ⚠️ ORDER: market cap / P/E / P/S are computed on the ADJUSTED price first —
    the SEC store's shares and EPS are on today's share basis too (fundamentals_pit/price_derived.py)."""
    rows = asof_scan._w_ticker_block(tickers, sessions, statics)
    mcaps = asof_mcap.read(mcap_path, tickers)
    for s, by_t in rows.items():
        for t, r in by_t.items():
            r.update(fund_columns(fund.get(t), r.get("price"), s, mcap=asof_mcap.value_at(mcaps.get(t), s)))
            as_traded(r, split_factor(splits.get(t), s))
    return rows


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


def _w_rs_series(tickers: list, end_ymd: int, depth: int) -> dict:
    """{TICKER: (ts_list, closes)} for the RS pass: one indexed read per ticker."""
    from . import rs_history
    out = {}
    for t in tickers:
        try:
            ts_list, closes = rs_history.closes_from_rows(rs_history.default_bars_reader(t, depth, end_ymd))
        except Exception:                                              # noqa: BLE001
            continue
        if ts_list:
            out[t] = (ts_list, closes)
    return out


# ── main-process steps ───────────────────────────────────────────────────────

def ratings_at(series: dict, etfs: set, session: int) -> dict:
    """{TICKER: ratings} for one session: the nightly rating's own window and function."""
    from . import rs_history
    closes_by_ticker, suspects = {}, set()
    for t, (ts_list, closes) in series.items():
        b = rs_history._window_bounds(ts_list, int(session), closes)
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
        out = {t: reader(t) for t in universe}
    finally:
        conn.close()
    known = sum(1 for v in out.values() if v is not None)
    log.info("[asof-backfill] split lists known for %d of %d tickers", known, len(universe))
    return out


def _chunks(seq, n):
    return [seq[i:i + n] for i in range(0, len(seq), n)]


def run(since: int, until: int | None, *, workers: int, block: int, max_sessions: int | None,
        force: bool, dry_run: bool, upload: bool, rank_from_ibd: bool, lag_sessions: int = 0,
        keep_local: bool = True) -> dict:
    from api.services import bars_sqlite
    from . import rs_history, screener_universe
    t_start = time.time()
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
        done.update(int(k) for k in asof_archive.read_index("nightly", strict=upload))
        for k, e in asof_archive.read_index("backfill", strict=upload).items():
            if current_entry(e):
                done.add(int(k))
        if upload:
            # an index entry counts only when R2 holds its file (an entry left by a failed upload is built again)
            done &= asof_archive.stored_sessions()
    todo = [s for s in reversed(wanted) if s not in done]          # newest first
    if max_sessions:
        todo = todo[:max_sessions]
    receipt = {"since": since, "until": end, "sessions_wanted": len(wanted), "already": len(done & set(wanted)),
               "todo": len(todo), "written": 0, "rows": 0, "dry_run": dry_run}
    if not todo:
        return receipt
    universe = sorted(set(screener_universe.symbols()))
    types = screener_universe.types() or {}
    statics = {t: {"security_type": types.get(t), "is_etf": (types.get(t) == "ETF") if types.get(t) else None}
               for t in universe}
    split_lists = _split_lists(universe)
    etfs = set(rs_history.default_etf_tickers())
    rs_targets = sorted({t for t in rs_history.ranking_universe()} | etfs)
    log.info("[asof-backfill] %d sessions to fill (%s → %s), universe %d, RS population %d, %d workers",
             len(todo), todo[0], todo[-1], len(universe), len(rs_targets), workers)
    pool = ProcessPoolExecutor(max_workers=workers, mp_context=multiprocessing.get_context("spawn"))
    idx = {}
    try:
        _fmp_prefetch(universe)
        fund = {}
        for part in pool.map(_w_fund_metrics, _chunks(universe, 120)):
            fund.update(part)
        log.info("[asof-backfill] fundamentals read for %d of %d tickers", len(fund), len(universe))
        # company market cap history (MCAP_V1, owner 12-03); off with SCREENER_HISTORY_MCAP_V1=0
        mcap_path = asof_mcap.snapshot(universe) if os.environ.get("SCREENER_HISTORY_MCAP_V1", "1") == "1" else None
        for blk in _chunks(todo, block):
            t0 = time.time()
            sessions = sorted(blk)
            # RS: windows ending at each session of the block, plus 20 sessions earlier for the changes
            first_i = calendar.index(sessions[0])
            rs_sessions = calendar[max(0, first_i - 20):calendar.index(sessions[-1]) + 1]
            depth = rs_history.READ_BARS + len(rs_sessions) + 30
            series = {}
            for part in pool.map(_w_rs_series, _chunks(rs_targets, 400), [sessions[-1]] * len(_chunks(rs_targets, 400)),
                                 [depth] * len(_chunks(rs_targets, 400))):
                series.update(part)
            ratings = {s: ratings_at(series, etfs, s) for s in rs_sessions}
            del series
            # rows: bars + fundamentals
            by_session = {s: {} for s in sessions}
            chunks = _chunks(universe, 60)
            futs = [pool.submit(_w_chunk, ch, sessions, {t: statics[t] for t in ch}, {t: fund[t] for t in ch if t in fund},
                                {t: split_lists.get(t) for t in ch}, mcap_path)
                    for ch in chunks]
            for f in futs:
                for s, rows in f.result().items():
                    by_session[s].update(rows)
            # ⛔ never replace a NIGHTLY session (the rows members saw, every column): re-read its index now,
            # since tonight's build may have archived one of these sessions while this block ran
            nightly = set(int(k) for k in asof_archive.read_index("nightly", strict=upload))
            for s in sessions:
                if s in nightly:
                    continue
                if upload:
                    # the file's own header is the last word: never replace the NIGHTLY rows members saw,
                    # even when the nightly's index write was deferred (it is then only in the web's local copy)
                    head = asof_archive._r2_get_head(asof_archive.session_key(s))
                    if head and head.get("source") == "nightly":
                        log.info("[asof-backfill] %s already holds the nightly rows; left alone", s)
                        # indexed as current, so a later pass does not pick it up again
                        idx[str(s)] = {"cols": len(head.get("cols") or ()), "n": len(head.get("tickers") or ()),
                                       "at": time.time(), "v": asof_columns.ROW_VERSION, "src": "nightly"}
                        continue
                rows = by_session[s]
                for t, r in rows.items():
                    r.update(rs_columns_for(t, s, ratings, calendar, rank_from_ibd))
                try:
                    asof_columns.session_pass(s, rows, ratings.get(s) or {})
                except Exception:                                      # noqa: BLE001
                    log.warning("[asof-backfill] session pass failed for %s", s, exc_info=True)
                receipt["rows"] += len(rows)
                if dry_run or not rows:
                    continue
                out = asof_archive.publish(s, rows, "backfill", upload=upload, keep_local=keep_local)
                if upload and not out["uploaded"]:
                    receipt["upload_failed"] = receipt.get("upload_failed", 0) + 1
                    continue                                   # not indexed: the next pass builds it again
                idx[str(s)] = {"cols": out["cols"], "n": out["n"], "at": time.time(), "v": asof_columns.ROW_VERSION}
                receipt["written"] += 1
            if not dry_run and idx:
                try:
                    # merged over R2's copy; on an R2 error the local copy holds `idx` and the next block's
                    # write uploads the union (idx keeps every session this run wrote)
                    asof_archive.write_index("backfill", idx, upload=upload)
                except asof_archive.StoreUnavailable as e:
                    log.warning("[asof-backfill] index write deferred: %s", e)
            log.info("[asof-backfill] block %s..%s: %d sessions in %.0fs (%d written so far, %.0f min elapsed)",
                     sessions[0], sessions[-1], len(sessions), time.time() - t0, receipt["written"], (time.time() - t_start) / 60)
    finally:
        pool.shutdown(wait=True, cancel_futures=True)
    receipt["minutes"] = round((time.time() - t_start) / 60, 1)
    return receipt


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Fill the screener history archive for past sessions (newest first).")
    ap.add_argument("--since", required=True, help="first session, YYYY-MM-DD")
    ap.add_argument("--until", default=None, help="last session, YYYY-MM-DD (default: the newest bar)")
    ap.add_argument("--workers", type=int, default=max(1, min(12, (os.cpu_count() or 2) - 2)))
    ap.add_argument("--block", type=int, default=10, help="sessions built together")
    ap.add_argument("--max-sessions", type=int, default=None)
    ap.add_argument("--force", action="store_true", help="rebuild sessions already archived")
    ap.add_argument("--dry-run", action="store_true", help="build, write nothing")
    ap.add_argument("--no-upload", action="store_true", help="write locally only")
    ap.add_argument("--lag-sessions", type=int, default=0,
                    help="leave the newest N sessions to the nightly archive (the supervisor's gap fill uses 2)")
    ap.add_argument("--no-keep-local", action="store_true", help="drop each local copy once R2 holds it")
    ap.add_argument("--rs-rank-from-ibd", default=os.environ.get("RS_RANK_IBD_ENABLED", "0"),
                    help="1: rs_rank = the IBD-style rating (as the site does with RS_RANK_IBD_ENABLED=1)")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    for noisy in ("api.services.screener.snapshot_builder", "api.services.bars_fetch"):
        logging.getLogger(noisy).setLevel(logging.ERROR)
    rec = run(asof_scan.ymd_int(a.since), asof_scan.ymd_int(a.until) if a.until else None,
              workers=a.workers, block=a.block, max_sessions=a.max_sessions, force=a.force,
              dry_run=a.dry_run, upload=not a.no_upload, rank_from_ibd=str(a.rs_rank_from_ibd) == "1",
              lag_sessions=a.lag_sessions, keep_local=not a.no_keep_local)
    print(json.dumps(rec))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
