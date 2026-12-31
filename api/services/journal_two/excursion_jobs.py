"""Excursion nightly backfill job + status state (Journal A+ Phase 2, Task 4).

Batch-computes MFE/MAE/exit-efficiency for every CLOSED equity trade + closed
option strategy that doesn't already have an excursion row, off the request path.

Two entry points:
  - `register_jobs(scheduler)` — gated by EXCURSION_ENGINE_ENABLED, schedules the
    nightly 03:10 ET Mon-Sat run (`_nightly` → `run_backfill()`). Mirrors
    api/j2_attachments_backup.register_jobs.
  - `run_backfill(...)` — the batch itself, called from the cron / the admin
    daemon thread / tests. Runs OFF the request path.

Idempotency: `excursions_store.existing_refs(user)` supplies the already-computed
trade_refs; those are skipped unless `force=True`. Each `compute_for_trade` /
`compute_for_option_strategy` upserts+commits its own row (short writer locks —
auth.db also serves logins), mirroring trading_day_backfill.py. One bad trade is
caught per-row so it never aborts the whole run.

The batch-by-symbol fetch optimization (fetch each symbol's bar window once) is a
documented follow-up — the correctness-first version iterates trades and lets
`compute_for_trade` do its own tiered fetch (correct, just not deduped).

Status: `get_state()` returns a copy of the last-run summary (camelCase, mirrors
the reconciliation-status / excursions_store view) for the admin status endpoint.
"""
from __future__ import annotations

import logging
import os
import threading
from datetime import datetime, timedelta, timezone

from api.services.auth_db import get_connection
from api.services.journal_two import excursions_store, option_trades
from api.services.journal_two.excursion_engine import (
    compute_for_option_strategy,
    compute_for_trade,
)
from api.services.journal_two.excursions_store import existing_refs
from api.services.journal_two.trade_refs import prune_dead_excursions, trade_ref_for_row

logger = logging.getLogger(__name__)


# ── config (read fresh so a Railway var flip / test env takes effect without a
# ── module reload; register_jobs still gates at boot) ─────────────────────────

def _enabled() -> bool:
    return os.environ.get("EXCURSION_ENGINE_ENABLED", "0").lower() in ("1", "true", "yes")


# ── last-run status (thread-safe; the status endpoint reads a copy) ───────────

_STATE_LOCK = threading.Lock()
_state: dict = {
    "startedAt": None,
    "finishedAt": None,
    "tradesDone": 0,
    "optionsDone": 0,
    "insufficient": 0,
    "errors": 0,
    "symbols": 0,
    "pruned": 0,
    "error": None,
    # Concurrency guard: True while a backfill is in flight. Refuses an
    # overlapping run (double-click, or an admin click at 03:09 racing the
    # 03:10 cron). Set/cleared under _STATE_LOCK.
    "running": False,
}


def get_state() -> dict:
    """Copy of the last run's summary (under lock) for the status endpoint."""
    with _STATE_LOCK:
        return dict(_state)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


# ── core batch ────────────────────────────────────────────────────────────────

#: The day-time catch-up (Journal workspace, 1d): how far back it looks, how long a trade whose
#: bars were not there yet waits before it is tried again, and how many computes one pass makes.
CATCHUP_DAYS = 5
CATCHUP_RETRY_AFTER_S = 2 * 3600
CATCHUP_LIMIT = 300
CATCHUP_EVERY_MIN = 20
#: how many trades with no regime the nightly fill reads in one run
REGIME_FILL_LIMIT = 20000


def run_backfill(*, user_id: str | None = None, force: bool = False,
                 bar_fetch=None, conn=None, limit: int | None = None,
                 since_days: int | None = None, retry_insufficient: bool = False,
                 now: datetime | None = None) -> dict:
    """Compute + persist excursions for closed equity trades + closed option
    strategies. All users, or one when `user_id` is given.

    Skips trade_refs already in `existing_refs(user)` unless `force`. Wraps each
    per-row compute in try/except so one bad trade never aborts the run (counted
    in `errors`). Updates the module status state. Returns the counts dict:
    `{trades_done, options_done, insufficient, errors, symbols}`.

    `limit` (when set) caps the number of COMPUTES this run — a controlled first
    backfill on a large book. Skipped-because-already-computed rows do NOT count
    against it (only rows we actually attempt to compute do). Default None =
    unbounded (the nightly cron).

    Concurrency: refuses an overlapping run — if a backfill is already in flight
    (`_state['running']`) it returns `{"skipped": "already running"}` WITHOUT
    touching the DB. The flag is cleared in a finally so a crash can't wedge it.

    `since_days` (the day-time catch-up) reads only trades and strategies closed in the last
    that many days, and skips the orphan prune (the nightly run owns it). With
    `retry_insufficient`, a stored row whose bars were not there yet ('insufficient') and
    that was computed more than `CATCHUP_RETRY_AFTER_S` ago is computed again: without it
    such a trade kept "no data" for good, because the nightly run skips every stored row.

    `bar_fetch` (when injected) is threaded into `compute_for_*` — that keeps the
    core network-free for tests. `conn` (when injected) is used for the SELECTs
    and threaded into the compute upserts (tests inject an in-memory conn); in
    production it opens/closes its own `get_connection()` (auth.db).
    """
    # ── concurrency guard ─────────────────────────────────────────────────────
    # Set in the same step as it is asked for. Until 2026-12-30 it was set only when the heal below failed, so nothing was ever refused.
    with _STATE_LOCK:
        if _state.get("running"):
            return {"skipped": "already running"}
        _state["running"] = True
    try:
        # True-R heal (2026-08-21): rows computed before the true_r column existed
        # derive it from stored mae_price via pure SQL — idempotent (WHERE true_r
        # IS NULL), near-free after the first pass, keeps the fleet healed with no
        # separate wiring. Best-effort: never blocks the bars backfill.
        try:
            from api.services.journal_two.excursions_store import backfill_true_r
            backfill_true_r(conn)
        except Exception:  # noqa: BLE001
            pass
        return _run_backfill_locked(
            user_id=user_id, force=force, bar_fetch=bar_fetch, conn=conn, limit=limit,
            since_days=since_days, retry_insufficient=retry_insufficient,
            now=now or datetime.now(timezone.utc),
        )
    finally:
        with _STATE_LOCK:
            _state["running"] = False


def _stale_insufficient(conn, uid: str, now: datetime) -> set[str]:
    """Refs whose stored row is 'insufficient' and old enough to try again."""
    cutoff = (now - timedelta(seconds=CATCHUP_RETRY_AFTER_S)).isoformat()
    out: set[str] = set()
    for r in conn.execute(
            "SELECT trade_ref, computed_at FROM j2_trade_excursions"
            " WHERE user_id = ? AND data_quality = 'insufficient'", (uid,)).fetchall():
        try:
            at = datetime.fromisoformat(str(r["computed_at"]).replace("Z", "+00:00"))
            if at.tzinfo is None:
                at = at.replace(tzinfo=timezone.utc)
            if at.isoformat() <= cutoff:
                out.add(r["trade_ref"])
        except ValueError:
            out.add(r["trade_ref"])           # an unreadable stamp: try again
    return out


def _run_backfill_locked(*, user_id, force, bar_fetch, conn, limit, since_days=None,
                         retry_insufficient=False, now=None) -> dict:
    """The actual batch, run under the `_state['running']` guard set by
    `run_backfill`. Split out so the guard's try/finally stays trivial."""
    started = _now_iso()
    own = conn is None
    if own:
        conn = get_connection()

    trades_done = options_done = insufficient = errors = pruned = 0
    processed = 0  # rows we ATTEMPTED to compute — the `limit` cap counts these
    symbols: set[str] = set()
    fatal_error: str | None = None

    # Per-user existing-refs cache (idempotency skip). Snapshot once per user —
    # each row appears once in the SELECT, so no intra-run double-processing.
    existing_by_user: dict[str, set[str]] = {}

    def _refs_for(uid: str) -> set[str]:
        if uid not in existing_by_user:
            refs = existing_refs(uid, conn)
            if retry_insufficient:
                refs = refs - _stale_insufficient(conn, uid, now)
            existing_by_user[uid] = refs
        return existing_by_user[uid]

    # the catch-up window: closed on or after this instant (ISO text compares in time order)
    since_sql, since_args = "", ()
    opt_since_sql = ""
    if since_days is not None:
        since_args = ((now - timedelta(days=int(since_days))).strftime("%Y-%m-%dT%H:%M:%S"),)
        since_sql = " AND exit_date >= ?"
        opt_since_sql = " AND closed_at >= ?"

    try:
        # ── closed equity trades (exit_date IS NOT NULL) ──────────────────────
        if user_id:
            trade_rows = conn.execute(
                "SELECT * FROM j2_trades WHERE exit_date IS NOT NULL AND user_id = ?" + since_sql,
                (user_id, *since_args),
            ).fetchall()
        else:
            trade_rows = conn.execute(
                "SELECT * FROM j2_trades WHERE exit_date IS NOT NULL" + since_sql, since_args,
            ).fetchall()

        for row in trade_rows:
            if limit is not None and processed >= limit:
                break
            try:
                uid = row["user_id"]
                ref = trade_ref_for_row(row)
                if not force and ref in _refs_for(uid):
                    continue  # already computed — does NOT count against `limit`
                processed += 1
                rec = compute_for_trade(row, bar_fetch=bar_fetch, conn=conn)
                trades_done += 1
                sym = rec.get("symbol")
                if sym:
                    symbols.add(sym)
                if rec.get("data_quality") == "insufficient":
                    insufficient += 1
            except Exception:  # noqa: BLE001 — one bad trade must not abort the run
                logger.exception("[j2-excursion] compute failed for a trade")
                errors += 1

        # ── closed option strategies (status = 'closed') ─────────────────────
        if user_id:
            opt_rows = conn.execute(
                "SELECT * FROM j2_option_strategies WHERE status = 'closed' AND user_id = ?"
                + opt_since_sql, (user_id, *since_args),
            ).fetchall()
        else:
            opt_rows = conn.execute(
                "SELECT * FROM j2_option_strategies WHERE status = 'closed'" + opt_since_sql,
                since_args,
            ).fetchall()

        # Contract-tier upgrade budget (2026-08-21): a stored 'underlying'
        # excursion on a SINGLE-leg strategy is upgradeable to the contract
        # tier (O: daily aggs). Capped per run so the Massive spend is bounded;
        # the backlog drains across nights. A single-leg contract with NO aggs
        # falls back to 'underlying' and is retried next run (cheap; contracts
        # gain aggs at T+1) — the cap bounds that steady-state too.
        upgrade_cap = int(os.environ.get("EXCURSION_OPTION_UPGRADE_CAP", "400"))
        upgrades_used = 0
        _underlying_for: dict[str, set] = {}

        def _upgradable(uid: str, ref: str) -> bool:
            if uid not in _underlying_for:
                try:
                    _underlying_for[uid] = excursions_store.underlying_refs(uid, conn)
                except Exception:  # noqa: BLE001
                    _underlying_for[uid] = set()
            return ref in _underlying_for[uid]

        for row in opt_rows:
            if limit is not None and processed >= limit:
                break
            # Only seen in the broker's list of holdings: measured from the day it was first seen there, the best and the worst of the days
            # before are missing, and nobody can say so on the figure (2026-12-30).
            if option_trades.opened(row) is None:
                continue
            try:
                uid = row["user_id"]
                ref = f"id:{row['id']}"  # options are never in j2_trades
                if not force and ref in _refs_for(uid):
                    if upgrades_used >= upgrade_cap or not _upgradable(uid, ref):
                        continue  # already computed — does NOT count against `limit`
                    # single-leg check is inside the compute; a multi-leg
                    # re-lands on the underlying record (one cheap local
                    # legs query — no Massive call is made for it).
                    legs_n = conn.execute(
                        "SELECT COUNT(*) FROM j2_option_legs WHERE strategy_id = ?",
                        (row["id"],),
                    ).fetchone()[0]
                    if legs_n != 1:
                        continue
                    upgrades_used += 1
                processed += 1
                legs = conn.execute(
                    "SELECT * FROM j2_option_legs WHERE strategy_id = ? "
                    "ORDER BY leg_index ASC",
                    (row["id"],),
                ).fetchall()
                rec = compute_for_option_strategy(
                    row, legs, bar_fetch=bar_fetch, conn=conn,
                )
                options_done += 1
                sym = rec.get("symbol")
                if sym:
                    symbols.add(sym)
                if rec.get("data_quality") == "insufficient":
                    insufficient += 1
            except Exception:  # noqa: BLE001
                logger.exception("[j2-excursion] compute failed for an option strategy")
                errors += 1

        # ── prune dead excursion residue ──────────────────────────────────────
        # A broker re-slice retires old refs; their excursion rows (machine
        # output, recomputed above for the live refs) would otherwise accumulate
        # forever. Rows with user attachments are kept (Trust Center queue).
        try:
            if since_days is None:            # the catch-up leaves the prune to the nightly run
                pruned = prune_dead_excursions(user_id=user_id, conn=conn)
        except Exception:  # noqa: BLE001 — hygiene must never fail the backfill
            logger.exception("[j2-excursion] orphan prune failed")
    except Exception as e:  # noqa: BLE001 — a fatal (e.g. SELECT) error is recorded, not raised
        logger.exception("[j2-excursion] backfill run failed")
        fatal_error = str(e)[:300]
    finally:
        if own:
            conn.close()

    counts = {
        "trades_done": trades_done,
        "options_done": options_done,
        "insufficient": insufficient,
        "errors": errors,
        "symbols": len(symbols),
        "pruned": pruned,
    }
    with _STATE_LOCK:
        _state.update({
            "startedAt": started,
            "finishedAt": _now_iso(),
            "tradesDone": trades_done,
            "optionsDone": options_done,
            "insufficient": insufficient,
            "errors": errors,
            "symbols": len(symbols),
            "pruned": pruned,
            "error": fatal_error,
        })
    logger.info(
        "[j2-excursion] backfill done: trades=%d options=%d insufficient=%d errors=%d symbols=%d pruned=%d",
        trades_done, options_done, insufficient, errors, len(symbols), pruned,
    )
    return counts


# ── scheduler ─────────────────────────────────────────────────────────────────

def _nightly() -> None:
    """Cron target — full-universe backfill (all users, skip already-computed), then the
    regime fill: a trade imported before its day's breadth snapshot existed has no regime, and
    until 2026-12-09 only an admin button filled it. Best-effort, bounded, idempotent."""
    run_backfill()
    try:
        from api.services.journal_two import regime_backfill
        out = regime_backfill.backfill_regime(limit=REGIME_FILL_LIMIT)
        logger.info("[j2-excursion] regime fill: %s", out)
    except Exception:  # noqa: BLE001 -- never fails the nightly run
        logger.exception("[j2-excursion] regime fill failed")


def _catchup() -> None:
    """Day-time target: best and worst move for trades closed in the last few days, so a trade
    closed this morning has them within `CATCHUP_EVERY_MIN` minutes instead of after 03:10
    tomorrow, and a trade whose bars were late is tried again. Bounded by `CATCHUP_LIMIT`."""
    run_backfill(since_days=CATCHUP_DAYS, retry_insufficient=True, limit=CATCHUP_LIMIT)


def in_catchup_window(now_et: datetime) -> bool:
    """Mon-Fri, 09:00 to 20:59 New York: the session and the evening after it."""
    return now_et.weekday() < 5 and 9 <= now_et.hour <= 20


def _catchup_loop(sleep=None, now_et=None, passes: int | None = None) -> None:
    """The catch-up's own loop, in web's JOBS process (never beside member requests). One bad
    pass is logged and the loop goes on. `sleep`, `now_et` and `passes` are for tests."""
    import time as _time
    from zoneinfo import ZoneInfo
    sleep = sleep or _time.sleep
    now_et = now_et or (lambda: datetime.now(ZoneInfo("America/New_York")))
    done = 0
    while passes is None or done < passes:
        done += 1
        try:
            if _enabled() and in_catchup_window(now_et()):
                _catchup()
        except Exception:  # noqa: BLE001 -- the loop must outlive one bad pass
            logger.exception("[j2-excursion] catch-up pass failed")
        sleep(CATCHUP_EVERY_MIN * 60)


def start_catchup_in_jobs() -> bool:
    """jobs_split starter (`j2_excursion_catchup`): start the day-time catch-up in web's jobs
    process. Everything it produces is a `j2_trade_excursions` row in auth.db on the shared
    volume, which every reader (Insights, the widgets, the trade drawer) reads from the
    database, so no request path depends on this process's memory. False when the engine is
    off. It is NOT an APScheduler job on the leader: new scheduled work does not go beside
    member requests (tests/test_web_jobs_census.py)."""
    if not _enabled():
        return False
    from api.services import bars_cpu_pin as _cpu_pin
    threading.Thread(target=_cpu_pin.bg(_catchup_loop), daemon=True, name="j2-excursion-catchup").start()
    return True


def register_jobs(scheduler) -> bool:
    """Nightly 03:10 ET Mon-Sat excursion backfill. Gated by EXCURSION_ENGINE_ENABLED. Returns
    True iff the job was registered. (The day-time catch-up is `start_catchup_in_jobs`.)"""
    if not _enabled():
        logger.info("[j2-excursion] disabled (EXCURSION_ENGINE_ENABLED != 1)")
        return False
    from apscheduler.triggers.cron import CronTrigger
    from zoneinfo import ZoneInfo
    scheduler.add_job(
        _nightly,
        CronTrigger(day_of_week="mon-sat", hour=3, minute=10,
                    timezone=ZoneInfo("America/New_York")),
        id="j2_excursion_backfill", max_instances=1, replace_existing=True,
    )
    logger.info("[j2-excursion] scheduled 03:10 ET Mon-Sat")
    return True
