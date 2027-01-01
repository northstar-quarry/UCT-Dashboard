"""A screener scan AS OF A PAST SESSION — "what did this scan show on Nov 27, 2024?" (owner 11-28).

⛔ `screener_rows` HOLDS ONE ROW PER TICKER: TODAY'S. A past session is read from the HISTORY ARCHIVE
(asof_archive): every session's rows as they stood that day — nightly sessions are the rows members saw,
backfilled ones are rebuilt from history by the nightly build's own row builder on bars cut at the session,
point-in-time fundamentals and that day's RS ranking (asof_backfill, run on the worker). So a past day is a
READ: the session's file, the scan's own WHERE, and the following sessions' closes for what came next.

⛔⛔ ENTRY IS THE NEXT SESSION'S CLOSE, NEVER THE SCREENED SESSION'S (UCT's point-in-time rule: a value is placed on
the session it became public). Session T's rows are what the nightly build writes around 03:00 on T+1, so nobody could
act on them at T's close. A signal from T's rows ENTERS AT T+1'S CLOSE (`entry_session`: the exchange calendar's next
session, `screener_series.next_session`, the same day the chart draws T's screener value on), and every forward return
is measured from that close. Measuring from T's close (the bug D3 found 2026-12-02) let a backtest buy at a price
fixed before its screening data existed.

⛔ A CRITERION THE SESSION DOES NOT HOLD IS REFUSED BY NAME, never answered with today's value.
Sector, industry, name, type, exchange, country and IPO date are joined from TODAY's rows (said so).
⚠️ SURVIVORSHIP: the archive holds the screener universe of its writer, so it leans to names still listed.

⛔⛔ NO SQLITE STEPPING ON A WEB THREAD. On the web pod every `sqlite3_step` gives the GIL away and waits
a switch interval to get it back (bars_sqlite's "same rows in a few steps" note): measured 2026-11-28,
filtering + forward returns for 362 matches took 131.8 s in the server and 0.4 s in a plain process.
Every query here returns its whole answer in ONE step (an INSERT…SELECT over json_each, a json_group_*).
"""
from __future__ import annotations

import bisect
import datetime
import json
import logging
import sqlite3
from functools import lru_cache

log = logging.getLogger(__name__)

#: The earliest session a member may ask for (bars are thin and survivorship-heavy before this).
EARLIEST_YMD = 20060103
#: Read deep enough for the all-time-high fields (computed on the WHOLE history, like the nightly build)…
DEEP_BARS = 5000
#: …but every other column is built from the last ~5 years: the longest lookback any of them reads is
#: the 52-week / 200-day family plus the weekly and monthly candles, and walking 5000 bars through the
#: weekly / monthly passes was most of a row's cost (measured 2026-11-28: 136 ms → see ROW_WINDOW).
ROW_WINDOW = 1300
#: Rows a result returns at most.
MAX_RESULT_ROWS = 1000
#: Forward-return horizons, in sessions after the ENTRY session (T+1): ~1 week, 1 month, 3 months, 6 months.
FORWARD = (("fwd_1w", 5), ("fwd_1m", 21), ("fwd_3m", 63), ("fwd_6m", 126))
#: Tickers per worker task (progress is reported per chunk).
CHUNK = 150

#: How a past-day result enters (the receipt's `entry_rule`): at the close of the first session after the screened one.
#: A result without this field was measured from the screened day's own close (look-ahead) and must not be served.
ENTRY_RULE = "next_session_close"
#: Classification facts taken from TODAY's row (they rarely change; the receipt says they are today's).
STATIC_COLUMNS = ("security_type", "is_etf", "sector", "industry", "exchange", "country", "ipo_date", "company",
                  "theme", "is_leveraged",
                  # owner 12-03 (Earnings Momentum never ran on a past day): today's flags, disclosed (OPTIONS_NOTE)
                  "optionable", "shortable")
OPTIONS_NOTE = "Optionable and shortable are today's flags, not that day's."
#: Columns that exist only DURING a live session (live_tier). On a past day they are blank, exactly as after the
#: close, so a typed group that falls back from them (saved_screens._live_volume_or_nightly: "live volume when there
#: is any, last session's otherwise") reads that day's full-session value -- the screen's own after-hours meaning.
#: A plain criterion on one of them is still refused (it would only ever be blank).
LIVE_SESSION_BLANK = frozenset({"rvol_live"})
#: Columns `build_row` stamps from the wall clock or from today's side data: never history.
TODAY_ONLY = frozenset({
    "ticker", "snapshot_date", "built_at", "bars_asof", "pt_upside_pct", "pattern_entry_dist_pct",
    "pattern_stop_dist_pct",
})
#: Spec keys that scope or join rather than describe a stock.
UNSUPPORTED_KEYS = {"scan": "another saved scan", "list": "one of your lists", "tickers": "a ticker list"}


# ── sessions ──────────────────────────────────────────────────────────────────

def ymd_int(text) -> int:
    """'2024-11-28' / '20241128' / 20241128 → 20241128 (ValueError when it is not a date)."""
    s = str(text or "").strip().replace("-", "")
    if len(s) != 8 or not s.isdigit():
        raise ValueError("Pick a date like 2024-11-28.")
    datetime.date(int(s[:4]), int(s[4:6]), int(s[6:]))
    return int(s)


def ymd_text(n: int) -> str:
    s = str(int(n))
    return f"{s[:4]}-{s[4:6]}-{s[6:]}"


def resolve_session(requested: int) -> int:
    """The last market session on or before `requested` (SPY's daily bars are the calendar)."""
    from api.services import bars_sqlite
    rows = bars_sqlite.get_bars_before("SPY", "D", 1, int(requested))
    if not rows:
        raise ValueError("There is no market history that far back.")
    return int(rows[-1][0])


def entry_session(session: int) -> int:
    """The session a signal from `session`'s screener rows enters on: the FIRST market session after it (weekends and
    exchange holidays skipped), the first close at which those rows were public. One authority with the chart's
    placement of the same rows (`screener_series.next_session`). ValueError when the calendar names none."""
    from api.services import screener_series
    day = screener_series.next_session(int(session))
    if not day:
        raise ValueError(f"No market session follows {ymd_text(session)} yet, so the scan has no entry day.")
    return ymd_int(day)


def latest_session() -> int:
    from api.services import bars_sqlite
    rows = bars_sqlite.get_bars("SPY", "D", 1)
    return int(rows[-1][0]) if rows else 0


def _universe(session: int) -> list:
    """Tickers with a daily bar ON the session that the screener still lists today."""
    from api.services import bars_sqlite
    have = {r[0] for r in bars_sqlite._conn().execute(
        "SELECT ticker FROM ohlcv WHERE tf='D' AND ts=?", (int(session),))}
    return sorted(have & set(_static_rows()))


def _static_rows() -> dict:
    """{TICKER: {static column: value}} from today's screener rows."""
    from . import snapshot_db
    with sqlite3.connect(snapshot_db.get_db_path(), timeout=30) as c:
        have = {r[1] for r in c.execute("PRAGMA table_info(screener_rows)")}
        cols = [k for k in STATIC_COLUMNS if k in have]
        out = {}
        for r in c.execute(f"SELECT ticker, {', '.join(cols)} FROM screener_rows"):
            out[str(r[0]).upper()] = dict(zip(cols, r[1:]))
    return out


# ── the row builder (runs in the worker PROCESS) ────────────────────────────────

def served_daily(ticker: str) -> list:
    """The ticker's daily bars EXACTLY as the chart is served them (bars_fetch._fmt_sqlite_bars with the ticker:
    corrections ledger, rebuilt histories, the listing cutoff, a renamed company's borrowed history, split heals;
    cache-only metadata, no network), oldest first, `t` as YYYYMMDD ints.
    ⛔ Owner 12-03: a 2008 RS New Highs scan listed HCC and GOLD and their replayed charts were empty. The backfill
    read the RAW store and judged the listing on bars CUT at the session, so it scored HCC Insurance (2008) under
    today's HCC (Warrior Met Coal, charted from 2017-04-13) and Randgold under GOLD (charted as A-Mark from
    2014-03-17). A past day now has a row only where the chart has that day's bar, from the same series."""
    from api.services import bars_fetch, bars_sqlite
    rows = bars_sqlite.get_bars(str(ticker).upper(), "D", 20000) or []
    out = []
    for b in bars_fetch._fmt_sqlite_bars(rows, "D", str(ticker).upper()) or []:
        try:
            out.append({"t": int(str(b["t"])[:10].replace("-", "")), "o": b["o"], "h": b["h"], "l": b["l"],
                        "c": b["c"], "v": b.get("v")})
        except (KeyError, TypeError, ValueError):
            continue
    return out


def _bars_upto(ticker: str, session: int) -> list:
    s = int(session)
    return [b for b in served_daily(ticker) if b["t"] <= s][-DEEP_BARS:]


def _tops(bars: list) -> tuple:
    """(the days of a chart, its highest price up to each of them), for `technicals.ath_fields`: tonight's list measures the
    all-time high on the WHOLE chart (`chart_prices.high`), a row is made of the newest DEEP_BARS. By those alone, twenty years,
    Cisco stood at its all-time high in August 2021, 29% under that of March 2000."""
    from . import technicals
    days, tops = [], []
    for b in technicals.usable_bars(bars):
        days.append(int(b["t"]))
        tops.append(max(b["h"], tops[-1]) if tops else b["h"])
    return days, tops


def _top_at(tops: tuple, session: int):
    """The highest price of `_tops`' chart up to this day; None: no bar yet."""
    i = bisect.bisect_right(tops[0], int(session))
    return tops[1][i - 1] if i else None


def _cache_flags_in_worker(snapshot_builder) -> None:
    """In a worker PROCESS only: read the build's feature flags once instead of once per row (each read
    went to storage — ~11 ms a row). Never in the web process, where the nightly build shares the module."""
    import multiprocessing
    if multiprocessing.current_process().name == "MainProcess" or getattr(snapshot_builder, "_asof_flags_cached", False):
        return
    for name in ("rs_screens_enabled", "rs_v2_enabled", "rs_v3_enabled"):
        fn = getattr(snapshot_builder, name, None)
        if callable(fn):
            val = fn()
            setattr(snapshot_builder, name, (lambda v=val: v))
    _remember_dates()
    from . import asof_remember
    asof_remember.install()
    snapshot_builder._asof_flags_cached = True


#: What the builder asks of a bar's date, for every bar of every row: pure functions of the date alone, by module.
DATE_HELPERS = {"api.services.bars_fetch": ("_iso_day_dt",), "api.services.screener.candles": ("_iso_date",),
                "api.services.screener.rs_columns": ("_ymd", "_iso"), "api.services.screener.volume_volatility": ("_ymd", "_iso"),
                "api.services.screener.base_catalog": ("_iso_week_key",)}


def _remember_dates() -> None:
    """The same functions, each answer kept: 1,300 bars a row are the same few thousand dates, millions of times over (an
    eighth of a row's time, 12-30). For a process that builds past days alone."""
    import functools
    import importlib
    for path, names in DATE_HELPERS.items():
        mod = importlib.import_module(path)
        for name in names:
            fn = getattr(mod, name)
            if not hasattr(fn, "cache_info"):
                setattr(mod, name, functools.lru_cache(maxsize=1 << 16, typed=True)(fn))


def _build_chunk(session: int, tickers: list, statics: dict) -> dict:
    """{TICKER: row} for the tickers that traded ON the session. Top-level so a process can run it."""
    from . import snapshot_builder, technicals
    _cache_flags_in_worker(snapshot_builder)
    spy = _bars_upto("SPY", session)
    rsp = _bars_upto("RSP", session)
    spy_closes = [b["c"] for b in spy[-snapshot_builder.RS_LINE_TREND_SPY_BARS:]]
    sess_date = datetime.date(session // 10000, session // 100 % 100, session % 100)
    out = {}
    for t in tickers:
        try:
            chart = [b for b in served_daily(t) if b["t"] <= int(session)]
            bars = chart[-DEEP_BARS:]
            if not bars or int(bars[-1]["t"]) != int(session):
                continue
            st = statics.get(t) or {}
            row = snapshot_builder.build_row(t, bars[-ROW_WINDOW:], None, {"ipo_date": st.get("ipo_date")},
                                             spy_bars=spy, rsp_bars=rsp, spy_closes=spy_closes)
            try:
                # the all-time high reads the WHOLE chart (the window above would miss an old peak)
                row.update(technicals.ath_fields(bars, ipo_date=st.get("ipo_date"), chart_high=_top_at(_tops(chart), session)) or {})
            except Exception:                                          # noqa: BLE001
                for k in ("dist_ath_pct", "new_ath"):
                    row[k] = None
            clean = {k: v for k, v in row.items() if v is not None and k not in TODAY_ONLY}
            for k in STATIC_COLUMNS:
                if st.get(k) is not None:
                    clean[k] = st[k]
            if st.get("ipo_date"):
                try:
                    listed = datetime.date.fromisoformat(str(st["ipo_date"])[:10])
                    clean["ipo_age_days"] = max(0, (sess_date - listed).days)
                except (TypeError, ValueError):
                    pass
            out[t] = clean
        except Exception:                                              # noqa: BLE001
            log.warning("[asof] row build failed for %s @ %s", t, session, exc_info=True)
    return out


def refusals(spec: dict, history_columns) -> list:
    """[{key, label, reason}] for each criterion a past session cannot answer."""
    from . import filters as scr_filters
    cols = set(history_columns or ())
    out = []
    # typed (AND / OR) groups (owner 12-03: 52-Week Breakout on Volume never ran on a past day): every leaf is a
    # criterion like any other; a live-session-only column inside a group is blank, as after the close
    if (spec or {}).get("logic"):
        from . import logic as _logic
        if not _logic.is_enabled():
            out.append({"key": "logic", "label": "Typed criteria", "reason": _logic.DISABLED_SENTENCE})
        else:
            for leaf in _logic.leaves(spec["logic"]):
                meta = scr_filters.FILTERS.get(leaf.get("key"))
                if not meta:
                    out.append({"key": leaf.get("key"), "label": leaf.get("key"), "reason": "unknown criterion"})
                    continue
                need = [meta["column"]]
                if leaf.get("other"):
                    other = scr_filters.FILTERS.get(leaf["other"])
                    need.append(other["column"] if other else leaf["other"])
                if [c for c in need if c not in cols and c not in LIVE_SESSION_BLANK]:
                    out.append({"key": leaf.get("key"), "label": meta.get("label") or leaf.get("key"),
                                "reason": "we hold no history of it yet, so it can't be measured on a past day"})
    # a ranked scan (UCT 50): the screener's own weighted percentile over that day's rows, when every criterion has
    # history
    if (spec or {}).get("rank"):
        from . import ranking
        try:
            rank = ranking.parse(spec["rank"])
        except Exception as e:                                         # noqa: BLE001
            rank = None
            out.append({"key": "rank", "label": "Ranking", "reason": str(e) or "the ranking could not be read"})
        for c in (rank or {}).get("criteria") or []:
            if c["column"] not in cols:
                out.append({"key": c.get("key") or c["column"], "label": c.get("label") or c["column"],
                            "reason": "we hold no history of it yet, so it can't be ranked on a past day"})
    for f in (spec or {}).get("filters") or []:
        key = f.get("key")
        if key in UNSUPPORTED_KEYS:
            out.append({"key": key, "label": UNSUPPORTED_KEYS[key], "reason": "can't be scoped on a past day"})
            continue
        if key in scr_filters.worked_out():
            out.append({"key": key, "label": scr_filters.field(key)["label"], "reason": "is known for today only"})
            continue
        meta = scr_filters.FILTERS.get(key)
        if not meta:
            out.append({"key": key, "label": key, "reason": "unknown criterion"})
            continue
        need = [meta["column"]]
        if f.get("other"):
            other = scr_filters.FILTERS.get(f["other"])
            need.append(other["column"] if other else f["other"])
        missing = [c for c in need if c not in cols]
        if missing:
            out.append({"key": key, "label": meta.get("label") or key,
                        "reason": "we hold no history of it yet, so it can't be measured on a past day"})
    return out


def _q(name: str) -> str:
    return '"' + str(name).replace('"', '""') + '"'


def _sql_val(v):
    if isinstance(v, float) and v != v or v in (float("inf"), float("-inf")):
        return None
    if isinstance(v, bool):
        return int(v)
    if isinstance(v, (int, float, str)) or v is None:
        return v
    return json.dumps(v, default=str)


# ── the web's read path ───────────────────────────────────────────────────────

def _one_step(conn, sql, params=()):
    """The single value of a query that answers in one row (json_group_*): one sqlite step."""
    r = conn.execute(sql, params).fetchone()
    return r[0] if r else None


def _today_statics(tickers=None) -> dict:
    """{TICKER: {static column: value}} from today's screener rows (all, or just `tickers`), in one step, with
    `asof_money`'s facts beside them."""
    from . import asof_money, snapshot_db
    with sqlite3.connect(f"file:{snapshot_db.get_db_path()}?mode=ro", uri=True, timeout=30) as c:
        have = {r[1] for r in c.execute("PRAGMA table_info(screener_rows)")}
        cols = [k for k in dict.fromkeys((*STATIC_COLUMNS, *asof_money.READS)) if k in have]
        raw = _one_step(c, f"SELECT json_group_object(ticker, json_array({', '.join(cols)})) FROM screener_rows"
                        + ("" if tickers is None else " WHERE ticker IN (SELECT value FROM json_each(?))"),
                        () if tickers is None else (json.dumps(list(tickers)),))
    out = {}
    for t, vals in (json.loads(raw) if raw else {}).items():
        row = {k: v for k, v in zip(cols, vals) if v is not None}
        out[str(t).upper()] = {**{k: v for k, v in row.items() if k in STATIC_COLUMNS}, **asof_money.facts(row)}
    return out


def _calendar_after(session: int, n: int) -> list:
    """The next `n` market sessions after `session` (SPY's daily bars), in one step."""
    from api.services import bars_sqlite
    raw = _one_step(bars_sqlite._conn(),
                    "SELECT group_concat(ts) FROM (SELECT ts FROM ohlcv WHERE ticker='SPY' AND tf='D' AND ts>? ORDER BY ts LIMIT ?)",
                    (int(session), int(n)))
    return [int(x) for x in str(raw).split(",")] if raw else []


def _closes(tickers: list, sessions: list) -> dict:
    """{(TICKER, session): close} for these tickers on these sessions — ONE step, all on the store's ONE split
    basis (today's), so a return between two of them is right across a split. (The archive's own levels are
    as traded each day, so they are never divided across sessions.) Where the store is known to hold another price
    than the chart, the chart's (`chart_prices`)."""
    from api.services import bars_sqlite
    from . import chart_prices
    if not tickers or not sessions:
        return {}
    raw = _one_step(bars_sqlite._conn(),
                    "SELECT json_group_array(json_array(ticker, ts, c)) FROM ohlcv WHERE tf='D' "
                    "AND ts IN (SELECT value FROM json_each(?)) AND ticker IN (SELECT value FROM json_each(?))",
                    (json.dumps([int(x) for x in sessions]), json.dumps([str(t) for t in tickers])))
    out = {}
    for t, ts, c in (json.loads(raw) if raw else []):
        if c:
            out[(str(t).upper(), int(ts))] = float(c)
    chart_prices.over(out, sessions, tickers)
    return out


def spec_columns(spec: dict) -> list:
    """Every screener column a scan READS, in first-seen order: its flat criteria (and their `other` sides), the
    leaves of its typed groups, its rank criteria and its sort key."""
    from . import filters as scr_filters
    spec = spec or {}
    leaves = list(spec.get("filters") or [])
    if spec.get("logic"):
        from . import logic as _logic
        leaves += _logic.leaves(spec["logic"])
    out = []

    def add(col):
        if col and col not in out:
            out.append(col)
    for f in leaves:
        for k in (f.get("key"), f.get("other")):
            m = scr_filters.FILTERS.get(k) if k else None
            if m:
                add(m["column"])
    if spec.get("rank"):
        from . import ranking
        try:
            for c in (ranking.parse(spec["rank"]) or {}).get("criteria") or []:
                add(c["column"])
        except Exception:                                              # noqa: BLE001
            pass
    sort = spec.get("sort") or {}
    if sort.get("key"):
        add(scr_filters.FILTERS.get(sort["key"], {}).get("column"))
    return out


def evaluate(spec: dict, rows: dict) -> list:
    """The tickers that pass the scan, in its order: the screener's OWN WHERE (`query.build_where`, and for typed
    groups `logic.to_sql` over the same) on an in-memory `screener_rows` holding just the columns the scan reads.
    A ranked scan (`rank`) keeps the rows holding every rank criterion and orders them by the screener's own
    weighted percentile (`ranking.score_expr`) over that day's matches, top N; a sort of its own (`sort.in_rank`)
    orders those N, as `query.build_scan_sql` does today."""
    from . import query, filters as scr_filters
    spec = spec or {}
    cols = ["ticker", *[c for c in spec_columns(spec) if c != "ticker"]]
    sort = spec.get("sort") or {}
    sort_col = scr_filters.FILTERS.get(sort.get("key"), {}).get("column") if sort.get("key") else None
    mem = sqlite3.connect(":memory:")
    try:
        mem.execute(f"CREATE TABLE screener_rows ({', '.join(_q(c) for c in cols)})")
        data = json.dumps([[t, *[_sql_val(r.get(c)) for c in cols[1:]]] for t, r in rows.items()])
        picks = ", ".join(f"json_extract(value, '$[{i}]')" for i in range(len(cols)))
        mem.execute(f"INSERT INTO screener_rows SELECT {picks} FROM json_each(?)", (data,))
        where, params = query.build_where(spec.get("filters") or [], None, None, conn=mem)
        where = where or ""
        if spec.get("logic"):
            from . import logic as _logic
            group_sql, group_params = _logic.to_sql(spec["logic"], lambda leaf: query.build_where([leaf], None, None, conn=mem))
            where = f"{where}{' AND ' if where.strip() else ' WHERE '}{group_sql}"
            params = [*params, *group_params]
        order = (f" ORDER BY {_q(sort_col)} IS NULL, {_q(sort_col)} {'ASC' if sort.get('dir') == 'asc' else 'DESC'}"
                 if sort_col else "")
        rank = None
        if spec.get("rank"):
            from . import ranking
            rank = ranking.parse(spec["rank"])
        if rank:
            extra = ranking.completeness_clauses(rank, _q)
            where = f"{where}{' AND ' if where.strip() else ' WHERE '}{' AND '.join(extra)}"
            inner = f"SELECT *, {ranking.score_expr(rank, _q)} AS _score FROM screener_rows{where}"
            best = f"SELECT * FROM ({inner}) ORDER BY _score DESC, ticker LIMIT {int(rank['top_n'])}"
            sql = f"SELECT json_group_array(ticker) FROM (SELECT ticker FROM ({best}){f'{order}, ticker' if order and sort.get('in_rank') is True else ''})"
        else:
            # `build_where` hands back " WHERE …" (or "" for no filters), ready to append
            sql = f"SELECT json_group_array(ticker) FROM (SELECT ticker FROM screener_rows{where}{order})"
        raw = _one_step(mem, sql, params)
    finally:
        mem.close()
    return json.loads(raw) if raw else []


@lru_cache(maxsize=1)
def _renamed() -> tuple:
    """((a company's ticker, one it had before), ...) of `asof_traded.former`. Where each names the other (a ticker that was
    given up goes on for a while with the new one's prices: BBBY, and NXH since August 2026), the one used last is the company's."""
    from . import asof_traded
    until = {}
    for t, runs in asof_traded.former().items():
        for old, _, last in runs:
            until[t, old] = max(last, until.get((t, old), 0))
    return tuple(sorted(pair for pair, last in until.items() if until.get(pair[::-1], last + 1) > last))


def _then(ticker: str, session: int) -> str:
    """The ticker that day of the company that has this one today."""
    from . import asof_traded
    return next((old for old, first, last in asof_traded.former().get(ticker, ()) if first <= session <= last), ticker)


def _one_stock(sess, t: str, old: str) -> bool:
    """Do these two rows, of a company's ticker and of one it had before, show the same stock that day? They do where the company had one
    ticker then, and where the price, the move and the money traded are the same: the vendors go on with the old ticker for some
    weeks after a change, and have the whole history of CBS and Paramount under PSKY and under SKYD.

    ⛔ A PRICE THAT AGREES IS NOT ENOUGH: GOOGL was GOOG until April 2014, and the two share classes have stood within 1% of each other
    since. By the price alone GOOG went from 3,978 days, UA from 2,091. These limits take no two companies for one on any day since 2006."""
    price, was = sess.value("price", t), sess.value("price", old)
    if not price or not was:
        return False
    if _then(t, sess.session) == _then(old, sess.session):
        return abs(price / was - 1) < 0.01                          # told with different care: LAB $0.7875, TRLN $0.79
    move, moved = sess.value("chg_pct_1d", t), sess.value("chg_pct_1d", old)
    money, had = sess.value("dollar_vol_1d", t), sess.value("dollar_vol_1d", old)
    return (abs(price / was - 1) < 0.0002 and move is not None and moved is not None and abs(move - moved) < 0.015
            and bool(money and had) and abs(money / had - 1) < 0.05)


def stocks(sess, closes=None) -> list:
    """The tickers of an archived session, each company ONCE. One that changed its ticker has a row under today's on every day it
    traded, and another under the old ticker where that is still on the list or is another company's by now (BN and BAM, TT and
    IR): 19 companies a day in the middle of 2006 to 2026, 35 at most (2027-01-01). Today's ticker stays, unless the old one
    alone has that day on its chart (`closes`: `_closes`, where there is a bars store) or alone has the day's rank, as in a new
    ticker's first weeks: then its row is the one that opens on a chart and says what came next."""
    held = sess.stocks = getattr(sess, "stocks", None) or {}
    if (closes is None) not in held:
        on, gone = set(sess.tickers), set()
        twice = [(t, old) for t, old in _renamed() if t in on and old in on and _one_stock(sess, t, old)]
        charted = {t for t, _ in closes(sorted({t for pair in twice for t in pair}), [sess.session])} if closes and twice else ()

        def knows(t):
            return t in charted, sess.value("rs_rank", t) is not None
        for t, old in twice:
            if gone.isdisjoint((t, old)):
                gone.add(t if knows(old) > knows(t) else old)
        held[closes is None] = [t for t in sess.tickers if t not in gone]
    return held[closes is None]


def history_columns(sess) -> set:
    """What a session can answer: its own columns plus today's static classification."""
    from . import asof_columns
    return set(sess.columns) | set(STATIC_COLUMNS) | asof_columns.derivable(sess.columns)


def _rows_for(spec: dict, session: int, sess, statics: dict, avail, calendar_upto, closes=None) -> dict:
    """{ticker: {column: value}} for the columns the scan reads on one archived session: the session's own (the money of
    foreign companies as `asof_money` corrects it), today's statics, and what `asof_columns.derive` works out from them
    (another session, today's classification)."""
    from . import asof_archive, asof_columns, asof_money
    need = set(spec_columns(spec))
    money = asof_money.of(sess) if need & asof_money.MONEY else sess
    held = {c: money if c in asof_money.MONEY & money.columns else sess for c in need & sess.columns}
    rows = {}
    for t in stocks(sess, closes):
        r = {}
        st = statics.get(t) or {}
        for c in need:
            if c in held:
                r[c] = held[c].value(c, t)       # NaN → None
            elif c in st:
                r[c] = st[c]
        rows[t] = r
    asof_money.settle(need, money.session, money, statics, rows, closes)
    derived = need & set(asof_columns.QUERY_DERIVED)
    if derived:
        avail_set = set(avail)
        asof_columns.derive(derived, session, sess, statics, rows,
                            load=lambda s: asof_archive.load(s) if s in avail_set else None,
                            calendar=calendar_upto(session, 30))
    return rows


def static_columns(spec: dict) -> list:
    """All a past day needs from today's rows: the static (today's classification) columns a scan reads, and for one that
    reads money `asof_money`'s facts."""
    from . import asof_money
    cols = spec_columns(spec)
    return [*(c for c in cols if c in STATIC_COLUMNS), *(asof_money.FACTS if asof_money.MONEY & set(cols) else ())]


def statics_for(spec: dict) -> dict:
    """{TICKER: {static column: value}} for just the columns the scan reads (small enough to hand to the runner)."""
    cols = set(static_columns(spec))
    if not cols:
        return {}
    return {t: {k: v for k, v in st.items() if k in cols} for t, st in _today_statics().items()
            if any(k in cols for k in st)}


def passing_on(spec: dict, session: int, statics: dict, avail: list, closes=None) -> "list | None":
    """(owner 2026-12-09: a Monitor column counting "the stocks that fit a scan I made, each day") the tickers passing
    the scan on one archived session, or None when that session is not archived or the scan reads a criterion that
    day does not hold. The same rows and WHERE as a past-day scan (`run`); no forward returns. `avail` = the
    archived sessions, ascending (also the calendar here: no bars store needed, so the breadth runner can call it).
    `closes`: `_closes` where there is a bars store, for `asof_money`."""
    from . import asof_archive
    import bisect
    if session not in set(avail):
        return None
    sess = asof_archive.load(session)
    if sess is None or refusals(spec, history_columns(sess)):
        return None

    def calendar_upto(s: int, n: int) -> list:
        i = bisect.bisect_right(avail, s)
        return list(avail[max(0, i - n - 1):i])
    return evaluate(spec, _rows_for(spec, session, sess, statics, avail, calendar_upto, closes))


def run(spec: dict, requested) -> dict:
    """The whole answer for one scan on one past day."""
    from . import asof_archive, asof_money
    req = ymd_int(requested)
    if req < EARLIEST_YMD:
        raise ValueError(f"Pick a date on or after {ymd_text(EARLIEST_YMD)}.")
    avail = asof_archive.available_sessions()
    if not avail:
        raise ValueError("Past dates are still being prepared. Try again soon.")
    latest_bar = latest_session()
    session = resolve_session(req)
    if latest_bar and session >= latest_bar:
        raise ValueError("That's today. Close the date to see the live scan.")
    if session < avail[0]:
        raise ValueError(f"History currently goes back to {ymd_text(avail[0])}. Pick a later date.")
    sess = asof_archive.load(session) if session in avail else None
    if sess is None:
        raise ValueError(f"{ymd_text(session)} hasn't been prepared yet. History is being filled in, newest days first.")
    statics = _today_statics()
    refused = refusals(spec, history_columns(sess))
    entry = entry_session(session)
    receipt = {
        "requested": ymd_text(req), "session": ymd_text(session), "market_closed": session != req,
        "universe": len(stocks(sess, _closes)), "source": sess.source,
        "entry": ymd_text(entry), "entry_rule": ENTRY_RULE,
        "notes": [
            f"Screened on {ymd_text(session)}'s data (published the next morning), entered at {ymd_text(entry)}'s "
            "close; every later return is measured from that entry.",
            "Screened values are at that day's close. Filters read prices and volumes as traded that day; the table "
            "shows them split-adjusted, like the chart.",
            "Fundamentals are what SEC filings had made public by that day's close." if sess.source == "backfill" else "As the screener measured it that night.",
            STATICS_NOTE,
            "Only stocks still listed today are included. A company that changed its ticker is listed once, normally under its current one.",
        ],
    }
    if sess.source == "backfill" and sess.version < EVERY_NAME:
        receipt["covers"] = COVERS_NOTE + (f" {COVERS_NEW}" if session >= NEW_SINCE else "")
        receipt["notes"].append(receipt["covers"])
    if refused:
        return {"refused": refused, **receipt, "rows": [], "total": 0}
    if sess.source == "backfill":
        receipt["notes"].extend(_rebuilt_notes(spec))
    # the rows the filter reads: the session's columns, today's statics, the IPO age as of that day
    need = set(spec_columns(spec))
    if need & {"optionable", "shortable"}:
        receipt["notes"].append(OPTIONS_NOTE)
    receipt["notes"].extend(asof_money.notes(need, asof_money.of(sess) if need & asof_money.MONEY else sess))
    rows = _rows_for(spec, session, sess, statics, avail, _calendar_upto, _closes)
    tickers = evaluate(spec, rows)
    shown = tickers[:MAX_RESULT_ROWS]
    # what came next, measured from the ENTRY (T+1's close, `entry_session`), never the screened day's close: the
    # close N market sessions after the entry and the newest close, from the bars store in one step (one split
    # basis for both ends of every return). The screened close is read only for the close-to-entry move.
    cal = _calendar_after(entry, max(n for _, n in FORWARD))
    horizons = {name: (cal[n - 1] if len(cal) >= n else None) for name, n in FORWARD}
    newest_day = latest_bar if latest_bar and latest_bar > entry else None
    closes = _closes(shown, [session, entry, *[d for d in horizons.values() if d], *([newest_day] if newest_day else [])])
    # ⭐ owner 12-03: the table shows prices on the CHART's basis (split-adjusted, what the replayed chart draws);
    # the filter above read them as traded that day. Each row's own ratio (the chart's close / the archived close)
    # rescales its dollar levels and share counts for display only.
    from .asof_backfill import PRICE_LEVEL_COLUMNS, SHARE_COUNT_COLUMNS
    out_rows = []
    for t in shown:
        base = closes.get((t, entry))                                  # the entry: T+1's close
        screened = closes.get((t, session))                            # that day's close, as charted
        traded = sess.value("price", t)
        ratio = (screened / traded) if (screened and traded) else None
        rec = {"ticker": t, "close_then": screened if screened else traded,
               "entry_session": ymd_text(entry),
               "entry_move_pct": round((base / screened - 1) * 100, 2) if (base and screened) else None}
        for c in need | {"price", "chg_pct_1d"}:
            v = rows[t].get(c) if c in need else sess.value(c, t)       # what the filter read, corrections and all
            if v is not None:
                if ratio and isinstance(v, (int, float)) and c in PRICE_LEVEL_COLUMNS:
                    v = v * ratio
                elif ratio and isinstance(v, (int, float)) and c in SHARE_COUNT_COLUMNS:
                    v = v / ratio
                rec[c] = v
        if (statics.get(t) or {}).get("company"):
            rec["company"] = statics[t]["company"]
        for name, day in horizons.items():
            cn = closes.get((t, day)) if day else None
            rec[name] = round((cn / base - 1) * 100, 2) if (cn and base) else None
        cl = closes.get((t, newest_day)) if newest_day else None
        if cl and base:
            rec["since_pct"] = round((cl / base - 1) * 100, 2)
            rec["last_session"] = ymd_text(newest_day)
        out_rows.append(rec)
    return {**receipt, "total": len(tickers), "rows": out_rows}


#: ⛔ the disclosure of `STATIC_COLUMNS`: on a past day they are TODAY's values (the archive holds no history of them).
#: The widget shows this sentence as the server words it (HistoryScanResults' banner), so it cannot drift from the list.
STATICS_NOTE = "Sector, industry, theme, type, exchange, country, IPO date and company name are today's classification, not that day's."


#: Which stocks a rebuilt day holds. ⛔ The worker that rebuilds history has no copy of the Screener's own names, so
#: `screener_universe.symbols` answers it with its last resort, the app-wide $300 million list of spring 2026: about 3,600 of
#: 10,900 on 2026-12-29. Of today's companies above $300 million nine in ten are there, of the smaller ones one in ten, 220 of
#: 5,350 funds, and of the 108 that listed since April four (not SpaceX). Said of a day built before version `EVERY_NAME` of the rebuild; from then on it holds every name.
COVERS_NOTE = "This day was rebuilt later. It holds most of today's companies above $300 million, few smaller ones and few funds."
EVERY_NAME = 4
COVERS_NEW, NEW_SINCE = "Companies listed since April 2026 are missing.", 20260401


#: criteria whose past value is rebuilt by a rule worth saying (asof_columns' docstring), and what to say
_REBUILT_NOTES = (
    (("rating_eps", "rating_growth", "rating_smr", "uct_composite", "accdis"),
     "Ratings are ranked across that day's stocks from that day's filings and prices. UCT Composite has no "
     "value part on past days (forward estimates have no history)."),
    (("stage2", "stage4"), "Stage 2 and Stage 4 are worked out from that day's split-adjusted prices."),
    (("sector_rs_pct", "group_rank", "group_rank_of", "group_rank_chg_4w"),
     "Sector RS and group rank use that day's prices with today's sectors and industry groups."),
)


def _rebuilt_notes(spec: dict) -> list:
    from . import filters as scr_filters
    cols = set()
    for f in (spec or {}).get("filters") or []:
        m = scr_filters.FILTERS.get(f.get("key") or "")
        if m:
            cols.add(m["column"])
    return [text for keys, text in _REBUILT_NOTES if cols & set(keys)]


def _calendar_upto(session: int, n: int) -> list:
    """The `n` market sessions before `session`, then `session` (SPY's daily bars), ascending."""
    from api.services import bars_sqlite
    rows = bars_sqlite.get_bars_before("SPY", "D", n + 1, int(session)) or []
    return [int(r[0]) for r in rows]


def submit(user_id, spec: dict, requested) -> dict:
    """A past-day scan is a read now: answered at once, in the shape the widget polls for."""
    try:
        return {"job": None, "state": "done", "done": 1, "total": 1, "result": run(spec, requested)}
    except ValueError as e:
        return {"job": None, "state": "error", "done": 0, "total": 0, "error": str(e)}
    except Exception:                                                  # noqa: BLE001 — said, and logged in full
        log.exception("[asof] past-date scan failed for %s", requested)
        return {"job": None, "state": "error", "done": 0, "total": 0,
                "error": "This past-date scan could not be run. Try again."}


def history_info() -> dict:
    """The date range the archive holds, and the criteria its backfilled days can answer."""
    from . import asof_archive, filters as scr_filters
    avail = asof_archive.available_sessions()
    keys = None
    if avail:
        sess = asof_archive.load(avail[0])
        if sess is not None:
            have = history_columns(sess)
            keys = sorted(k for k, f in scr_filters.FILTERS.items() if f.get("column") in have)
    return {"earliest": ymd_text(avail[0]) if avail else None, "latest": ymd_text(avail[-1]) if avail else None,
            "sessions": len(avail), "history_keys": keys}


# ── backfill: many sessions at once, one read of each ticker's history per block ──────────

_VV = {}


def _vv_context():
    """`volume_volatility.index_context` once per worker process (the S&P 500's completed declines; a row reads
    only the newest one that had recovered by its own session, so one context serves every past session)."""
    if "ctx" not in _VV:
        try:
            from . import volume_volatility
            ctx = volume_volatility.index_context()
            if (ctx or {}).get("state") != "ok":
                # ⛔ the WORKER does not run the index refresh loop, so its disk copy may never have been written
                # (measured 2026-11-30: not_held, every row's corr_rel_last missing): one cold read writes it
                from api import index_bars
                from api.services import stock_stats
                index_bars.fetch_index_bars(stock_stats.INDEX_KEY, "D", bars=20000)
                ctx = volume_volatility.index_context()
            _VV["ctx"] = ctx if (ctx or {}).get("state") == "ok" else None
            if _VV["ctx"] is None:
                log.warning("[asof] S&P 500 declines not held; corr_rel_last is left out")
        except Exception:                                              # noqa: BLE001
            log.warning("[asof] S&P 500 declines unavailable; corr_rel_last is left out", exc_info=True)
            _VV["ctx"] = None
    return _VV["ctx"]


_BLOCK: dict = {}


def _block_context(sessions: tuple) -> dict:
    """What every row of a block of sessions reads beside its own bars, worked out once per worker process: SPY and RSP cut
    at each session, the row columns' context, the S&P 500's declines, and the weekly bars the RS columns make of SPY.

    ⚰️ Until 12-29 each chunk of 60 names worked it all out again, and SPY's weekly bars were made anew for every ROW (the
    nightly build keeps them, `rs_weekly_cache`): half of a rebuild's time."""
    if _BLOCK.get("sessions") != sessions:
        from . import asof_columns, asof_remember
        _BLOCK.clear()                       # before the next lists are made: `rs_weekly_cache` knows SPY's by their id
        asof_remember.another_block()
        last = sessions[-1]
        spy_all, rsp_all = _bars_upto("SPY", last), _bars_upto("RSP", last)
        spy = {s: _cut(spy_all, s)[-DEEP_BARS:] for s in sessions}
        ctx = {"spy": spy, "rsp": {s: _cut(rsp_all, s)[-DEEP_BARS:] for s in sessions}, "rc": {}, "vv": _vv_context(), "weekly": {}}
        try:
            funds_all = {sym: _bars_upto(sym, last) for sym in asof_columns._fund_symbols()}
            for s in sessions:
                ctx["rc"][s] = asof_columns.rc_context(s, spy[s], {sym: _cut(b, s) for sym, b in funds_all.items()})
        except Exception:                                                  # noqa: BLE001
            log.warning("[asof] row-columns context failed for block ending %s", last, exc_info=True)
        _BLOCK.update(ctx, sessions=sessions)
    return _BLOCK


def _cut(bars: list, session: int) -> list:
    """The bars (oldest first) dated on or before `session`."""
    lo, hi = 0, len(bars)
    while lo < hi:
        mid = (lo + hi) // 2
        if int(bars[mid]["t"]) <= session:
            lo = mid + 1
        else:
            hi = mid
    return bars[:lo]


#: A stored row is this day's still when its price is the chart's, to within this.
SAME_PRICE = 0.005


def _w_ticker_block(tickers: list, sessions: list, statics: dict, held: dict = None, more: dict = None, read=None) -> dict:
    """{session: {TICKER: row}} for a block of sessions: each ticker's history is read ONCE (to the last
    session of the block) and cut at each session in turn — the same row `_build_chunk` makes for one
    session, without re-reading the bars per session. Runs in a worker process. `read(ticker)`: `served_daily`, or a copy
    of its answer (`asof_backfill._charts`).

    `held`: {session: {TICKER: price}} of the rows stored already, the price on today's split basis (None: not known). Such a
    row stays while the chart has that price on that day, and only what it lacks is worked out, into `more` ({session: {TICKER:
    {column: value}}}, `asof_columns.added`). With another price (a split list or a price corrected since) it is built anew. A
    day the chart has no longer says nothing against the row."""
    from . import asof_columns, asof_remember, snapshot_builder, technicals
    _cache_flags_in_worker(snapshot_builder)
    sessions, held, more = sorted(int(s) for s in sessions), held or {}, {} if more is None else more
    last = sessions[-1]
    out = {s: {} for s in sessions}
    block = _block_context(tuple(sessions))
    cut, spy_by, rsp_by, rc_by, vv_ctx = _cut, block["spy"], block["rsp"], block["rc"], block["vv"]
    # past earnings report dates (earnings_history: SEC 8-K Item 2.02), read once for the chunk
    from . import earnings_history
    try:
        reports = earnings_history.read(tickers)
    except Exception:                                                  # noqa: BLE001
        log.warning("[asof] earnings history unavailable", exc_info=True)
        reports = {}
    for t in tickers:
        try:
            # the chart's own daily series (served_daily), not the raw store: same listing, same lineage
            chart = [b for b in (read or served_daily)(t) if b["t"] <= last]
            allbars, tops = chart[-(DEEP_BARS + len(sessions) + 10):], _tops(chart)
        except Exception:                                              # noqa: BLE001
            continue
        asof_remember.stock(allbars)
        st = statics.get(t) or {}
        for s in sessions:
            try:
                bars = cut(allbars, s)[-DEEP_BARS:]
                if not bars or int(bars[-1]["t"]) != s:
                    continue
                if t in held.get(s, ()):
                    was = held[s][t]
                    if was is None or abs(was - bars[-1]["c"]) <= SAME_PRICE * abs(bars[-1]["c"]):
                        more.setdefault(s, {})[t] = asof_columns.added(bars[-ROW_WINDOW:])
                        continue
                spy = spy_by[s]
                row = snapshot_builder.build_row(t, bars[-ROW_WINDOW:], None, {"ipo_date": st.get("ipo_date")},
                                                 spy_bars=spy, rsp_bars=rsp_by[s],
                                                 spy_closes=[b["c"] for b in spy[-snapshot_builder.RS_LINE_TREND_SPY_BARS:]],
                                                 rs_weekly_cache=block["weekly"])
                ctx = rc_by.get(s)
                try:
                    earn, last_report = earnings_history.columns_at(reports.get(t) or [], s, st.get("coming"))
                    row.update(earn)
                    if ctx is not None:
                        ctx["reports"] = {t: last_report} if last_report else {}
                except Exception:                                      # noqa: BLE001
                    log.debug("[asof] earnings columns failed for %s @ %s", t, s, exc_info=True)
                try:
                    row.update(asof_columns.ticker_columns(bars, t, st.get("security_type"), ctx, vv_ctx))
                except Exception:                                      # noqa: BLE001
                    log.debug("[asof] second-layer columns failed for %s @ %s", t, s, exc_info=True)
                try:
                    row.update(technicals.ath_fields(bars, ipo_date=st.get("ipo_date"), chart_high=_top_at(tops, s)) or {})
                except Exception:                                      # noqa: BLE001
                    row["dist_ath_pct"] = row["new_ath"] = None
                clean = {k: v for k, v in row.items() if v is not None and k not in TODAY_ONLY}
                for k in STATIC_COLUMNS:
                    if st.get(k) is not None:
                        clean[k] = st[k]
                if st.get("ipo_date"):
                    try:
                        listed = datetime.date.fromisoformat(str(st["ipo_date"])[:10])
                        sd = datetime.date(s // 10000, s // 100 % 100, s % 100)
                        clean["ipo_age_days"] = max(0, (sd - listed).days)
                    except (TypeError, ValueError):
                        pass
                out[s][t] = clean
            except Exception:                                          # noqa: BLE001
                log.warning("[asof] block row failed for %s @ %s", t, s, exc_info=True)
    return out
