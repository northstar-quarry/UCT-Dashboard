"""THE server bar contract — every /api/bars answer and every /api/stream/bars event.

Spec (semantics, invariants, examples): docs/architecture/bar-contract.md. This module
is the ONE implementation; the REST router (`routers/bars._augment_with_contract`) and
the stream router (`routers/stream`) both call it, so no serve branch computes these
fields its own way.

Fields (all additive — `bars` keeps its exact pre-contract shape for old clients):
  contract          int, the contract version (CONTRACT_VERSION)
  grid              "eth-clock" | "rth-tv" | "plain"
  session           "rth" | "eth" | None (no session param: the legacy behaviour)
  cache_key         canonical server-issued key of the ROW SERIES this answer belongs to
  series_rev        int ms HLC of the stored source series (None: not store-backed)
  verified_through  unix s the provider/stream last proved the series current (None)
  complete_through  unix s: every bucket of THIS ANSWER whose end <= it is final
                    (None: nothing is guaranteed)
  developing        {t, o, h, l, c, v, rev} — the bucket that contains `now` — or None
  adj_basis         intraday: the split-adjustment basis id the stored rows are on
                    (`adjustment_basis.basis_id`; None = unknown / not intraday)

Buckets are read off the single bucket helpers (`bar_rollup.tv_bucket_bounds` for
intraday; the session clock in `bars_fetch` for D/W/M closes).
"""
from __future__ import annotations
from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)

import os
import threading
import time as _time
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

CONTRACT_VERSION = 1
#: A provider answer at instant X proves buckets that ended by X - SEAL_LAG_S: the
#: just-closed bucket's final aggregate lands seconds after its end (a bucket stored
#: while forming carries the same `ts` as the finished one). The ONE seal-lag value:
#: any server rule about "is this closed bucket final" reads this constant.
SEAL_LAG_S = float(os.environ.get("BARS_SEAL_LAG_SECONDS", "45"))
# ⚖️ 45 s (review #1098 F2): a minute aggregate is not final when its minute ends — late
# SIP trade reports (up to ~10 s), the provider's own aggregation/publish delay (the
# live AM lands 2-5 s after the minute) and REST aggregate re-publication after
# corrections stack up; a REST answer taken seconds after a boundary routinely holds the
# just-closed bucket partial. 45 s covers that with margin while costing only a later
# seal (complete_through trails real time by < 1 min; currentness is unaffected — it is
# judged on the raw proof).
INTRADAY_TFS = ("1", "5", "15", "30", "60")
DATE_TFS = ("D", "W", "M")
_ET = ZoneInfo("America/New_York")
_CACHE_KEY_VERSION = "b1"
#: A row series made anew under its old name and grid has its own version: a page that holds the older rows replaces them whole
#: with its next answer (the bar store resets on another key) and never draws a day of both. VIX's regular 1h rows start at 09:30
#: since 2026-12-30 and were the clock's hours until then (`index_bars._vix_hours`). The weeks of the six other indexes carried their
#: Sundays from the evening of 2026-12-31 until this version and carry their Mondays again (`index_bars._monday_weeks`).
_SERIES_VERSION = {("VIX", "60", "rth-tv"): "b2",
                   **{(sym, "W", "plain"): "b2" for sym in ("SPX", "NDX", "RUT", "DJX", "XSP", "XND")}}


# ── identity ─────────────────────────────────────────────────────────────────

def _norm_session(session):
    from api.services.bars_fetch import normalize_session
    return normalize_session(session)


def grid_for(tf: str, session=None) -> str:
    """The bucket grid of the rows an answer carries. 1-30m: ET clock floors over the
    04:00-20:00 extended session, identical for rth/eth charts. 60m: the stored
    TradingView RTH grid (09:30, 10:30 ... 15:30 half bar) unless `session=eth`, which
    serves TradingView's clock hours. D/W/M: one bar per period ("plain")."""
    if tf in DATE_TFS:
        return "plain"
    if tf == "60":
        if _norm_session(session) == "eth":
            return "eth-clock"
        from api.services.bars_fetch import SIXTY_MIN_GRID
        return "eth-clock" if SIXTY_MIN_GRID in ("eth", "clock") else "rth-tv"
    return "eth-clock"


def source_series(tf: str, session=None) -> str:
    """The STORED series (bars.db tf) an answer for (tf, session) is read from: the ETH
    60m grid is derived on read from 15m; everything else is its own stored series."""
    return "15" if (tf == "60" and _norm_session(session) == "eth") else tf


def cache_key(ticker: str, tf: str, session=None) -> str:
    """Canonical key of the row series. Keyed on the GRID, not the chart session: an rth
    and an eth 5m chart hold byte-identical rows (only the tail judgement differs), so
    they share one entry; the two 60m grids cannot be converted into each other, so they
    never do. ⛔ The ONLY cache-key function — clients must use the server's value."""
    sym, grid = str(ticker).upper(), grid_for(tf, session)
    return f"{_SERIES_VERSION.get((sym, tf, grid), _CACHE_KEY_VERSION)}:{sym}:{tf}:{grid}"


# ── buckets ──────────────────────────────────────────────────────────────────

def _date_of(t) -> date | None:
    """A D/W/M key ('YYYY-MM-DD' or YYYYMMDD int) as a date."""
    try:
        s = str(t).replace("-", "")[:8]
        return date(int(s[:4]), int(s[4:6]), int(s[6:8]))
    except (TypeError, ValueError):
        return None


def _session_date_of(t) -> date | None:
    """A DAILY row's key as its session date: everything `_date_of` reads, and the key a cash
    index's daily row carries (`index_bars._utc_midnight`: the UTC midnight of the session
    date, in unix seconds). ⭐ RS RATING L10 — read FIRST and only in that exact shape (an int
    >= 1e9 that is a whole UTC day): a YYYYMMDD int is < 1e9, an ISO key is a string, so no
    equity or store key can take this branch."""
    if isinstance(t, (int, float)) and not isinstance(t, bool) and t >= 1_000_000_000:
        if int(t) == t and int(t) % 86400 == 0:
            return datetime.fromtimestamp(int(t), timezone.utc).date()
        return None
    return _date_of(t)


def _rth_close_ts(d: date) -> int:
    from api.services.bars_fetch import _session_window
    return _session_window(d, "rth")[1]


def _midnight_ts(d: date) -> int:
    return int(datetime(d.year, d.month, d.day, tzinfo=_ET).timestamp())


def _last_trading_day_in(lo: date, hi: date) -> date | None:
    from api.services.bars_fetch import _is_trading_day_ymd
    d = hi
    while d >= lo:
        if _is_trading_day_ymd(d):
            return d
        d -= timedelta(days=1)
    return None


def bucket_bounds(tf: str, t, grid: str) -> tuple[int, int] | None:
    """(start, end) unix seconds of the bucket a row keyed `t` covers; end exclusive.
    D = that session's RTH close; W = the week's last session close (key = its Friday);
    M = the month's last session close (key = the 1st). None for an unreadable key."""
    try:
        if tf in DATE_TFS:
            d = _session_date_of(t) if tf == "D" else _date_of(t)
            if d is None:
                return None
            if tf == "D":
                return _midnight_ts(d), _rth_close_ts(d)
            if tf == "W":
                mon = d - timedelta(days=d.weekday())
                last = _last_trading_day_in(mon, mon + timedelta(days=4)) or d
                return _midnight_ts(mon), _rth_close_ts(last)
            first = d.replace(day=1)
            nxt = (first.replace(day=28) + timedelta(days=4)).replace(day=1)
            last = _last_trading_day_in(first, nxt - timedelta(days=1)) or first
            return _midnight_ts(first), _rth_close_ts(last)
        from api.services.bar_rollup import tv_bucket_bounds
        sess = "eth" if grid == "eth-clock" else "rth"
        s, e = tv_bucket_bounds(int(t) * 1000, tf, sess)
        return s // 1000, e // 1000
    except Exception:                      # noqa: BLE001 — an unreadable key guarantees nothing
        return None


def _store_key(tf: str, t):
    """A served row's `t` as the bars.db `ts` key (YYYYMMDD int on D/W/M)."""
    if tf in DATE_TFS:
        d = _date_of(t)
        return None if d is None else d.year * 10000 + d.month * 100 + d.day
    try:
        return int(t)
    except (TypeError, ValueError):
        return None


def _same_values(row: dict, stored: tuple) -> bool:
    """A served row carries the stored row's values (c and v; serve-time sanitising may
    scale prices, which then — correctly — reads as 'not the store's row')."""
    try:
        c, v = row.get("c"), row.get("v")
        sc, sv = stored[4], stored[5]
        if c is None or sc is None:
            return False
        return abs(float(c) - float(sc)) <= 1e-9 * max(1.0, abs(float(sc))) and \
            int(v or 0) == int(sv or 0)
    except (TypeError, ValueError, IndexError):
        return False


# ── the contract ─────────────────────────────────────────────────────────────

def _bar_out(row: dict, rev) -> dict:
    return {"t": row.get("t"), "o": row.get("o"), "h": row.get("h"), "l": row.get("l"),
            "c": row.get("c"), "v": row.get("v"), "rev": rev}


def _row_from_store(tf: str, r: tuple) -> dict:
    ts = r[0]
    if tf in DATE_TFS:
        s = str(int(ts))
        ts = f"{s[:4]}-{s[4:6]}-{s[6:8]}"
    return {"t": ts, "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]}


def compute(ticker: str, tf: str, session, rows: list, *, delta: bool = False,
            to: bool = False, store_backed: bool = True, now: float | None = None,
            store_rows: list | None = None, meta: dict | None = None,
            reconcile: bool = True, since_key: int | None = None) -> dict:
    """The contract fields for one answer. `rows` = the answer's `bars` (dicts, in the
    wire format). `store_rows` / `meta` override the store reads (tests; derived grids).
    `meta` should be read BEFORE the answer's rows were (`snapshot_meta`), so the rows
    are never older than the `series_rev` they are labelled with. When the answer's
    tail had to be refreshed from the store the new rows come back under "_bars".

    complete_through (see the doc for the proof):
      S  = the store's `sealed_through`: every bucket that ENDED by S is final in the
           store (a provider answer rewrote the series contiguously from at or before the
           previous seal through S + seal lag — `bars_fetch._heal_intraday_tail`).
      CT = end of the newest row R of this answer with end(R) <= min(S, now), and
           <= end of the newest stored row that has ended (never past what the store
           holds); an intraday answer is first made equal to the store over the store's
           mutable window (`_reconcile_tail`), and a D/W/M answer whose last row is not
           the store's is capped below that row.
    """
    from api.services import bars_fetch as _bf
    from api.services import bars_sqlite as _bs
    now = float(now if now is not None else _time.time())
    sess = _norm_session(session) if tf in INTRADAY_TFS else None
    grid = grid_for(tf, sess)
    out = {"contract": CONTRACT_VERSION, "grid": grid, "session": sess,
           "cache_key": cache_key(ticker, tf, sess), "series_rev": None,
           "history_rev": None, "verified_through": None, "sealed_through": None,
           "complete_through": None, "developing": None, "adj_basis": None,
           "history_changed_from": None, "history_changed_since": None, "history_epoch": None,
           "history_change_kind": None}
    rows = [r for r in (rows or []) if isinstance(r, dict)]
    src = source_series(tf, sess)
    if not store_backed:
        out["developing"] = _developing(tf, grid, rows, None, now, ticker)
        return out
    tkr = str(ticker).upper()
    if meta is None:
        meta = _bs.series_meta(tkr, src)
    # (`read_as_of`, 2026-12-30: rows this read derived itself are as new as the 5m they were made from)
    rev = max(int(meta.get("rev") or 0), _bs.read_as_of(tkr, src))
    out["series_rev"] = rev
    # + the identity epoch of a corrected D/W/M series (bars_identity): a client holding a copy from
    # before the correction sees a newer history and replaces it whole.
    from api.services import bars_identity as _bid
    from api.services import bars_rebuild as _reb
    # + the rebuilt-history epoch (bars_rebuild): a browser holding a copy of the stored history replaces it
    # whole when the rebuilt one starts being served for this ticker.
    # + the corrections-ledger epoch (bars_corrections): rises with every ledger version that corrects OR retires the
    # ticker, so a browser holding a copy from before (or after) a correction replaces it whole.
    from api.services import bars_corrections as _cor
    # + the no-trade filler epoch (bars_fillers, 2026-11-29): every daily series once, so a browser holding a copy with
    # the filler days replaces it whole.
    from api.services import bars_fillers as _fill
    # + the serve-code epoch (serve_epoch): a deploy that changes an intraday serve transform (the session calendar,
    # the clamp, the off-grid fold) changes served rows with no stored write; it moves every intraday history_rev.
    from api.services import serve_epoch as _se
    # + the series-start term (bars_series_start, 2026-12-22): an intraday series of a reused symbol while the rule is
    # ON, so a device can tell a copy taken before the rule (it may hold the earlier company's rows) from one after.
    from api.services import bars_series_start as _start
    epoch = (_bid.history_epoch(tkr, tf) + _reb.history_epoch(tkr, tf) + _cor.history_epoch(tkr, tf)
             + _fill.history_epoch(tf, tkr) + (0 if str(tf).upper() in PAIR_UNSAFE_TFS else _se.EPOCH)
             + _start.history_epoch(tkr, src))
    out.update(_start.contract_fields(tkr, src))
    out["history_rev"] = int(meta.get("history_rev") or 0) + epoch
    out.update(changed_from_fields(tf, grid, meta, epoch, derived=(src != tf)))
    # The basis the stored rows are on, read with (before) the rows like every claim here:
    # the heal writes rows + stamp in one transaction, so a stamp read first never names a
    # basis newer than the rows that follow (a racing heal also moves history_rev).
    if src in INTRADAY_TFS:
        out["adj_basis"] = meta.get("adj_basis")
    # ⛔ A CLAIM NEVER OUTRUNS THE ROWS IT IS ATTACHED TO (integrator rule, 2026-11-11).
    # `verified_through` (store proof + live-stream watermark for covered 5m) is read
    # ONCE, HERE, before the rows the answer will carry are (re)read from the store
    # below — so every row the proof covers is in this payload as the store held it
    # after the proof (a memory-cache payload, or rows read before a repair landed, are
    # reconciled to the store first). It is the RAW proof ("nothing newer existed at X",
    # the currentness question; review #1098 F1 — a lagged value read every thin covered
    # 5m name `unverified` for a minute after each boundary). The settle lag applies only
    # to FINALITY: `sealed_through` / `complete_through`. The router's `tail_status`
    # judges THIS value (it never re-reads a newer one).
    raw_vt = (_bf.tail_verified_through(tkr, src) if src in INTRADAY_TFS
              else meta.get("verified_through"))
    out["verified_through"] = None if raw_vt is None else float(min(float(raw_vt), now))
    if store_rows is None:
        try:
            store_rows = _bs.get_bars(tkr, src, 2)
        except Exception:                  # noqa: BLE001 — an unreadable store proves nothing
            store_rows = []
    # ⭐ The answer describes the store AT `series_rev` or later: an intraday full answer
    # whose tail is an older snapshot (a memory-cache hit, a write that landed after the
    # rows were read) gets the store's current tail spliced in, read AFTER the proof.
    if (not delta and not to and tf in INTRADAY_TFS and src == tf and rows and store_rows
            and reconcile):
        spliced = _reconcile_tail(tkr, tf, rows, store_rows)
        if spliced is not rows:
            rows = spliced
            out["_bars"] = spliced
    elif (delta and tf in INTRADAY_TFS and src == tf and since_key and store_rows
          and reconcile):
        # A delta's rows were read before the proof: re-read them after it.
        try:
            from api.services.bars_fetch import _fmt_sqlite_bars
            fresh = _fmt_sqlite_bars(_bs.get_bars_since(tkr, tf, int(since_key)), tf, tkr)
        except Exception:                  # noqa: BLE001
            fresh = None
        if fresh is not None and [(f.get("t"), f.get("c"), f.get("v")) for f in fresh] != \
                [(x.get("t"), x.get("c"), x.get("v")) for x in rows]:
            rows = fresh
            out["_bars"] = fresh
    considered = [_row_from_store(tf, r) for r in store_rows] if delta else rows
    dev_rows = considered
    if delta and rows and (not considered or (_store_key(tf, rows[-1].get("t")) or 0)
                           > (_store_key(tf, considered[-1].get("t")) or 0)):
        dev_rows = rows                    # e.g. today's daily bar appended past the store
    out["developing"] = (_developing(tf, grid, dev_rows, rev, now, tkr)
                         or _live_partial(tkr, tf, sess, grid, now))
    if not store_rows or not considered:
        return out
    # P: the store's seal — every bucket that ended by it is final in the store.
    sealed = meta.get("sealed_through")
    out["sealed_through"] = sealed
    if sealed is None:
        return out
    limit = min(float(sealed), now)
    # Never past the newest SEALED stored row.
    sealed_ends = [b[1] for b in (bucket_bounds(tf, (r[0] if tf in INTRADAY_TFS
                                                     else _row_from_store(tf, r)["t"]), grid)
                                  for r in store_rows) if b is not None and b[1] <= now]
    if not sealed_ends:
        return out
    limit = min(limit, max(sealed_ends))
    # A full answer whose last row is not the store's current row of that bucket is an
    # older snapshot (memory cache, a concurrent write): its last row proves nothing.
    if not delta and not to:
        last_key = _store_key(tf, considered[-1].get("t"))
        stored = {int(r[0]): r for r in store_rows}
        newest_stored = int(store_rows[-1][0])
        lb = bucket_bounds(tf, considered[-1].get("t"), grid)
        if last_key is None or lb is None:
            return out
        if last_key <= newest_stored and not (last_key in stored and
                                              _same_values(considered[-1], stored[last_key])):
            limit = min(limit, lb[0])
    for r in reversed(considered):
        b = bucket_bounds(tf, r.get("t"), grid)
        if b is not None and b[1] <= limit:
            out["complete_through"] = int(b[1])
            break
    return out


def snapshot_meta(ticker: str, tf: str, session=None):
    """The store's series meta for an answer, read BEFORE its rows (see `compute`)."""
    from api.services import bars_sqlite as _bs
    try:
        return _bs.series_meta(str(ticker).upper(), source_series(tf, session))
    except Exception:                      # noqa: BLE001
        return None


def _reconcile_tail(ticker: str, tf: str, rows: list, store_rows: list) -> list:
    """`rows` made equal to the store over the store's MUTABLE window — every row a tail
    repair may still rewrite (`_DELTA_HEAL_WINDOW_SECONDS` back from the stored tail):
    a stored row replaces the answer's row of the same bucket, a stored row the answer
    lacks is added, and an answer row the store does not hold is kept (a fetch not yet
    persisted). Rows older than the window change only through a correction, which
    `history_rev` announces. Returns `rows` itself (identity) when nothing differed or
    the store cannot be read. ⛔ Why the whole window and not just the last row: a
    memory-cache answer taken while a bucket was still provisional keeps that partial
    BELOW its own tail after a later repair finalised it in the store."""
    try:
        from api.services import bars_sqlite as _bs
        from api.services.bars_fetch import _fmt_sqlite_bars, _DELTA_HEAL_WINDOW_SECONDS
        cut = int(store_rows[-1][0]) - int(_DELTA_HEAL_WINDOW_SECONDS)
        first = int(rows[0].get("t"))
        fresh = _fmt_sqlite_bars(_bs.get_bars_since(ticker, tf, max(cut, first) - 1), tf, ticker)
    except Exception:                      # noqa: BLE001
        return rows
    if not fresh:
        return rows
    by_t = {int(f["t"]): f for f in fresh}
    out, changed, seen = [], False, set()
    for row in rows:
        try:
            t = int(row.get("t"))
        except (TypeError, ValueError):
            return rows
        f = by_t.get(t)
        if f is not None:
            seen.add(t)
            if not (_same_values(row, (t, f.get("o"), f.get("h"), f.get("l"), f.get("c"), f.get("v")))
                    and row.get("o") == f.get("o") and row.get("h") == f.get("h")
                    and row.get("l") == f.get("l")):
                changed = True
                out.append(f)
                continue
        out.append(row)
    missing = [f for t, f in by_t.items() if t not in seen]
    if missing:
        changed = True
        out = sorted(out + missing, key=lambda x: int(x["t"]))
    return out if changed else rows


def _developing(tf: str, grid: str, rows: list, rev, now: float, ticker: str | None = None):
    """The newest row whose bucket contains `now` (start <= now < end), else None.

    ⭐ (2026-12-10) AND INSIDE THE SESSION, for a name a session governs. A delta answer reads the STORE's rows, which
    are not the served rows: the store holds overnight minutes (the live tier writes what the feed sends; the serve
    path clamps them out, `bars_fetch._clamp_to_extended_session`). Since overnight trading began (2026-12-06) the
    store's newest row at night is an overnight one whose bucket contains `now`, so every delta answer from 21:00
    to 04:00 ET carried it as `developing`, and a chart drew a live candle after its 19:55 bar in the extended view
    (seen on production 2026-12-10 01:55 ET). `_live_partial` has carried this rule since 2026-11-25."""
    if not rows:
        return None
    b = bucket_bounds(tf, rows[-1].get("t"), grid)
    if b is None or not (b[0] <= now < b[1]):
        return None
    if _off_session(ticker, tf, rows[-1].get("t")):
        return None
    return _bar_out(rows[-1], rev if rev is not None else int(now * 1000))


def _off_session(ticker, tf: str, t) -> bool:
    """An intraday instant outside the extended session of a name that session governs (`extended_session`, the one
    rule). Unknown (no ticker, an unreadable rule, a D/W/M key): not judged."""
    if not ticker or tf not in INTRADAY_TFS or not isinstance(t, (int, float)):
        return False
    try:
        from api.services import extended_session
        return bool(extended_session.applies(ticker)) and not extended_session.inside(int(t))
    except Exception:                      # noqa: BLE001 - the rule is unreadable: the caller's answer stands
        return False


def _live_partial(ticker: str, tf: str, sess, grid: str, now: float):
    """The push feed's developing bar for the CURRENT bucket, when this process runs the
    broadcaster and a first answer stops at the newest closed bucket (the store does not
    hold the forming one yet). Never invents a bar: None when nothing is known."""
    if tf not in INTRADAY_TFS:
        return None
    try:                                   # the feed by registration (`live_price_source`): never an import of the stream
        from api.services import live_price_source
        bar = live_price_source.broadcaster().get_partial(
            ticker, tf, "eth" if grid == "eth-clock" and tf == "60" else "rth")
    except Exception:                      # noqa: BLE001 — no broadcaster in this process
        return None
    if not bar or bar.get("final"):
        return None
    t = int(bar["t"]) // 1000
    b = bucket_bounds(tf, t, grid)
    if b is None or not (b[0] <= now < b[1]):
        return None
    if _off_session(ticker, tf, t):        # ⭐ the extended-session rule (`extended_session`): a 20:00 bar is no bar
        return None
    return _bar_out(dict(bar, t=t), int(bar.get("trade_ts") or now * 1000))


#: ⛔ The tfs whose SERVED rows are rewritten at read time from state no rev or epoch tracks, so "rows before X are
#: unchanged in the store" does not mean "served unchanged": the pair is never served for them (review of #3232, H1).
#: D/W/M: `bars_sanitize.sanitize_daily_bars` (pre-listing drop, split-gap self-heal, wick clamp) reads an in-process
#: corporate-action cache. An intraday serve transform that reads such state puts its tfs here
#: (tests/test_history_changed_from.py census of `bars_fetch._fmt_sqlite_bars`).
PAIR_UNSAFE_TFS = frozenset({"D", "W", "M"})


def changed_from_fields(tf: str, grid, meta: dict, epoch: int, *, derived: bool = False) -> dict:
    """⭐ HISTORY_CHANGED_FROM (2026-11-29): which held rows a history_rev rise left alone.
    `history_changed_from` = the oldest bucket key (of THIS tf) the store's newest history-changing write may have
    changed; `history_changed_since` = the served history_rev (this contract's units) from which that holds;
    `history_epoch` = the epoch part of history_rev (identity / rebuild / corrections / fillers terms).
    THE CLIENT RULE: a copy held at history_rev H with epoch E keeps its rows keyed strictly before
    min(`history_changed_from`, the copy's own delta boundary: its newest row - the mutable window; D/W/M its newest
    row) iff E == history_epoch and history_changed_since <= H < history_rev. The rows it held inside its window were
    never trusted (its `since` poll re-reads them), so they are re-read here too. Anything else, and any of the
    three missing (None), means everything may have changed (replace the copy). A derived tf floors the key to the
    bucket that contains it (a bucket straddling it may change). Railed by tests/test_history_changed_from.py P."""
    hcf, hcs = meta.get("history_changed_from"), meta.get("history_changed_since")
    out = {"history_changed_from": None, "history_changed_since": None, "history_epoch": int(epoch),
           "history_change_kind": None}
    if hcf is None or hcs is None or str(tf).upper() in PAIR_UNSAFE_TFS:
        return out
    from api.services import serve_epoch as _se
    if not _se.flags_at_default():
        return out                                       # a serve flag off its default: not the pinned serve code
    hcf = int(hcf)
    # The SERVED key: the serve guard folds an off-grid stored row into its bucket (intraday_grid.fold_for_serve),
    # and a derived tf serves buckets of another series, so a change at `hcf` reaches the served bucket holding it.
    b = bucket_bounds(tf, hcf, grid)
    if b is None:
        return out
    hcf = min(hcf, int(b[0]))
    out["history_changed_from"] = hcf
    out["history_changed_since"] = int(hcs) + int(epoch)
    # (2026-11-30) "additive": the change since `history_changed_since` only ADDED rows in holes from
    # `history_changed_from` on (nothing held was rewritten): a holder at that rev may merge instead of resetting.
    out["history_change_kind"] = meta.get("history_change_kind") if meta.get("history_change_kind") == "additive" else None
    return out


def derive_for_grid(ticker: str, tf: str, session, rows: list, base: dict,
                    base_tf: str, now: float | None = None) -> dict:
    """Contract for an answer DERIVED on read from another stored series (the ETH 60m
    grid from 15m): identity from (tf, session); series_rev / verified_through from the
    base; complete_through = end of the newest derived row that ends at or before the
    base's complete_through (a derived bucket is final iff all its base buckets are)."""
    now = float(now if now is not None else _time.time())
    sess = _norm_session(session)
    grid = grid_for(tf, sess)
    rows = [r for r in (rows or []) if isinstance(r, dict)]
    out = {"contract": CONTRACT_VERSION, "grid": grid, "session": sess,
           "cache_key": cache_key(ticker, tf, sess), "series_rev": base.get("series_rev"),
           "history_rev": base.get("history_rev"),
           "sealed_through": base.get("sealed_through"),
           "verified_through": base.get("verified_through"), "complete_through": None,
           "developing": _developing(tf, grid, rows, base.get("series_rev"), now, ticker),
           "adj_basis": base.get("adj_basis"),
           "history_epoch": base.get("history_epoch"), "history_changed_since": base.get("history_changed_since"),
           "history_changed_from": None, "history_change_kind": None}
    if (base.get("history_changed_from") is not None and base.get("history_changed_since") is not None
            and str(tf).upper() not in PAIR_UNSAFE_TFS):
        b = bucket_bounds(tf, base["history_changed_from"], grid)   # the derived bucket containing it
        out["history_changed_from"] = None if b is None else int(b[0])
        # a derived tier's bucket over an additive base change is itself additive only when the bucket was EMPTY in the
        # base; a new base row inside a held bucket REWRITES that derived bucket: never additive here
        out["history_change_kind"] = None
    if out["history_changed_from"] is None:
        out["history_changed_since"] = None             # never half a pair
    bct = base.get("complete_through")
    if bct is not None:
        for r in reversed(rows):
            b = bucket_bounds(tf, r.get("t"), grid)
            if b is not None and b[1] <= bct:
                out["complete_through"] = int(b[1])
                break
    return out


# ── stream ───────────────────────────────────────────────────────────────────

_STREAM_REV_TTL_S = 1.0
_stream_rev_cache: dict = {}
# ⭐ OFF THE LOOP (2026-11-25). stream_fields runs on the stream event loop for EVERY frame of
# /api/stream/bars (web and stream-edge). A stale entry used to call bars_sqlite.series_meta right
# there: a synchronous SQLite read once a second per pair, and on the first call the store's import
# and open (~1.8 s measured in the suite), with every member's frames on that pod waiting behind it.
# Now the read runs on a small worker pool and a frame takes what the cache holds
# (stale-while-revalidate): series_rev may lag the store by one read, inside the ~1 s it was cached.
# One read in flight per series; a reset (tests) bumps the generation so an old read never lands.
_stream_rev_lock = threading.Lock()
_stream_rev_inflight: set = set()
_stream_rev_gen = 0
_stream_rev_pool = None
_STREAM_REV_WORKERS = 2


def _stream_rev_read(key, gen) -> None:
    try:
        try:
            from api.services import bars_sqlite as _bs
            rev = int(_bs.series_meta(key[0], key[1]).get("rev") or 0)
        except Exception:                  # noqa: BLE001
            rev = None
        with _stream_rev_lock:
            if gen == _stream_rev_gen:
                if len(_stream_rev_cache) > 20000:
                    _stream_rev_cache.clear()
                _stream_rev_cache[key] = (_time.monotonic(), rev)
    finally:
        with _stream_rev_lock:
            _stream_rev_inflight.discard((gen, key))


def _stream_rev_kick(key) -> None:
    """Start one background read of `key`'s series_rev unless one is already running. Never blocks."""
    global _stream_rev_pool
    with _stream_rev_lock:
        gen = _stream_rev_gen
        if (gen, key) in _stream_rev_inflight:
            return
        _stream_rev_inflight.add((gen, key))
        if _stream_rev_pool is None:
            from concurrent.futures import ThreadPoolExecutor
            _stream_rev_pool = ThreadPoolExecutor(max_workers=_STREAM_REV_WORKERS,
                                                  thread_name_prefix="stream-rev", initializer=_cpu_pin.to_background)
        pool = _stream_rev_pool
    try:
        pool.submit(_stream_rev_read, key, gen)
    except Exception:                      # noqa: BLE001 - pool shut down at exit
        with _stream_rev_lock:
            _stream_rev_inflight.discard((gen, key))


def prefetch_stream_fields(pairs, session) -> None:
    """Start the series_rev reads for a stream's (sym, tf) pairs as it opens, so the first frames
    of a new chart already carry the store's rev. Never blocks."""
    sess = _norm_session(session) or "rth"
    for sym, tf in pairs:
        key = (str(sym).upper(), source_series(str(tf), sess))
        hit = _stream_rev_cache.get(key)
        if hit is None or _time.monotonic() - hit[0] > _STREAM_REV_TTL_S:
            _stream_rev_kick(key)


def stream_rev_settle(timeout_s: float = 5.0) -> bool:
    """Wait until no series_rev read is in flight (tests). True when settled."""
    end = _time.monotonic() + timeout_s
    while _time.monotonic() < end:
        with _stream_rev_lock:
            if not _stream_rev_inflight:
                return True
        _time.sleep(0.005)
    return False


def reset_stream_rev_for_tests() -> None:
    """Empty the cache; a read still in flight from before lands nowhere."""
    global _stream_rev_gen
    with _stream_rev_lock:
        _stream_rev_gen += 1
        _stream_rev_cache.clear()


def warm_imports() -> None:
    """Import what stream_fields needs: bars_fetch (session rules, the 60m grid), ~1.5-2 s cold.
    Call it OFF the event loop before a stream's first frame (stream.stream_bars does)."""
    from api.services import bars_fetch  # noqa: F401


def stream_fields(sym: str, tf: str, session) -> dict:
    """Contract identity for one /api/stream/bars pair (grid/session/cache_key and the
    store's series_rev, cached ~1 s and refreshed OFF the calling thread: a stream event
    never waits on SQLite)."""
    sess = _norm_session(session) or "rth"
    src = source_series(tf, sess)
    key = (str(sym).upper(), src)
    hit = _stream_rev_cache.get(key)
    if hit is None or _time.monotonic() - hit[0] > _STREAM_REV_TTL_S:
        _stream_rev_kick(key)
    return {"contract": CONTRACT_VERSION, "grid": grid_for(tf, sess), "session": sess,
            "cache_key": cache_key(sym, tf, sess), "series_rev": hit[1] if hit is not None else None}
