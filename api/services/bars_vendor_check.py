"""THE VENDOR CHECK (2026-12-10): a stored intraday bar that is not Massive's is found at night and put right.

WHY. Nothing reads a stored bar again unless its ticker is covered when the nightly settle runs. So what went in wrong
stayed: LBRDK's 5m, 15m and 60m since June are another vendor's bars (the fallback used before #4511 made Massive the
only one); SSB 12-03 11:05 keeps 24,300 shares at 93.335 that Massive took back (a print of the live feed); and the hour
that lost the 10:20 bar on 12-09 stayed 307,705 shares where its own 5m bars held 359,626 (PUMP).

WHAT. For each ticker, Massive's own 5m over the last SPAN_DAYS, PROVEN complete (`bars_night_fill.read_proven`), and the
15m / 30m / 60m made from it, as the settle makes them. A stored bar is wrong when it differs MATERIALLY (the settle's
measure: any price at 4 decimals, or the volume by 2% and 100 shares). It is then Massive's bar that is stored, with
bars-api's high / low rule kept (`mend`, 2026-12-18): Massive's open, close and volume, its wick where it reaches no
further than ours, ours where Massive's reaches past it (as far as Massive's open / close need): a print bars-api keeps
out of high / low (`trade_conditions._HL_PINNED`, condition 32 sold out of sequence among them) still counts in the
volume, never in a wick (SPY 12-14 11:10: Massive's high 710.125, ours 708.71). And the 1m too (2026-12-18), over the
last BARS_VENDOR_CHECK_1M_DAYS (30; "0": none) against Massive's own 1m: the live stream's minutes the settle never
replaced (SPY / TSLA 2026-10-21 04:00: 7,099 shares where Massive holds 45,912).
⛔ NEVER: no bar is added or removed (`bars_night_fill` fills); nothing of a ticker with a split or a published
correction in the span; no bar the spike repair put right; no wick made longer than ours past Massive's open / close;
nothing of a series that does not agree with the answer (9 in 10 closes within 0.5%: another price basis); no bar of a
half day's 13:01 to 16:00 ET (rebuilt from trades Massive's bars do not hold); no impossible bar; and a 15m / 30m / 60m
bar only when Massive's own 15m says it is wrong too (thin names: an odd-lot minute counts in a 5m bar and not in a 15m
one, so the two can differ with neither wrong).

WHEN. After the settle and the night fill, the leader only, from 20:00 to 04:00 ET, and the split check goes first: it
stops at its next ticker for one that is due. MAX_CALLS vendor reads and MAX_ROWS bars a night, the settle's vendor pace,
and after each ticker it rests REST times the processor time it took (that process serves members). BREAKER errors in a
row stop it (asked again RETRY_S later, MAX_ATTEMPTS times). The tickers BARS_VENDOR_CHECK_FIRST names first, every night;
then those checked longest ago, the charted universe before the rest.

ONE SWITCH: BARS_VENDOR_CHECK = "dry" (default: logs each wrong bar, as it is and as it would be; writes nothing) | "1" |
"0" (off) | "undo" (2026-12-18: on its next night, `undo ALL` below, once; nothing is checked).
UNDO, on the leader: `python -m api.services.bars_vendor_check undo ALL` (or `undo LBRDK SSB`): every bar is put back
only while it is still exactly as written, and those tickers are left alone from then on (`leave` / `resume` by hand).

⚰️ 2026-12-18, EVERY TICKER FAILED: `'<' not supported between instances of 'NoneType' and 'int'`, ten in a row, and the
breaker stopped every night's run after ten tickers. A stored row can hold NO PRICE (a NaN another vendor answered before
#4511: SQLite keeps a NaN REAL as NULL, `bar_validation.possible_bar_reasons`), and `odd_lots` compared its NULL close
with 100. An UNPRICED row (`_priced`) is now: where Massive has the bar, wrong (Massive's bar is stored: `wrong`), never a
shorter wick (`_shorter_wick`), left out of the price-basis vote (`bars_night_fill.agrees`); where Massive has none, an
odd lot (counted and named, left as it is). A ticker that fails is logged with the exception's type and the line it was
raised on (`_failure`), so the next one names itself.

THE TARGETED PASS (2026-12-18). BARS_VENDOR_CHECK_TARGET = "<from>..<to>" (UTC instants, `2026-12-17T22:51Z..2026-12-18T06:02Z`):
a one-shot list checked AHEAD of the night's order (after BARS_VENDOR_CHECK_FIRST), each ticker over
BARS_VENDOR_CHECK_TARGET_DAYS (400: the derive backfill's reach) instead of SPAN_DAYS: every ticker with a 15m / 30m / 60m
series whose `rev`, `history_rev` or `history_changed_since` (the history_rev it replaced) falls in the window (the
writes of BARS_DERIVE_FROM_BASE's hook, which logged none), and every ticker of the derive backfill's log
(<DATA_DIR>/bars_derive_backfill_log.jsonl), and (2026-12-18) every ticker of the rule's own undo log
(<DATA_DIR>/bars_derive_hook_log.jsonl, `bars_fetch.DERIVE_HOOK_LOG`: the hook's writes named, not guessed; the revs'
window stays as the fallback for writes made before it existed). The list is read once (the first night the value is set) and kept in
<DATA_DIR>/bars_vendor_check.json with the tickers done, PER MODE (dry, then "1", each run it once); a new value is a new
list. Every write is the check's own (logged in `vendor_check_log`, undone by `undo`). The night's MAX_CALLS / MAX_ROWS
hold; what is not reached goes on the next night. `[vendor-check] target ...` says the list and how far it got.
THE DERIVE REGRADE (`bars_derive_regrade`, BARS_DERIVE_REGRADE: off by default) runs at the start of `run`, before any
ticker: the derive backfill's logged rows put back where only they made the bar worse.
"""
from __future__ import annotations

import json
import logging
import os
import time
from datetime import datetime, timedelta
from typing import Optional, Sequence
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
SPAN_DAYS = 235                               # calendar days: the 1,138 hourly bars a chart opens with
MAX_CALLS = max(1, int(os.environ.get("BARS_VENDOR_CHECK_MAX_CALLS", "8000")))
MAX_ROWS = max(1, int(os.environ.get("BARS_VENDOR_CHECK_MAX_ROWS", "50000")))
BREAKER, RETRY_S, MAX_ATTEMPTS = 10, 1800.0, 4
BATCH, PAUSE_S, REST = 2000, 0.05, 3.0
ODD_SAMPLE, ODD_RECENT_DAYS = 40, 43             # tickers with odd-lot bars named in the log; 30 sessions
LOG_BARS = 20                                 # bars named per series in the log
TFS = ("5", "15", "30", "60")
ONE = "1"                                     # the 1m, judged over its own shorter span (ONE_DAYS)
ONE_DAYS_DEFAULT = 30
_FILE = "bars_vendor_check.json"
_DDL = ("CREATE TABLE IF NOT EXISTS vendor_check_log (night INTEGER NOT NULL, ticker TEXT NOT NULL, tf TEXT NOT NULL, "
        "ts INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v INTEGER, o2 REAL, h2 REAL, l2 REAL, c2 REAL, v2 INTEGER, "
        "undone REAL, PRIMARY KEY (night, ticker, tf, ts)) WITHOUT ROWID",
        "CREATE TABLE IF NOT EXISTS vendor_check_leave (ticker TEXT PRIMARY KEY, at REAL NOT NULL) WITHOUT ROWID")
_state: dict = {"running": False, "night": None, "ended": None, "tickers": 0, "wrong_tickers": 0, "wrong_bars": 0,
                "skipped": {}, "odd": {"tickers": 0, "bars": 0, "recent": 0}}


def mode() -> str:
    """"dry" | "on" | "off" | "undo"."""
    v = os.environ.get("BARS_VENDOR_CHECK", "dry").strip().lower()
    if v == "undo":
        return "undo"
    return "on" if v in ("1", "on", "true", "yes") else "off" if v in ("0", "off", "false", "no") else "dry"


TARGET_DAYS_DEFAULT = 400


def target_spec() -> str:
    """BARS_VENDOR_CHECK_TARGET as given (stripped), or ""."""
    return os.environ.get("BARS_VENDOR_CHECK_TARGET", "").strip()


def target_days() -> int:
    try:
        return max(1, int(os.environ.get("BARS_VENDOR_CHECK_TARGET_DAYS") or TARGET_DAYS_DEFAULT))
    except ValueError:
        return TARGET_DAYS_DEFAULT


def _instant(s: str) -> int:
    """Unix seconds of an ISO instant; a value with no zone is UTC."""
    from datetime import timezone
    d = datetime.fromisoformat(s.strip().replace("Z", "+00:00"))
    return int((d if d.tzinfo else d.replace(tzinfo=timezone.utc)).timestamp())


def target_window(spec: str) -> Optional[tuple]:
    """(from, to) unix seconds of "<from>..<to>", or None (unreadable, or from after to)."""
    try:
        a, b = spec.split("..", 1)
        lo, hi = _instant(a), _instant(b)
    except (ValueError, TypeError):
        return None
    return (lo, hi) if lo <= hi else None


# ---- one ticker --------------------------------------------------------------------------------------------------

class Skip(Exception):
    """The ticker is left as it is, and why."""


def _read(sym: str, lo: int, hi: int, minutes: int, spent: list) -> dict:
    """{start: bar} of Massive's `minutes`-minute bars inside the extended session, proven complete (raises otherwise)."""
    from api.services import bars_live_store as bls, bars_night_fill as fill, extended_session

    def take() -> None:
        bls._settle_take()
        spent[0] += 1
    return {b["t"]: b for b in fill.read_proven(sym, lo, hi, minutes=minutes, take=take) if extended_session.inside(b["t"])}


def _made(five: dict, fifteen: Optional[dict] = None) -> dict:
    """{tf: {start: bar}} of the 15m, 30m and 60m made from `five` (or from `fifteen`)."""
    from api.services import bars_fetch
    out = {"15": fifteen if fifteen is not None else
           {b["t"]: b for b in bars_fetch._resample_derived("15", [five[t] for t in sorted(five)])}}
    base = [out["15"][t] for t in sorted(out["15"])]
    for tf in ("30", "60"):
        out[tf] = {b["t"]: b for b in bars_fetch._resample_derived(tf, base)}
    return out


def _gaps(lo: int, end: int) -> list:
    """The half days' 13:01 to 16:00 ET in [lo, end), as (start, end)."""
    from api.services import halfday_gap
    d, last, out = datetime.fromtimestamp(lo, _ET).date(), datetime.fromtimestamp(end, _ET).date(), []
    while d <= last:
        out.append(halfday_gap.gap_window(d))
        d += timedelta(days=1)
    return [g for g in out if g]


def _repaired(sym: str, lo: int, end: int) -> dict:
    """{tf: the bars the spike repair changed}: the repair records the bars it wrote (1m, 5m, or 15m), and every longer
    bar was then made from those."""
    from api.services import bars_fetch, spike_repair
    out: dict = {tf: set() for tf in (ONE, *TFS)}
    for src in ("1", "5", "15"):
        for t in spike_repair.repaired_keys(sym, src, lo, end):
            for tf in (ONE, *TFS):
                if int(tf) >= int(src):
                    out[tf].add(bars_fetch._derived_bucket_start(tf, t))
    return out


def _priced(stored) -> bool:
    """The stored row (ts, o, h, l, c, v) holds every price. A NULL one is a NaN another vendor answered (module doc)."""
    return all(x is not None for x in stored[1:5])


def _shorter_wick(bar: dict, stored) -> bool:
    if not _priced(stored):
        return False
    return round(stored[2], 4) < round(bar["h"], 4) or round(stored[3], 4) > round(bar["l"], 4)


def mend(bar: dict, stored) -> Optional[tuple]:
    """What is stored over `stored` (ts, o, h, l, c, v) from Massive's `bar`, as (o, h, l, c, v), or None: nothing that
    differs MATERIALLY (the settle's measure). Massive's open, close and volume; its high and low where they reach no
    further out than ours (a stray print or an inflated base of ours is taken out). Where Massive's wick reaches past
    ours it is not copied in: only as far as Massive's own open and close need. That wick is as likely a print bars-api
    keeps out of high / low (`trade_conditions._HL_PINNED`: 10, 32 / 33 sold out of sequence, 52, 53), whose shares
    still count: NVDA, META, CRWD on 2026-12-07 11:25 ET; ULS 12-03 15:25 (104,797 shares of the print in Massive's
    volume); SPY 12-14 11:10 (Massive's high 710.125 from a condition-32 print, ours 708.71). So the volume follows
    Massive and the wick stays ours (2026-12-18; before, such a bar was left whole, its volume too). A stored row with
    no price takes Massive's bar whole."""
    from api.services import bars_live_store as bls
    new = _new(bar)
    if not _priced(stored):
        return new
    o, h, l, c, v = new
    sh, sl = round(float(stored[2]), 4), round(float(stored[3]), 4)
    if h > sh:
        h = max(sh, o, c)
    if l < sl:
        l = min(sl, o, c)
    out = (o, h, l, c, v)
    return out if bls._material(dict(zip("ohlcv", out)), stored) else None


def wrong(bar: dict, stored) -> bool:
    """Is there anything to store over `stored` from Massive's `bar` (`mend`)?"""
    return mend(bar, stored) is not None


def one_days() -> int:
    """BARS_VENDOR_CHECK_1M_DAYS: how far back the stored 1m are judged (30 calendar days; "0": not at all)."""
    try:
        return max(0, int(os.environ.get("BARS_VENDOR_CHECK_1M_DAYS") or ONE_DAYS_DEFAULT))
    except ValueError:
        return ONE_DAYS_DEFAULT


def odd_lots(stored: dict, vendor: dict) -> dict:
    """{tf: [start]} of the stored bars Massive has none of that are under 100 shares at under $100: an odd lot sets no
    price, so no exchange bar is that small (another vendor's, stored before #4511); a row with no close (a NaN stored as
    NULL) is one too. ⛔ COUNTED AND LOGGED ONLY."""
    out = {tf: [t for t, r in rows.items() if t not in vendor[tf] and r[5] is not None and r[5] < 100
                and (r[4] is None or r[4] < 100)]
           for tf, rows in stored.items()}
    return {tf: sorted(ts) for tf, ts in out.items() if ts}


def check(sym: str, end: int, spent: list, odd: Optional[dict] = None, days: int = SPAN_DAYS) -> dict:
    """{tf: [(start, the stored row, what is stored instead (o, h, l, c, v): `mend`)]} of `sym`'s wrong bars that ended
    by `end`, over the last `days` (SPAN_DAYS; the targeted pass's are longer); its 1m over the last `one_days()` only
    (the live stream's minutes the settle never replaced), against Massive's own 1m, when it holds any. READ-ONLY.
    `spent[0]` counts the vendor reads; `odd` is given the ticker's `odd_lots`, as {tf: {start: row}}. Raises Skip, or
    what the read raised."""
    from api.services import bars_corrections, bars_fetch, bars_live_store as bls, bars_night_fill as fill, spike_repair
    lo = end - int(days) * 86400
    stored = {tf: bls._stored_rows(sym, tf, lo, end) for tf in TFS}
    stored = {tf: rows for tf, rows in stored.items() if rows}
    if not stored:
        return {}
    lo = bars_fetch._derived_bucket_start("60", min(min(rows) for rows in stored.values()))
    first = datetime.fromtimestamp(lo, _ET).date().isoformat()
    idx = bars_corrections._index(sym) or {}
    if any(str(d)[:10] >= first for by_day in idx.values() for d in by_day):
        raise Skip("correction")
    five = _read(sym, lo, end, 5, spent)
    if not five:
        raise Skip("no answer")
    vendor = {"5": five, **_made(five)}
    reach = min(int(days), one_days())
    ones = bls._stored_rows(sym, ONE, max(lo, end - reach * 86400), end) if reach > 0 else {}
    if ones:
        vendor[ONE] = _read(sym, min(ones), end, 1, spent)
        if vendor[ONE]:                                  # (no 1m answer: the 1m are not judged, the rest are)
            stored[ONE] = ones
    out, repaired, gaps = {}, _repaired(sym, lo, end), _gaps(lo, end)
    unrecorded = spike_repair.unrecorded_repair_days()       # (days repaired before the repair recorded its bars)

    def not_ours(tf: str, t: int, r) -> bool:
        """A bar Massive's answer is not the judge of."""
        if t in repaired[tf] or any(t < b and t + int(tf) * 60 > a for a, b in gaps):
            return True
        return _shorter_wick(vendor[tf][t], r) and spike_repair._et_ymd(t) in unrecorded
    for tf, rows in stored.items():
        if not fill.agrees(rows, vendor[tf]):
            raise Skip("another price basis")
    if odd is not None:
        odd.update({tf: {t: stored[tf][t] for t in ts} for tf, ts in odd_lots(stored, vendor).items()})
    for tf, rows in stored.items():
        bad = [t for t, r in rows.items() if t in vendor[tf] and wrong(vendor[tf][t], r) and not not_ours(tf, t, r)]
        if bad:
            out[tf] = bad
    if set(out) - {"5", ONE}:
        native = _made({}, _read(sym, lo, end, 15, spent))
        out = {tf: [t for t in bad if tf in ("5", ONE) or (t in native[tf] and wrong(native[tf][t], stored[tf][t]))]
               for tf, bad in out.items()}
    return {tf: [(t, tuple(stored[tf][t]), mend(vendor[tf][t], stored[tf][t])) for t in sorted(bad)]
            for tf, bad in out.items() if bad}


def _new(b: dict) -> tuple:
    from api.services import bars_fetch
    return (*(bars_fetch._px(b[k]) for k in "ohlc"), int(b["v"]))


def _words(ohlcv) -> str:
    """o h l c v as the log says them; a missing value (an unpriced row) reads "-"."""
    o, h, l, c, v = ohlcv
    px = tuple("-" if x is None else "%.8g" % x for x in (o, h, l, c))
    return "o %s h %s l %s c %s v %s" % (*px, "-" if v is None else "%d" % v)


def _failure(e: BaseException) -> str:
    """A ticker's failure as the log says it: the type, the (redacted) message and the file:line it was raised on."""
    from api.services.log_redaction import redact
    tb = e.__traceback__
    while tb is not None and tb.tb_next is not None:
        tb = tb.tb_next
    at = f" (at {os.path.basename(tb.tb_frame.f_code.co_filename)}:{tb.tb_lineno})" if tb is not None else ""
    return f"{type(e).__name__}: {redact(str(e))}{at}"


def _say(sym: str, found: dict, dry: bool) -> None:
    for tf, rows in found.items():
        for t, old, new in rows[:LOG_BARS]:
            _log.warning("[vendor-check]%s %s %sm %s: %s -> %s", " (dry)" if dry else "", sym, tf,
                         datetime.fromtimestamp(t, _ET).strftime("%Y-%m-%d %H:%M ET"), _words(old[1:6]), _words(new))
        if len(rows) > LOG_BARS:
            _log.warning("[vendor-check]%s %s %sm: and %d more", " (dry)" if dry else "", sym, tf, len(rows) - LOG_BARS)


# ---- writing, and taking it back ---------------------------------------------------------------------------------

def _swap(sym: str, tf: str, rows: Sequence, log=None) -> int:
    """Store `to` where the row is still exactly `frm`: rows = [(ts, frm, to)], each (o, h, l, c, v). One transaction per
    BATCH; `log(connection, ts list)` runs inside it, before the rows change. How many were."""
    from api.services import bars_sqlite
    sym, n = sym.upper(), 0
    for i in range(0, len(rows), BATCH):
        part = rows[i:i + BATCH]
        with bars_sqlite._WRITE_LOCK:
            c = bars_sqlite._conn()
            if c.in_transaction:
                c.commit()
                bars_sqlite._committed(c)
            c.execute("BEGIN IMMEDIATE")
            try:
                for ddl in _DDL:
                    c.execute(ddl)
                done = [(t, frm, to) for t, frm, to in part if c.execute(
                    "SELECT 1 FROM ohlcv WHERE ticker=? AND tf=? AND ts=? AND o IS ? AND h IS ? AND l IS ? AND c IS ? "
                    "AND v IS ?", (sym, tf, t, *frm)).fetchone()]
                if log is not None:
                    log(c, done)
                c.executemany("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=?",
                              [(*to, sym, tf, t) for t, _frm, to in done])
                if done:
                    bars_sqlite.bump_series_revs(c, [(sym, tf)], history=True, changed_from=min(t for t, _f, _t in done))
                    bars_sqlite._stamp_txn(c, [(sym, tf)])
                c.commit()
                bars_sqlite._committed(c)
                if done:
                    bars_sqlite._track(((sym, tf),))
            except BaseException:
                c.rollback()
                bars_sqlite._rolled_back(c)
                raise
        n += len(done)
        time.sleep(PAUSE_S)
    return n


def write(sym: str, night: int, found: dict) -> int:
    """Write `found`. Raises Skip when an undo took the ticker meanwhile (seen inside the write's own transaction)."""
    from api.services import bars_sqlite, intraday_split_heal as ish
    n = 0
    for tf, rows in found.items():
        ok = {b["t"] for b in bars_sqlite._writable_bars(sym, tf, [dict(zip("tohlcv", (t, *new))) for t, _o, new in rows])[0]}
        rows = [r for r in rows if r[0] in ok]

        def log(c, done, tf=tf):
            if c.execute("SELECT 1 FROM vendor_check_leave WHERE ticker=?", (sym.upper(),)).fetchone():
                raise Skip("left alone")
            c.executemany("INSERT OR REPLACE INTO vendor_check_log VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                          [(night, sym.upper(), tf, t, *frm, *to) for t, frm, to in done])
        n += _swap(sym, tf, [(t, old[1:6], new) for t, old, new in rows], log)
    ish._invalidate_served_caches(sym, sorted(found))
    return n


def left_alone() -> set:
    from api.services import bars_sqlite
    try:
        return {r[0] for r in bars_sqlite._conn().execute("SELECT ticker FROM vendor_check_leave")}
    except Exception:  # noqa: BLE001 - no table yet: nobody asked
        return set()


def _mark(sql: str, syms: Sequence[str]) -> None:
    from api.services import bars_sqlite
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        for ddl in _DDL:
            c.execute(ddl)
        c.executemany(sql, [(s.upper(),) for s in syms])
        c.commit()
        bars_sqlite._committed(c)          # the store's own connection: its commit releases whatever it held


def leave(syms: Sequence[str]) -> None:
    _mark(f"INSERT OR REPLACE INTO vendor_check_leave VALUES (?, {time.time()})", syms)


def resume(syms: Sequence[str]) -> None:
    _mark("DELETE FROM vendor_check_leave WHERE ticker=?", syms)


def undo(syms: Sequence[str] = ()) -> dict:
    """Put back every bar the check wrote (to `syms`, or to every ticker), newest night first, each only while it is still
    exactly as written; a bar written since is kept. LEAVES THOSE TICKERS ALONE from now on."""
    from api.services import bars_sqlite, intraday_split_heal as ish
    want = {s.upper() for s in syms}
    _mark("DELETE FROM vendor_check_leave WHERE ticker=?", ())          # (the tables exist)
    by: dict = {}
    for night, sym, tf, ts, *px in bars_sqlite._conn().execute(
            "SELECT night, ticker, tf, ts, o, h, l, c, v, o2, h2, l2, c2, v2 FROM vendor_check_log WHERE undone IS NULL "
            "ORDER BY night DESC, ticker, tf, ts").fetchall():
        if not want or sym in want:
            by.setdefault((night, sym, tf), []).append((ts, tuple(px[5:]), tuple(px[:5])))
    out: dict = {"tickers": sorted({k[1] for k in by}), "restored": 0, "kept": 0}
    leave(sorted(want | set(out["tickers"])))                             # first: a check running now passes them by
    for (night, sym, tf), rows in by.items():
        def log(c, done, key=(night, sym, tf), rows=rows):
            c.executemany("UPDATE vendor_check_log SET undone=? WHERE night=? AND ticker=? AND tf=? AND ts=?",
                          [(time.time(), *key, t) for t, _f, _t in rows])
        n = _swap(sym, tf, rows, log)
        out["restored"] += n
        out["kept"] += len(rows) - n
    for sym in out["tickers"]:
        ish._invalidate_served_caches(sym, [ONE, *TFS])
    return out


# ---- the night ---------------------------------------------------------------------------------------------------

def _path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _FILE)


def _load() -> dict:
    try:
        with open(_path(), encoding="utf-8") as f:
            st = json.load(f)
        return st if isinstance(st, dict) else {}
    except (OSError, ValueError):
        return {}


def _save(st: dict) -> None:
    try:
        with open(_path() + ".tmp", "w", encoding="utf-8") as f:
            json.dump(st, f)
        os.replace(_path() + ".tmp", _path())
    except OSError as e:
        _log.warning("[vendor-check] the record could not be saved: %s", type(e).__name__)


def _open(night: int) -> dict:
    """The record of `night` in this mode; a new night or mode starts over, each ticker's last check kept per mode."""
    st = _load()
    if [st.get("night"), st.get("mode")] != [night, mode()]:
        st.update(night=night, mode=mode(), done=False, attempts=0, last_at=0.0, calls=0, rows=0)
    st.setdefault("checked", {}).setdefault(mode(), {})
    return st


def _must_stop(now: datetime) -> bool:
    from api.services import bars_night_fill as fill, split_auto
    d = now.astimezone(_ET)
    return (4 * 60 <= d.hour * 60 + d.minute < 20 * 60 or fill._must_stop(now) or bool(fill._state.get("running"))
            or bool(split_auto._status.get("running")) or bool(split_auto._status.get("loop") and split_auto.pending(now)))


def due(now: datetime) -> Optional[int]:
    """The settled day to check up to, or None."""
    from api.services import bars_live_store as bls, bars_night_fill as fill
    night = int(bls._settle.get("done_ymd") or 0)
    if mode() == "off" or not (night and bls.SETTLE_ENABLED and bls.enabled()) or _must_stop(now) or fill.due(now) is not None:
        return None
    st = _open(night)
    if st["done"] or st["attempts"] >= MAX_ATTEMPTS or time.time() - st["last_at"] < RETRY_S:
        return None
    return night


def _window_tickers(lo: int, hi: int) -> list:
    """The tickers with a 15m / 30m / 60m series whose `rev`, `history_rev` or `history_changed_since` (epoch ms) falls in
    [lo, hi] (unix seconds): written in the window, or changed in it and once more since. READ-ONLY."""
    import sqlite3

    from api.services import bars_sqlite
    a, b = int(lo) * 1000, int(hi) * 1000 + 999
    for cols in (("rev", "history_rev", "history_changed_since"), ("rev", "history_rev")):
        where = " OR ".join(f"({x} BETWEEN ? AND ?)" for x in cols)
        try:
            rows = bars_sqlite._conn().execute(
                f"SELECT DISTINCT ticker FROM series_meta WHERE tf IN ('15', '30', '60') AND ({where})",
                (a, b) * len(cols)).fetchall()
        except sqlite3.OperationalError:              # a store older than the column
            continue
        return sorted({str(r[0]).upper() for r in rows})
    return []


def _log_tickers(path: Optional[str] = None) -> list:
    """Every ticker of the derive backfill's log (`bars_derive_backfill.LOG_FILE`), or of `path` (a log of the same
    shape: the rule's own, `_hook_tickers`), or [] (none). READ-ONLY."""
    from api.services import bars_derive_backfill as bdb
    out: set = set()
    try:
        with open(path or bdb._path(bdb.LOG_FILE), "rb") as f:
            for line in f:
                try:
                    out.add(str(json.loads(line)[0]).upper())
                except (ValueError, IndexError, TypeError, KeyError):
                    continue
    except OSError:
        pass
    return sorted(out)


def _hook_tickers() -> list:
    """Every ticker of the derive rule's own undo log (`bars_fetch.DERIVE_HOOK_LOG`, 2026-12-18: the hook's writes,
    which `_window_tickers` can only guess from the revs), or []. READ-ONLY."""
    from api.services import bars_fetch
    return _log_tickers(bars_fetch.derive_hook_log_path())


def _target(st: dict) -> Optional[dict]:
    """The targeted pass's record in `st` ({"id", "tickers", "window", "log", "hook", "done": {mode: [ticker]}}), read
    once per BARS_VENDOR_CHECK_TARGET value; None when there is none (or it cannot be read: said)."""
    spec = target_spec()
    if not spec:
        return None
    t = st.get("target")
    if not isinstance(t, dict) or t.get("id") != spec:
        win = target_window(spec)
        if win is None:
            _log.warning("[vendor-check] BARS_VENDOR_CHECK_TARGET is not <from>..<to> (UTC instants): %r", spec[:80])
            return None
        w, lg, hk = _window_tickers(*win), _log_tickers(), _hook_tickers()
        t = st["target"] = {"id": spec, "tickers": sorted(set(w) | set(lg) | set(hk)), "window": len(w), "log": len(lg),
                            "hook": len(hk), "done": {}}
    t.setdefault("done", {}).setdefault(mode(), [])
    return t


def _target_left(t: Optional[dict]) -> set:
    return set() if t is None else set(t["tickers"]) - set(t["done"].get(mode()) or ())


def _order(st: dict, night: int, since: int, target: Optional[dict] = None) -> list:
    """The tickers to check tonight: BARS_VENDOR_CHECK_FIRST's, then the targeted pass's not yet done in this mode
    (whether or not they still trade), then the longest unchecked, the charted universe before the rest."""
    from api.services import bars_live_store as bls, bars_night_fill as fill
    last, charted = st["checked"][mode()], set(bls._universe())
    ahead = {s.upper().replace(".", "-") for s in os.environ.get("BARS_VENDOR_CHECK_FIRST", "").replace(",", " ").split()}
    ours = fill.tickers(since)
    none = sorted(ahead - {s.upper() for s in ours})
    if none:
        _log.warning("[vendor-check] BARS_VENDOR_CHECK_FIRST: no such ticker with bars here: %s", ", ".join(none))
    deep = _target_left(target)
    todo = [s for s in ours if last.get(s, 0) < night or s in deep]
    todo += sorted(deep - set(ours))
    return sorted(todo, key=lambda s: (s not in ahead, s not in deep, s not in charted, last.get(s, 0), s))


def _note_odd(sym: str, odd: dict, end: int) -> None:
    """Count a ticker's odd-lot bars, and name one of them for the first ODD_SAMPLE tickers. Nothing is changed."""
    if not odd:
        return
    n = _state["odd"]
    n["tickers"] += 1
    n["bars"] += sum(len(rows) for rows in odd.values())
    n["recent"] += sum(1 for rows in odd.values() for t in rows if t >= end - ODD_RECENT_DAYS * 86400)
    if n["tickers"] <= ODD_SAMPLE:
        tf, rows = max(odd.items(), key=lambda kv: len(kv[1]))
        t = max(rows)
        _log.warning("[vendor-check] odd lots, left as they are: %s %s, such as %sm %s: %s", sym,
                     {k: len(v) for k, v in odd.items()}, tf, datetime.fromtimestamp(t, _ET).strftime("%Y-%m-%d %H:%M ET"),
                     _words(rows[t][1:6]))


def _first(found: dict, n: int) -> dict:
    """The first `n` bars of `found`."""
    out = {}
    for tf, rows in found.items():
        if n > 0:
            out[tf] = rows[:n]
        n -= len(rows)
    return out


def run(night: int, clock=None, splits=None) -> dict:
    """One attempt at tonight's share: done when it is spent, or every ticker has been checked."""
    from api.services import bars_fetch, bars_night_fill as fill
    clock = clock or (lambda: datetime.now(_ET))
    dry = mode() != "on"
    st = _open(night)
    st["attempts"] += 1
    st["last_at"] = time.time()
    _save(st)
    if mode() == "undo":
        out = undo()
        st["done"] = True
        _save(st)
        _log.warning("[vendor-check] undo %s: %d bars put back, %d kept (written since), tickers %s", night,
                     out["restored"], out["kept"], out["tickers"][:LOG_BARS])
        return dict(status(), undo=out)
    try:                                               # the derive backfill's degraded rows first (off by default)
        from api.services import bars_derive_regrade as regrade
        if regrade.mode() != "off":
            regrade.run(night, clock=clock)
    except Exception as e:  # noqa: BLE001 - the check goes on whatever happened there
        _log.warning("[vendor-check] the derive regrade failed: %s", _failure(e))
    first, end = fill.windows(night)[0][0], fill.windows(night)[-1][1]
    _fresh(running=True, night=night)
    ended, errors = "done", 0
    target = _target(st)
    deep, span = _target_left(target), max(SPAN_DAYS, target_days() if target else 0)
    if target is not None:
        _save(st)
        _log.warning("[vendor-check]%s target %s: %d tickers (%d from the window's series, %d from the derive backfill's "
                     "log, %d from the rule's own log), %d left, over %d days", " (dry)" if dry else "", target["id"],
                     len(target["tickers"]), target["window"], target["log"], int(target.get("hook") or 0), len(deep),
                     target_days())
    named = (splits or fill.split_names)(datetime.fromtimestamp(end - span * 86400, _ET).date())
    work = _order(st, night, first, target) if named is not None else []
    if named is None:
        ended = "no split list"
    alone = left_alone()
    for sym in work:
        if _must_stop(clock()):
            ended = "out of time"
            break
        if st["calls"] >= MAX_CALLS or st["rows"] >= MAX_ROWS:
            ended = "tonight's share is spent"
            break
        if errors >= BREAKER:
            ended = "breaker"
            break
        spent, why, busy = [0], None, time.thread_time()
        try:
            if sym in alone:
                raise Skip("left alone")
            if sym in named or bars_fetch.to_polygon_symbol(sym).upper() in named:
                raise Skip("split")
            odd: dict = {}
            found = check(sym, end, spent, odd, target_days() if sym in deep else SPAN_DAYS)
            errors = 0
            _note_odd(sym, odd, end)
            if found:
                left = MAX_ROWS - st["rows"]
                n = sum(len(rows) for rows in found.values())
                if n > left:
                    found, n, why = _first(found, left), left, "the rest another night"
                _say(sym, found, dry)
                n = n if dry else write(sym, night, found)
                st["rows"] += n
                _state["wrong_tickers"] += 1
                _state["wrong_bars"] += n
        except Skip as e:
            why = str(e)
        except Exception as e:  # noqa: BLE001 - not proven, or the store refused: nothing concluded, asked again
            errors += 1
            why = "failed"
            _log.info("[vendor-check] %s: %s", sym, _failure(e))
        st["calls"] += spent[0]
        _state["tickers"] += 1
        if why:
            _state["skipped"][why] = _state["skipped"].get(why, 0) + 1
        if why not in ("failed", "the rest another night"):
            st["checked"][mode()][sym] = night
            if sym in deep:
                target["done"][mode()].append(sym)
                deep.discard(sym)
        if _state["tickers"] % 50 == 0:
            _save(st)
        time.sleep(REST * (time.thread_time() - busy))
    st["done"] = ended in ("done", "tonight's share is spent")
    if ended == "out of time":
        st["attempts"] -= 1                              # cut by the clock or the settle: not a failed attempt
    _save(st)
    _state.update(running=False, ended=ended)
    _log.warning("[vendor-check]%s %s %s: %d tickers, %d wrong (%d bars), %d vendor reads, skipped %s",
                 " (dry)" if dry else "", night, ended, _state["tickers"], _state["wrong_tickers"], _state["wrong_bars"],
                 st["calls"], _state["skipped"])
    _log.warning("[vendor-check] odd lots, left as they are: %(tickers)d tickers, %(bars)d bars, %(recent)d of them in the "
                 "last 30 sessions", _state["odd"])
    if target is not None:
        _log.warning("[vendor-check]%s target %s: %d of %d tickers done, %d left", " (dry)" if dry else "", target["id"],
                     len(target["done"][mode()]), len(target["tickers"]), len(deep))
    return status()


def status() -> dict:
    out = dict(_state, mode=mode(), left_alone=sorted(left_alone()))
    t = _load().get("target")
    if target_spec() and isinstance(t, dict) and t.get("id") == target_spec():
        out["target"] = {"id": t["id"], "tickers": len(t.get("tickers") or ()),
                         "done": {m: len(v) for m, v in (t.get("done") or {}).items()}}
    return out


def _fresh(running: bool = False, night: Optional[int] = None) -> None:
    _state.update(running=running, night=night, ended=None, tickers=0, wrong_tickers=0, wrong_bars=0, skipped={},
                  odd={"tickers": 0, "bars": 0, "recent": 0})


_reset_for_tests = _fresh


def _cli(argv: Sequence[str]) -> int:
    cmd, syms = (argv[0], list(argv[1:])) if argv else ("", [])
    if cmd == "undo" and syms:
        print(json.dumps(undo(() if syms == ["ALL"] else syms), indent=1))
    elif cmd in ("leave", "resume") and syms:
        (leave if cmd == "leave" else resume)(syms)
        print(json.dumps({"left_alone": sorted(left_alone())}))
    else:
        print("undo ALL | undo SYM ... | leave SYM ... | resume SYM ...")
        return 2
    return 0


if __name__ == "__main__":
    import sys
    raise SystemExit(_cli(sys.argv[1:]))
