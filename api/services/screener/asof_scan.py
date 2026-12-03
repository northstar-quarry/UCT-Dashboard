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

import datetime
import json
import logging
import sqlite3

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
                  "theme", "is_leveraged")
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

#: {TICKER: first YYYYMMDD of its CURRENT listing}, per worker process (a run never outlives a listing change)
_LISTING_START: dict = {}


def listing_start(ticker: str) -> int:
    """The first session of the ticker's CURRENT listing, judged on its WHOLE history (listing_break, the chart's
    own rule); 0 when it has no earlier listing. ⛔ Owner 12-03: judging it on bars CUT at a past session called
    the old company current (cut at 2008, HCC Insurance had no later break in view), so a 2008 scan listed it as
    today's HCC (Warrior Met Coal, listed 2017) and the replayed chart had nothing there. 513 of 3,639 universe
    tickers have an earlier listing in the bars store."""
    t = str(ticker).upper()
    if t in _LISTING_START:
        return _LISTING_START[t]
    from api.services import bars_sqlite, listing_break
    start = 0
    try:
        raw = bars_sqlite.get_bars_before(t, "D", 20000, 99991231) or []
        ts = [int(r[0]) for r in raw]
        i = listing_break.start_index(ts, [r[4] for r in raw]) if len(ts) > 1 else 0
        start = ts[i] if i > 0 else 0
    except Exception:                                                  # noqa: BLE001
        start = 0
    _LISTING_START[t] = start
    return start


def _bars_upto(ticker: str, session: int) -> list:
    from api.services import bars_sqlite
    start = listing_start(ticker)
    out = []
    for r in bars_sqlite.get_bars_before(ticker, "D", DEEP_BARS, int(session)) or []:
        try:
            if int(r[0]) >= start:
                out.append({"t": r[0], "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]})
        except Exception:                                              # noqa: BLE001
            continue
    return out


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
    snapshot_builder._asof_flags_cached = True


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
            bars = _bars_upto(t, session)
            if not bars or int(bars[-1]["t"]) != int(session):
                continue
            st = statics.get(t) or {}
            row = snapshot_builder.build_row(t, bars[-ROW_WINDOW:], None, {"ipo_date": st.get("ipo_date")},
                                             spy_bars=spy, rsp_bars=rsp, spy_closes=spy_closes)
            try:
                # the all-time high reads the WHOLE stored history (the window above would miss an old peak)
                row.update(technicals.ath_fields(technicals.usable_bars(bars), ipo_date=st.get("ipo_date")) or {})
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
    if (spec or {}).get("logic"):
        out.append({"key": "logic", "label": "Typed criteria", "reason": "typed (AND / OR) criteria can't be run on a past day yet"})
    if (spec or {}).get("rank"):
        out.append({"key": "rank", "label": "Ranking", "reason": "a ranked scan reads ratings we hold no history of"})
    for f in (spec or {}).get("filters") or []:
        key = f.get("key")
        if key in UNSUPPORTED_KEYS:
            out.append({"key": key, "label": UNSUPPORTED_KEYS[key], "reason": "can't be scoped on a past day"})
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


def _today_statics() -> dict:
    """{TICKER: {static column: value}} from today's screener rows, in one step."""
    from . import snapshot_db
    with sqlite3.connect(f"file:{snapshot_db.get_db_path()}?mode=ro", uri=True, timeout=30) as c:
        have = {r[1] for r in c.execute("PRAGMA table_info(screener_rows)")}
        cols = [k for k in STATIC_COLUMNS if k in have]
        raw = _one_step(c, f"SELECT json_group_object(ticker, json_array({', '.join(cols)})) FROM screener_rows")
    out = {}
    for t, vals in (json.loads(raw) if raw else {}).items():
        out[str(t).upper()] = {k: v for k, v in zip(cols, vals) if v is not None}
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
    as traded each day, so they are never divided across sessions.)"""
    from api.services import bars_sqlite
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
    return out


def evaluate(spec: dict, rows: dict) -> list:
    """The tickers that pass the scan's filters, in its sort order: the screener's OWN WHERE
    (`query.build_where`) over an in-memory `screener_rows` holding just the columns the scan reads."""
    from . import query, filters as scr_filters
    want = []
    for f in (spec or {}).get("filters") or []:
        for k in (f.get("key"), f.get("other")):
            m = scr_filters.FILTERS.get(k) if k else None
            if m and m["column"] not in want:
                want.append(m["column"])
    sort = (spec or {}).get("sort") or {}
    sort_col = scr_filters.FILTERS.get(sort.get("key"), {}).get("column") if sort.get("key") else None
    if sort_col and sort_col not in want:
        want.append(sort_col)
    cols = ["ticker", *[c for c in want if c != "ticker"]]
    mem = sqlite3.connect(":memory:")
    try:
        mem.execute(f"CREATE TABLE screener_rows ({', '.join(_q(c) for c in cols)})")
        data = json.dumps([[t, *[_sql_val(r.get(c)) for c in cols[1:]]] for t, r in rows.items()])
        picks = ", ".join(f"json_extract(value, '$[{i}]')" for i in range(len(cols)))
        mem.execute(f"INSERT INTO screener_rows SELECT {picks} FROM json_each(?)", (data,))
        where, params = query.build_where((spec or {}).get("filters") or [], None, None, conn=mem)
        order = (f" ORDER BY {_q(sort_col)} IS NULL, {_q(sort_col)} {'ASC' if sort.get('dir') == 'asc' else 'DESC'}"
                 if sort_col else "")
        # `build_where` hands back " WHERE …" (or "" for no filters), ready to append
        raw = _one_step(mem, f"SELECT json_group_array(ticker) FROM (SELECT ticker FROM screener_rows{where or ''}{order})", params)
    finally:
        mem.close()
    return json.loads(raw) if raw else []


def history_columns(sess) -> set:
    """What a session can answer: its own columns plus today's static classification."""
    from . import asof_columns
    return set(sess.columns) | set(STATIC_COLUMNS) | asof_columns.derivable(sess.columns)


def run(spec: dict, requested) -> dict:
    """The whole answer for one scan on one past day."""
    from . import asof_archive, filters as scr_filters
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
        "universe": len(sess.tickers), "source": sess.source,
        "entry": ymd_text(entry), "entry_rule": ENTRY_RULE,
        "notes": [
            f"Screened on {ymd_text(session)}'s data (published the next morning), entered at {ymd_text(entry)}'s "
            "close; every later return is measured from that entry.",
            "Screened values are at that day's close; prices and volumes as traded that day.",
            "Fundamentals are what SEC filings had made public by that day's close." if sess.source == "backfill" else "As the screener measured it that night.",
            STATICS_NOTE,
            "Only stocks still listed today are included.",
        ],
    }
    if refused:
        return {"refused": refused, **receipt, "rows": [], "total": 0}
    if sess.source == "backfill":
        receipt["notes"].extend(_rebuilt_notes(spec))
    # the rows the filter reads: the session's columns, today's statics, the IPO age as of that day
    need = set()
    for f in (spec or {}).get("filters") or []:
        for k in (f.get("key"), f.get("other")):
            m = scr_filters.FILTERS.get(k) if k else None
            if m:
                need.add(m["column"])
    srt = scr_filters.FILTERS.get(((spec or {}).get("sort") or {}).get("key") or "", {}).get("column")
    if srt:
        need.add(srt)
    rows = {}
    for t in sess.tickers:
        r = {}
        st = statics.get(t) or {}
        for c in need:
            if c in sess.columns:
                r[c] = sess.value(c, t)          # NaN → None
            elif c in st:
                r[c] = st[c]
        rows[t] = r
    # what a past day answers through today's classification or a second session (asof_columns.derive)
    from . import asof_columns
    derived = need & set(asof_columns.QUERY_DERIVED)
    if derived:
        avail_set = set(avail)
        asof_columns.derive(derived, session, sess, statics, rows,
                            load=lambda s: asof_archive.load(s) if s in avail_set else None,
                            calendar=_calendar_upto(session, 30))
    tickers = evaluate(spec, rows)
    shown = tickers[:MAX_RESULT_ROWS]
    # what came next, measured from the ENTRY (T+1's close, `entry_session`), never the screened day's close: the
    # close N market sessions after the entry and the newest close, from the bars store in one step (one split
    # basis for both ends of every return). The screened close is read only for the close-to-entry move.
    cal = _calendar_after(entry, max(n for _, n in FORWARD))
    horizons = {name: (cal[n - 1] if len(cal) >= n else None) for name, n in FORWARD}
    newest_day = latest_bar if latest_bar and latest_bar > entry else None
    closes = _closes(shown, [session, entry, *[d for d in horizons.values() if d], *([newest_day] if newest_day else [])])
    out_rows = []
    for t in shown:
        base = closes.get((t, entry))                                  # the entry: T+1's close
        screened = closes.get((t, session))
        rec = {"ticker": t, "close_then": sess.value("price", t),       # as traded that day
               "entry_session": ymd_text(entry),
               "entry_move_pct": round((base / screened - 1) * 100, 2) if (base and screened) else None}
        for c in need | {"price", "chg_pct_1d"}:
            if c in sess.columns:
                v = sess.value(c, t)
            elif c in (rows.get(t) or {}):
                v = rows[t][c]
            else:
                v = (statics.get(t) or {}).get(c)
            if v is not None:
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


def _w_ticker_block(tickers: list, sessions: list, statics: dict) -> dict:
    """{session: {TICKER: row}} for a block of sessions: each ticker's history is read ONCE (to the last
    session of the block) and cut at each session in turn — the same row `_build_chunk` makes for one
    session, without re-reading the bars per session. Runs in a worker process."""
    from . import snapshot_builder, technicals
    _cache_flags_in_worker(snapshot_builder)
    sessions = sorted(int(s) for s in sessions)
    last = sessions[-1]
    spy_all = _bars_upto("SPY", last)
    rsp_all = _bars_upto("RSP", last)
    out = {s: {} for s in sessions}

    def cut(bars, s):
        # bars are oldest-first; keep those dated on or before s
        lo, hi = 0, len(bars)
        while lo < hi:
            mid = (lo + hi) // 2
            if int(bars[mid]["t"]) <= s:
                lo = mid + 1
            else:
                hi = mid
        return bars[:lo]

    spy_by = {s: cut(spy_all, s)[-DEEP_BARS:] for s in sessions}
    rsp_by = {s: cut(rsp_all, s)[-DEEP_BARS:] for s in sessions}
    # the second layer (asof_columns): one row-columns context per session (factor funds cut at it) and the
    # S&P 500 declines once per process
    from . import asof_columns
    rc_by, vv_ctx = {}, _vv_context()
    try:
        funds_all = {sym: _bars_upto(sym, last) for sym in asof_columns._fund_symbols()}
        for s in sessions:
            rc_by[s] = asof_columns.rc_context(s, spy_by[s], {sym: cut(b, s) for sym, b in funds_all.items()})
    except Exception:                                                  # noqa: BLE001
        log.warning("[asof] row-columns context failed for block ending %s", last, exc_info=True)
    # past earnings report dates (earnings_history: SEC 8-K Item 2.02), read once for the chunk
    from . import earnings_history
    try:
        reports = earnings_history.read(tickers)
    except Exception:                                                  # noqa: BLE001
        log.warning("[asof] earnings history unavailable", exc_info=True)
        reports = {}
    for t in tickers:
        try:
            from api.services import bars_sqlite
            raw = bars_sqlite.get_bars_before(t, "D", DEEP_BARS + len(sessions) + 10, last) or []
            start = listing_start(t)                   # the current listing, judged on the whole history
            allbars = [{"t": r[0], "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]} for r in raw
                       if int(r[0]) >= start]
        except Exception:                                              # noqa: BLE001
            continue
        st = statics.get(t) or {}
        for s in sessions:
            try:
                if s < start:
                    continue                           # that day belongs to an earlier company on this symbol
                bars = cut(allbars, s)[-DEEP_BARS:]
                if not bars or int(bars[-1]["t"]) != s:
                    continue
                spy = spy_by[s]
                row = snapshot_builder.build_row(t, bars[-ROW_WINDOW:], None, {"ipo_date": st.get("ipo_date")},
                                                 spy_bars=spy, rsp_bars=rsp_by[s],
                                                 spy_closes=[b["c"] for b in spy[-snapshot_builder.RS_LINE_TREND_SPY_BARS:]])
                ctx = rc_by.get(s)
                try:
                    earn, last_report = earnings_history.columns_at(reports.get(t) or [], s)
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
                    row.update(technicals.ath_fields(technicals.usable_bars(bars), ipo_date=st.get("ipo_date")) or {})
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
