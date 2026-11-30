"""THE INTRADAY SPLIT REPAIR: every held intraday tier of a split name moved onto the vendor's ADJUSTED basis (2026-11-30).

WHY. Intraday rows are written on the basis of their own day; before a split's ex-date "raw" and "adjusted" are the same
numbers. When the split executes, nothing rebased the stored intraday (`bars_split_repair` covers D/W/M only: "intraday
rows are not back-adjusted"). A tier the read path later refetched from the vendor (adjusted=true) came back adjusted;
the others stayed raw. Found by the full reconcile plan: SNDK (1:8, executed 2026-11-20) held its 1m raw through 11-19
(an 8x price cliff on members' 1m chart) while 5m..60m and D were adjusted; SSG (2:1, 2026-11-19) held 1m, 5m, 30m and
60m raw while 15m and D were adjusted.

WHAT. For a split (ticker, execution date, split_from -> split_to; raw price = adjusted x split_to / split_from), per held
intraday tf (1m, 5m, 15m, 30m, 60m), the stored rows BEFORE the execution date's session, judged ONE ET DAY AT A TIME
against the vendor's adjusted read of that tf: a day whose stored / vendor close ratio sits at the split's factor (within
0.5%, the median over the day's shared keys) is RAW and is rebased: each key the vendor holds takes the vendor's adjusted
bar; a key only the store holds (a stream print) is scaled (prices / f, volume x f). A day already on the adjusted basis
is left alone. Every changed row is logged first to the reseal undo log (`reseal_backfill._log_changes`, reason
`split-repair`), so it can be restored. Each tier is read from the vendor on its own tf, so every tier ends on the
vendor's adjusted aggregates and they agree.

WHEN. `plan()` is READ-ONLY (one vendor read per held tf per split symbol, the reseal backfill's pacing): per symbol and
tf, the raw days and rows. `start(limit)` runs it (the canary: a limit) in the background, leader-only. And the settle
calls `run_recent(day)` for splits executed since the previous session (BARS_LIVE_INTRADAY_SPLIT_REPAIR, default OFF
until armed), so a future split rebases every held tier on its next settle.
"""
from __future__ import annotations

import logging
import os
import statistics
import threading
import time
from datetime import date, datetime, timedelta
from typing import Optional
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
TFS = ("1", "5", "15", "30", "60")
#: how far back a split can still have left raw intraday rows (the store's deepest intraday reach)
WINDOW_DAYS = int(os.environ.get("INTRADAY_SPLIT_REPAIR_WINDOW_DAYS", "730"))
RAW_TOL = 0.005

_status: dict = {"running": False, "started_at": None, "finished_at": None, "done": 0, "total": 0,
                 "rebased_rows": 0, "symbols_changed": 0, "failed": 0, "last": None}
_plan: dict = {"plan": None, "running": False, "started_at": None, "finished_at": None}
_lock = threading.Lock()


def splits(from_iso: str, to_iso: str) -> list:
    """[(ticker, execution date, factor raw / adjusted)] from the vendor's reference feed. RAISES when the vendor could
    not give the whole answer (never read as "no split")."""
    from api.services import reference_corp_actions as rca
    out = []
    for r in rca.fetch_confirmed_splits_strict(from_iso, to_iso):
        try:
            f = float(r["split_to"]) / float(r["split_from"])
            d = date.fromisoformat(str(r["execution_date"])[:10])
        except Exception:  # noqa: BLE001 - an unreadable row is skipped
            continue
        if f > 0 and abs(f - 1.0) > 1e-9:
            out.append((str(r["ticker"]).upper(), d, f))
    return out


def _day(t) -> str:
    return datetime.fromtimestamp(int(t), _ET).strftime("%Y-%m-%d")


def assess(sym: str, ex: date, f: float, tf: str, read=None) -> dict:
    """READ-ONLY: `sym`'s `tf` rows before `ex`'s session, day by day against the vendor's adjusted read.
    {raw_days, replace: [vendor bars], scale: {ts: scaled bar}, stored}. `read(sym, tf, lo, hi)` -> vendor bars."""
    from api.services import bars_live_store as bls
    hi = int(datetime(ex.year, ex.month, ex.day, tzinfo=_ET).timestamp())
    lo = hi - WINDOW_DAYS * 86400
    stored = bls._stored_rows(sym, tf, lo, hi)
    out = {"raw_days": [], "replace": [], "scale": {}, "stored": stored}
    if not stored:
        return out
    lo = min(stored)
    got = {int(b["t"]): b for b in (read or _read)(sym, tf, lo, hi)}
    by_day: dict = {}
    for t, r in stored.items():
        by_day.setdefault(_day(t), []).append(t)
    for d, keys in sorted(by_day.items()):
        ratios = [float(stored[t][4]) / float(got[t]["c"]) for t in keys
                  if t in got and stored[t][4] and got[t]["c"]]
        if not ratios or abs(statistics.median(ratios) / f - 1.0) > RAW_TOL:
            continue                                   # adjusted already (or nothing to judge it by): left alone
        out["raw_days"].append(d)
        for t in keys:
            if t in got:
                out["replace"].append(got[t])
            else:
                r = stored[t]
                out["scale"][t] = {"t": t, "o": r[1] / f, "h": r[2] / f, "l": r[3] / f, "c": r[4] / f,
                                   "v": int(round((r[5] or 0) * f))}
    return out


def _read(sym: str, tf: str, lo: int, hi: int) -> list:
    """The vendor's adjusted `tf` bars of [lo, hi), paced like the reseal backfill, raising on a fault."""
    from api.services import bars_live_store as bls
    from api.services import reseal_backfill as rb
    rb._take()
    bls._settle_take()
    return [b for b in bls._fetch(sym, int(tf), lo * 1000, hi * 1000 - 1) if lo <= int(b["t"]) < hi]


def repair(sym: str, ex: date, f: float, read=None) -> dict:
    """Rebase every held intraday tier of `sym` (the module doc). {tf: rows rebased}. Raises on a vendor fault (that
    tier is left as it was: each tf is written only after its own whole read)."""
    from api.services import bars_sqlite
    from api.services import reseal_backfill as rb
    out = {}
    for tf in TFS:
        a = assess(sym, ex, f, tf, read)
        rows = list(a["replace"]) + list(a["scale"].values())
        if not rows:
            continue
        rb._log_changes(sym, tf, a["stored"], [int(b["t"]) for b in rows], "split-repair")
        bars_sqlite.put_bars(sym, tf, rows, checked_at=time.time())
        out[tf] = len(rows)
    return out


def _held(sym: str) -> bool:
    from api.services import bars_sqlite
    try:
        return bars_sqlite._conn().execute("SELECT 1 FROM ohlcv WHERE ticker=? AND tf IN ('1','5','15','30','60') "
                                           "LIMIT 1", (sym.upper(),)).fetchone() is not None
    except Exception:  # noqa: BLE001
        return False


def _work(today: Optional[date] = None) -> list:
    t = today or datetime.now(_ET).date()
    return [s for s in splits((t - timedelta(days=WINDOW_DAYS)).isoformat(), t.isoformat()) if _held(s[0])]


def plan(limit: Optional[int] = None, today: Optional[date] = None) -> dict:
    """READ-ONLY: per split symbol and held tf, the raw days and rows a run would rebase."""
    per, totals = [], {"symbols": 0, "symbols_raw": 0, "rows": 0, "by_tf": {}, "failed": 0}
    for sym, ex, f in _work(today)[: limit or None]:
        totals["symbols"] += 1
        row = {"sym": sym, "ex": ex.isoformat(), "factor": f, "tfs": {}}
        try:
            for tf in TFS:
                a = assess(sym, ex, f, tf)
                n = len(a["replace"]) + len(a["scale"])
                if n:
                    row["tfs"][tf] = {"raw_days": len(a["raw_days"]), "rows": n, "stream_only": len(a["scale"]),
                                      "first": a["raw_days"][0], "last": a["raw_days"][-1]}
                    totals["rows"] += n
                    totals["by_tf"][tf] = totals["by_tf"].get(tf, 0) + n
        except Exception as e:  # noqa: BLE001
            totals["failed"] += 1
            row["error"] = type(e).__name__
        if row["tfs"]:
            totals["symbols_raw"] += 1
            per.append(row)
    return {"totals": totals, "symbols": per}


def run(limit: Optional[int] = None, today: Optional[date] = None) -> dict:
    from api.services import bars_api_roles
    bars_api_roles.leader_only("intraday split repair")
    if not _lock.acquire(blocking=False):
        return dict(_status, refused="already running")
    try:
        work = _work(today)[: limit or None]
        _status.update(running=True, started_at=time.time(), finished_at=None, done=0, total=len(work),
                       rebased_rows=0, symbols_changed=0, failed=0, last=None)
        for sym, ex, f in work:
            try:
                got = repair(sym, ex, f)
                if got:
                    _status["symbols_changed"] += 1
                    _status["rebased_rows"] += sum(got.values())
            except Exception as e:  # noqa: BLE001 - one symbol's fault is counted, never the run's end
                _status["failed"] += 1
                _log.warning("[split-repair] %s failed: %s", sym, type(e).__name__)
            _status["done"] += 1
            _status["last"] = sym
        return dict(_status)
    finally:
        _status.update(running=False, finished_at=time.time())
        _lock.release()


def run_recent(d: date) -> dict:
    """The settle's hook: the splits executed since the previous session, repaired now (a future split rebases every
    held intraday tier on its next settle)."""
    out = {"symbols": 0, "rows": 0, "failed": 0}
    for sym, ex, f in splits((d - timedelta(days=7)).isoformat(), d.isoformat()):
        if not _held(sym):
            continue
        out["symbols"] += 1
        try:
            out["rows"] += sum(repair(sym, ex, f).values())
        except Exception:  # noqa: BLE001
            out["failed"] += 1
    return out


def start_plan(limit: Optional[int] = None) -> dict:
    from api.services import bars_api_roles
    from api.services import bars_cpu_pin as _cpu_pin
    bars_api_roles.leader_only("intraday split repair plan")
    if _plan["running"] or _status.get("running"):
        return {"refused": "a plan or a run is in progress"}

    def _go():
        _plan.update(running=True, started_at=time.time(), finished_at=None)
        try:
            _plan["plan"] = plan(limit=limit)
        except Exception as e:  # noqa: BLE001
            _plan["plan"] = {"error": type(e).__name__}
        finally:
            _plan.update(running=False, finished_at=time.time())
    threading.Thread(target=_cpu_pin.bg(_go), daemon=True, name="intraday-split-plan").start()
    return {"planning": True}


def start(limit: Optional[int] = None) -> dict:
    from api.services import bars_api_roles
    from api.services import bars_cpu_pin as _cpu_pin
    bars_api_roles.leader_only("intraday split repair")
    if _status.get("running"):
        return dict(_status, refused="already running")
    threading.Thread(target=_cpu_pin.bg(lambda: run(limit=limit)), daemon=True, name="intraday-split-run").start()
    return {"started": True}


def status() -> dict:
    return {"plan": dict(_plan), "status": dict(_status)}


def _reset_for_tests() -> None:
    _status.update(running=False, started_at=None, finished_at=None, done=0, total=0, rebased_rows=0,
                   symbols_changed=0, failed=0, last=None)
    _plan.update(plan=None, running=False, started_at=None, finished_at=None)
