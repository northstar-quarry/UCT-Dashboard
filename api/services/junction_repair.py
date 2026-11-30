"""TARGETED vendor-replace of MIXED-BASIS junction wicks (2026-11-30): plan first, an approved digest, an undo.

🔴 THE DEFECT. Where a split's raw and adjusted rows meet, the store holds rows whose open/close/volume are on the
vendor's adjusted basis but whose HIGH or LOW kept the raw basis (a stream extreme folded over an adjusted bar):
SNDK 5m 2026-11-09 04:00 h 836.42 (vendor 104.55); SXTC 1m 10-22 11:04 l 0.048 (vendor 4.80). A read-only scan found
528 such rows in 45 series. The intraday split heal judges rows by their CLOSE, so it keeps them; `spike_repair`
re-aggregates from trades (raw basis before a split) within 30 days; the reconcile only walks forward from the seal.

⭐ THE RULE, per stored row: a CANDIDATE is a row whose high is over 1.5x max(open, close) or whose low is under
min(open, close) / 1.5 (a mixed-basis extreme, not a wick: a split factor is far beyond any real bar). It is planned
only when the vendor's ADJUSTED bar at the SAME key has a close within `CLOSE_TOL` (0.5%) of the stored close; then
the high and the low become the vendor's, clamped so the bar stays valid (h >= max(o, c), l <= min(o, c)). Open,
close and volume are never touched. A close mismatch is REFUSED and listed.

⭐ THE WRITE, one transaction per series, the heal's pattern: the exact pre-image (h, l) and post-image (h2, l2) of
every row go to `junction_repair_undo` FIRST; each UPDATE is compare-and-set on the planned pre-image (a row changed
since the plan is left and counted); history_rev moves once. `undo(ticker, tf)` restores by compare-and-set on the
post-image. Runs AFTER the intraday heal (so the rows around a junction are on one basis).

LEADER ONLY, one run at a time, background, a vendor rate token per read. A plan carries one digest per series;
`start(symbols, digests)` re-plans and writes only series whose fresh digest was approved.
"""
from __future__ import annotations

import hashlib
import json
import logging
import threading
import time
from datetime import date, datetime, timedelta
from typing import Optional, Sequence
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
TFS = ("1", "5", "15", "30", "60")
WICK_MULT = 1.5
CLOSE_TOL = 0.005
_UNDO_DDL = ("CREATE TABLE IF NOT EXISTS junction_repair_undo (ticker TEXT NOT NULL, tf TEXT NOT NULL, "
             "at_ms INTEGER NOT NULL, ts INTEGER NOT NULL, h REAL, l REAL, h2 REAL, l2 REAL, reverted INTEGER, "
             "PRIMARY KEY (ticker, tf, at_ms, ts)) WITHOUT ROWID")
_state: dict = {"plan": None, "run": None, "running": False}
_busy = threading.Lock()


def _day(ts: int) -> date:
    return datetime.fromtimestamp(int(ts), _ET).date()


def candidates(sym: str, tf: str) -> list:
    """[(ts, o, h, l, c)] stored rows with a mixed-basis extreme (one SQL pass, no vendor read)."""
    from api.services import bars_sqlite
    return bars_sqlite._conn().execute(
        "SELECT ts, o, h, l, c FROM ohlcv WHERE ticker=? AND tf=? AND o > 0 AND c > 0 AND l > 0 "
        "AND (h > ? * max(o, c) OR l * ? < min(o, c)) ORDER BY ts", (sym.upper(), tf, WICK_MULT, WICK_MULT)).fetchall()


def _vendor_rows(sym: str, tf: str, d: date) -> dict:
    from api.services import bars_fetch, reseal_backfill
    reseal_backfill._take()
    rows = bars_fetch._fetch_intraday_range(sym, tf, d.isoformat(), d.isoformat(), raise_errors=True)
    return {int(b["t"]): b for b in rows or ()}


def digest(sym: str, tf: str, rows: list) -> str:
    body = json.dumps([sym.upper(), tf, [[int(r[0]), r[1], r[2], r[3], r[4]] for r in rows]], separators=(",", ":"))
    return hashlib.sha1(body.encode()).hexdigest()[:16]


def plan_series(sym: str, tf: str, *, vendor=None) -> dict:
    """READ-ONLY: {"tf", "rev", "rows": [(ts, h_old, l_old, h_new, l_new)], "refused": [...], "digest"}."""
    from api.services import bars_sqlite
    sym = sym.upper()
    vendor = vendor or _vendor_rows
    out = {"tf": tf, "rev": int(bars_sqlite.series_meta(sym, tf).get("rev") or 0), "rows": [], "refused": []}
    cands = candidates(sym, tf)
    by_day: dict = {}
    for r in cands:
        by_day.setdefault(_day(r[0]), []).append(r)
    for d, rows in sorted(by_day.items()):
        try:
            v = vendor(sym, tf, d)
        except Exception as e:  # noqa: BLE001 - a failed read refuses the day, never guesses
            out["refused"] += [[int(r[0]), "vendor-error:" + type(e).__name__] for r in rows]
            continue
        for ts, o, h, l, c in rows:
            b = v.get(int(ts))
            if not b or not b.get("c"):
                out["refused"].append([int(ts), "vendor-lacks-key"])
                continue
            if abs(float(c) / float(b["c"]) - 1.0) > CLOSE_TOL:
                out["refused"].append([int(ts), "close-mismatch"])
                continue
            nh, nl = max(float(b["h"]), o, c), min(float(b["l"]), o, c)
            if nh != h or nl != l:
                out["rows"].append((int(ts), h, l, nh, nl))
    if out["rows"]:
        out["digest"] = digest(sym, tf, out["rows"])
    return out


def plan_symbol(sym: str, *, vendor=None, tfs: Sequence[str] = TFS) -> dict:
    return {"sym": sym.upper(), "tfs": {tf: plan_series(sym, tf, vendor=vendor) for tf in tfs}}


def apply_series(sym: str, tf: str, plan: dict) -> dict:
    """ONE transaction: rev check, undo pre/post-images first, compare-and-set UPDATEs, one history_rev bump."""
    from api.services import bars_sqlite
    sym = sym.upper()
    at_ms = int(time.time() * 1000)
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        if c.in_transaction:
            c.commit()
            bars_sqlite._committed(c)
        c.execute("BEGIN IMMEDIATE")
        try:
            if int(bars_sqlite.series_meta(sym, tf, _conn_override=c)["rev"]) != int(plan["rev"]):
                c.rollback()
                bars_sqlite._rolled_back(c)
                return {"status": "raced", "rows": 0}
            c.execute(_UNDO_DDL)
            c.executemany("INSERT INTO junction_repair_undo VALUES (?,?,?,?,?,?,?,?,NULL)",
                          [(sym, tf, at_ms, ts, h, l, nh, nl) for ts, h, l, nh, nl in plan["rows"]])
            n = skipped = 0
            for ts, h, l, nh, nl in plan["rows"]:
                cur = c.execute("UPDATE ohlcv SET h=?, l=? WHERE ticker=? AND tf=? AND ts=? AND h IS ? AND l IS ?",
                                (nh, nl, sym, tf, ts, h, l))
                if cur.rowcount:
                    n += 1
                else:
                    skipped += 1
            if n:
                bars_sqlite.bump_series_revs(c, [(sym, tf)], history=True, changed_from=None)
                bars_sqlite._stamp_txn(c, [(sym, tf)])
            c.commit()
            bars_sqlite._committed(c)
        except BaseException:
            c.rollback()
            bars_sqlite._rolled_back(c)
            raise
    return {"status": "applied", "rows": n, "skipped": skipped, "at_ms": at_ms}


def undo(sym: str, tf: str, at_ms: Optional[int] = None) -> dict:
    """Restore one repair (default: the newest not reverted) where the row still holds the post-image."""
    from api.services import bars_sqlite
    sym = sym.upper()
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        if c.in_transaction:
            c.commit()
            bars_sqlite._committed(c)
        c.execute("BEGIN IMMEDIATE")
        try:
            c.execute(_UNDO_DDL)
            if at_ms is None:
                at_ms = c.execute("SELECT MAX(at_ms) FROM junction_repair_undo WHERE ticker=? AND tf=? "
                                  "AND reverted IS NULL", (sym, tf)).fetchone()[0]
            if at_ms is None:
                c.rollback()
                bars_sqlite._rolled_back(c)
                return {"status": "nothing", "restored": 0, "skipped": 0}
            rows = c.execute("SELECT ts, h, l, h2, l2 FROM junction_repair_undo WHERE ticker=? AND tf=? AND at_ms=?",
                             (sym, tf, int(at_ms))).fetchall()
            n = 0
            for ts, h, l, h2, l2 in rows:
                n += c.execute("UPDATE ohlcv SET h=?, l=? WHERE ticker=? AND tf=? AND ts=? AND h IS ? AND l IS ?",
                               (h, l, sym, tf, ts, h2, l2)).rowcount or 0
            c.execute("UPDATE junction_repair_undo SET reverted=1 WHERE ticker=? AND tf=? AND at_ms=?",
                      (sym, tf, int(at_ms)))
            if n:
                bars_sqlite.bump_series_revs(c, [(sym, tf)], history=True, changed_from=None)
                bars_sqlite._stamp_txn(c, [(sym, tf)])
            c.commit()
            bars_sqlite._committed(c)
        except BaseException:
            c.rollback()
            bars_sqlite._rolled_back(c)
            raise
    return {"status": "reverted", "at_ms": int(at_ms), "restored": n, "skipped": len(rows) - n}


def plan(symbols: Sequence[str], *, plan_one=None) -> dict:
    plan_one = plan_one or plan_symbol
    per, tot = [], {"series": 0, "rows": 0, "refused": 0}
    for s in symbols:
        try:
            p = plan_one(s)
        except Exception as e:  # noqa: BLE001
            per.append({"sym": s.upper(), "error": type(e).__name__})
            continue
        for tf, e in p["tfs"].items():
            if e["rows"]:
                tot["series"] += 1
                tot["rows"] += len(e["rows"])
            tot["refused"] += len(e["refused"])
        per.append(p)
    return {"totals": tot, "symbols": per}


def run(symbols: Sequence[str], digests: Sequence[str], *, plan_one=None, apply=None) -> dict:
    from api.services import bars_api_roles
    bars_api_roles.leader_only("junction repair")
    plan_one, apply = plan_one or plan_symbol, apply or apply_series
    approved = {d for d in digests if d}
    res = {"written": [], "skipped": [], "refused": []}
    for s in symbols:
        p = plan_one(s)
        done = []
        for tf, e in p["tfs"].items():
            res["refused"] += [f"{p['sym']}:{tf}:{ts}:{why}" for ts, why in e["refused"]]
            if not e.get("digest"):
                continue
            if e["digest"] not in approved:
                res["skipped"].append(f"{p['sym']}:{tf}:not-approved-or-changed")
                continue
            r = apply(p["sym"], tf, e)
            res["written" if r["status"] == "applied" else "skipped"].append(
                f"{p['sym']}:{tf}:{r['status']}:{r.get('rows', 0)}:{r.get('at_ms')}")
            if r.get("rows"):
                done.append(tf)
        if done:
            try:
                from api.services import intraday_split_heal as _ish
                _ish._invalidate_served_caches(p["sym"], done)
            except Exception:  # noqa: BLE001
                pass
    _log.warning("[junction-repair] written=%s refused=%d", res["written"], len(res["refused"]))
    return res


def _background(name: str, fn) -> dict:
    from api.services import bars_api_roles
    from api.services import bars_cpu_pin as _cpu_pin
    bars_api_roles.leader_only("junction repair")
    if not _busy.acquire(blocking=False):
        return {"refused": "a plan or a run is in progress"}

    def _go():
        _state["running"] = True
        try:
            fn()
        except Exception as e:  # noqa: BLE001
            _state[name] = {"error": type(e).__name__}
        finally:
            _state["running"] = False
            _busy.release()
    threading.Thread(target=_cpu_pin.bg(_go), daemon=True, name=f"junction-repair-{name}").start()
    return {"started": name}


def start_plan(symbols: Sequence[str]) -> dict:
    if not symbols:
        return {"refused": "symbols= is required"}
    return _background("plan", lambda: _state.__setitem__("plan", plan(symbols)))


def start(symbols: Sequence[str], digests: Sequence[str]) -> dict:
    if not symbols or not digests:
        return {"refused": "symbols and digests are required (plan first)"}
    return _background("run", lambda: _state.__setitem__("run", run(symbols, digests)))


def status() -> dict:
    return dict(_state)


if __name__ == "__main__":
    import sys
    a = sys.argv[1:]
    if len(a) >= 3 and a[0] == "undo":
        print(json.dumps(undo(a[1], a[2], int(a[3]) if len(a) > 3 else None)))
    else:
        print("usage: python -m api.services.junction_repair undo TICKER TF [AT_MS]")
