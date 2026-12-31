"""The screener history's SECOND layer of columns (owner 11-29: "every criterion possible" on a past day).

`asof_scan._w_ticker_block` rebuilds a past session's bar-derived row with the nightly `build_row`, and
`asof_backfill` adds point-in-time fundamentals and that day's RS ratings. Everything else the nightly build
adds comes from a CONTEXT, a JOIN or a POST-PASS the history build never had. This module holds the ones that
can be said for a past day from what we store, each by the nightly's own rule, in three places:

  • PER TICKER, in the worker process (`ticker_columns`): the RS weighted return and the 3 / 6 month changes
    (`rs_weighted_return`, the rule `rs_ranking` scores by), Weinstein stage 2 / stage 4 and the 52-week
    high-volume close (`breadth_live.compute_metrics`' masks, on the ticker's own bars), seasonality / factor
    loadings / up-down capture / post-report drift (`row_columns.row_fields` on the DEEP series with a context
    built for the session), and the Acc/Dis ratio the ratings rank (`research.ratings._accdis_ratio`).
  • PER SESSION, in the main process (`session_pass`): the RS places (`rs_post_pass.exact_places` over
    `rs_post_pass`'s liquid floor), the session stamp and the rating a month ago, and the UCT ratings
    (`enrich.ratings_fields` with distributions taken over THAT session's rows).
  • AT QUERY TIME, on the web (`derive`): what needs today's classification or a second session —
    days to lockup, sector RS (rank within today's sector), industry group rank and its 4-week change, and the
    RS place a month ago (read from the session 20 sessions earlier).

⛔ A column a past day cannot hold stays absent, so the scan refuses it by name (asof_scan.refusals). Nothing
here substitutes a different definition for the live one. Known differences, said in the receipt:
  • stage 2 / 4 are computed on split-adjusted closes (the breadth collector's are dividend-adjusted) and for
    every ticker with the history (the live flag is False outside the collector's universe);
  • the UCT ratings rank PIT SEC growth across that day's universe (live: the vendor's growth across the
    ratings universe); uct_composite has no value leg (forward estimates have no history) and renormalises.

⭐ ROW_VERSION: what a backfilled session holds. A session built at an older version is rebuilt by the
supervisor (asof_backfill: done = indexed AT this version). Raise it whenever a column is added here.
"""
from __future__ import annotations

import datetime
import logging

log = logging.getLogger(__name__)

#: v1: the bar row + PIT fundamentals + RS ratings (2026-11-29). v2: this module's columns.
#: v3 (12-03): price levels and share counts converted to as-traded with the split ratio the right way up
#: (asof_backfill.split_factor); v2 rows of every ticker that split later were off by the factor squared.
#: v4 (12-29): every name the Screener lists. Until then a rebuilt day held the 3,639 names of `cap_universe.json` (the worker
#: has no copy of the Screener's list): no SpaceX, one small company in ten, 222 funds. And the columns of the weekly chart
#: and the distance to the pivot (`added`), which a past day refused.
#: ⭐ A row of `KEEPS` or later STAYS, with `added` put to it and what is ranked across the day worked out again (`unrank`):
#: 147 stored rows of 2009 and 2019 said to the last digit what a new build says. Not so a day built within `SETTLED_S` of
#: itself: on 2026-11-25 one company in three still had the quarter before (its filing was not in the store yet), and the next
#: report, up to 100 days off, had not come.
ROW_VERSION = 4
KEEPS = 3
SETTLED_S = 100 * 86400.0

#: The helper a session pass ranks and then drops (not a screener column).
ACCDIS_RATIO = "_accdis_ratio"
#: `row_columns.row_fields` columns a past day keeps: all but days_to_lockup, which is derived at query time
#: (the worker holds no listing dates). Set on first use.
ROW_COLUMN_KEEP = None

#: Columns `derive` works out at query time, each with the session column(s) it is computed from.
QUERY_DERIVED = {
    "days_to_lockup": (),                       # today's listing date and type + the session date
    "ipo_age_days": (),
    "sector_rs_pct": ("rs_return",),
    "group_rank": ("chg_pct_6m",),
    "group_rank_of": ("chg_pct_6m",),
    "group_rank_chg_4w": ("chg_pct_6m",),
    "rs_rating_pos_prev20": ("rs_rating_pos",),
}


def _fund_symbols() -> list:
    from api.services import factor_exposure_calc as FC
    return sorted({s for f in FC.FACTORS for opt in f["options"] for s in opt} - {"SPY"})


def _date(session: int) -> datetime.date:
    return datetime.date(session // 10000, session // 100 % 100, session % 100)


def _mean(xs):
    return sum(xs) / len(xs)


# ── per ticker (worker process) ─────────────────────────────────────────────────

def stage_hvc(closes: list, vols: list) -> dict:
    """stage2 / stage4 / hvc_52w for the LAST bar, by `breadth_live.compute_metrics`' masks: `prior` are the
    completed sessions before it (the live levels), today's close and volume complete it.
      stage 2: close > SMA50 > SMA150 > SMA200 and SMA200 above its value 21 sessions back (strict), 220+ prior bars;
      stage 4: the mirror;  hvc: volume >= the highest of the prior 251 sessions' and close > SMA10."""
    out = {}
    n = len(closes) - 1
    if n < 1:
        return out
    px = closes[-1]
    if vols and len(vols) == len(closes) and n >= 9:
        w = min(252, n + 1) - 1
        prior_v = [v for v in vols[-1 - w:-1] if v is not None]
        vmax = max(prior_v) if len(prior_v) == w and prior_v else None
        if vmax and vmax > 0 and vols[-1] is not None:
            out["hvc_52w"] = 1 if (vols[-1] >= vmax and px > _mean(closes[-10:])) else 0
    if n >= 220:
        s50, s150, s200 = _mean(closes[-50:]), _mean(closes[-150:]), _mean(closes[-200:])
        s200p = _mean(closes[-221:-21])
        out["stage2"] = 1 if (px > s50 > s150 > s200 and s200 > s200p) else 0
        out["stage4"] = 1 if (px < s50 < s150 < s200 and s200 < s200p) else 0
    return out


def rc_context(session: int, spy_bars: list, fund_bars: dict) -> dict:
    """`row_columns.build_context` for a past session: its month, SPY and the factor funds cut at it, and
    `today` = the session (so nothing is counted from the wall clock)."""
    from . import row_columns
    d = _date(session)
    return row_columns.build_context(d, spy_bars, lambda sym: fund_bars.get(sym) or [], today=d)


def ticker_columns(deep_bars: list, ticker: str, security_type, rc_ctx, vv_ctx=None) -> dict:
    """The per-ticker columns for the LAST bar of `deep_bars` (oldest first, cut at the session)."""
    from api.services import rs_weighted_return as RWR
    from api.services.research import ratings
    from . import row_columns, technicals, volume_volatility
    global ROW_COLUMN_KEEP
    out = {}
    closes = [b["c"] for b in deep_bars]
    vols = [b.get("v") for b in deep_bars]
    try:
        rets = RWR.period_returns(closes)
        if rets.get("3m") is not None:
            out["chg_pct_3m"] = round(float(rets["3m"]), 2)
        if rets.get("6m") is not None:
            out["chg_pct_6m"] = round(float(rets["6m"]), 2)
        score = RWR.weighted_from_returns(rets)
        if score is not None:
            out["rs_return"] = float(score)
    except Exception:                                                  # noqa: BLE001
        pass
    try:
        out.update(stage_hvc(closes, vols))
    except Exception:                                                  # noqa: BLE001
        pass
    try:
        r = ratings._accdis_ratio(closes[-300:], vols[-300:])
        if r is not None:
            out[ACCDIS_RATIO] = float(r)
    except Exception:                                                  # noqa: BLE001
        pass
    full = technicals.usable_bars(deep_bars)
    seam = None
    try:
        bad, since = technicals.series_contradicts_itself(full)
        seam = since if bad else None
    except Exception:                                                  # noqa: BLE001
        pass
    if rc_ctx is not None:
        if ROW_COLUMN_KEEP is None:
            ROW_COLUMN_KEEP = tuple(c for c in row_columns.COLUMNS if c != "days_to_lockup")
        try:
            got = row_columns.row_fields(full, rc_ctx, ticker=ticker, security_type=security_type, seam_since=seam)
            out.update({c: got[c] for c in ROW_COLUMN_KEEP if got.get(c) is not None})
        except Exception:                                              # noqa: BLE001
            log.debug("[asof-columns] row columns failed for %s", ticker, exc_info=True)
    if vv_ctx is not None and vv_ctx.get("state") == "ok":
        try:
            v = volume_volatility.corr_rel(full, vv_ctx)
            if v is not None:
                out["corr_rel_last"] = v
        except Exception:                                              # noqa: BLE001
            pass
    return out


#: What a stored row of `KEEPS` lacks and `added` / `pivot_distance` give it.
ADDED = ("base_pivot_dist_pct", "pct_vs_10wk", "pct_vs_30wk", "pct_vs_40wk", "rsi14_weekly", "weeks_up", "weekly_tight_pct",
         "weekly_close_pos", "weekly_vol_ratio")


def added(bars: list) -> dict:
    """What a stored row lacks, for the last of `bars` (its builder window): the weekly chart's columns as the builder makes
    them (`snapshot_builder.build_row`'s `bars_weekly_chart`), and the `ratio` the ratings rank."""
    from . import technicals, weekly_chart
    out = {}
    try:
        torn = technicals.seam_withheld_columns(technicals.usable_bars(bars[-400:]))
        out = {c: v for c, v in weekly_chart.weekly_fields([] if torn else technicals.usable_bars(bars)).items() if v is not None}
    except Exception:                                                  # noqa: BLE001
        log.debug("[asof-columns] weekly columns failed", exc_info=True)
    return {**out, **ratio(bars)}


def ratio(bars: list) -> dict:
    """``{ACCDIS_RATIO: …}`` for the last of `bars`, what the Acc/Dis grade ranks. No file keeps it: every day that is ranked
    anew needs it of ALL its names, or the grade of the others is gone."""
    from api.services.research import ratings
    try:
        r = ratings._accdis_ratio([b["c"] for b in bars[-300:]], [b.get("v") for b in bars[-300:]])
        return {} if r is None else {ACCDIS_RATIO: float(r)}
    except Exception:                                                  # noqa: BLE001
        return {}


def reported(bars: list, reports: list, session: int, coming=None, torn: bool = False) -> dict:
    """What the table of reports says today on a past `session`, the last of `bars` (`technicals.usable_bars`): the next report, and
    how the stock took the last one (None: not to be said), as `asof_scan._w_ticker_block` gives it to a row built anew. A stored
    row has what was known when it was built. `coming`: `earnings_history._expected`. `torn`: the series contradicts itself
    somewhere (`row_columns.row_fields`: nothing is read across its newest seam)."""
    from . import earnings_history, row_columns, technicals
    out, last = earnings_history.columns_at(reports, session, coming)
    took, reach = row_columns.drift_fields(bars, last)
    if torn:
        bad, since = technicals.series_contradicts_itself(bars)
        took = {} if bad and reach > since else took
    return {**out, **({c: took.get(c) for c in row_columns.DRIFT_COLUMNS} if last else {})}


def pivot_distance(row: dict) -> None:
    """How far the price is from the head base's pivot, of a stored row (`snapshot_builder.build_row`'s rule)."""
    price, pivot = row.get("price"), row.get("base_pivot_px")
    if price and pivot and price > 0 and pivot > 0:
        row["base_pivot_dist_pct"] = round((price / pivot - 1) * 100, 2)


# ── per session (main process) ──────────────────────────────────────────────────

def _dists(rows: dict, keys) -> dict:
    out = {}
    for k in keys:
        vals = sorted(float(r[k]) for r in rows.values() if isinstance(r.get(k), (int, float)) and r[k] == r[k])
        out[k] = {"values": vals, "n": len(vals)}
    return out


#: ratings_fields' metric name -> the history row's column
_RATING_INPUTS = {"earnings_growth": "eps_growth", "rev_growth": "rev_growth", "op_margin": "op_margin",
                  "roe": "roe", "rs_return": "rs_return", "accdis_ratio": ACCDIS_RATIO}
#: what a session keeps of ratings_fields' answer (the passthroughs are the row's own already; rating_value
#: needs forward estimates, which have no history)
_RATING_KEEP = ("rating_eps", "rating_growth", "rating_smr", "accdis", "blended_growth", "uct_composite")


def unrank(row: dict) -> None:
    """Take out of a stored row what is worked out across the whole day: it held a third of the names then."""
    from . import rs_post_pass as RP
    from .asof_backfill import RS_CHG, RS_COLUMNS
    for c in (*_RATING_KEEP, *RS_COLUMNS.values(), *(c for c, _ in RS_CHG), *(c for c, _ in RP.PERIOD_PLACES), "rs_rank",
              "rs_rating_pos", "rs_rating_pos_n", "rs_rating_prev20", "rs_rating_session"):
        row.pop(c, None)


def rated(rows: dict, curated) -> set:
    """Whom the UCT ratings rank on a day, as the nightly has it (`ratings_universe._load_universe`): the curated list and
    every other company worth `listed_companies.MIN_CAP` or more, that day. A fund or a small company is in the Screener
    without a rating, and must not move the others'."""
    from . import listed_companies
    return {t for t, r in rows.items() if t in curated or (r.get("security_type") in ("Stock", "ADR") and
                                                           (r.get("market_cap") or 0) >= listed_companies.MIN_CAP)}


def session_pass(session: int, rows: dict, ratings: dict, curated=None) -> None:
    """Add the cross-sectional columns to one session's rows, in place. `ratings` is `compute_ratings`' answer
    for THIS session ({TICKER: {ibd, score, v1..v12, …}}); rows carry the RS columns and as-traded prices.
    `curated`: the names rated whatever their size (`rated`); None rates every row."""
    from api.services.research import ratings as R
    from api.services.screener import enrich
    from . import rs_post_pass as RP
    stamp = f"{str(session)[:4]}-{str(session)[4:6]}-{str(session)[6:]}"
    # the RS stamp, the rating a month ago, the places
    overall, periods = [], []
    for t, r in rows.items():
        f = ratings.get(t) or {}
        if not f.get("bars"):
            continue
        r["rs_rating_session"] = stamp
        ibd, d20 = r.get("rs_rating_ibd"), r.get("rs_rating_chg_20")
        if isinstance(ibd, (int, float)) and isinstance(d20, (int, float)):
            r["rs_rating_prev20"] = int(ibd - d20)
        if not RP.on_liquid_floor(r, full_year=False):
            continue
        c = {"ticker": t, "dollar_vol_30d": r.get("dollar_vol_30d"), "score": f.get("score"),
             **{v: f.get(v) for _c, v in RP.PERIOD_PLACES}}
        periods.append(c)
        if c["score"] is not None and RP.on_liquid_floor(r):
            overall.append(c)
    places = RP.exact_places(overall, "score")
    period = {col: RP.exact_places(periods, v) for col, v in RP.PERIOD_PLACES}
    for t, r in rows.items():
        if t in places:
            r["rs_rating_pos"] = places[t]
            r["rs_rating_pos_n"] = len(places)
        for col, _v in RP.PERIOD_PLACES:
            if t in period[col]:
                r[col] = period[col][t]
    # the UCT ratings, ranked over this session's rows
    metrics = {}
    ranked = set(rows) if curated is None else rated(rows, curated)
    for t, r in rows.items():
        if t not in ranked:
            r.pop(ACCDIS_RATIO, None)
            continue
        m = {name: r.get(col) for name, col in _RATING_INPUTS.items()}
        m["blended_growth"] = R._blend_growth(m["rev_growth"], m["earnings_growth"])
        m["sector"] = m["peg"] = m["pe_fwd"] = m["inst_pct"] = None
        metrics[t] = m
    dists = _dists(metrics, ("earnings_growth", "rev_growth", "blended_growth", "rs_return", "op_margin",
                             "roe", "accdis_ratio"))
    for t, m in metrics.items():
        r = rows[t]
        if all(m.get(k) is None for k in _RATING_INPUTS):
            r.pop(ACCDIS_RATIO, None)
            continue
        try:
            got = enrich.ratings_fields(m, dists, None)
        except Exception:                                              # noqa: BLE001
            got = {}
        for k in _RATING_KEEP:
            if got.get(k) is not None:
                r[k] = got[k]
        r.pop(ACCDIS_RATIO, None)


# ── query time (web) ──────────────────────────────────────────────────────────

def derivable(columns) -> set:
    """The QUERY_DERIVED columns a session holding `columns` can answer."""
    cols = set(columns)
    return {c for c, need in QUERY_DERIVED.items() if all(n in cols for n in need)}


def derive(need: set, session: int, sess, statics: dict, rows: dict, load=None, calendar=None) -> None:
    """Fill the QUERY_DERIVED columns in `need` into `rows` ({TICKER: row}), in place.
    `sess`: the session's archive file; `statics`: today's {TICKER: static row}; `load(session)` reads another
    session's file (None when it is not archived); `calendar`: market sessions (YYYYMMDD ints, ascending) up to
    and including `session`."""
    want = set(need) & set(QUERY_DERIVED)
    if not want:
        return
    day = _date(session)
    if "ipo_age_days" in want or "days_to_lockup" in want:
        from . import row_columns
        for t, r in rows.items():
            st = statics.get(t) or {}
            if not st.get("ipo_date"):
                continue
            if "ipo_age_days" in want and r.get("ipo_age_days") is None:
                try:
                    r["ipo_age_days"] = max(0, (day - datetime.date.fromisoformat(str(st["ipo_date"])[:10])).days)
                except (TypeError, ValueError):
                    pass
            if "days_to_lockup" in want:
                try:
                    r.update(row_columns.lockup_fields(st["ipo_date"], st.get("security_type"), day))
                except Exception:                                      # noqa: BLE001
                    pass
    if "sector_rs_pct" in want and "rs_return" in sess.columns:
        _sector_rs(sess, statics, rows)
    if want & {"group_rank", "group_rank_of", "group_rank_chg_4w"} and "chg_pct_6m" in sess.columns:
        now = group_places(sess)
        then = {}
        if "group_rank_chg_4w" in want and load and calendar:
            back = four_weeks_back(session, calendar)
            prev = load(back) if back else None
            if prev is not None and "chg_pct_6m" in prev.columns:
                then = group_places(prev)
        for t, r in rows.items():
            g = now.get(t)
            if not g:
                continue
            r["group_rank"], r["group_rank_of"] = g[1], g[2]
            p = then.get(t)
            if p and p[0] == g[0]:
                r["group_rank_chg_4w"] = p[1] - g[1]
    if "rs_rating_pos_prev20" in want and load and calendar and "rs_rating_pos" in sess.columns:
        i = calendar.index(session) if session in calendar else None
        prev = load(calendar[i - 20]) if i is not None and i >= 20 else None
        if prev is not None and "rs_rating_pos" in prev.columns:
            for t, r in rows.items():
                if sess.value("rs_rating_pos", t) is None:
                    continue
                v = prev.value("rs_rating_pos", t)
                if v is not None:
                    r["rs_rating_pos_prev20"] = int(v)


def _sector_rs(sess, statics: dict, rows: dict) -> None:
    """Sector RS: the RS weighted return ranked WITHIN today's sector (ratings_db.sector_percentile's rule)."""
    from api.services.research import ratings_db
    by_sector: dict = {}
    vals = {}
    for t in sess.tickers:
        v = sess.value("rs_return", t)
        sec = (statics.get(t) or {}).get("sector")
        if v is None or not sec:
            continue
        vals[t] = (sec, v)
        by_sector.setdefault(sec, []).append(v)
    for sec in by_sector:
        by_sector[sec].sort()
    for t, r in rows.items():
        sv = vals.get(t)
        if not sv:
            continue
        pool = by_sector[sv[0]]
        if len(pool) >= ratings_db.SECTOR_MIN_SAMPLE:
            r["sector_rs_pct"] = int(ratings_db._rank(pool, float(sv[1])))


def group_places(sess) -> dict:
    """{TICKER: (industry, position, of)}: GRPS's rank on one session — each industry's median 6-month change
    over its members with a value (MIN_MEMBERS or more), highest first, ties sharing a place."""
    from api.services import group_stats as GS
    from api.services import group_stats_calc as GC
    from . import store_columns as SC
    groups = GS._group_map()
    member_of, changes = {}, {}
    for t in sess.tickers:
        name = GS._clean((SC._group_of(groups, t) or {}).get(SC.GROUP_KIND))
        if not name:
            continue
        member_of[t] = name
        v = sess.value("chg_pct_6m", t)
        if v is not None:
            changes.setdefault(name, []).append(v)
    medians = {name: (GC.quantile(sorted(vs), 0.5) if len(vs) >= GC.MIN_MEMBERS else None)
               for name, vs in changes.items()}
    ranked = GC.rank(medians)
    return {t: (name, ranked[name]["position"], ranked[name]["of"]) for t, name in member_of.items() if name in ranked}


def four_weeks_back(session: int, calendar: list):
    """The last session of the calendar week GROUP_CHANGE_WEEKS weeks before the session's week (GRPS's point)."""
    from . import store_columns as SC
    d = _date(session)
    monday = d - datetime.timedelta(days=d.weekday())
    lo = monday - datetime.timedelta(weeks=SC.GROUP_CHANGE_WEEKS)
    hi = lo + datetime.timedelta(days=6)
    lo_i, hi_i = int(lo.strftime("%Y%m%d")), int(hi.strftime("%Y%m%d"))
    inside = [s for s in calendar if lo_i <= s <= hi_i]
    return inside[-1] if inside else None
