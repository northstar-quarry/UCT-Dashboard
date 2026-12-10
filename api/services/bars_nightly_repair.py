"""THE NIGHTLY REPAIR OF THE STORED INTRADAY ROWS (2026-12-10, the ticker sweep: XYZ, GUTS, DRMA, TIZE, USIN, TRBF...).

Two kinds of wrong row were healed only when a member happened to ask for the ticker:

  1. A BUCKET THE LIVE FEED LOST. The universe feed writes every ticker's 5m rows, but the settle re-reads only the ones
     the tier COVERS (`bars_live_store._covered5`: inside cap_universe, and repaired since the last socket change). The
     rest, which are exactly the tickers whose gap was never repaired, were in no nightly pass at all, and a covered one
     is re-read for that one day only. On 2026-12-09 the feed's service restarted at 10:20 ET; at 22:47 ET the 10:20
     candle was still missing for tickers nobody had opened. (#4396 repairs the devices' minute frames, a different copy.)
  2. A ROW OF ANOTHER VENDOR. `bars_fetch.fetch_with_validation` used to store Yahoo's / FMP's bars in buckets Massive
     leaves empty (its docstring, MASSIVE IS THE VENDOR OF RECORD).

So each night, once the day is settled, every ticker holding 5m of that day is read ONCE from the vendor over its last
SESSIONS sessions: rows that differ materially are replaced (the settle's own rule, `bars_live_store._material`), the
15m / 30m / 60m re-derived from the corrected 5m, and the rows of kind 2 dropped.

⛔ WHAT MAY BE DELETED (`drop_foreign`), and why it never infers "no trade" from silence. Only a row that itself says
no share traded (volume 0), and only where the vendor's own fault-free, non-empty answer over that range holds no bar in
its bucket. Massive never makes such a bar: a bar needs a trade whose conditions update the last price
(`trade_conditions`), and its minute files hold no bar under one share (0 of 1,891,320 on 2026-12-08). A row WITH volume
the vendor lacks is left and counted: it may be a print the vendor publishes late (the settle's two-read rule).
Undo-logged in the delete's own transaction (`reseal_backfill._log_in_txn`, reason "night-volume-0").

Paced by the settle's token bucket; the leader only (the settle loop's); between a settled day and the next session's
04:00; resumable (a progress file per day). Off: BARS_NIGHTLY_REPAIR_ENABLED=0.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from datetime import datetime, timedelta
from typing import Optional
from zoneinfo import ZoneInfo

from api.services import bars_cpu_pin as _cpu_pin

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

#: trading sessions (the settled one included) each ticker is read back over
SESSIONS = max(1, int(os.environ.get("BARS_NIGHTLY_REPAIR_SESSIONS", "7")))
#: calendar days back a ticker the tier does not cover is read when it still holds rows of kind 2 (then 1..SESSIONS)
FOREIGN_DAYS = max(0, int(os.environ.get("BARS_NIGHTLY_REPAIR_FOREIGN_DAYS", "90")))
WORKERS = max(1, int(os.environ.get("BARS_NIGHTLY_REPAIR_WORKERS", "4")))
_DONE_FILE = "live_night_repair_done.json"
_COUNTS = ("tickers", "done", "silent", "failed", "split_basis", "rows_replaced", "rows_filled", "derived_rows",
           "rows_dropped", "rows_lacking_with_volume", "resumed_skipped")
_state: dict = {"running": False, "day": None, "ended": None, "started_at": None, "finished_at": None,
                **{k: 0 for k in _COUNTS}}
_lock = threading.Lock()


def enabled() -> bool:
    return os.environ.get("BARS_NIGHTLY_REPAIR_ENABLED", "1").strip() != "0"


def _bls():
    from api.services import bars_live_store
    return bars_live_store


# ---- kind 2: the rows of another vendor -------------------------------------------------------------------------

def foreign_rows(sym: str, tf: str, lo: int, hi: int, vendor: list) -> dict:
    """{ts: stored row} of (sym, tf) in [lo, hi) that carry no volume and whose bucket holds no bar of `vendor`, a
    fault-free answer at `tf` or finer over the whole of [lo, hi). Empty when the vendor answered nothing. READ-ONLY."""
    from api.services import bars_fetch, extended_session
    from api.services import reseal_backfill as rb
    if not vendor or not extended_session.applies(sym):
        return {}

    def bucket(t):
        return int(t) if tf in ("1", "5") else bars_fetch._derived_bucket_start(tf, int(t))
    held = {bucket(b["t"]) for b in vendor}
    return {t: r for t, r in _bls()._stored_rows(sym, tf, lo, hi).items()
            if int(r[5] or 0) == 0 and t not in held and extended_session.inside(t) and not rb._vendor_blind(t)}


def drop_foreign(sym: str, tfs, lo: int, hi: int, vendor: list, reason: str = "night-volume-0") -> dict:
    """Delete `foreign_rows` of each of `tfs`, undo-logged. {tf: rows deleted}."""
    from api.services import bars_sqlite
    from api.services import reseal_backfill as rb
    out = {}
    for tf in tfs:
        rows = foreign_rows(sym, tf, lo, hi, vendor)
        if rows:
            out[tf] = len(bars_sqlite.delete_rows_if_unchanged(
                sym, tf, rows, before_commit=lambda c, gone, _tf=tf, _r=rows: rb._log_in_txn(c, sym, _tf, _r, gone, reason)))
    return out


# ---- one ticker -------------------------------------------------------------------------------------------------

def _first_foreign(sym: str, since: int) -> Optional[int]:
    """The oldest stored 15m / 60m row with no volume since `since`, or None (two bounded index ranges)."""
    from api.services import bars_sqlite
    ts = [bars_sqlite._conn().execute("SELECT MIN(ts) FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND v=0",
                                      (sym, tf, int(since))).fetchone()[0] for tf in ("15", "60")]
    return min((int(t) for t in ts if t is not None), default=None)


def repair_one(sym: str, lo: int, hi: int, covered: bool) -> dict:
    """Read `sym`'s 5m of [lo, hi) from the vendor once and make the store agree with it (the module doc)."""
    from api.services import bars_sqlite, spike_repair
    from api.services import reseal_backfill as rb
    bls = _bls()
    if not covered and FOREIGN_DAYS:
        first = _first_foreign(sym, int(hi) - FOREIGN_DAYS * 86400)
        if first is not None and first < lo:
            day = datetime.fromtimestamp(first, _ET).replace(hour=0, minute=0, second=0, microsecond=0)
            lo = int(day.timestamp())
    bls._settle_take()
    checked = time.time()
    got = [b for b in bls._fetch(sym, 5, lo * 1000, hi * 1000 - 1) if lo <= int(b["t"]) < hi]   # raises on a fault
    if not got:
        return {"silent": 1}                  # nothing answered: nothing is concluded, every row stands
    stored = bls._stored_rows(sym, "5", lo, hi)
    vend = {int(b["t"]) for b in got}
    kept = spike_repair.repaired_keys(sym, "5", lo, hi)
    legacy = spike_repair.unrecorded_repair_days()
    diff = [b for b in got if bls._material(b, stored.get(int(b["t"]))) and int(b["t"]) not in kept
            and not (rb._ymd(b["t"]) in legacy and rb._repaired(b, stored.get(int(b["t"]))))]
    if rb.split_basis([(stored[int(b["t"])], b) for b in diff if int(b["t"]) in stored]):
        return {"split_basis": 1}             # another price basis: the split repair moves every tier together
    out = {"rows_filled": sum(1 for b in diff if int(b["t"]) not in stored), "rows_dropped": 0, "derived_rows": 0}
    out["rows_replaced"] = len(diff) - out["rows_filled"]
    if diff:
        bars_sqlite.put_bars(sym, "5", diff, checked_at=checked)
    # the 5m first: nothing is derived from a row that is about to go
    gone = foreign_rows(sym, "5", lo, hi, got)
    out["rows_dropped"] += sum(drop_foreign(sym, ("5",), lo, hi, got).values())
    touched = [int(b["t"]) for b in diff] + list(gone)
    if touched:
        d0 = datetime.fromtimestamp(min(touched), _ET).replace(hour=0, minute=0, second=0, microsecond=0)
        out["derived_rows"], _held, _clean = bls._settle_rederive(sym, max(lo, int(d0.timestamp())), hi, checked)
    out["rows_dropped"] += sum(drop_foreign(sym, ("15", "30", "60"), lo, hi, got).values())
    out["rows_lacking_with_volume"] = sum(1 for t, r in stored.items() if t not in vend and int(r[5] or 0) > 0)
    return out


# ---- the night -------------------------------------------------------------------------------------------------

def _path(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def _done_ymd() -> int:
    try:
        with open(_path(_DONE_FILE), encoding="utf-8") as f:
            return int(json.load(f).get("ymd") or 0)
    except (OSError, ValueError, AttributeError):
        return 0


def _progress(ymd: int) -> str:
    return _path(f"live_night_repair_{int(ymd)}.txt")


def _held(ymd: int) -> set:
    try:
        with open(_progress(ymd), encoding="utf-8") as f:
            return {line.strip() for line in f if line.strip()}
    except OSError:
        return set()


def _quiet_hours(now: datetime) -> bool:
    """Outside the extended session of a trading day and the settle's own start (04:00 to 20:30 ET, and the settle)."""
    from api.services import bars_fetch
    d = now.astimezone(_ET)
    if not bars_fetch._is_trading_day_ymd(d):
        return True
    bls = _bls()
    end = bars_fetch._ext_close_minutes(int(d.strftime("%Y%m%d"))) + bls.SETTLE_AFTER_CLOSE_MIN
    return not (4 * 60 <= d.hour * 60 + d.minute < end)


def due(now: datetime) -> Optional[int]:
    """The settled day to repair now, or None: off, already done, not settled yet, in the session, or the settle or a
    reseal is at work."""
    bls = _bls()
    if not (enabled() and bls.SETTLE_ENABLED and bls.enabled()):
        return None
    ymd = int(bls._settle.get("done_ymd") or 0)
    if not ymd or _done_ymd() >= ymd or not _quiet_hours(now) or bls._settle_due(now) or bls._reheal_busy():
        return None
    return ymd


def _window(ymd: int) -> tuple:
    """(start of the session SESSIONS back, end of `ymd`'s extended session)."""
    from api.services import bars_fetch
    d = datetime(ymd // 10000, ymd // 100 % 100, ymd % 100, 12, tzinfo=_ET)
    hi = int(bars_fetch._session_window(d, "eth")[1])
    left, first = SESSIONS - 1, d
    while left:
        d -= timedelta(days=1)
        if bars_fetch._is_trading_day_ymd(d):
            first, left = d, left - 1
    return int(bars_fetch._session_window(first, "eth")[0]), hi


def tickers(day_lo: int) -> list:
    """Every ticker holding a 5m row since `day_lo`, the covered ones first: two index seeks a ticker."""
    from api.services import bars_sqlite, extended_session
    bls = _bls()
    with bls._lock:
        cov = set(bls._covered5)
    held = [s for s in bars_sqlite.iter_tickers(bars_sqlite._conn())
            if extended_session.applies(s) and int(bars_sqlite.get_last_ts(s, "5") or 0) >= day_lo]
    return sorted((s, s in cov) for s in held if s in cov) + sorted((s, False) for s in held if s not in cov)


def run_night(ymd: int, clock=None) -> dict:
    """Repair the settled day `ymd`. Stops (and resumes on a later call) when the quiet hours end or a settle is due."""
    from api.services import bars_fetch
    bls = _bls()
    clock = clock or (lambda: datetime.now(_ET))
    lo, hi = _window(ymd)
    d = datetime(ymd // 10000, ymd // 100 % 100, ymd % 100, 12, tzinfo=_ET)
    work = tickers(int(bars_fetch._session_window(d, "eth")[0]))
    already = _held(ymd)
    counts = dict.fromkeys(_COUNTS, 0)
    counts["tickers"], counts["resumed_skipped"] = len(work), sum(1 for s, _c in work if s in already)
    work = [w for w in work if w[0] not in already]
    with _lock:
        _state.update(counts, running=True, day=ymd, ended=None, started_at=time.time(), finished_at=None)
    pos = [0]

    def stop() -> bool:
        now = clock()
        return not _quiet_hours(now) or bls._settle_due(now) or bls._reheal_busy() is not None

    def worker() -> None:
        while not stop():
            with _lock:
                if pos[0] >= len(work):
                    return
                sym, cov = work[pos[0]]
                pos[0] += 1
            try:
                got = repair_one(sym, lo, hi, cov)
                got["done"] = 0 if got.get("silent") else 1
            except Exception as e:  # noqa: BLE001 - one ticker's failure leaves its rows as they are
                from api.services.log_redaction import redact
                _log.info("[night-repair] %s failed: %s", sym, redact(str(e)))
                got = {"failed": 1}
            with _lock:
                for k, v in got.items():
                    counts[k] += int(v)
                _state.update(counts)
                if not got.get("failed"):      # a failed read is asked again by a resumed pass
                    try:
                        with open(_progress(ymd), "a", encoding="utf-8") as f:
                            f.write(sym + "\n")
                    except OSError:
                        pass
    threads = [threading.Thread(target=_cpu_pin.bg(worker), daemon=True, name=f"bars-night-repair-{i}")
               for i in range(min(WORKERS, max(1, len(work))))]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    ended = "done" if pos[0] >= len(work) else "stopped"
    if ended == "done":
        try:
            tmp = _path(_DONE_FILE) + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump({"ymd": ymd}, f)
            os.replace(tmp, _path(_DONE_FILE))
            os.remove(_progress(ymd))
        except OSError:
            pass
    with _lock:
        _state.update(counts, running=False, ended=ended, finished_at=time.time())
    _log.info("[night-repair] %s %s: %s", ymd, ended, counts)
    return dict(counts, ended=ended)


def status() -> dict:
    with _lock:
        return dict(_state, enabled=enabled(), done_ymd=_done_ymd())
