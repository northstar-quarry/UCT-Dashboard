"""TARGETED vendor-replace of MIXED-BASIS junction wicks (2026-11-30): plan first, an approved digest, an undo.

🔴 THE DEFECT. Where a split's raw and adjusted rows meet, the store holds rows whose open/close/volume are on the
vendor's adjusted basis but whose HIGH or LOW kept the raw basis (a stream extreme folded over an adjusted bar):
SNDK 5m 2026-11-09 04:00 h 836.42 (vendor 104.55); SXTC 1m 10-22 11:04 l 0.048 (vendor 4.80). A read-only scan found
528 such rows in 45 series. The intraday split heal judges rows by their CLOSE, so it keeps them; `spike_repair`
re-aggregates from trades (raw basis before a split) within 30 days; the reconcile only walks forward from the seal.

⭐ THE RULE (review of #3422). BASE TIERS ONLY (1m, 5m) from the vendor; 15/30/60 are RE-DERIVED from the repaired 5m
over the affected days (`reseal_backfill._apply_derived`, logged in `reseal_changes`); the vendor's 60m is never
compared with a session-aligned key. A CANDIDATE is a row whose own range exceeds 1.5x (max(o,h,l,c) > 1.5 x min). It is
planned only when the vendor's ADJUSTED bar at the same key has a close within `CLOSE_TOL` (0.5%). Then each of o, h, l
is replaced by the vendor's ONLY when it is off by a listed split factor (alone or compounded, 2%) or by more than 20%
(the APH shape: a raw OPEN beside an adjusted close is fixed too); v is replaced when off by a listed factor. A side of
a key `spike_repair` recorded (it cut that wick) moves ONLY by a listed split factor, never back to the vendor's wick.
The bar is clamped valid; the close is never touched. A close mismatch is refused and listed.
⚠️ KNOWN MISS: a split of 1.5x or less (3:2, 5:4) leaves a mixed bar inside the candidate threshold.

⭐ THE WRITE, one transaction per series, the heal's pattern: the exact pre-image (h, l) and post-image (h2, l2) of
every row go to `junction_repair_undo` FIRST; each UPDATE is compare-and-set on the planned pre-image (a row changed
since the plan is left and counted); history_rev moves once. `undo_run(ticker[, at_ms])` restores one run's base and derived rows by compare-and-set. Runs AFTER the intraday heal (so the rows around a junction are on one basis).

LEADER ONLY, one run at a time, background, a vendor rate token per read. A plan carries one digest per series;
`start(symbols, digests)` re-plans and writes only series whose fresh digest was approved.
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
import threading
import time
from datetime import date, datetime, timedelta
from typing import Optional, Sequence
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
TFS = ("1", "5", "15", "30", "60")
#: (review J3) only the base tiers are repaired from the vendor; 15/30/60 are RE-DERIVED from the repaired 5m
BASE_TFS = ("1", "5")
WICK_MULT = 1.5                      # a bar whose own range exceeds 50% is a mixed-basis candidate
CLOSE_TOL = 0.005
FIELD_TOL = 0.20                     # (J2) a field off the vendor's by more than this is on another basis
FACTOR_TOL = 0.02
#: KNOWN MISS: a split of 1.5x or less (3:2, 5:4) leaves a mixed bar inside WICK_MULT, so it is never a candidate.
_UNDO_DDL = ("CREATE TABLE IF NOT EXISTS junction_repair_undo (ticker TEXT NOT NULL, tf TEXT NOT NULL, "
             "at_ms INTEGER NOT NULL, ts INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v INTEGER, "
             "o2 REAL, h2 REAL, l2 REAL, c2 REAL, v2 INTEGER, reverted INTEGER, "
             "PRIMARY KEY (ticker, tf, at_ms, ts)) WITHOUT ROWID")
_state: dict = {"plan": None, "run": None, "running": False}
_busy = threading.Lock()


def _day(ts: int) -> date:
    return datetime.fromtimestamp(int(ts), _ET).date()


def _day_bounds(d: date) -> tuple:
    lo = int(datetime(d.year, d.month, d.day, tzinfo=_ET).timestamp())
    return lo, lo + 86400


def candidates(sym: str, tf: str) -> list:
    """[(ts, o, h, l, c, v)] stored rows whose own range exceeds WICK_MULT (one SQL pass, no vendor read)."""
    from api.services import bars_sqlite
    return bars_sqlite._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND o > 0 AND c > 0 AND l > 0 "
        "AND max(o, h, l, c) > ? * min(o, h, l, c) ORDER BY ts", (sym.upper(), tf, WICK_MULT)).fetchall()


def _vendor_rows(sym: str, tf: str, d: date) -> dict:
    from api.services import bars_fetch, reseal_backfill
    reseal_backfill._take()
    rows = bars_fetch._fetch_intraday_range(sym, tf, d.isoformat(), d.isoformat(), raise_errors=True)
    return {int(b["t"]): b for b in rows or ()}


def _split_factors(sym: str) -> list:
    """Every listed split's factor, alone and compounded, both directions (cache, then one metadata read)."""
    from api.services import bars_sanitize as _san
    try:
        meta = _san._meta_cached(sym) or _san._fetch_meta(sym)
    except Exception:  # noqa: BLE001
        meta = {}
    out, f = set(), 1.0
    for _d, r in sorted(meta.get("splits") or [], reverse=True):
        try:
            r = float(r)
        except (TypeError, ValueError):
            continue
        if not (math.isfinite(r) and r > 0):
            continue                             # a vendor row of 0: no basis move (and never a divisor)
        f *= r
        out.update({r, f})
    return sorted(out | {1.0 / x for x in out if x})


def digest(sym: str, plan: dict) -> str:
    body = json.dumps([sym.upper(), {tf: [[r[0]] + list(r[2]) for r in e["rows"]]
                                     for tf, e in sorted(plan["tfs"].items())}, plan["rederive_days"]],
                      separators=(",", ":"), default=str)
    return hashlib.sha1(body.encode()).hexdigest()[:16]


def _fix_row(row, b, factors, repaired: bool):
    """The post-image (o, h, l, c, v) of a candidate row against the vendor's adjusted bar b, or None."""
    ts, o, h, l, c, v = row
    new = {"o": o, "h": h, "l": l, "v": v}
    hit = False
    for f in ("o", "h", "l"):
        x, vx = float(new[f]), float(b[f])
        if not (vx > 0):
            continue
        q = x / vx
        by_factor = any(abs(q / k - 1.0) <= FACTOR_TOL for k in factors)
        if f in ("h", "l") and repaired:
            ok = by_factor                       # (J1) a spike-repaired side moves only by a listed split factor
        else:
            ok = by_factor or (bool(factors) and abs(q - 1.0) > FIELD_TOL)
        if ok:
            new[f] = vx
            hit = True
    if hit and b.get("v"):
        qv = float(v) / float(b["v"]) if b["v"] else 0
        if qv and any(abs(qv / k - 1.0) <= FACTOR_TOL for k in factors):
            new["v"] = int(round(float(b["v"])))
    if not hit:
        return None
    nh = max(new["h"], new["o"], c)
    nl = min(new["l"], new["o"], c)
    post = (new["o"], nh, nl, c, new["v"])
    return None if post == (o, h, l, c, v) else post


def plan_symbol(sym: str, *, vendor=None, factors=None, tfs: Sequence[str] = TFS) -> dict:
    """READ-ONLY: per base tf the rows to rewrite [(ts, pre, post)], refusals, and the days whose derived tiers are
    re-derived (any candidate in any tf, where the day holds 5m)."""
    from api.services import bars_sqlite, spike_repair
    sym = sym.upper()
    vendor = vendor or _vendor_rows
    factors = factors if factors is not None else _split_factors(sym)
    out = {"sym": sym, "tfs": {}, "rederive_days": [], "refused": []}
    if not factors:
        # (review of #3422, scope) a JUNCTION repair: a symbol with no listed split is never touched
        out["skipped"] = "no-listed-split"
        return out
    days = set()
    for tf in tfs:
        cands = candidates(sym, tf)
        if tf not in BASE_TFS:
            days.update(_day(r[0]) for r in cands)
            continue
        e = {"rev": int(bars_sqlite.series_meta(sym, tf).get("rev") or 0), "rows": []}
        by_day: dict = {}
        for r in cands:
            by_day.setdefault(_day(r[0]), []).append(r)
        for d, rows in sorted(by_day.items()):
            try:
                v = vendor(sym, tf, d)
            except Exception as ex:  # noqa: BLE001
                out["refused"] += [f"{tf}:{int(r[0])}:vendor-error:{type(ex).__name__}" for r in rows]
                continue
            rep = spike_repair.repaired_keys(sym, tf, *_day_bounds(d))
            for r in rows:
                b = v.get(int(r[0]))
                if not b or not b.get("c"):
                    out["refused"].append(f"{tf}:{int(r[0])}:vendor-lacks-key")
                    continue
                if abs(float(r[4]) / float(b["c"]) - 1.0) > CLOSE_TOL:
                    out["refused"].append(f"{tf}:{int(r[0])}:close-mismatch")
                    continue
                post = _fix_row(r, b, factors, int(r[0]) in rep)
                if post is not None:
                    e["rows"].append((int(r[0]), tuple(r[1:6]), post))
                    days.add(d)
        out["tfs"][tf] = e
    held = set()
    for d in days:
        if bars_sqlite._conn().execute("SELECT 1 FROM ohlcv WHERE ticker=? AND tf='5' AND ts>=? AND ts<? LIMIT 1",
                                       (sym, *_day_bounds(d))).fetchone():
            held.add(d.isoformat())
    out["rederive_days"] = sorted(held)
    out["no_base_days"] = sorted(d.isoformat() for d in days if d.isoformat() not in held)
    if any(e["rows"] for e in out["tfs"].values()) or out["rederive_days"]:
        out["digest"] = digest(sym, out)
    return out


def plan_series(sym: str, tf: str, *, vendor=None, factors=None) -> dict:
    return plan_symbol(sym, vendor=vendor, factors=factors, tfs=(tf,))["tfs"].get(tf, {"rows": []})


def apply_series(sym: str, tf: str, plan: dict, at_ms: Optional[int] = None) -> dict:
    """ONE transaction: rev check, full pre/post-images first, compare-and-set UPDATEs, one history_rev bump."""
    from api.services import bars_sqlite
    sym = sym.upper()
    at_ms = at_ms or int(time.time() * 1000)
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
            c.executemany("INSERT INTO junction_repair_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                          [(sym, tf, at_ms, ts, *pre, *post) for ts, pre, post in plan["rows"]])
            n = skipped = 0
            applied = []
            for ts, pre, post in plan["rows"]:
                cur = c.execute("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=? "
                                "AND o IS ? AND h IS ? AND l IS ? AND c IS ? AND v IS ?",
                                (*post, sym, tf, ts, *pre))
                if cur.rowcount:
                    n += 1
                    applied.append(ts)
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
    return {"status": "applied", "rows": n, "skipped": skipped, "at_ms": at_ms, "applied": applied}


def rederive(sym: str, days: Sequence[str], at_ms: Optional[int] = None) -> dict:
    """(J3, F1) Re-derive 15/30/60 from the (repaired) 5m over each day with THE derivation
    (`reseal_backfill._derive_plan`, one tf at a time over the tier below as it stands), logging every derived row's
    pre-image and post-image in `junction_repair_undo` under THIS run's `at_ms` FIRST (pre NULL = inserted, post NULL =
    deleted), so `undo_run` restores exactly this run's rows and never another writer's. The post-image is the row AS
    `put_bars` STORES IT (`bars_sqlite.stored_image`): a resample of a 5m held past the grain is written at the grain,
    and the undo's compare-and-set matches only what is held."""
    from api.services import bars_fetch, bars_sqlite
    from api.services import reseal_backfill as rb
    sym = sym.upper()
    at_ms = at_ms or int(time.time() * 1000)
    out = {"written": 0, "deleted": 0}
    for d in days:
        lo, hi = _day_bounds(date.fromisoformat(d))
        for tf in ("15", "30", "60"):
            p = rb._derive_plan(sym, lo, hi, rb._stored_base5(sym, lo, hi), []).get(tf)
            if p is None or not (p["write"] or p["delete"]):
                continue
            before = rb._bls()._stored_rows(sym, tf, bars_fetch._derived_bucket_start(tf, lo), hi)
            log = [(sym, tf, at_ms, int(b["t"]), *(tuple(before[int(b["t"])][1:6]) if int(b["t"]) in before
                                                    else (None,) * 5),
                    float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"])) for b in p["write"]]
            log += [(sym, tf, at_ms, int(t), *tuple(before[int(t)][1:6]), None, None, None, None, None)
                    for t in p["delete"] if int(t) in before]
            with bars_sqlite._WRITE_LOCK:
                c = bars_sqlite._conn()
                if c.in_transaction:
                    c.commit()
                    bars_sqlite._committed(c)
                c.execute("BEGIN IMMEDIATE")
                try:
                    c.execute(_UNDO_DDL)
                    c.executemany("INSERT OR REPLACE INTO junction_repair_undo VALUES "
                                  "(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)", log)
                    c.commit()
                    bars_sqlite._committed(c)
                except BaseException:
                    c.rollback()
                    bars_sqlite._rolled_back(c)
                    raise
            if p["write"]:
                bars_sqlite.put_bars(sym, tf, p["write"])
                out["written"] += len(p["write"])
            if p["delete"]:
                out["deleted"] += bars_sqlite.delete_rows(sym, tf, p["delete"])
    return out


def undo(sym: str, tf: str, at_ms: Optional[int] = None) -> dict:
    """Restore one base-tier repair (default: the newest not reverted) where each row still holds the post-image. The
    derived tiers it re-derived are restored with `reseal_backfill.restore_changes(sym, since=at_ms / 1000)`."""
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
            rows = c.execute("SELECT ts, o, h, l, c, v, o2, h2, l2, c2, v2 FROM junction_repair_undo "
                             "WHERE ticker=? AND tf=? AND at_ms=?", (sym, tf, int(at_ms))).fetchall()
            n = 0
            deleted = []
            for r in rows:
                if r[1] is None:                 # inserted by the run: delete it while it is still what we wrote
                    k = c.execute("DELETE FROM ohlcv WHERE ticker=? AND tf=? AND ts=? AND o IS ? AND h IS ? "
                                  "AND l IS ? AND c IS ? AND v IS ?", (sym, tf, r[0], *r[6:11])).rowcount or 0
                    n += k
                    if k:
                        deleted.append(int(r[0]))
                elif r[6] is None:               # deleted by the run: put it back where the key is still free
                    n += c.execute("INSERT OR IGNORE INTO ohlcv (ticker, tf, ts, o, h, l, c, v) "
                                   "VALUES (?,?,?,?,?,?,?,?)", (sym, tf, r[0], *r[1:6])).rowcount or 0
                else:
                    n += c.execute("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=? "
                                   "AND o IS ? AND h IS ? AND l IS ? AND c IS ? AND v IS ?",
                                   (*r[1:6], sym, tf, r[0], *r[6:11])).rowcount or 0
            c.execute("UPDATE junction_repair_undo SET reverted=1 WHERE ticker=? AND tf=? AND at_ms=?",
                      (sym, tf, int(at_ms)))
            if deleted:
                # (review N1 of #3422) a removed key: delete_rows' semantics, so a seal never claims it
                bars_sqlite.bump_series_revs(c, [(sym, tf)], deleted=True, deleted_from=min(deleted),
                                             history=True, changed_from=None)
                bars_sqlite._stamp_txn(c, [(sym, tf)])
            elif n:
                bars_sqlite.bump_series_revs(c, [(sym, tf)], history=True, changed_from=None)
                bars_sqlite._stamp_txn(c, [(sym, tf)])
            c.commit()
            bars_sqlite._committed(c)
        except BaseException:
            c.rollback()
            bars_sqlite._rolled_back(c)
            raise
    return {"status": "reverted", "at_ms": int(at_ms), "restored": n, "skipped": len(rows) - n}


def undo_run(sym: str, at_ms: Optional[int] = None) -> dict:
    """Restore ONE run (default: the symbol's newest not reverted): its base AND derived rows, each only where it still
    holds what the run wrote."""
    from api.services import bars_sqlite
    sym = sym.upper()
    try:
        if at_ms is None:
            at_ms = bars_sqlite._conn().execute("SELECT MAX(at_ms) FROM junction_repair_undo WHERE ticker=? "
                                                "AND reverted IS NULL", (sym,)).fetchone()[0]
        tfs = [r[0] for r in bars_sqlite._conn().execute(
            "SELECT DISTINCT tf FROM junction_repair_undo WHERE ticker=? AND at_ms=?", (sym, int(at_ms or 0)))]
    except Exception:  # noqa: BLE001 - no table: nothing was ever written
        tfs = []
    if at_ms is None or not tfs:
        return {"status": "nothing"}
    return {"status": "reverted", "at_ms": int(at_ms), "by_tf": {tf: undo(sym, tf, int(at_ms)) for tf in tfs}}


def plan(symbols: Sequence[str], *, plan_one=None) -> dict:
    plan_one = plan_one or plan_symbol
    per, tot = [], {"symbols": 0, "rows": {}, "rederive_days": 0, "refused": 0}
    for s_ in symbols:
        try:
            p = plan_one(s_)
        except Exception as e:  # noqa: BLE001
            per.append({"sym": s_.upper(), "error": type(e).__name__})
            continue
        if p.get("digest"):
            tot["symbols"] += 1
        for tf, e in p["tfs"].items():
            tot["rows"][tf] = tot["rows"].get(tf, 0) + len(e["rows"])
        tot["rederive_days"] += len(p["rederive_days"])
        tot["refused"] += len(p["refused"])
        per.append(p)
    return {"totals": tot, "symbols": per}


def run(symbols: Sequence[str], digests: Sequence[str], *, plan_one=None, apply=None, derive=None) -> dict:
    """WRITE: re-plan each symbol; only an approved digest is written (base tiers, then the derived re-derivation)."""
    from api.services import bars_api_roles
    bars_api_roles.leader_only("junction repair")
    plan_one, apply, derive = plan_one or plan_symbol, apply or apply_series, derive or rederive
    approved = {d for d in digests if d}
    res = {"written": [], "skipped": [], "refused": []}
    for s_ in symbols:
        p = plan_one(s_)
        res["refused"] += [f"{p['sym']}:{x}" for x in p["refused"]]
        if not p.get("digest"):
            continue
        if p["digest"] not in approved:
            res["skipped"].append(f"{p['sym']}:not-approved-or-changed")
            continue
        at_ms = int(time.time() * 1000)
        done = []
        applied5 = set()
        for tf, e in p["tfs"].items():
            if not e["rows"]:
                continue
            r = apply(p["sym"], tf, e, at_ms)
            res["written" if r["status"] == "applied" else "skipped"].append(
                f"{p['sym']}:{tf}:{r['status']}:{r.get('rows', 0)}:{at_ms}")
            if r.get("rows"):
                done.append(tf)
            if tf == "5":
                applied5.update(_day(t).isoformat() for t in r.get("applied") or ())
        # (F2) a day whose planned 5m rows were NOT applied (raced, changed since) is not re-derived; a day with no
        # planned 5m row (a derived-only defect) is
        planned5 = {_day(r[0]).isoformat() for r in p["tfs"].get("5", {}).get("rows", [])}
        days = [d for d in p["rederive_days"] if d not in planned5 or d in applied5]
        if days:
            dr = derive(p["sym"], days, at_ms)
            res["written"].append(f"{p['sym']}:derived:{dr}:{at_ms}")
            done += ["15", "30", "60"]
        if done:
            try:
                from api.services import intraday_split_heal as _ish
                _ish._invalidate_served_caches(p["sym"], sorted(set(done)))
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
    if len(a) >= 2 and a[0] == "undo":
        print(json.dumps(undo_run(a[1], int(a[2]) if len(a) > 2 else None)))
    else:
        print("usage: python -m api.services.junction_repair undo TICKER [AT_MS]   (base and derived rows of one run)")
