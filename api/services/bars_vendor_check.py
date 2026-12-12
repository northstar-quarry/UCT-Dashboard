"""THE VENDOR CHECK (2026-12-10): a stored intraday bar that is not Massive's is found at night and put right.

WHY. Nothing reads a stored bar again unless its ticker is covered when the nightly settle runs. So what went in wrong
stayed: LBRDK's 5m, 15m and 60m since June are another vendor's bars (the fallback used before #4511 made Massive the
only one); SSB 12-03 11:05 keeps 24,300 shares at 93.335 that Massive took back (a print of the live feed); and the hour
that lost the 10:20 bar on 12-09 stayed 307,705 shares where its own 5m bars held 359,626 (PUMP).

WHAT. For each ticker, Massive's own 5m over the last SPAN_DAYS, PROVEN complete (`bars_night_fill.read_proven`), and the
15m / 30m / 60m made from it, as the settle makes them. A stored bar is wrong when it differs MATERIALLY (the settle's
measure: any price at 4 decimals, or the volume by 2% and 100 shares). It is then Massive's bar that is stored.

THE DEVICE PACKS FIRST. A device paints its pack before our answer, and the packs are read from the worker's store. So a
bar found here is PLANNED (`plan`) and published (`publish`, R2) when the night's check ends; the worker's next build puts
it into the packs (`ffseed_known_wrong`), and each pack's entry in the seed manifest then names the list it was built
with (`site_fixes`); only a bar on that list is written here, one timeframe at a time (`tick`, `write`). No list, or no
build with it: nothing is written.
⛔ NEVER: no bar is added or removed (`bars_night_fill` fills); nothing of a ticker with a split or a published
correction in the span; no bar the spike repair put right; no wick made longer on the same open and close (`wrong`);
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
"0" (off). ⛔ Turned back from "1": `drop ALL` too, or the packs keep what was planned and not yet written here.
DROP, on the leader: `python -m api.services.bars_vendor_check drop ALL` (or `drop SYM ...`): what is planned and not
written is dropped and the packs are told; nothing written is touched.
UNDO, on the leader: `python -m api.services.bars_vendor_check undo ALL` (or `undo LBRDK SSB`): what was planned is
dropped, every bar written is put back only while it is still exactly as written, the packs take neither from their next
build on, and those tickers are left alone from then on (`leave` / `resume` by hand).
"""
from __future__ import annotations

import gzip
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
_FILE = "bars_vendor_check.json"
SEED_MANIFEST = "ffseed/latest.json"          # the device packs' (ffseed.PREFIX)
LOOK_S = 600.0                                # how often the packs are asked what they hold
_DDL = ("CREATE TABLE IF NOT EXISTS vendor_check_bars (night INTEGER NOT NULL, ticker TEXT NOT NULL, tf TEXT NOT NULL, "
        "ts INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v INTEGER, o2 REAL, h2 REAL, l2 REAL, c2 REAL, v2 INTEGER, "
        "planned REAL NOT NULL, wrote REAL, undone REAL, PRIMARY KEY (night, ticker, tf, ts)) WITHOUT ROWID",
        "CREATE TABLE IF NOT EXISTS vendor_check_leave (ticker TEXT PRIMARY KEY, at REAL NOT NULL) WITHOUT ROWID")
_state: dict = {"running": False, "night": None, "ended": None, "tickers": 0, "wrong_tickers": 0, "wrong_bars": 0,
                "skipped": {}, "odd": {"tickers": 0, "bars": 0, "recent": 0}}


_looked = [0.0]


def mode() -> str:
    """"dry" | "on" | "off"."""
    v = os.environ.get("BARS_VENDOR_CHECK", "dry").strip().lower()
    return "on" if v in ("1", "on", "true", "yes") else "off" if v in ("0", "off", "false", "no") else "dry"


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
    out: dict = {tf: set() for tf in TFS}
    for src in ("1", "5", "15"):
        for t in spike_repair.repaired_keys(sym, src, lo, end):
            for tf in TFS:
                if int(tf) >= int(src):
                    out[tf].add(bars_fetch._derived_bucket_start(tf, t))
    return out


def _shorter_wick(bar: dict, stored) -> bool:
    return round(stored[2], 4) < round(bar["h"], 4) or round(stored[3], 4) > round(bar["l"], 4)


def wrong(bar: dict, stored) -> bool:
    """Is `stored` (ts, o, h, l, c, v) another bar than Massive's `bar`? Not when Massive's only has a longer wick on the
    same open and close, whatever the volume: that wick is as likely a bad print Massive keeps and we do not (NVDA, META,
    CRWD on 2026-12-07 11:25 ET; ULS 12-03 15:25, with the print's 104,797 shares in Massive's volume)."""
    from api.services import bars_live_store as bls
    if not bls._material(bar, stored):
        return False
    same = round(stored[1], 4) == round(bar["o"], 4) and round(stored[4], 4) == round(bar["c"], 4)
    return not (same and _shorter_wick(bar, stored))


def odd_lots(stored: dict, vendor: dict) -> dict:
    """{tf: [start]} of the stored bars Massive has none of that are under 100 shares at under $100: an odd lot sets no
    price, so no exchange bar is that small (another vendor's, stored before #4511). ⛔ COUNTED AND LOGGED ONLY."""
    out = {tf: [t for t, r in rows.items() if t not in vendor[tf] and r[5] is not None and r[5] < 100 and r[4] < 100]
           for tf, rows in stored.items()}
    return {tf: sorted(ts) for tf, ts in out.items() if ts}


def check(sym: str, end: int, spent: list, odd: Optional[dict] = None) -> dict:
    """{tf: [(start, the stored row, Massive's (o, h, l, c, v))]} of `sym`'s wrong bars that ended by `end`. READ-ONLY.
    `spent[0]` counts the vendor reads; `odd` is given the ticker's `odd_lots`, as {tf: {start: row}}. Raises Skip, or
    what the read raised."""
    from api.services import bars_corrections, bars_fetch, bars_live_store as bls, bars_night_fill as fill, spike_repair
    lo = end - SPAN_DAYS * 86400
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
    if set(out) - {"5"}:
        native = _made({}, _read(sym, lo, end, 15, spent))
        out = {tf: [t for t in bad if tf == "5" or (t in native[tf] and wrong(native[tf][t], stored[tf][t]))]
               for tf, bad in out.items()}
    return {tf: [(t, tuple(stored[tf][t]), _new(vendor[tf][t])) for t in sorted(bad)] for tf, bad in out.items() if bad}


def _new(b: dict) -> tuple:
    from api.services import bars_fetch
    return (*(bars_fetch._px(b[k]) for k in "ohlc"), int(b["v"]))


def _words(ohlcv) -> str:
    return "o %.8g h %.8g l %.8g c %.8g v %d" % tuple(ohlcv)


def _say(sym: str, found: dict, dry: bool) -> None:
    for tf, rows in found.items():
        for t, old, new in rows[:LOG_BARS]:
            _log.warning("[vendor-check]%s %s %sm %s: %s -> %s", " (dry)" if dry else "", sym, tf,
                         datetime.fromtimestamp(t, _ET).strftime("%Y-%m-%d %H:%M ET"), _words(old[1:6]), _words(new))
        if len(rows) > LOG_BARS:
            _log.warning("[vendor-check]%s %s %sm: and %d more", " (dry)" if dry else "", sym, tf, len(rows) - LOG_BARS)


# ---- writing, and taking it back ---------------------------------------------------------------------------------

def _txn(work):
    """`work(connection)` in one transaction of this store: all of it, or (when it raises) none of it."""
    from api.services import bars_sqlite
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        if c.in_transaction:
            c.commit()
            bars_sqlite._committed(c)
        c.execute("BEGIN IMMEDIATE")
        try:
            for ddl in _DDL:
                c.execute(ddl)
            out = work(c)
            c.commit()
            bars_sqlite._committed(c)
            return out
        except BaseException:
            c.rollback()
            bars_sqlite._rolled_back(c)
            raise


def _swap(sym: str, tf: str, rows: Sequence, log=None) -> int:
    """Store `to` where the row is still exactly `frm`: rows = [(ts, frm, to)], each (o, h, l, c, v). One transaction per
    BATCH; `log(connection, ts list)` runs inside it, before the rows change. How many were."""
    from api.services import bars_sqlite
    sym, n = sym.upper(), 0
    for i in range(0, len(rows), BATCH):
        part = rows[i:i + BATCH]

        def work(c, part=part):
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
            return len(done)
        got = _txn(work)
        if got:
            bars_sqlite._track(((sym, tf),))
        n += got
        time.sleep(PAUSE_S)
    return n


def _not_left_alone(c, sym: str) -> None:
    """Raises Skip when the ticker is left alone, as seen inside the caller's own transaction."""
    if c.execute("SELECT 1 FROM vendor_check_leave WHERE ticker=?", (sym,)).fetchone():
        raise Skip("left alone")


def plan(sym: str, night: int, found: dict) -> int:
    """Record `found`, to be written once the packs hold it; what was planned of the ticker before is dropped. How many.
    Raises Skip when the ticker is left alone."""
    from api.services import bars_sqlite
    sym, at, rows = sym.upper(), time.time(), []
    for tf, bars in found.items():
        ok = {b["t"] for b in bars_sqlite._writable_bars(sym, tf, [dict(zip("tohlcv", (t, *new))) for t, _o, new in bars])[0]}
        rows += [(night, sym, tf, t, *old[1:6], *new, at) for t, old, new in bars if t in ok]

    def work(c):
        _not_left_alone(c, sym)
        c.execute("DELETE FROM vendor_check_bars WHERE ticker=? AND wrote IS NULL AND undone IS NULL", (sym,))
        c.executemany("INSERT OR REPLACE INTO vendor_check_bars VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL)", rows)
    _txn(work)
    return len(rows)


def _regular(t: int) -> bool:
    """Does the bar starting at `t` start in its day's regular session? (`ffseed.is_rth_bar`; bars-api never loads the
    packs' builder: rth_calendar.)"""
    from api.services import rth_calendar as cal
    d = datetime.fromtimestamp(t, _ET)
    return cal.RTH_OPEN_MIN <= d.hour * 60 + d.minute < cal.rth_close_min(int(d.strftime("%Y%m%d")))


def publish() -> bool:
    """The bars planned or written and not undone, for the worker's next packs: regular session, as `ffseed_known_wrong`
    reads them. Only a bar this store STILL HOLDS as listed: the wrong one while it is planned, the right one once written
    (one that something else has changed since says nothing any more); and nothing planned of a ticker left alone. A bar
    found twice is listed from each of its wrong forms to the last right one."""
    from api.services import bars_live_store as bls, bars_sqlite, data_sync
    from api.services.ffseed_known_wrong import FEED_KEY
    at, by, alone = time.time(), {}, left_alone()
    for tf, sym, t, wrote, *px in bars_sqlite._conn().execute(
            "SELECT tf, ticker, ts, wrote, o, h, l, c, v, o2, h2, l2, c2, v2 FROM vendor_check_bars WHERE undone IS NULL AND "
            "ts >= ? ORDER BY tf, ticker, ts, night", (int(at) - SPAN_DAYS * 86400,)).fetchall():
        if _regular(t):
            by.setdefault((tf, sym), {}).setdefault(t, []).append((wrote, px[:5], px[5:]))
    lines = [json.dumps({"at": at})]
    for (tf, sym), bars in by.items():
        held = bls._stored_rows(sym, tf, min(bars), max(bars) + 1)
        rows = []
        for t, got in bars.items():
            wrote, old, new = got[-1]
            if t not in held or list(held[t][1:6]) not in ([new] if wrote else [old, new]) or (wrote is None and sym in alone):
                continue
            rows += [[t, o[:4], new] for _w, o, _n in got if o != new]
        if rows:
            lines.append(f"{tf}\t{sym}\t{json.dumps(rows, separators=(',', ':'))}")
    ok = data_sync.put_bytes(FEED_KEY, gzip.compress("\n".join(lines).encode("ascii")), "application/gzip")
    _log.warning("[vendor-check] %d series %s for the device packs", len(lines) - 1, "published" if ok else "NOT published")
    return bool(ok)


def _planned() -> Optional[float]:
    """When the oldest bar still to be written was planned, or None."""
    from api.services import bars_sqlite
    try:
        return bars_sqlite._conn().execute(
            "SELECT MIN(planned) FROM vendor_check_bars WHERE wrote IS NULL AND undone IS NULL").fetchone()[0]
    except Exception:  # noqa: BLE001 - no table yet: nothing is planned
        return None


def _packs_hold() -> dict:
    """{timeframe: the time of the list its published pack was built with}; a timeframe not named: none, or not known."""
    from api.services import data_sync
    try:
        m = json.loads(data_sync.get_bytes(SEED_MANIFEST) or b"{}")
        return {tf: float(e["site_fixes"]) for tf, e in m["tfs"].items() if tf in TFS and e.get("site_fixes")}
    except Exception:  # noqa: BLE001 - not known: nothing is written
        return {}


def tick(clock=None) -> int:
    """Write the planned bars the packs now hold, if any. Called every minute, and between a run's tickers."""
    clock = clock or (lambda: datetime.now(_ET))
    if mode() != "on" or time.time() - _looked[0] < LOOK_S or _must_stop(clock()):
        return 0
    _looked[0] = time.time()
    n = write(_packs_hold(), lambda: _must_stop(clock())) if _planned() else 0
    if n:
        _log.warning("[vendor-check] %d bars written", n)
    return n


def write(held: dict, stop=lambda: False) -> int:
    """Write the bars the packs hold (planned by `held[timeframe]`), each only while it is still exactly as it was found
    (else it is dropped)."""
    from api.services import bars_sqlite, intraday_split_heal as ish
    todo: dict = {}
    for tf, at in sorted(held.items()):
        for sym, t, *px in bars_sqlite._conn().execute(
                "SELECT ticker, ts, o, h, l, c, v, o2, h2, l2, c2, v2 FROM vendor_check_bars WHERE wrote IS NULL AND undone IS "
                "NULL AND tf=? AND planned <= ? ORDER BY ticker, ts", (tf, at)).fetchall():
            todo.setdefault(sym, {}).setdefault(tf, []).append((t, tuple(px[:5]), tuple(px[5:])))
    n = 0
    for sym, by in sorted(todo.items()):
        if stop():
            break

        def log(c, done, sym=sym):
            _not_left_alone(c, sym)                      # (an undo may have taken the ticker meanwhile)
            c.executemany("UPDATE vendor_check_bars SET wrote=? WHERE ticker=? AND tf=? AND ts=? AND wrote IS NULL AND "
                          "undone IS NULL", [(time.time(), sym, tf, t) for t, _f, _t in done])
        try:
            for tf, rows in by.items():
                n += _swap(sym, tf, rows, log)
        except Skip:
            pass
        for tf in by:
            _drop("ticker=? AND tf=? AND planned <= ?", (sym, tf, held[tf]))
        ish._invalidate_served_caches(sym, sorted(by))
    return n


def _drop(where: str, args: Sequence) -> int:
    """Give up the planned bars `where` that were not written. How many."""
    return _txn(lambda c: c.execute(f"UPDATE vendor_check_bars SET undone=? WHERE wrote IS NULL AND undone IS NULL AND {where}",
                                    (time.time(), *args)).rowcount)


def drop(syms: Sequence[str] = ()) -> dict:
    """Drop what is planned (of `syms`, or of every ticker) and not yet written, and publish the list again. Nothing
    written is put back, and no ticker is left alone: the check may find the same bars again."""
    n = sum(_drop("ticker=?", (s.upper(),)) for s in syms) if syms else _drop("1", ())
    return {"dropped": n, "published": publish()}


def left_alone() -> set:
    from api.services import bars_sqlite
    try:
        return {r[0] for r in bars_sqlite._conn().execute("SELECT ticker FROM vendor_check_leave")}
    except Exception:  # noqa: BLE001 - no table yet: nobody asked
        return set()


def _mark(sql: str, syms: Sequence[str]) -> None:
    _txn(lambda c: c.executemany(sql, [(s.upper(),) for s in syms]))


def leave(syms: Sequence[str]) -> None:
    _mark(f"INSERT OR REPLACE INTO vendor_check_leave VALUES (?, {time.time()})", syms)


def resume(syms: Sequence[str]) -> None:
    _mark("DELETE FROM vendor_check_leave WHERE ticker=?", syms)


def undo(syms: Sequence[str] = ()) -> dict:
    """Put back every bar the check wrote (to `syms`, or to every ticker), newest night first, each only while it is still
    exactly as written; a bar written since is kept. What was planned is dropped, and the packs are told. LEAVES THOSE
    TICKERS ALONE from now on."""
    from api.services import bars_sqlite, intraday_split_heal as ish
    want = {s.upper() for s in syms}
    _mark("DELETE FROM vendor_check_leave WHERE ticker=?", ())          # (the tables exist)
    by, planned = {}, set()
    for wrote, night, sym, tf, ts, *px in bars_sqlite._conn().execute(
            "SELECT wrote, night, ticker, tf, ts, o, h, l, c, v, o2, h2, l2, c2, v2 FROM vendor_check_bars WHERE undone IS "
            "NULL ORDER BY night DESC, ticker, tf, ts").fetchall():
        if want and sym not in want:
            continue
        if wrote is None:
            planned.add(sym)
        else:
            by.setdefault((night, sym, tf), []).append((ts, tuple(px[5:]), tuple(px[:5])))
    out: dict = {"tickers": sorted({k[1] for k in by} | planned), "restored": 0, "kept": 0}
    leave(sorted(want | set(out["tickers"])))                             # first: a check running now passes them by
    for (night, sym, tf), rows in by.items():
        def log(c, done, key=(night, sym, tf), rows=rows):
            c.executemany("UPDATE vendor_check_bars SET undone=? WHERE night=? AND ticker=? AND tf=? AND ts=?",
                          [(time.time(), *key, t) for t, _f, _t in rows])
        n = _swap(sym, tf, rows, log)
        out["restored"] += n
        out["kept"] += len(rows) - n
    for sym in planned:
        _drop("ticker=?", (sym,))
    for sym in out["tickers"]:
        ish._invalidate_served_caches(sym, list(TFS))
    publish()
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


def _order(st: dict, night: int, since: int) -> list:
    """The tickers to check tonight: BARS_VENDOR_CHECK_FIRST's, then the longest unchecked, the charted universe before
    the rest."""
    from api.services import bars_live_store as bls, bars_night_fill as fill
    last, charted = st["checked"][mode()], set(bls._universe())
    ahead = {s.upper().replace(".", "-") for s in os.environ.get("BARS_VENDOR_CHECK_FIRST", "").replace(",", " ").split()}
    ours = fill.tickers(since)
    none = sorted(ahead - {s.upper() for s in ours})
    if none:
        _log.warning("[vendor-check] BARS_VENDOR_CHECK_FIRST: no such ticker with bars here: %s", ", ".join(none))
    todo = [s for s in ours if last.get(s, 0) < night]
    return sorted(todo, key=lambda s: (s not in ahead, s not in charted, last.get(s, 0), s))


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
    from api.services.log_redaction import redact
    clock = clock or (lambda: datetime.now(_ET))
    dry = mode() != "on"
    st = _open(night)
    st["attempts"] += 1
    st["last_at"] = time.time()
    _save(st)
    first, end = fill.windows(night)[0][0], fill.windows(night)[-1][1]
    _fresh(running=True, night=night)
    ended, errors = "done", 0
    named = (splits or fill.split_names)(datetime.fromtimestamp(end - SPAN_DAYS * 86400, _ET).date())
    work = _order(st, night, first) if named is not None else []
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
            found = check(sym, end, spent, odd)
            errors = 0
            _note_odd(sym, odd, end)
            if found:
                left = MAX_ROWS - st["rows"]
                n = sum(len(rows) for rows in found.values())
                if n > left:
                    found, n, why = _first(found, left), left, "the rest another night"
                _say(sym, found, dry)
                n = n if dry else plan(sym, night, found)
                st["rows"] += n
                _state["wrong_tickers"] += 1
                _state["wrong_bars"] += n
        except Skip as e:
            why = str(e)
        except Exception as e:  # noqa: BLE001 - not proven, or the store refused: nothing concluded, asked again
            errors += 1
            why = "failed"
            _log.info("[vendor-check] %s: %s", sym, redact(str(e)))
        st["calls"] += spent[0]
        _state["tickers"] += 1
        if why:
            _state["skipped"][why] = _state["skipped"].get(why, 0) + 1
        if why not in ("failed", "the rest another night"):
            st["checked"][mode()][sym] = night
        if _state["tickers"] % 50 == 0:
            _save(st)
        time.sleep(REST * (time.thread_time() - busy))
        tick(clock)
    if not dry and st["rows"]:
        publish()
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
    return status()


def status() -> dict:
    return dict(_state, mode=mode(), left_alone=sorted(left_alone()))


def _fresh(running: bool = False, night: Optional[int] = None) -> None:
    _state.update(running=running, night=night, ended=None, tickers=0, wrong_tickers=0, wrong_bars=0, skipped={},
                  odd={"tickers": 0, "bars": 0, "recent": 0})
    _looked[0] = 0.0


_reset_for_tests = _fresh


def _cli(argv: Sequence[str]) -> int:
    cmd, syms = (argv[0], list(argv[1:])) if argv else ("", [])
    if cmd == "undo" and syms:
        print(json.dumps(undo(() if syms == ["ALL"] else syms), indent=1))
    elif cmd == "drop" and syms:
        print(json.dumps(drop(() if syms == ["ALL"] else syms)))
    elif cmd in ("leave", "resume") and syms:
        (leave if cmd == "leave" else resume)(syms)
        print(json.dumps({"left_alone": sorted(left_alone())}))
    else:
        print("drop ALL | drop SYM ... | undo ALL | undo SYM ... | leave SYM ... | resume SYM ...")
        return 2
    return 0


if __name__ == "__main__":
    import sys
    raise SystemExit(_cli(sys.argv[1:]))
