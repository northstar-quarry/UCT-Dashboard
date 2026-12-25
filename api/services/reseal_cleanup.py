"""The one-off CLEANUP of the reseal backfill's misanchored rows (incident 2026-11-29; the fix is #3277).

WHAT WENT WRONG. The reseal backfill (#3256) read each covered 5m series from its seal, which is never on the 5m grid
(AAPL 15:39:39). Massive anchors an N-minute range at its `from` minute, so the answer was 15:39, 15:44, ... bars. The
write door (intraday_grid.fold_for_write) snapped each one to its bucket start and wrote it INSERT OR IGNORE: a bucket
that already held a row was left alone; a bucket that was EMPTY (holes, on thin names) got the misanchored vendor bar.
Members can see those rows. The held 15m/30m/60m were then re-derived from them. 1m series are clean (a seal's minute is
on the 1m grid). The run stopped at 684 of 1,394 series.

WHAT THIS DOES, per 5m series the bad pass processed (`reseal_backfill_state`, tf=5):
  1. reproduces the bad reads EXACTLY at every anchor a 5-minute range can have (OFFSETS: a series may have been read
     twice, by the canary and again by the full run, from two seals) over [BAD_RUN_FROM, BAD_RUN_END), on raw requests
     this module makes itself (bars_fetch now floors a ms `from`, which would hide the artifact); each off-grid bar is
     snapped to its bucket start, as the write door did;
  2. a stored 5m row is an ARTIFACT only when it is EXACTLY equal (o, h, l, c, v, after the fetch's own transforms) to
     the snapped bar for its bucket; any other row (a genuine stream or vendor row) is never touched;
  3. an artifact is REPLACED by the aligned read's bar for that bucket (the same range from the bucket that holds the
     seal, on the grid), or DELETED when the aligned read has no bar there (the bucket was a hole before the run);
  4. the held 15m/30m/60m are re-derived over the range from the cleaned 5m (bars_live_store._settle_rederive: material
     differences only), so each equals a fresh derivation;
  5. seals: the 5m seal goes back to `sealed_from` (the pre-run value) where the run advanced it; each derived seal to
     min(current, sealed_from) (derived rows at or before it come from 5m rows the pre-run seal proved).
Every write goes through bars_sqlite's write door (put_bars, a delete with its history bump, `revert_seal`), so
history_rev, the changed-from pair and the contract stamp all move as for any correction.

`plan()` is READ-ONLY (it reads the vendor twice per series and the store, writes nothing): totals, a per-series list,
a sample of before/after rows, provider calls and duration. `run(limit)` is leader-only, one at a time, never during
the settle or a reseal run, workers on the background CPU set, paced by the reseal backfill's token bucket, and
records each series' outcome in `reseal_cleanup_state` (bars.db), so a restart resumes and a second run finds nothing.
Started only by `POST /internal/reseal-cleanup/start` (service bearer; a follower forwards to the leader).
"""
from __future__ import annotations

import logging
import threading
import time
from typing import Optional

from api.services import pass_beat

#: at work, on disk, once per series (`pass_beat`): what a process of its own can see
BEAT_FILE = pass_beat.file("reseal_cleanup")

_log = logging.getLogger(__name__)

#: the bad run's `to` (its log: "[reseal] start: 50 series to 1795816800.0", 2026-11-27 17:00 ET, the half day)
BAD_RUN_END = 1795816800
#: the oldest seal any bad read started from (the plan's oldest_seal): every artifact lies after it
BAD_RUN_FROM = 1794614122
#: A SERIES MAY HAVE BEEN READ TWICE (the canary, then the full run re-read every canary `partial` from its new seal),
#: each read anchored at its own seal's minute, and reseal_backfill_state keeps only the LAST `sealed_from`. So the bad
#: reads are reproduced at EVERY anchor a 5-minute range can have: `from` = an aligned start + k minutes, k = 1..4 (a
#: range's buckets are its `from` + 300 n, so its offset is k*60 mod 300 throughout). A stored row is an artifact when it
#: is exactly one of those snapped bars.
OFFSETS = (1, 2, 3, 4)
STEP = 300
DERIVED = ("15", "30", "60")
SAMPLE = 5
_STATE_DDL = ("CREATE TABLE IF NOT EXISTS reseal_cleanup_state (sym TEXT NOT NULL PRIMARY KEY, status TEXT NOT NULL, "
              "replaced INTEGER, deleted INTEGER, derived INTEGER, at REAL NOT NULL, note TEXT, "
              "deleted_keys TEXT) WITHOUT ROWID")
#: the 5m is cleaned but the derived tier not yet (review of #3279, F2): a resume finishes it from the recorded keys
DERIVE_PENDING = "derive-pending"
_run_lock = threading.Lock()
_stop = threading.Event()
_status: dict = {"running": False, "done": 0, "total": 0, "cleaned": 0, "clean": 0, "failed": 0, "replaced": 0,
                 "deleted": 0, "derived": 0, "seals_reverted": 0, "requests": 0, "last": None}


def _raw_range(sym: str, frm_ms: int, to_ms: int) -> list:
    """The vendor's 5-minute aggregates for [frm_ms, to_ms] EXACTLY as asked (no grid floor: this reproduces the bad
    read), with bars_fetch._fetch_intraday_range's own transforms, paginated, raising on failure."""
    from api.services import bars_fetch
    from api.services.massive import _REST_BASE, _get_client, to_polygon_symbol
    client = _get_client()
    url = (f"{_REST_BASE}/v2/aggs/ticker/{to_polygon_symbol(sym)}/range/5/minute/{int(frm_ms)}/{int(to_ms)}"
           f"?adjusted=true&sort=asc&limit=50000&apiKey={client._api_key}")
    out = []
    for _page in range(60):
        data = client._get(url)
        out.extend(data.get("results") or [])
        nxt = data.get("next_url")
        if not nxt:
            break
        url = f"{nxt}{'&' if '?' in nxt else '?'}apiKey={client._api_key}"
    return [{"t": int(b["t"] / 1000), "o": bars_fetch._px(b["o"]), "h": bars_fetch._px(b["h"]),
             "l": bars_fetch._px(b["l"]), "c": bars_fetch._px(b["c"]), "v": int(bars_fetch._bar_volume(b))}
            for b in out]


def _vals(b) -> tuple:
    return (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"] or 0))


def targets() -> list:
    """[(sym, sealed_from)] of the 5m series the bad pass processed. READ-ONLY."""
    from api.services import bars_sqlite
    try:
        rows = bars_sqlite._conn().execute(
            "SELECT sym, sealed_from FROM reseal_backfill_state WHERE tf='5' AND sealed_from IS NOT NULL "
            "ORDER BY sym").fetchall()
    except Exception:                        # noqa: BLE001 - no table: nothing ran
        return []
    return [(str(r[0]), float(r[1])) for r in rows]


def _done() -> set:
    from api.services import bars_sqlite
    try:
        return {r[0] for r in bars_sqlite._conn().execute(
            "SELECT sym FROM reseal_cleanup_state WHERE status IN ('cleaned', 'clean')").fetchall()}
    except Exception:                        # noqa: BLE001
        return set()


def _pending() -> dict:
    """{sym: deleted 5m keys} of the series whose 5m is cleaned and whose derived tier is not (F2)."""
    import json
    from api.services import bars_sqlite
    try:
        return {r[0]: json.loads(r[1] or "[]") for r in bars_sqlite._conn().execute(
            "SELECT sym, deleted_keys FROM reseal_cleanup_state WHERE status = ?", (DERIVE_PENDING,)).fetchall()}
    except Exception:                        # noqa: BLE001
        return {}


def analyze(sym: str, sealed_from: float, take=None) -> dict:
    """What the cleanup of one series would do: {artifacts: {t: (stored, stored, aligned or None)}, ...}. READ-ONLY.
    `sealed_from` is the series' recorded pre-run seal (kept for the seal revert); the reads start at BAD_RUN_FROM."""
    from api.services import bars_live_store as bls
    take = take or (lambda: None)
    hi = int(BAD_RUN_END)
    lo = int(min(BAD_RUN_FROM, sealed_from)) // STEP * STEP
    take()
    aligned = {int(b["t"]): b for b in _raw_range(sym, lo * 1000, hi * 1000 - 1)
               if lo <= int(b["t"]) < hi and int(b["t"]) % STEP == 0}
    snapped = {}                                       # bucket -> every snapped bar's values, from any anchor
    for k in OFFSETS:
        take()
        f = lo + 60 * k
        for b in _raw_range(sym, f * 1000, hi * 1000 - 1):
            t = int(b["t"])
            if f <= t < hi and t % STEP:
                snapped.setdefault(t - t % STEP, set()).add(_vals(b))    # the write door's snap
    stored = bls._stored_rows(sym, "5", lo, hi)
    artifacts = {}
    for k, cands in snapped.items():
        r = stored.get(k)
        if r is None or tuple(r[1:6]) not in cands:
            continue                                   # not a snapped bar: a genuine row (or nothing) stays
        a = aligned.get(k)
        if a is not None and _vals(a) == tuple(r[1:6]):
            continue                                   # the stored row IS the aligned bar: nothing to change
        artifacts[k] = (tuple(r[1:6]), tuple(r[1:6]), None if a is None else _vals(a))
    return {"sym": sym, "lo": lo, "hi": hi, "artifacts": artifacts, "requests": 1 + len(OFFSETS),
            "replace": sum(1 for v in artifacts.values() if v[2] is not None),
            "delete": sum(1 for v in artifacts.values() if v[2] is None)}


def _derived_check(sym: str, lo: int, hi: int) -> dict:
    """READ-ONLY, no vendor read: {tf: buckets in [lo, hi) where the STORED derived row is not what a fresh derivation
    from the stored tf below produces (material difference, missing, or a stored row the base no longer produces)},
    15m from 5m, 30m and 60m from 15m. A tier the series does not hold is not counted."""
    from api.services import bars_fetch
    from api.services import bars_live_store as bls
    out = {}
    for tf, base in (("15", "5"), ("30", "15"), ("60", "15")):
        b0 = bars_fetch._derived_bucket_start(tf, lo)
        stored = bls._stored_rows(sym, tf, b0, hi)
        if not stored:
            continue
        fresh = {int(b["t"]): b for b in bars_fetch._derive_from_stored_base(sym, tf, b0, base) if int(b["t"]) < hi}
        bad = sum(1 for t, b in fresh.items() if bls._material(b, stored.get(t)))
        bad += sum(1 for t in stored if t not in fresh)
        out[tf] = bad
    return out


def plan(limit: Optional[int] = None, all_series: bool = False) -> dict:
    """READ-ONLY: totals, per-series counts, a before/after sample, provider calls and the duration.
    `all_series` is the VERIFICATION: every target, the done ones included (the default skips them, so a plan after the
    run reads nothing). Every planned series also gets the derived check (stored 15/30/60 vs a fresh derivation)."""
    from api.services import reseal_backfill as rb
    done = set() if all_series else _done()
    work = [x for x in targets() if x[0] not in done][: limit or None]
    per, sample = [], []
    totals = {"series": len(work), "with_artifacts": 0, "replace": 0, "delete": 0, "failed": 0,
              "derived_mismatch": 0, "with_derived_mismatch": 0}
    for sym, sf in work:
        try:
            a = analyze(sym, sf, take=rb._take)
            d = _derived_check(sym, a["lo"], a["hi"])
        except Exception as e:  # noqa: BLE001
            totals["failed"] += 1
            per.append({"sym": sym, "error": type(e).__name__})
            continue
        n = len(a["artifacts"])
        nd = sum(d.values())
        totals["with_artifacts"] += 1 if n else 0
        totals["replace"] += a["replace"]
        totals["delete"] += a["delete"]
        totals["derived_mismatch"] += nd
        totals["with_derived_mismatch"] += 1 if nd else 0
        per.append({"sym": sym, "replace": a["replace"], "delete": a["delete"], "derived": d})
        if n and len(sample) < SAMPLE:
            sample.append({"sym": sym, "rows": [{"t": k, "stored": v[0], "after": v[2] or "DELETE"}
                                                for k, v in sorted(a["artifacts"].items())[:6]]})
    calls = (1 + len(OFFSETS)) * len(work)
    return {"totals": totals, "series": per, "sample": sample, "provider_calls": calls,
            "est_minutes": round(calls / rb._rate_per_min(), 1)}


def _derived_window(sym: str, lo: int, hi: int, deleted5: list) -> int:
    """The derived tier over [lo, hi), ALWAYS (F2), ONE TF AT A TIME in the order 15m, 30m, 60m (review of #3279, 1):
    each tf is re-derived (material differences) from the tf below it AFTER that one was cleaned, and then each of its
    stored rows whose bucket held a deleted 5m key and that the cleaned base no longer produces is DELETED (F1: a
    derived bar built only from artifacts). A 30m/60m bucket that mixed a genuine 15m with an artifact-only one is thus
    derived from the cleaned 15m, never from the fake one. Rows written or deleted."""
    from api.services import bars_fetch
    from api.services import bars_live_store as bls
    from api.services import bars_sqlite
    checked = time.time()
    n = 0
    for tf, base in (("15", "5"), ("30", "15"), ("60", "15")):
        b0 = bars_fetch._derived_bucket_start(tf, lo)
        stored = bls._stored_rows(sym, tf, b0, hi)
        if not stored:
            continue                                   # a series this tier does not hold is not started here
        rows = [b for b in bars_fetch._derive_from_stored_base(sym, tf, b0, base) if int(b["t"]) < hi]
        out = [b for b in rows if bls._material(b, stored.get(int(b["t"])))]
        if out:
            bars_sqlite.put_bars(sym, tf, out, checked_at=checked)
            n += len(out)
        fresh = {int(b["t"]) for b in rows}
        hit = {bars_fetch._derived_bucket_start(tf, int(k)) for k in deleted5}
        gone = sorted(t for t in stored if t in hit and t not in fresh)
        if gone:
            n += bars_sqlite.delete_rows(sym, tf, gone)
    return n


def _clean_one(sym: str, sealed_from: float, pending_keys=None) -> dict:
    from api.services import bars_sqlite
    from api.services import reseal_backfill as rb
    # A resumed derive-pending series is ANALYZED AGAIN too (review of #3279, LOW): a crash before its replacements
    # landed leaves replace-type artifacts that only a fresh read finds; the recorded planned deletes are unioned in
    # (a delete that already landed is invisible to the read, and its derived buckets are still owed).
    a = analyze(sym, sealed_from, take=rb._take)
    arts = a["artifacts"]
    lo, hi = a["lo"], a["hi"]
    rep = [{"t": k, "o": v[2][0], "h": v[2][1], "l": v[2][2], "c": v[2][3], "v": v[2][4]}
           for k, v in sorted(arts.items()) if v[2] is not None]
    dele = sorted({k for k, v in arts.items() if v[2] is None} | {int(k) for k in (pending_keys or [])})
    if arts or pending_keys is not None:
        # F2 (review of #3279, 2): the PLANNED deletes are recorded BEFORE any write, so a crash anywhere after
        # (between the 5m commits, or before the derived tier) is finished on resume; deleting a gone key is a
        # no-op, and the derived tier is always re-derived
        _record(sym, {"status": DERIVE_PENDING, "replaced": len(rep), "deleted": len(dele)}, deleted_keys=dele)
    if rep:
        bars_sqlite.put_bars(sym, "5", rep)
    if dele:
        bars_sqlite.delete_rows(sym, "5", dele)        # a no-op for a planned delete that already landed
    n_art = len(arts) + (1 if pending_keys is not None else 0)
    derived = _derived_window(sym, lo, hi, dele)
    reverted = bars_sqlite.revert_seal(sym, "5", sealed_from)
    for tf in DERIVED:
        reverted += bars_sqlite.revert_seal(sym, tf, sealed_from)
    return {"status": "cleaned" if n_art else "clean", "replaced": len(rep), "deleted": len(dele),
            "derived": derived, "reverted": reverted, "requests": 1 + len(OFFSETS)}


def _record(sym: str, o: dict, deleted_keys=None) -> None:
    import json
    from api.services import bars_sqlite
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        c.execute(_STATE_DDL)
        c.execute("INSERT OR REPLACE INTO reseal_cleanup_state VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                  (sym, o["status"], o.get("replaced", 0), o.get("deleted", 0), o.get("derived", 0), time.time(),
                   str(o.get("note", ""))[:200], json.dumps(list(deleted_keys or []))))
        c.commit()
        bars_sqlite._committed(c)


def run(limit: Optional[int] = None) -> dict:
    """Clean the targets (module doc). Leader only; resumable."""
    from api.services import bars_api_roles
    from api.services import bars_live_store as bls
    from api.services import reseal_backfill as rb
    bars_api_roles.leader_only("reseal cleanup")
    if not _run_lock.acquire(blocking=False):
        return dict(_status, refused="already running")
    try:
        if bls._settle.get("running"):
            return dict(_status, refused="the settle is running")
        if rb.running():
            return dict(_status, refused="a reseal run is in progress")
        if _fresh_backfill():
            return dict(_status, refused="the backfill has recorded rows after the aligned read: the cleanup is over")
        done, pend = _done(), _pending()
        work = [x for x in targets() if x[0] not in done][: limit or None]
        _stop.clear()
        _status.update(running=True, done=0, total=len(work), cleaned=0, clean=0, failed=0, replaced=0, deleted=0,
                       derived=0, seals_reverted=0, requests=0, last=None)
        _log.info("[reseal-cleanup] start: %d series", len(work))
        for sym, sf in work:
            if _stop.is_set():
                break
            try:
                o = _clean_one(sym, sf, pending_keys=pend.get(sym))
            except Exception as e:  # noqa: BLE001 - recorded, retried by the next run
                if sym in pend or _pending().get(sym) is not None:
                    continue                    # the 5m is clean: stays derive-pending, finished by the next run
                o = {"status": "failed", "note": type(e).__name__, "requests": 1 + len(OFFSETS)}
            _record(sym, o)
            pass_beat.beat(BEAT_FILE)
            _status[o["status"]] = _status.get(o["status"], 0) + 1
            _status["done"] += 1
            for k in ("replaced", "deleted", "derived", "requests"):
                _status[k] += int(o.get(k, 0) or 0)
            _status["seals_reverted"] += int(o.get("reverted", 0) or 0)
            _status["last"] = sym
            if _status["done"] % 50 == 0:
                _log.info("[reseal-cleanup] %d/%d: %s", _status["done"], _status["total"],
                          {k: _status[k] for k in ("cleaned", "clean", "failed", "replaced", "deleted")})
        _log.info("[reseal-cleanup] end: %s", {k: v for k, v in _status.items() if k != "last"})
        return dict(_status)
    finally:
        _status["running"] = False
        _run_lock.release()


_last_plan: dict = {"plan": None, "running": False, "started_at": None, "finished_at": None}


def start_plan(limit: Optional[int] = None, all_series: bool = False) -> dict:
    """The READ-ONLY plan in the background (it reads the vendor twice per series: minutes, not a request's length);
    `GET /internal/reseal-cleanup` returns the last one."""
    from api.services import bars_api_roles
    from api.services import bars_cpu_pin as _cpu_pin
    bars_api_roles.leader_only("reseal cleanup plan")
    if _last_plan["running"] or _status.get("running"):
        return {"refused": "a plan or a run is in progress"}

    def _go():
        _last_plan.update(running=True, started_at=time.time(), finished_at=None)
        try:
            _last_plan["plan"] = plan(limit=limit, all_series=all_series)
        except Exception as e:  # noqa: BLE001
            _last_plan["plan"] = {"error": type(e).__name__}
        finally:
            _last_plan.update(running=False, finished_at=time.time())
    threading.Thread(target=_cpu_pin.bg(_go), daemon=True, name="reseal-cleanup-plan").start()
    return {"planning": True}


def last_plan() -> dict:
    return dict(_last_plan)


def _fresh_backfill() -> int:
    """Backfill rows recorded AT OR AFTER `reseal_backfill.RESEAL_STATE_VALID_FROM` (the aligned read): once one exists,
    targets() may carry a FRESH sealed_from, and a cleanup would revert a good seal to it. READ-ONLY."""
    from api.services import bars_sqlite
    from api.services import reseal_backfill as rb
    try:
        return int(bars_sqlite._conn().execute("SELECT COUNT(*) FROM reseal_backfill_state WHERE at >= ?",
                                               (float(rb.RESEAL_STATE_VALID_FROM),)).fetchone()[0])
    except Exception:                        # noqa: BLE001 - no table: nothing ran
        return 0


def start(limit: Optional[int] = None) -> dict:
    """Refuses once a post-cutoff backfill row exists, or once every target is done (the cleanup is complete): it can
    never revert fresh backfill seals. The read-only plan (`?all=1` included) stays allowed."""
    from api.services import bars_api_roles
    from api.services import bars_cpu_pin as _cpu_pin
    bars_api_roles.leader_only("reseal cleanup")
    if _status.get("running"):
        return dict(_status, refused="already running")
    if _fresh_backfill():
        return dict(_status, refused="the backfill has recorded rows after the aligned read: the cleanup is over")
    done = _done()
    if not [x for x in targets() if x[0] not in done]:
        return dict(_status, refused="every target is done: the cleanup is complete")
    threading.Thread(target=_cpu_pin.bg(lambda: run(limit=limit)), daemon=True, name="reseal-cleanup").start()
    return {"started": True}


def stop() -> dict:
    _stop.set()
    return {"stopping": True}


def status() -> dict:
    return dict(_status)


def running() -> bool:
    return bool(_status.get("running"))


def _reset_for_tests() -> None:
    _stop.clear()
    _status.update(running=False, done=0, total=0, cleaned=0, clean=0, failed=0, replaced=0, deleted=0, derived=0,
                   seals_reverted=0, requests=0, last=None)
