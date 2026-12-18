"""THE DERIVE REGRADE (2026-12-18): a row the derive backfill made worse is put back as it was; the rest are kept.

WHY. BARS_DERIVE_FROM_BASE=1 ran from 2026-12-17 22:51Z to 2026-12-18 06:02Z. Its backfill (`bars_derive_backfill`,
night 20261217, tickers A..ADT) rewrote 201,700 15m / 30m / 60m rows, each logged (old and new) in
<DATA_DIR>/bars_derive_backfill_log.jsonl. Graded against Massive (1,089 sampled writes of the backfill and the hook),
about 3% got worse: bars-api's own 5m base carried its errors up into the bars made from it. Stray prints in thin
regular-hours buckets (SLGL 2026-09-14 / 09-15; ABLG 2026-06-22 09:30), an off-exchange print Massive's bars leave out
(FESM 5m 12-16 11:20, 878,722 shares; BDVL 545,142), a 5m volume above Massive's (SNDL 15m 12-16 14:45: 698,201 shares
where Massive's 5m and 15m hold 245,794). The vendor check (`bars_vendor_check`) writes Massive's bar over most of them,
but not all: it leaves a narrower wick on the same open and close (`wrong`), a whole ticker it does not judge (another
price basis, a correction, a split), and a bar past its span. This pass puts the row back where only the backfill made
it wrong. It is the scratchpad `derive_regrade.py` of 2026-12-18, run where the store is, with no shell on the pod.

THE JUDGE, per logged row (ticker, tf, start, old, new), one ticker's rows at a time: Massive's 5m over their span,
PROVEN complete (`bars_vendor_check._read`: `bars_night_fill.read_proven`, at the settle's vendor pace), the 15m / 30m /
60m made from it (`bars_vendor_check._made`: the store's resample, the 60m on the session grid whose last regular bar is
15:30-16:00), and Massive's NATIVE 15m with the 30m / 60m made from it: the vendor check's two answers. A bar is RIGHT
when the vendor check would leave it as it is against EITHER answer (`bars_vendor_check.mend`: nothing material by the
settle's measure, and a wick of ours shorter than Massive's is kept: bars-api keeps condition-32 and other pinned prints
out of high / low, `trade_conditions._HL_PINNED`). (An odd lot counts in a 5m and not in a 15m.)
  * new right                 -> kept (the backfill fixed the bar, or kept it right);
  * new wrong and old right   -> DEGRADED: `old` is put back, compare-and-set (only where the stored row is still exactly
                                 `new`), each row logged in `derive_regrade_log` INSIDE the write's own transaction;
  * both wrong                -> counted and left (the vendor check writes Massive's bar there);
  * Massive has no bar at the start / it lies in a half day's 13:01-16:00 ET (`bars_vendor_check._gaps`, rebuilt from
    trades Massive's bars do not hold: the 13:00 30m / 60m too) / the row was an insert / the stored row is no longer
    `new` (`moved`: written since) -> skipped, counted.
WHEN. At the start of each `bars_vendor_check.run` (bars-api's leader, its settle loop, 20:00-04:00 ET, after the settle
and the night fill), before any ticker of the check; it stops at `bars_vendor_check._must_stop` and after BUDGET_S
seconds a night (BARS_DERIVE_REGRADE_BUDGET_S, 1,800), and rests REST times its processor time after each ticker. It
RESUMES where it stopped (<DATA_DIR>/derive_regrade.json: the log's byte offset, per mode); a pass that reached the end of
the log is done and never runs again in that mode (dry, then "1"). A ticker whose read fails is named and left (the
vendor check's targeted pass reads every ticker of the same log).
THE SECOND SOURCE (2026-12-18): the rule's own undo log (<DATA_DIR>/bars_derive_hook_log.jsonl, `bars_fetch.DERIVE_HOOK_LOG`:
every write of the hook and `rederive_span`, the same line shape), judged the same way after the backfill's log is done,
from its own offset (`hook_offset`); it is never done (the hook appends while the switch is on), so each night reads what
was appended since. Its inserts are counted (`insert`) and left.
THE SWITCH: BARS_DERIVE_REGRADE = "0" (default: off) | "dry" (one line `[derive-regrade] (dry) {...}` a night: the counts
per class and timeframe and the first degraded rows; writes nothing) | "1" | "undo" (every row it put back, still exactly
as it left it, gets `new` back, once).
"""
from __future__ import annotations

import json
import logging
import os
import time
from datetime import datetime
from typing import Callable, Iterator, Optional
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
TFS = ("15", "30", "60")
BUDGET_S_DEFAULT = 1800.0
BREAKER = 10
EXAMPLES = 20
STATE_FILE = "derive_regrade.json"
_DDL = ("CREATE TABLE IF NOT EXISTS derive_regrade_log (ticker TEXT NOT NULL, tf TEXT NOT NULL, ts INTEGER NOT NULL, "
        "o REAL, h REAL, l REAL, c REAL, v INTEGER, o2 REAL, h2 REAL, l2 REAL, c2 REAL, v2 INTEGER, at REAL NOT NULL, "
        "undone REAL, PRIMARY KEY (ticker, tf, ts)) WITHOUT ROWID")
_COUNTS = ("tickers", "rows", "kept_right", "degraded", "both_wrong", "no_vendor", "halfday", "insert", "moved",
           "put_back", "raced", "failed")


def mode() -> str:
    """"off" (the default) | "dry" | "on" | "undo"."""
    v = os.environ.get("BARS_DERIVE_REGRADE", "0").strip().lower()
    if v == "undo":
        return "undo"
    return "on" if v in ("1", "on", "true", "yes") else "dry" if v == "dry" else "off"


def budget_s() -> float:
    try:
        return max(1.0, float(os.environ.get("BARS_DERIVE_REGRADE_BUDGET_S") or BUDGET_S_DEFAULT))
    except ValueError:
        return BUDGET_S_DEFAULT


def _path(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def _source() -> str:
    from api.services import bars_derive_backfill as bdb
    return bdb._path(bdb.LOG_FILE)


def _hook_source() -> str:
    """The rule's own undo log (`bars_fetch.DERIVE_HOOK_LOG`: the hook's and `rederive_span`'s writes), the second
    source: read from its own offset (`hook_offset`), never done (the hook appends to it while the switch is on)."""
    from api.services import bars_fetch
    return bars_fetch.derive_hook_log_path()


def _load() -> dict:
    try:
        with open(_path(STATE_FILE), encoding="utf-8") as f:
            st = json.load(f)
        return st if isinstance(st, dict) else {}
    except (OSError, ValueError):
        return {}


def _save(st: dict) -> None:
    p = _path(STATE_FILE)
    tmp = f"{p}.tmp.{os.getpid()}"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(st, f, sort_keys=True)
        os.replace(tmp, p)
    except OSError as e:
        _log.warning("[derive-regrade] the record could not be saved: %s", type(e).__name__)


def _fresh(how: str) -> dict:
    return {"mode": how, "offset": 0, "hook_offset": 0, "done": False, "nights": 0, "counts": {k: 0 for k in _COUNTS},
            "per_tf": {tf: {"degraded": 0, "both_wrong": 0, "kept_right": 0} for tf in TFS}, "failed": []}


def groups(path: str, offset: int = 0) -> Iterator[tuple]:
    """(ticker, [(tf, start, old or None, new)], the byte offset after them) of the log from `offset`: one ticker's
    CONSECUTIVE lines at a time (the backfill writes in ticker order). A line that cannot be read is passed over; a last
    line with no newline yet (the hook's log, being appended) is left for a later read."""
    try:
        f = open(path, "rb")
    except OSError:
        return
    with f:
        f.seek(int(offset))
        cur, rows, end = None, [], None
        while True:
            at = f.tell()
            line = f.readline()
            if not line:
                break
            if not line.endswith(b"\n"):
                end = at                         # a line still being appended (the hook's log): a later night reads it
                break
            try:
                sym, tf, t, old, new = json.loads(line)
                sym, tf = str(sym).upper(), str(tf)
                row = (tf, int(t), tuple(old) if old is not None else None, tuple(new))
            except (ValueError, TypeError):
                continue
            if cur is not None and sym != cur:
                yield cur, rows, at
                rows = []
            cur = sym
            if tf in TFS:
                rows.append(row)
        if cur is not None:
            yield cur, rows, end if end is not None else f.tell()


def right(ans: list, tf: str, t: int, row) -> Optional[bool]:
    """Is `row` (o, h, l, c, v) what the vendor check would leave as it is (`bars_vendor_check.mend`: nothing material,
    a shorter wick of ours kept) against either answer's bar at (tf, t)? None: neither has one."""
    from api.services import bars_vendor_check as vc
    bars = [a[tf][t] for a in ans if t in a.get(tf, {})]
    if not bars:
        return None
    return any(vc.mend(b, (t, *row)) is None for b in bars)


def _stored(sym: str, tf: str, t: int) -> Optional[tuple]:
    from api.services import bars_sqlite
    r = bars_sqlite._conn().execute("SELECT o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts=?",
                                    (sym, tf, int(t))).fetchone()
    return tuple(r) if r else None


def _put_back(sym: str, back: dict) -> int:
    """Store `old` where the row is still exactly `new`: back = {tf: [(ts, new, old)]}, each logged first. How many."""
    from api.services import bars_vendor_check as vc, intraday_split_heal as ish

    def log(c, done, tf):
        c.execute(_DDL)
        c.executemany("INSERT OR REPLACE INTO derive_regrade_log VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                      [(sym, tf, t, *new, *old, time.time()) for t, new, old in done])
    n = 0
    for tf in TFS:
        if back.get(tf):
            n += vc._swap(sym, tf, back[tf], lambda c, done, tf=tf: log(c, done, tf))
    ish._invalidate_served_caches(sym, sorted(back))
    return n


def grade(sym: str, rows: list, how: str, examples: list) -> dict:
    """One ticker's logged rows judged (module doc), and in "on" the degraded put back. Its counts."""
    from api.services import bars_vendor_check as vc
    got = {k: 0 for k in _COUNTS}
    got["tickers"], got["rows"] = 1, len(rows)
    got["per_tf"] = {tf: {"degraded": 0, "both_wrong": 0, "kept_right": 0} for tf in TFS}
    if not rows:
        return got
    lo = min(t for _tf, t, _o, _n in rows) - 86400
    hi = max(t for _tf, t, _o, _n in rows) + 2 * 86400
    spent = [0]
    five = vc._read(sym, lo, hi, 5, spent)
    ans = [vc._made(five), vc._made({}, vc._read(sym, lo, hi, 15, spent))] if five else []
    gaps = vc._gaps(lo, hi)
    back: dict = {}
    for tf, t, old, new in rows:
        if old is None:
            got["insert"] += 1
            continue
        if any(t < b and t + int(tf) * 60 > a for a, b in gaps):
            got["halfday"] += 1
            continue
        rn = right(ans, tf, t, new)
        if rn is None:
            got["no_vendor"] += 1
            continue
        if rn:
            k = "kept_right"
        else:
            k = "degraded" if right(ans, tf, t, old) else "both_wrong"
        got[k] += 1
        got["per_tf"][tf][k] += 1
        if k != "degraded":
            continue
        if len(examples) < EXAMPLES:
            v = next(a[tf][t] for a in ans if t in a.get(tf, {}))
            examples.append({"sym": sym, "tf": tf, "et": datetime.fromtimestamp(t, _ET).strftime("%Y-%m-%d %H:%M"),
                             "old": list(old), "new": list(new), "vendor": [v["o"], v["h"], v["l"], v["c"], int(v["v"])]})
        if _stored(sym, tf, t) != tuple(new):
            got["moved"] += 1
            continue
        back.setdefault(tf, []).append((t, tuple(new), tuple(old)))
    if how == "on" and back:
        n = _put_back(sym, back)
        want = sum(len(v) for v in back.values())
        got["put_back"], got["raced"] = n, want - n
    return got


def undo() -> dict:
    """Every row this pass put back, still exactly as it left it, gets `new` back; each once. Counts."""
    import sqlite3

    from api.services import bars_sqlite, bars_vendor_check as vc, intraday_split_heal as ish
    try:
        rows = bars_sqlite._conn().execute(
            "SELECT ticker, tf, ts, o, h, l, c, v, o2, h2, l2, c2, v2 FROM derive_regrade_log WHERE undone IS NULL "
            "ORDER BY ticker, tf, ts").fetchall()
    except sqlite3.OperationalError:                   # nothing was ever written
        return {"restored": 0, "kept": 0, "tickers": []}
    by: dict = {}
    for sym, tf, ts, *px in rows:
        by.setdefault((sym, tf), []).append((int(ts), tuple(px[5:]), tuple(px[:5])))
    out = {"restored": 0, "kept": 0, "tickers": sorted({k[0] for k in by})}
    for (sym, tf), rs in by.items():
        def log(c, done, key=(sym, tf), rs=rs):
            c.executemany("UPDATE derive_regrade_log SET undone=? WHERE ticker=? AND tf=? AND ts=?",
                          [(time.time(), *key, t) for t, _f, _t in rs])
        n = vc._swap(sym, tf, rs, log)
        out["restored"] += n
        out["kept"] += len(rs) - n
    for sym in out["tickers"]:
        ish._invalidate_served_caches(sym, list(TFS))
    return out


def _hook_left(st: dict) -> bool:
    """The rule's own log holds lines past this mode's `hook_offset` (or is a new log, shorter than it)."""
    try:
        n, off = os.path.getsize(_hook_source()), int(st.get("hook_offset") or 0)
    except OSError:
        return False
    return n > off or 0 < n < off


def run(night: int, clock: Optional[Callable[[], datetime]] = None) -> dict:
    """Tonight's share of the pass, from the saved offset (module doc). Its line, as a dict."""
    from api.services import bars_vendor_check as vc
    how = mode()
    if how == "off":
        return {"mode": how}
    clock = clock or (lambda: datetime.now(_ET))
    st = _load()
    if st.get("mode") != how:
        st = _fresh(how)
    if st.get("done") and (how == "undo" or not _hook_left(st)):
        return {"mode": how, "done": True}
    st["nights"] = int(st.get("nights") or 0) + 1
    tonight = {k: 0 for k in _COUNTS}
    per_tf = st["per_tf"]
    examples: list = []
    t0, ended, errors = time.monotonic(), "done", 0
    if how == "undo":
        out = undo()
        tonight["put_back"] = out["restored"]
        tonight["raced"] = out["kept"]
    else:
        # the backfill's log until it is done, then the rule's own (`_hook_source`: never done, its own offset)
        for path, key in ((_source(), "offset"), (_hook_source(), "hook_offset")):
            if key == "offset" and st.get("done"):
                continue
            try:
                if key == "hook_offset" and os.path.getsize(path) < int(st.get(key) or 0):
                    st[key] = 0                  # a new log (the old one undone, `bars_derive_backfill.undo`)
            except OSError:
                pass
            for sym, rows, nxt in groups(path, int(st.get(key) or 0)):
                if vc._must_stop(clock()):
                    ended = "out of time"
                    break
                if time.monotonic() - t0 >= budget_s():
                    ended = "tonight's seconds are spent"
                    break
                if errors >= BREAKER:
                    ended = "breaker"
                    break
                busy = time.thread_time()
                try:
                    got = grade(sym, rows, how, examples)
                    errors = 0
                except Exception as e:  # noqa: BLE001 - its rows are left as they are (the vendor check reads them too)
                    errors += 1
                    got = {"tickers": 1, "rows": len(rows), "failed": len(rows)}
                    st["failed"] = (st.get("failed") or []) + [sym]
                    _log.info("[derive-regrade] %s: %s", sym, vc._failure(e))
                for tf, by in (got.pop("per_tf", None) or {}).items():
                    for k, n in by.items():
                        per_tf[tf][k] += n
                for k, n in got.items():
                    tonight[k] += n
                    st["counts"][k] += n
                st[key] = nxt
                _save(st)
                time.sleep(vc.REST * (time.thread_time() - busy))
            if ended != "done":
                break
            if key == "offset":
                st["done"] = True                # the backfill's log is read to its end (the hook's never is)
    if ended == "done":
        st["done"] = True
    if how == "undo":
        for k in ("put_back", "raced"):
            st["counts"][k] += tonight[k]
    _save(st)
    res = {"mode": how, "night": int(night), "ended": ended, "done": bool(st["done"]), "offset": st.get("offset"),
           "hook_offset": st.get("hook_offset"),
           "tonight": tonight, "total": st["counts"], "per_tf": per_tf, "failed": (st.get("failed") or [])[:EXAMPLES],
           "degraded": examples, "seconds": round(time.monotonic() - t0, 1)}
    _log.warning("[derive-regrade]%s %s", "" if how == "on" else f" ({how})", json.dumps(res, sort_keys=True))
    return res


def status() -> dict:
    return {"mode": mode(), "budget_s": budget_s(), "pass": _load()}
