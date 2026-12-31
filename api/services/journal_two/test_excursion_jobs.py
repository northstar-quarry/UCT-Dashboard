"""Excursion nightly backfill job — batch orchestrator + status state
(Journal A+ Phase 2, Task 4).

`run_backfill` is driven with an INJECTED `bar_fetch` (synthetic sorted bars) and
an in-memory conn, so these tests never touch the network. Covers: both closed
trades computed + upserted, idempotent existing_refs skip, force recompute, a
per-row compute that RAISES is caught (counted, run continues), closed option
strategies, and get_state() reflecting the last run.

DB fixture mirrors test_excursion_engine.py: `:memory:` + `ensure_schema`.
"""
import sqlite3

import pytest

from api.services.journal_two import db as j2db
from api.services.journal_two import excursion_jobs
from api.services.journal_two.excursions_store import get_excursion, upsert_excursion


def _conn():
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    j2db.ensure_schema(conn)
    return conn


def _seed_trade(conn, tid, *, user_id="u1", symbol="NVDA", side="Long",
                entry_price=100.0, original_stop=95.0, exit_price=110.0,
                entry_date="2026-01-05T09:30:00+00:00",
                exit_date="2026-01-05T15:00:00+00:00",
                source="manual", external_id=None):
    conn.execute(
        "INSERT INTO j2_trades (id, user_id, position_id, symbol, side, shares, "
        "entry_price, entry_date, exit_price, exit_date, original_stop, "
        "pnl_dollar, pnl_percent, hold_days, result, context_at_entry, created_at, "
        "source, external_id) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (tid, user_id, "p1", symbol, side, 100, entry_price, entry_date, exit_price,
         exit_date, original_stop, 1000.0, 10.0, 0, "Win", "{}",
         "2026-01-05T00:00:00Z", source, external_id),
    )
    conn.commit()


def _seed_option_strategy(conn, sid, *, user_id="u1", underlying="CRWV",
                          status="closed",
                          entry_date="2026-01-05T09:30:00+00:00",
                          closed_at="2026-01-05T15:00:00+00:00"):
    conn.execute(
        "INSERT INTO j2_option_strategies (id, user_id, account_id, underlying, "
        "strategy_type, direction, net_entry, entry_date, context_at_entry, "
        "status, closed_at, created_at, updated_at) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (sid, user_id, "a1", underlying, "long_call", "bullish", 500.0,
         entry_date, "{}", status, closed_at, "2026-01-05T00:00:00Z",
         "2026-01-05T00:00:00Z"),
    )
    conn.commit()


def _synthetic_fetch(symbol, entry_ts, exit_ts, tf_code):
    """3 in-window bars (favorable high 115, adverse low 96)."""
    mid = (entry_ts + exit_ts) // 2
    return [
        {"t": entry_ts, "h": 105.0, "l": 98.0},
        {"t": mid, "h": 115.0, "l": 104.0},
        {"t": exit_ts, "h": 112.0, "l": 96.0},
    ]


# ── both trades computed + upserted, counts correct ──────────────────────
def test_backfill_computes_both_trades():
    conn = _conn()
    _seed_trade(conn, "t1", symbol="NVDA")
    _seed_trade(conn, "t2", symbol="AMD")

    counts = excursion_jobs.run_backfill(
        user_id="u1", bar_fetch=_synthetic_fetch, conn=conn,
    )

    assert counts["trades_done"] == 2
    assert counts["options_done"] == 0
    assert counts["errors"] == 0
    assert counts["symbols"] == 2
    assert get_excursion("u1", "id:t1", conn) is not None
    assert get_excursion("u1", "id:t2", conn) is not None


# ── idempotent: 2nd run without force skips already-computed refs ─────────
def test_backfill_idempotent_skip():
    conn = _conn()
    _seed_trade(conn, "t1", symbol="NVDA")
    _seed_trade(conn, "t2", symbol="AMD")

    first = excursion_jobs.run_backfill(user_id="u1", bar_fetch=_synthetic_fetch, conn=conn)
    assert first["trades_done"] == 2

    second = excursion_jobs.run_backfill(user_id="u1", bar_fetch=_synthetic_fetch, conn=conn)
    assert second["trades_done"] == 0  # existing_refs skip


# ── force=True recomputes everything ─────────────────────────────────────
def test_backfill_force_recomputes():
    conn = _conn()
    _seed_trade(conn, "t1", symbol="NVDA")

    excursion_jobs.run_backfill(user_id="u1", bar_fetch=_synthetic_fetch, conn=conn)
    forced = excursion_jobs.run_backfill(
        user_id="u1", bar_fetch=_synthetic_fetch, conn=conn, force=True,
    )
    assert forced["trades_done"] == 1


# ── dead excursion residue is pruned by the run ──────────────────────────
def test_backfill_prunes_dead_excursion_rows():
    conn = _conn()
    _seed_trade(conn, "t1", symbol="NVDA")
    # Residue from a retired ref (broker re-slice) — machine data, no
    # attachments → the backfill's hygiene step collects it.
    upsert_excursion("u1", "ext:bk:RETIRED", {"symbol": "OLD"}, conn)

    counts = excursion_jobs.run_backfill(
        user_id="u1", bar_fetch=_synthetic_fetch, conn=conn,
    )
    assert counts["pruned"] == 1
    assert get_excursion("u1", "ext:bk:RETIRED", conn) is None
    assert get_excursion("u1", "id:t1", conn) is not None
    assert excursion_jobs.get_state()["pruned"] == 1


# ── one bad trade (compute raises) is caught; run continues ──────────────
def test_backfill_one_bad_trade_caught():
    conn = _conn()
    _seed_trade(conn, "t1", symbol="NVDA")
    _seed_trade(conn, "t2", symbol="BAD")

    def _fetch_with_one_boom(symbol, entry_ts, exit_ts, tf_code):
        if symbol == "BAD":
            raise RuntimeError("boom on BAD")
        return _synthetic_fetch(symbol, entry_ts, exit_ts, tf_code)

    counts = excursion_jobs.run_backfill(
        user_id="u1", bar_fetch=_fetch_with_one_boom, conn=conn,
    )
    # NVDA computed, BAD raised → counted as an error, not a crash
    assert counts["trades_done"] == 1
    assert counts["errors"] == 1
    assert get_excursion("u1", "id:t1", conn) is not None
    assert get_excursion("u1", "id:t2", conn) is None  # never stored → retriable


# ── closed option strategy → underlying excursion + idempotent ───────────
def test_backfill_closed_option_strategy():
    conn = _conn()
    _seed_option_strategy(conn, "s1", underlying="CRWV")
    _seed_option_strategy(conn, "s2", underlying="AAPL", status="open")  # excluded

    def opt_fetch(symbol, entry_ts, exit_ts, tf_code):
        mid = (entry_ts + exit_ts) // 2
        return [
            {"t": entry_ts, "h": 205.0, "l": 198.0},
            {"t": mid, "h": 260.0, "l": 250.0},
            {"t": exit_ts, "h": 240.0, "l": 190.0},
        ]

    counts = excursion_jobs.run_backfill(user_id="u1", bar_fetch=opt_fetch, conn=conn)
    assert counts["options_done"] == 1
    out = get_excursion("u1", "id:s1", conn)
    assert out is not None
    assert out["dataQuality"] == "underlying"
    assert get_excursion("u1", "id:s2", conn) is None  # open strategy excluded

    # 2nd run → skipped
    again = excursion_jobs.run_backfill(user_id="u1", bar_fetch=opt_fetch, conn=conn)
    assert again["options_done"] == 0


def test_an_option_that_was_only_listed_is_not_measured():
    """Nobody knows since when it was held: measured from the day it was first seen, the days before are missing from the best and the worst."""
    conn = _conn()
    _seed_option_strategy(conn, "s1")
    _seed_option_strategy(conn, "s2", underlying="AAPL")
    conn.execute("UPDATE j2_option_strategies SET external_id = 'bkoptpos:s1' WHERE id = 's1'")
    conn.commit()
    assert excursion_jobs.run_backfill(user_id="u1", bar_fetch=_synthetic_fetch, conn=conn)["options_done"] == 1
    assert get_excursion("u1", "id:s1", conn) is None and get_excursion("u1", "id:s2", conn) is not None


# ── get_state reflects the last run ──────────────────────────────────────
def test_get_state_after_run():
    conn = _conn()
    _seed_trade(conn, "t1", symbol="NVDA")
    excursion_jobs.run_backfill(user_id="u1", bar_fetch=_synthetic_fetch, conn=conn)

    state = excursion_jobs.get_state()
    assert state["tradesDone"] == 1
    assert state["startedAt"] is not None
    assert state["finishedAt"] is not None
    assert state["error"] is None
    # get_state returns a COPY — mutating it must not corrupt module state
    state["tradesDone"] = 999
    assert excursion_jobs.get_state()["tradesDone"] == 1


# ── limit caps the number of computes; skips don't count against it ───────
def test_backfill_limit_caps_computes():
    conn = _conn()
    _seed_trade(conn, "t1", symbol="NVDA")
    _seed_trade(conn, "t2", symbol="AMD")
    _seed_trade(conn, "t3", symbol="TSLA")

    first = excursion_jobs.run_backfill(
        user_id="u1", limit=2, bar_fetch=_synthetic_fetch, conn=conn,
    )
    assert first["trades_done"] == 2
    # exactly 2 of the 3 computed → 1 remains uncomputed (retriable)
    stored = [get_excursion("u1", f"id:{t}", conn) is not None for t in ("t1", "t2", "t3")]
    assert sum(stored) == 2

    # a follow-up run with NO limit computes the remaining one (skips don't count)
    second = excursion_jobs.run_backfill(user_id="u1", bar_fetch=_synthetic_fetch, conn=conn)
    assert second["trades_done"] == 1
    assert all(get_excursion("u1", f"id:{t}", conn) is not None for t in ("t1", "t2", "t3"))


# ── concurrency guard: an overlapping run is refused ─────────────────────
def test_backfill_concurrency_guard():
    # simulate an in-flight run by setting the flag directly, then call again
    excursion_jobs._state["running"] = True
    try:
        out = excursion_jobs.run_backfill(user_id="u1", bar_fetch=_synthetic_fetch)
        assert out == {"skipped": "already running"}
    finally:
        excursion_jobs._state["running"] = False

    # once the flag clears, a normal run proceeds (no conn needed — returns early
    # only when running; here it opens/uses its own path via injected conn)
    conn = _conn()
    _seed_trade(conn, "t1", symbol="NVDA")
    out2 = excursion_jobs.run_backfill(user_id="u1", bar_fetch=_synthetic_fetch, conn=conn)
    assert out2["trades_done"] == 1
    # flag is cleared again in the finally so subsequent runs aren't blocked
    assert excursion_jobs._state["running"] is False


def test_a_run_says_that_it_is_running():
    """The flag was set only when the heal before it failed: two runs went at once and fetched the same bars twice (until 2026-12-30)."""
    conn, seen = _conn(), []
    _seed_trade(conn, "t1", symbol="NVDA")

    def fetch(*a, **k):
        seen.append(excursion_jobs.run_backfill(user_id="u1", bar_fetch=_synthetic_fetch, conn=conn))
        return _synthetic_fetch(*a, **k)
    assert excursion_jobs.run_backfill(user_id="u1", bar_fetch=fetch, conn=conn)["trades_done"] == 1
    assert seen and all(s == {"skipped": "already running"} for s in seen)
    assert excursion_jobs._state["running"] is False


def test_a_run_that_fails_before_its_first_trade_lets_the_next_one_go(monkeypatch):
    def broken(*_a, **_k):
        raise RuntimeError("no list of trades")
    conn = _conn()
    _seed_trade(conn, "t1", symbol="NVDA")
    with monkeypatch.context() as m:
        m.setattr(excursion_jobs, "_run_backfill_locked", broken)
        with pytest.raises(RuntimeError):
            excursion_jobs.run_backfill(user_id="u1", bar_fetch=_synthetic_fetch, conn=conn)
    assert excursion_jobs.run_backfill(user_id="u1", bar_fetch=_synthetic_fetch, conn=conn)["trades_done"] == 1


# ── _enabled reads the env fresh ─────────────────────────────────────────
def test_enabled_env(monkeypatch):
    monkeypatch.delenv("EXCURSION_ENGINE_ENABLED", raising=False)
    assert excursion_jobs._enabled() is False
    monkeypatch.setenv("EXCURSION_ENGINE_ENABLED", "1")
    assert excursion_jobs._enabled() is True
    monkeypatch.setenv("EXCURSION_ENGINE_ENABLED", "yes")
    assert excursion_jobs._enabled() is True
    monkeypatch.setenv("EXCURSION_ENGINE_ENABLED", "0")
    assert excursion_jobs._enabled() is False


# ── nightly contract-tier UPGRADE of stored 'underlying' rows ─────────────
def _seed_leg(conn, sid, *, leg_index=0, side="buy", contract_type="call",
              strike=90.0, expiration="2026-02-20", qty=2,
              entry_price=2.0, exit_price=3.5):
    conn.execute(
        "INSERT INTO j2_option_legs (id, strategy_id, leg_index, side, "
        "contract_type, strike, expiration, qty, entry_price, exit_price) "
        "VALUES (?,?,?,?,?,?,?,?,?,?)",
        (f"{sid}-l{leg_index}", sid, leg_index, side, contract_type, strike,
         expiration, qty, entry_price, exit_price),
    )
    conn.commit()


def _dispatch_fetch(contract_ok=True):
    """OCC symbols get contract bars (or none), else underlying bars."""
    def fetch(symbol, entry_ts, exit_ts, tf_code):
        if symbol.startswith("O:"):
            if not contract_ok:
                return []
            return [
                {"t": entry_ts, "h": 2.2, "l": 1.5},
                {"t": exit_ts, "h": 4.0, "l": 2.8},
            ]
        mid = (entry_ts + exit_ts) // 2
        return [
            {"t": entry_ts, "h": 205.0, "l": 198.0},
            {"t": mid, "h": 260.0, "l": 250.0},
            {"t": exit_ts, "h": 240.0, "l": 190.0},
        ]
    return fetch


def test_stored_underlying_single_leg_upgrades_to_contract_tier():
    conn = _conn()
    _seed_option_strategy(conn, "s1", underlying="CRWV")
    _seed_leg(conn, "s1")
    # First run with NO contract aggs → 'underlying' stored (the backlog state).
    excursion_jobs.run_backfill(user_id="u1", bar_fetch=_dispatch_fetch(False), conn=conn)
    assert get_excursion("u1", "id:s1", conn)["dataQuality"] == "underlying"
    # Next nightly run, contract aggs now available → row upgrades in place.
    counts = excursion_jobs.run_backfill(user_id="u1", bar_fetch=_dispatch_fetch(True), conn=conn)
    assert counts["options_done"] == 1
    out = get_excursion("u1", "id:s1", conn)
    assert out["dataQuality"] == "option_daily"
    assert out["trueR"] is not None
    # Once upgraded it leaves the upgrade set — third run touches nothing.
    again = excursion_jobs.run_backfill(user_id="u1", bar_fetch=_dispatch_fetch(True), conn=conn)
    assert again["options_done"] == 0


def test_multi_leg_underlying_row_is_never_upgraded(monkeypatch):
    conn = _conn()
    _seed_option_strategy(conn, "s1", underlying="CRWV")
    _seed_leg(conn, "s1", leg_index=0)
    _seed_leg(conn, "s1", leg_index=1, side="sell", strike=100.0)
    excursion_jobs.run_backfill(user_id="u1", bar_fetch=_dispatch_fetch(True), conn=conn)
    assert get_excursion("u1", "id:s1", conn)["dataQuality"] == "underlying"
    again = excursion_jobs.run_backfill(user_id="u1", bar_fetch=_dispatch_fetch(True), conn=conn)
    assert again["options_done"] == 0  # multi-leg is skipped, not re-fetched


def test_upgrade_cap_bounds_the_nightly_spend(monkeypatch):
    monkeypatch.setenv("EXCURSION_OPTION_UPGRADE_CAP", "1")
    conn = _conn()
    for sid in ("s1", "s2"):
        _seed_option_strategy(conn, sid, underlying="CRWV")
        _seed_leg(conn, sid)
    excursion_jobs.run_backfill(user_id="u1", bar_fetch=_dispatch_fetch(False), conn=conn)
    counts = excursion_jobs.run_backfill(user_id="u1", bar_fetch=_dispatch_fetch(True), conn=conn)
    assert counts["options_done"] == 1  # cap = 1 upgrade this run
    quals = sorted(
        get_excursion("u1", f"id:{s}", conn)["dataQuality"] for s in ("s1", "s2")
    )
    assert quals == ["option_daily", "underlying"]  # one upgraded, one queued


# ── the day-time catch-up (Journal workspace, 1d) ────────────────────────
from datetime import datetime, timedelta, timezone   # noqa: E402

_NOW = datetime(2026, 12, 9, 16, 0, tzinfo=timezone.utc)


def _no_bars(symbol, entry_ts, exit_ts, tf_code):
    return []


def test_the_catchup_reads_only_recent_closes_and_leaves_the_prune_alone():
    conn = _conn()
    _seed_trade(conn, "old", symbol="NVDA")                                  # closed 2026-01-05
    _seed_trade(conn, "new", symbol="AMD", entry_date="2026-12-09T14:30:00+00:00",
                exit_date="2026-12-09T15:30:00Z")
    _seed_trade(conn, "edge", symbol="TSLA", entry_date="2026-12-03T14:30:00+00:00",
                exit_date="2026-12-04T15:59:00+00:00")                       # just outside 5 days
    _seed_option_strategy(conn, "s-old")
    _seed_option_strategy(conn, "s-new", entry_date="2026-12-08T14:30:00+00:00",
                          closed_at="2026-12-08T20:00:00+00:00")
    upsert_excursion("u1", "ext:bk:RETIRED", {"symbol": "OLD"}, conn)
    counts = excursion_jobs.run_backfill(bar_fetch=_synthetic_fetch, conn=conn, now=_NOW,
                                         since_days=excursion_jobs.CATCHUP_DAYS, retry_insufficient=True)
    assert (counts["trades_done"], counts["options_done"], counts["pruned"]) == (1, 1, 0)
    assert get_excursion("u1", "id:new", conn) is not None
    assert get_excursion("u1", "id:s-new", conn) is not None
    assert get_excursion("u1", "id:old", conn) is None and get_excursion("u1", "id:edge", conn) is None
    assert get_excursion("u1", "ext:bk:RETIRED", conn) is not None           # the nightly run prunes


def test_a_trade_whose_bars_were_late_is_tried_again_but_not_every_pass():
    conn = _conn()
    _seed_trade(conn, "t1", symbol="NVDA", entry_date="2026-12-09T14:30:00+00:00",
                exit_date="2026-12-09T15:30:00+00:00")
    kw = dict(conn=conn, since_days=excursion_jobs.CATCHUP_DAYS, retry_insufficient=True)
    first = excursion_jobs.run_backfill(bar_fetch=_no_bars, now=_NOW, **kw)
    assert first["trades_done"] == 1 and first["insufficient"] == 1
    conn.execute("UPDATE j2_trade_excursions SET computed_at = ?", (_NOW.isoformat(),))
    conn.commit()
    # twenty minutes later: too soon, nothing is fetched again
    soon = excursion_jobs.run_backfill(bar_fetch=_synthetic_fetch, now=_NOW + timedelta(minutes=20), **kw)
    assert soon["trades_done"] == 0
    # the nightly run never retries a stored row, however old
    nightly = excursion_jobs.run_backfill(bar_fetch=_synthetic_fetch, conn=conn, now=_NOW + timedelta(days=1))
    assert nightly["trades_done"] == 0
    # past the wait, with bars: computed for real
    later = excursion_jobs.run_backfill(bar_fetch=_synthetic_fetch,
                                        now=_NOW + timedelta(seconds=excursion_jobs.CATCHUP_RETRY_AFTER_S + 60), **kw)
    assert later["trades_done"] == 1 and later["insufficient"] == 0
    assert get_excursion("u1", "id:t1", conn)["dataQuality"] != "insufficient"
    # a good row is never recomputed by the catch-up
    again = excursion_jobs.run_backfill(bar_fetch=_synthetic_fetch, now=_NOW + timedelta(days=2), **kw)
    assert again["trades_done"] == 0


def test_the_catchup_runs_in_the_jobs_process_never_as_a_job_beside_members(monkeypatch):
    from api.services import jobs_split
    monkeypatch.setenv("EXCURSION_ENGINE_ENABLED", "1")
    added = []

    class Sched:
        def add_job(self, fn, trigger, **kw):
            added.append(kw["id"])

    assert excursion_jobs.register_jobs(Sched()) is True
    assert added == ["j2_excursion_backfill"]                     # the leader gains no job
    assert jobs_split.MOVABLE["j2_excursion_catchup"][0] == \
        "api.services.journal_two.excursion_jobs:start_catchup_in_jobs"
    assert "j2_excursion_catchup" in jobs_split.MOVED_BY_DEFAULT   # live with the jobs process, no variable


def test_the_loop_runs_a_bounded_pass_in_the_window_only_and_outlives_a_bad_pass(monkeypatch):
    monkeypatch.setenv("EXCURSION_ENGINE_ENABLED", "1")
    ny = timezone(timedelta(hours=-5))
    clock = iter([datetime(2026, 12, 9, 8, 59, tzinfo=ny),     # Wed, before the window
                  datetime(2026, 12, 9, 9, 0, tzinfo=ny),      # in: this pass raises
                  datetime(2026, 12, 9, 20, 59, tzinfo=ny),    # in
                  datetime(2026, 12, 9, 21, 0, tzinfo=ny),     # after
                  datetime(2026, 12, 12, 12, 0, tzinfo=ny)])   # Saturday
    calls, slept = [], []

    def fake(**k):
        calls.append(k)
        if len(calls) == 1:
            raise RuntimeError("bars down")

    monkeypatch.setattr(excursion_jobs, "run_backfill", fake)
    excursion_jobs._catchup_loop(sleep=slept.append, now_et=lambda: next(clock), passes=5)
    assert calls == [{"since_days": 5, "retry_insufficient": True, "limit": 300}] * 2
    assert slept == [20 * 60] * 5
    # engine off: the loop idles, and the starter starts nothing
    monkeypatch.setenv("EXCURSION_ENGINE_ENABLED", "0")
    excursion_jobs._catchup_loop(sleep=slept.append, now_et=lambda: datetime(2026, 12, 9, 10, 0, tzinfo=ny), passes=1)
    assert len(calls) == 2
    assert excursion_jobs.start_catchup_in_jobs() is False


def test_the_nightly_run_fills_missing_regimes_and_survives_a_failed_fill(monkeypatch):
    from api.services.journal_two import regime_backfill
    order = []
    monkeypatch.setattr(excursion_jobs, "run_backfill", lambda **k: order.append(("excursions", k)))
    monkeypatch.setattr(regime_backfill, "backfill_regime", lambda **k: order.append(("regime", k)) or {"updated": 0})
    excursion_jobs._nightly()
    assert order == [("excursions", {}), ("regime", {"limit": excursion_jobs.REGIME_FILL_LIMIT})]

    def boom(**k):
        raise RuntimeError("breadth store down")

    monkeypatch.setattr(regime_backfill, "backfill_regime", boom)
    excursion_jobs._nightly()                                   # does not raise
    assert [o[0] for o in order] == ["excursions", "regime", "excursions"]
