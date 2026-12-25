"""THE STREAM'S HALF TICKS ALREADY STORED ONE TICK LOW, put back at the vendor's grain (2026-12-24). OPERATOR TOOL, DRY FIRST.

WHY. bars-api stored every live AM minute through `bars_fetch._px` (Python's round of the binary double): a sub-dollar
half tick the stream carries (0.26335) went in ONE TICK LOW (0.2633) wherever its double lies just under the half, and
the 5m / 15m / 30m / 60m made of those minutes inherited it. The vendor's own aggregates (what the worker stores and the
device packs carry) hold it HALF UP (0.2634). `price_grain` WHY has the measurements; BARS_STREAM_PRICE_HALF_UP stops new
ones at the stream. This tool repairs the rows already stored, on bars-api's store (the worker's already is the vendor's).

WHAT. Per ticker, its stored 1m / 5m / 15m / 30m / 60m rows in [FROM, TO] (ET dates), read AS STORED, against the vendor's
bars over the same span read PROVEN complete (`bars_night_fill.read_proven`; an error, an empty or a partial answer changes
NOTHING; a bar the answer lacks is left alone), exactly as `intraday_precision_heal.vendor_series` reads them (1m from its
1m; 5m from its 5m, 15m / 30m / 60m made from that 5m as the store makes them). A FIELD is corrected ONLY when it is THIS
defect: the vendor's price is ONE tick above the stored one, and the half tick between them rounds to the stored price by
Python's round and to the vendor's by half up (`half_tick_low`). A ROW is touched only when each of its o / h / l / c is
the vendor's or such a field (anything else: `not_half_tick`, the row left whole), and the result is a possible bar. The
volume is never written. Left and counted, as the intraday heal leaves them: repair-held keys (`bars_regrain._held_keys`),
spike-repaired keys, unpriced rows, every row of a ticker whose split is pending.
THE WRITE (`apply` only): `intraday_precision_heal.apply_series` with the table `half_tick_undo` (bars.db): compare-and-
set per row, each row's pre- and post-image logged BEFORE its UPDATE in the same transaction, history_rev moved ONCE per
changed series (`changed_from` = its oldest changed key: every device holding it re-reads it). A ticker that fails
partway still drops the caches of every series it reached, and a series cut between its parts still moves its history
(`apply_series`). THE SERVED CACHES: this process's are dropped and the disk JSON every process shares is deleted
(`intraday_split_heal._invalidate_served_caches`); bars-api's own in-memory copy of a changed intraday payload is NOT
reachable from this process and lives out its `bars_fetch._CACHE_TTL` (5-10 s for 1m-60m), then the next read is the
store's. Devices re-read through history_rev, not through that cache.
UNDO: `python -m api.services.bars_half_tick_repair undo <run>` puts back every logged row still exactly as written (a
row written since is `kept`, reported, left in the log). A run id with no row in `half_tick_undo` is REFUSED, loudly
(exit 2, the runs it does hold listed): it is never a quiet {restored: 0}.

HOW (bars-api). It refuses, at the start and again before each ticker:
  * 04:00-20:00 ET, and any time before that night's settle is recorded (bars.db `live_settle_done`) or while it is due;
  * beside the server's night passes THAT IT CAN SEE. This runs in a process of its own, so it sees only what they
    record on disk (`server_busy`, the list is `_RECORDS`): a record of the night fill, vendor check, split run,
    intraday precision heal, regrain, junk remove, derive backfill, own wicks, 15m-from-5m, pack reconcile
    (progress / applied / adopted / done), one-writer install, daily precision heal, the settle's cut-day progress /
    resume files, the 1m retention, and the beats (`pass_beat`) of the half-day and spike backfills and the reseal
    backfill / cleanup, written in the last RECENT_S (900 s). A DRY record counts for a pass that reads the vendor (its
    dry run reads as much); only for a pass that reads none is a dry / off record not busy. Also: the night fill or
    the vendor check (on or dry) without the end of the settled night logged, a cut past day's settle waiting to
    resume, a split run due. A `_RECORDS` entry that no longer resolves REFUSES (the tool is out of date).
  * What it cannot see: a pass that writes no record and no beat (none known at this writing), and a pass between two
    records more than RECENT_S apart. Start it after the night's pack reconcile and vendor check have logged done.
    python -m api.services.bars_half_tick_repair dry   2026-12-01 2026-12-23 [TICKER ...]
    python -m api.services.bars_half_tick_repair apply 2026-12-01 2026-12-23 [TICKER ...]
    python -m api.services.bars_half_tick_repair undo  <run>
Without tickers: the tickers with a 1m / 5m row in the span whose newest close in it is under --max-price (1.0), lowest
first, at most --max-tickers (200). Vendor pages at the settle's pace (`bars_live_store._settle_take`), at most
--max-calls (2000). `dry` makes the same reads and prints the same counts and the TOP largest changes (each is one
tick, so the largest share of its price first: the lowest prices); it writes nothing. Run `dry` first and read it.
THE RUN ID is the minute a run STARTS (ET, YYYYMMDDHHMM): `apply` prints its own in its JSON (`run`), and that is the id
to undo. A dry's id is only the dry's: it logged nothing, and `undo` refuses it.
"""
from __future__ import annotations

import fnmatch
import importlib
import json
import logging
import os
import sys
import time
from datetime import date, datetime
from decimal import Decimal
from typing import Callable, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
UNDO_TABLE = "half_tick_undo"
TFS = ("1", "5", "15", "30", "60")
MAX_PRICE_DEFAULT = 1.0
MAX_TICKERS_DEFAULT = 200
MAX_CALLS_DEFAULT = 2000
TOP = 20
RECENT_S = 900.0
#: (what it is, module, the attribute naming its record, reads the vendor): the server's night passes that write bars.db
#: or read the vendor beside it, each saving a record (or a `pass_beat`) while it works and at its end. The attribute is
#: a file name, a {mode: file name} dict, or a path function of a day (`f(ymd)`: every day's file). Every entry must
#: resolve (`record_names`; tested): a renamed attribute refuses the run, never skips the check.
_RECORDS = (
    ("night fill", "bars_night_fill", "_STATE_FILE", True),
    ("vendor check", "bars_vendor_check", "_FILE", True),
    ("split run", "split_auto", "_FILE", True),
    ("precision heal", "intraday_precision_heal", "STATE_FILE", True),
    ("regrain", "bars_regrain", "STATE_FILE", False),
    ("junk remove", "bars_junk_remove", "STATE_FILE", True),
    ("derive backfill", "bars_derive_backfill", "STATE_FILE", False),
    ("own wicks", "bars_own_wicks", "_FILE", False),
    ("15m from 5m", "bars_15m_from_5m", "_FILE", False),
    ("pack reconcile", "pack_reconcile", "_PROGRESS_FILE", True),
    ("pack reconcile", "pack_reconcile", "_APPLIED_FILE", True),
    ("pack reconcile", "pack_reconcile", "_ADOPTED_FILE", True),
    ("pack reconcile", "pack_reconcile", "_DONE_FILE", True),
    ("one-writer install", "one_writer", "_INSTALL_FILE", True),
    ("one-writer install", "one_writer", "_ETH_INSTALL_FILE", True),
    ("one-writer install", "one_writer", "_INSTALL_DONE_FILE", True),
    ("one-writer install", "one_writer", "_INSTALLS_FILE", True),
    ("daily precision heal", "daily_precision_heal", "STATE_FILE", True),
    ("settle of a cut day", "bars_live_store", "_progress_path", True),
    ("settle of a cut day", "bars_live_store", "_resume_path", True),
    ("1m retention", "bars_live_store", "_RETAIN1_FILE", False),
    ("1m retention", "bars_live_store", "_RETAIN1_DRY_FILE", False),
    ("half-day backfill", "halfday_gap", "BEAT_FILE", True),
    ("spike backfill", "spike_repair", "BEAT_FILE", True),
    ("reseal backfill", "reseal_backfill", "BEAT_FILE", True),
    ("reseal cleanup", "reseal_cleanup", "BEAT_FILE", True),
)
_EPS = 1e-9
_HALF = Decimal("0.00005")
_COUNTS = ("tickers", "series", "rows", "fields", "written", "raced", "same", "not_half_tick", "vendor_lacks", "held",
           "unpriced", "inconsistent", "split_pending", "empty", "failed", "calls")


class _Spent(Exception):
    """The run's vendor calls are spent: the ticker being read is left whole."""


class _Partial(Exception):
    """A ticker failed AFTER some of its series were written: `got` / `changes` hold what was."""

    def __init__(self, got: dict, changes: list, cause: BaseException):
        super().__init__(f"{type(cause).__name__}: {cause}")
        self.got, self.changes = got, changes


def _record_mode(path: str) -> Optional[str]:
    try:
        with open(path, encoding="utf-8") as f:
            st = json.load(f)
    except (OSError, ValueError):
        return None
    if not isinstance(st, dict):
        return None
    if st.get("mode") is not None:
        return str(st["mode"])
    p = st.get("pass")                                    # split_auto: [pass, mode, list]
    return str(p[1]) if isinstance(p, list) and len(p) > 1 and p[1] is not None else None


class Unresolved(LookupError):
    """A `_RECORDS` entry names a module or attribute that is not there (renamed): the check would be vacuous."""


def record_names(mod: str, attr: str) -> List[str]:
    """The file names (fnmatch patterns for a day's files) entry (`mod`, `attr`) stands for. Raises Unresolved."""
    try:
        v = getattr(importlib.import_module(f"api.services.{mod}"), attr)
    except (ImportError, AttributeError) as e:
        raise Unresolved(f"{mod}.{attr}: {type(e).__name__}") from e
    if callable(v):                                       # a path function of a day: every day's file
        base = os.path.basename(str(v(0)))
        if "_0." not in base:
            raise Unresolved(f"{mod}.{attr}(0) = {base!r}: not a per-day name")
        names = [base.replace("_0.", "_*.", 1)]
    elif isinstance(v, dict):
        names = [str(x) for x in v.values()]
    else:
        names = [str(v)]
    if not names or not all(n and os.path.basename(n) == n for n in names):
        raise Unresolved(f"{mod}.{attr} = {v!r}: not file names")
    return names


def _files(d: str, pattern: str) -> List[str]:
    if not any(ch in pattern for ch in "*?["):
        return [os.path.join(d, pattern)]
    try:
        return [os.path.join(d, n) for n in os.listdir(d) if fnmatch.fnmatchcase(n, pattern)]
    except OSError:
        return []


def _cut_day_waiting(now: datetime) -> Optional[int]:
    """A past day whose settle was cut and that the loop will still resume (`bars_live_store.resume_cut_pass`)."""
    from api.services import bars_live_store as bls
    today = int(now.astimezone(_ET).strftime("%Y%m%d"))
    done = int(bls._settle.get("done_ymd") or 0)
    for ymd in bls._pending_progress_days():
        if ymd >= today or ymd == done:
            continue
        st = bls._resume_load(ymd)
        if not st.get("dead") and int(st.get("attempts") or 0) < bls.RESUME_MAX_ATTEMPTS:
            return ymd
    return None


def server_busy(now: datetime, wall: Callable[[], float] = time.time) -> Optional[str]:
    """Why the SERVER's night passes may be at work now, read from what they record on disk (this tool runs in a process
    of its own: their in-memory `running` flags are never this process's), or None."""
    from api.services import bars_night_fill as nf, bars_vendor_check as vc, split_auto
    from api.services import bars_live_store as bls
    d = os.environ.get("DATA_DIR", "/data")
    for label, mod, attr, vendor in _RECORDS:
        try:
            names = record_names(mod, attr)
        except Unresolved as e:
            return f"the record of the {label} does not resolve ({e}): this tool is out of date"
        for pattern in names:
            for p in _files(d, pattern):
                try:
                    age = wall() - os.path.getmtime(p)
                except OSError:
                    continue
                if age < RECENT_S and (_record_mode(p) != "off" if vendor else _record_mode(p) not in ("dry", "off")):
                    return f"the {label} wrote its record {int(max(0, age))} s ago: it may be at work"
    night = int(bls._settle.get("done_ymd") or 0)
    how = nf.mode()
    if night and how in ("on", "dry"):
        st = nf._load(night, how)
        if not st["done"] and st["attempts"] < nf.MAX_ATTEMPTS:
            return f"the night fill has not logged its end of {night}"
    how = vc.mode()
    if night and how in ("on", "dry"):
        st = vc._load()
        if [st.get("night"), st.get("mode")] != [night, how] or (
                not st.get("done") and int(st.get("attempts") or 0) < vc.MAX_ATTEMPTS):
            return f"the vendor check has not logged its end of {night}"
    cut = _cut_day_waiting(now)
    if cut:
        return f"the settle of the cut day {cut} is waiting to resume"
    if split_auto.pending(now):
        return "a split run is due"
    return None


def _busy(now: datetime) -> Optional[str]:
    from api.services import bars_vendor_check as vc
    if vc._must_stop(now):
        return "not in quiet hours (04:00-20:00 ET), or the night's settle is not recorded / due"
    return server_busy(now)


def _share(old: tuple, new: tuple) -> float:
    """The change's largest share of its price (one tick of a price: the lower, the larger)."""
    return max((abs(float(n) - float(o)) / float(o) for o, n in zip(old[:4], new[:4]) if float(o) > 0), default=0.0)


def half_tick_low(stored: float, vendor: float) -> bool:
    """`stored` is the vendor's price stored one tick low by Python's round of a half tick: the vendor's is one PRICE_DP
    tick above it, and the half tick between them rounds to `stored` by `round` and to `vendor` half up. PURE."""
    from api.services.price_grain import PRICE_DP, px_half_up
    s, v = float(stored), float(vendor)
    if not (0 < s < v) or abs((v - s) - 10 ** -PRICE_DP) > _EPS:
        return False
    h = float(Decimal(repr(s)) + _HALF)
    return round(h, PRICE_DP) == s and px_half_up(h) == v


def _consistent(o: float, h: float, l: float, c: float) -> bool:
    return h >= max(o, c) and l <= min(o, c) and l > 0


def plan_series(stored: Dict[int, tuple], vendor: Dict[int, tuple], held=frozenset()) -> Tuple[List[tuple], dict]:
    """([(ts, stored (o, h, l, c, v), repaired (o, h, l, c, v))], counts) of one series. PURE: `vendor` {ts: (o, h, l, c)},
    `held` the keys left alone."""
    counts = {k: 0 for k in ("rows", "fields", "same", "not_half_tick", "vendor_lacks", "held", "unpriced",
                             "inconsistent")}
    out = []
    for t in sorted(stored):
        s = stored[t]
        if t in held:
            counts["held"] += 1
            continue
        if any(x is None for x in s[:4]):
            counts["unpriced"] += 1
            continue
        v = vendor.get(t)
        if v is None:
            counts["vendor_lacks"] += 1
            continue
        new, moved, ours = [], 0, True
        for i in range(4):
            sv, vv = float(s[i]), float(v[i])
            if abs(sv - vv) <= _EPS:
                new.append(sv)
            elif half_tick_low(sv, vv):
                new.append(vv)
                moved += 1
            else:
                ours = False
                break
        if not ours:
            counts["not_half_tick"] += 1
            continue
        if not moved:
            counts["same"] += 1
            continue
        if not _consistent(*new):
            counts["inconsistent"] += 1
            continue
        counts["rows"] += 1
        counts["fields"] += moved
        out.append((t, tuple(s), (*new, s[4])))
    return out, counts


def span(lo_day: str, hi_day: str) -> Tuple[int, int]:
    """[FROM 00:00 ET, the day after TO 00:00 ET) as unix seconds."""
    a, b = date.fromisoformat(lo_day), date.fromisoformat(hi_day)
    if b < a:
        raise ValueError("TO is before FROM")
    lo = int(datetime(a.year, a.month, a.day, tzinfo=_ET).timestamp())
    hi = int(datetime(b.year, b.month, b.day, tzinfo=_ET).timestamp()) + 86400
    return lo, hi


def stored_rows(sym: str, tf: str, lo: int, hi: int) -> Dict[int, tuple]:
    """{ts: (o, h, l, c, v)} of the series' rows in [lo, hi), AS STORED (SQL of its own, never the read door)."""
    from api.services import bars_sqlite
    return {int(r[0]): tuple(r[1:6]) for r in bars_sqlite._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? ORDER BY ts",
        (sym.upper(), str(tf), int(lo), int(hi))).fetchall()}


def pick(lo: int, hi: int, max_price: float, max_tickers: int) -> List[str]:
    """Tickers with a 1m / 5m row in [lo, hi) whose newest close there is under `max_price`, lowest first."""
    from api.services import bars_regrain, bars_sqlite
    c = bars_sqlite._conn()
    keyed = []
    for sym in bars_regrain._tickers(""):
        px = None
        for tf in ("5", "1"):
            r = c.execute("SELECT c FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? ORDER BY ts DESC LIMIT 1",
                          (sym, tf, int(lo), int(hi))).fetchone()
            if r is not None and r[0] is not None:
                px = float(r[0])
                break
        if px is not None and 0 < px < float(max_price):
            keyed.append((px, sym))
    return [s for _p, s in sorted(keyed)][:max(0, int(max_tickers))]


def repair_ticker(sym: str, lo: int, hi: int, run_id: int, how: str, read: Callable, take: Callable,
                  pending: set) -> Tuple[dict, list]:
    """(counts, [(tf, ts, old, new)]) of one ticker. Raises when a vendor read is not proven (or `_Spent`): then nothing
    of it was written."""
    from api.services import bars_regrain, bars_sqlite, spike_repair, split_auto
    from api.services import intraday_precision_heal as ip
    from api.services import intraday_split_heal as ish
    got: Dict[str, int] = {"tickers": 1}
    sym = sym.upper()
    if split_auto._norm(sym) in pending:
        got["split_pending"] = 1
        return got, []
    stored = {tf: r for tf in TFS if (r := stored_rows(sym, tf, lo, hi))}
    if not stored:
        return got, []
    vendor = ip.vendor_series(sym, {tf: min(r) for tf, r in stored.items()}, hi, read, take)
    if not any(vendor.get(tf) for tf in stored):
        got["empty"] = 1
    changes, reached = [], []
    c = bars_sqlite._conn()
    try:
        for tf, rows in stored.items():
            held = bars_regrain._held_keys(c, sym, tf) | spike_repair.repaired_keys(sym, tf, lo, hi)
            plan, counts = plan_series(rows, vendor.get(tf) or {}, held)
            for k, v in counts.items():
                got[k] = got.get(k, 0) + v
            if not plan:
                continue
            if how == "apply":
                reached.append(tf)                       # before the write: a write cut partway may have committed parts
                w, r = ip.apply_series(sym, tf, run_id, plan, table=UNDO_TABLE)
                got["written"] = got.get("written", 0) + w
                got["raced"] = got.get("raced", 0) + r
            got["series"] = got.get("series", 0) + 1
            changes += [(tf, t, old, new) for t, old, new in plan]
    except Exception as e:  # noqa: BLE001 - re-raised: the ticker failed, what it wrote before stays counted
        part = getattr(e, "series_written", 0)            # committed by the series that raised (`apply_series`)
        if isinstance(part, int) and part > 0:
            got["written"] = got.get("written", 0) + part
        if got.get("written"):
            raise _Partial(got, changes, e) from e
        raise
    finally:
        if reached:
            ish._invalidate_served_caches(sym, reached)
    return got, changes


def run(lo_day: str, hi_day: str, how: str = "dry", symbols: Optional[List[str]] = None, *,
        max_price: float = MAX_PRICE_DEFAULT, max_tickers: int = MAX_TICKERS_DEFAULT, max_calls: int = MAX_CALLS_DEFAULT,
        clock: Optional[Callable[[], datetime]] = None, read: Optional[Callable] = None) -> dict:
    """One pass over [lo_day, hi_day]. `how`: "dry" (reads and plans, writes NOTHING) | "apply"."""
    from api.services import bars_api_roles, bars_live_store as bls, bars_regrain
    if how not in ("dry", "apply"):
        raise ValueError("how is dry or apply")
    bars_api_roles.leader_only("half-tick repair")
    clock = clock or (lambda: datetime.now(_ET))
    if bls._settle.get("done_ymd") is None:          # an operator's process: the night's settle as bars.db records it
        bls._load_settle_marker()
    why = _busy(clock())
    if why:
        return {"refused": why}
    if read is None:
        from api.services import bars_night_fill
        read = bars_night_fill.read_proven
    lo, hi = span(lo_day, hi_day)
    run_id = int(clock().strftime("%Y%m%d%H%M"))
    pending = bars_regrain._split_pending()
    if pending is None:
        return {"refused": "the split check's record is unreadable"}
    order = [s.upper() for s in symbols] if symbols else pick(lo, hi, max_price, max_tickers)
    total = {k: 0 for k in _COUNTS}
    per_tf = {tf: 0 for tf in TFS}
    top: list = []
    spent, ended, failed = [0], "done", []

    def take() -> None:
        if spent[0] >= max_calls:
            raise _Spent()
        bls._settle_take()
        spent[0] += 1
    t0 = time.monotonic()
    for sym in order:
        why = _busy(clock())
        if why:
            ended = f"stopped: {why}"
            break
        before = spent[0]
        try:
            got, changes = repair_ticker(sym, lo, hi, run_id, how, read, take, pending)
        except _Spent:
            ended = "the run's vendor calls are spent"
            break
        except _Partial as e:                            # written in part: that part counted, the ticker failed
            from api.services.log_redaction import redact
            _log.warning("[half-tick] %s written in part: %s", sym, redact(str(e)))
            got, changes = dict(e.got, failed=1), e.changes
            failed.append(sym)
        except Exception as e:  # noqa: BLE001 - not proven (or not written): nothing of it changed
            from api.services.log_redaction import redact
            _log.info("[half-tick] %s: %s", sym, redact(f"{type(e).__name__}: {e}"))
            got, changes = {"tickers": 1, "failed": 1}, []
            failed.append(sym)
        got["calls"] = spent[0] - before
        for k, v in got.items():
            total[k] = total.get(k, 0) + v
        for tf, t, old, new in changes:
            per_tf[tf] += 1
            top.append({"sym": sym, "tf": tf, "ts": int(t), "old": list(old[:4]), "new": list(new[:4]),
                        "pct": round(100 * _share(old, new), 4)})
    top = sorted(top, key=lambda x: (-x["pct"], x["sym"], x["tf"], x["ts"]))[:TOP]
    res = {"how": how, "run": run_id, "from": lo_day, "to": hi_day, "ended": ended, "tickers_asked": len(order),
           "total": total, "per_tf": per_tf, "failed": failed[:50], "seconds": round(time.monotonic() - t0, 1)}
    _log.warning("[half-tick]%s %s", "" if how == "apply" else " (dry)", json.dumps(res, sort_keys=True))
    return dict(res, top=top)


class UnknownRun(LookupError):
    """No row of the run is in the undo log: a wrong id (a dry's, a typo), never "nothing to put back"."""


def runs() -> List[int]:
    """The run ids the undo log holds, newest first."""
    import sqlite3

    from api.services import bars_sqlite as bs
    try:
        return [int(r[0]) for r in bs._conn().execute(f"SELECT DISTINCT night FROM {UNDO_TABLE} ORDER BY night DESC")]
    except sqlite3.OperationalError:                     # no run ever applied here: no table
        return []


def undo(run_id: int) -> dict:
    """Put back every row run `run_id` wrote on this store, each only while it is still exactly as written. Raises
    UnknownRun when the log holds no row of `run_id`."""
    from api.services import intraday_precision_heal as ip
    known = runs()
    if int(run_id) not in known:
        raise UnknownRun(f"no run {int(run_id)} in {UNDO_TABLE} (the runs it holds: {known[:10] or 'none'}); "
                         "undo takes the `run` an APPLY printed")
    return ip.undo(int(run_id), table=UNDO_TABLE, tag="half-tick")


def main(argv: Optional[List[str]] = None) -> int:  # pragma: no cover - the operator's door
    import argparse
    p = argparse.ArgumentParser(prog="python -m api.services.bars_half_tick_repair")
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("dry", "apply"):
        q = sub.add_parser(name)
        q.add_argument("frm")
        q.add_argument("to")
        q.add_argument("tickers", nargs="*")
        q.add_argument("--max-price", type=float, default=MAX_PRICE_DEFAULT)
        q.add_argument("--max-tickers", type=int, default=MAX_TICKERS_DEFAULT)
        q.add_argument("--max-calls", type=int, default=MAX_CALLS_DEFAULT)
    u = sub.add_parser("undo")
    u.add_argument("run", type=int)
    a = p.parse_args(argv)
    if a.cmd == "undo":
        try:
            print(json.dumps(undo(a.run)))
        except UnknownRun as e:
            print(f"REFUSED: {e}", file=sys.stderr)
            return 2
        return 0
    print(json.dumps(run(a.frm, a.to, a.cmd, a.tickers or None, max_price=a.max_price, max_tickers=a.max_tickers,
                         max_calls=a.max_calls), default=str))
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
