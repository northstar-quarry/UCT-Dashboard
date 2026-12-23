import time
import threading
from unittest.mock import patch, MagicMock
from api.services import bars_continuous_audit as bca


def teardown_function(fn):
    """Stop the worker if a test left it running."""
    bca.stop()
    time.sleep(0.05)


def test_start_is_idempotent():
    """Calling start twice doesn't spawn two threads."""
    bca.stop()
    time.sleep(0.05)
    initial_count = threading.active_count()
    bca.start()
    bca.start()  # second call should no-op
    after = threading.active_count()
    # At most 2 new threads: the audit loop, and (TERM-013) the push-rail reader that
    # start() now also starts. A second start() must add neither.
    assert after - initial_count <= 2
    from api.services import bars_rail_monitor
    assert bars_rail_monitor._running.is_set()
    bca.stop()
    assert not bars_rail_monitor._running.is_set(), "stop() must stop the reader it started"


def test_stop_halts_loop():
    bca.start()
    time.sleep(0.05)
    bca.stop()
    time.sleep(0.05)
    assert not bca._running.is_set()


def test_run_5min_check_invokes_audit():
    """The 5-min helper logs and runs (placeholder behavior)."""
    # Just verify it doesn't crash
    bca._run_5min_check()


def test_run_priority_sweep_invokes_audit_universe():
    """Priority sweep resolves tickers and calls audit_universe."""
    with patch("api.services.bars_continuous_audit.bars_audit.audit_universe") as mock_audit, \
         patch("api.services.priority_tickers.resolve", return_value=["QQQ", "SPY"]):
        bca._run_priority_sweep()
    mock_audit.assert_called_once()
    args, kwargs = mock_audit.call_args
    assert args[0] == ["QQQ", "SPY"]


def test_run_priority_sweep_skips_when_no_tickers():
    with patch("api.services.bars_continuous_audit.bars_audit.audit_universe") as mock_audit, \
         patch("api.services.priority_tickers.resolve", return_value=[]):
        bca._run_priority_sweep()
    mock_audit.assert_not_called()


def test_run_universe_sweep_handles_missing_file():
    """If cap_universe.json is unreadable, sweep logs and returns cleanly."""
    with patch("builtins.open", side_effect=FileNotFoundError("test")):
        bca._run_universe_sweep()  # should not raise


# ── the hot set is judged by what members are served (2026-12-22) ────────────

VIEWED = ["NVDA", "AAPL", "MSFT", "AMZN", "META"]


def _run_hot_check(monkeypatch, *, read_here, served):
    from api.services import bars_fetch, bars_prewarm, bars_sqlite, chart_health_alerts, bars_routed, jobs_split
    pages, asked = [], []
    monkeypatch.setattr(jobs_split, "in_jobs_process", False)
    monkeypatch.setattr(bars_sqlite, "store_health", lambda: {"ok": True})
    monkeypatch.setattr(bars_prewarm, "daily_freshness_report", lambda: {"stale": False})
    monkeypatch.setattr(bars_fetch, "get_hot_intraday_tickers", lambda n: list(VIEWED))
    monkeypatch.setattr(bars_sqlite, "get_last_ts", lambda t, tf: 100)                  # stale in this store
    monkeypatch.setattr(bars_sqlite, "get_all_tickers", lambda: [])
    monkeypatch.setattr(bars_fetch, "_is_cold_stale_intraday", lambda tf, ts, now=None: ts < 1000)
    monkeypatch.setattr(bars_routed, "read_here", lambda t: read_here)
    monkeypatch.setattr(bca, "SERVED_REASK_S", 0)
    monkeypatch.setattr(bca, "_served_last_ts", lambda t, tf: asked.append((t, tf)) or (
        served(asked.count((t, tf)), t, tf) if callable(served) else served))
    monkeypatch.setattr(chart_health_alerts, "emit", lambda key, sev, msg, meta=None, **k: pages.append((key, sev, msg)))
    bca._run_5min_check()
    return pages, asked


def test_charts_current_as_served_do_not_page(monkeypatch):
    pages, asked = _run_hot_check(monkeypatch, read_here=False, served=5000)
    assert asked and pages == []


def test_charts_stale_as_served_page(monkeypatch):
    pages, _ = _run_hot_check(monkeypatch, read_here=False, served=100)
    assert [(k, s) for k, s, _ in pages] == [("intraday_hotset_stale", "critical")]
    assert "15 stale" in pages[0][2]


def test_a_tier_that_does_not_answer_pages(monkeypatch):
    """Web serves this very store while the tier is down, so silence is not good news."""
    pages, _ = _run_hot_check(monkeypatch, read_here=False, served=None)
    assert [k for k, _, _ in pages] == ["intraday_hotset_stale"] and "15 gave no answer" in pages[0][2]


def test_a_first_answer_that_heals_is_not_a_broken_pipeline(monkeypatch):
    """The first ask of the day may be answered with what the tier holds; a page asks again, and so does this."""
    pages, asked = _run_hot_check(monkeypatch, read_here=False, served=lambda n, t, tf: 100 if n == 1 else 5000)
    assert pages == [] and len(asked) == 30 and len(set(asked)) == 15
    pages, _ = _run_hot_check(monkeypatch, read_here=False, served=lambda n, t, tf: None if n == 1 else 5000)
    assert pages == []


def test_a_chart_still_stale_at_the_second_ask_pages_by_name(monkeypatch):
    pages, asked = _run_hot_check(monkeypatch, read_here=False, served=lambda n, t, tf: 100 if t == "NVDA" else 5000)
    assert [s for _, s, _ in pages] == ["critical"] and "5 stale, 0 gave no answer (NVDA " in pages[0][2]
    assert len(asked) - len(set(asked)) == 5                                 # only the stale ones are asked again


def test_charts_read_from_this_store_are_judged_by_it(monkeypatch):
    pages, asked = _run_hot_check(monkeypatch, read_here=True, served=5000)
    assert asked == [] and [k for k, _, _ in pages] == ["intraday_hotset_stale"]


def test_one_viewed_ticker_is_no_verdict_on_the_pipeline(monkeypatch):
    """Minutes after a boot one ticker had been opened: "80% of ACTIVELY-VIEWED charts (4/5)" (2026-12-22)."""
    monkeypatch.setitem(globals(), "VIEWED", ["NVDA"])
    pages, _ = _run_hot_check(monkeypatch, read_here=True, served=100)
    assert pages == []
