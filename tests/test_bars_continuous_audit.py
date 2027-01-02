import time
import threading
from datetime import datetime
from unittest.mock import patch, MagicMock
from zoneinfo import ZoneInfo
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
_ET = ZoneInfo("America/New_York")


def _provider(days, frm, to):
    """What `massive.get_agg_bars_minute` answers for a ticker that traded on `days`: one late bar a day."""
    return [{"t": _bar(d, "19:00") * 1000, "v": 100} for d in days if frm <= d <= to]


def _bar(day, hhmm="15:55"):
    return int(datetime.fromisoformat(f"{day}T{hhmm}").replace(tzinfo=_ET).timestamp())


def _run_hot_check(monkeypatch, *, read_here, served, traded=lambda t: [], cold=lambda tf, ts, now=None: ts < 1000):
    from api.services import (bars_fetch, bars_prewarm, bars_sqlite, chart_health_alerts, bars_routed, jobs_split,
                              massive)
    pages, asked = [], []
    monkeypatch.setattr(massive, "get_agg_bars_minute", lambda t, mult, frm, to: _provider(traded(t), frm, to))
    monkeypatch.setattr(jobs_split, "in_jobs_process", False)
    monkeypatch.setattr(bars_sqlite, "store_health", lambda: {"ok": True})
    monkeypatch.setattr(bars_prewarm, "daily_freshness_report", lambda: {"stale": False})
    monkeypatch.setattr(bars_fetch, "get_hot_intraday_tickers", lambda n: list(VIEWED))
    monkeypatch.setattr(bars_sqlite, "get_last_ts", lambda t, tf: 100)                  # stale in this store
    monkeypatch.setattr(bars_sqlite, "get_all_tickers", lambda: [])
    monkeypatch.setattr(bars_fetch, "_is_cold_stale_intraday", cold)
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


def _stale_at(monkeypatch, bars, traded, spy=("2026-12-18", "2026-12-21")):
    """The check with every served chart a session behind (`bars(t, tf)`: its last bar), and what the provider saw."""
    return _run_hot_check(monkeypatch, read_here=False, served=lambda n, t, tf: bars(t, tf),
                          traded=lambda t: spy if t == "SPY" else traded(t), cold=lambda tf, ts, now=None: True)


def test_a_stock_that_has_not_traded_since_its_last_bar_is_not_behind(monkeypatch):
    """2026-12-24: SCATR's last trade was 12-18, its five charts ended there, and they were 20% of the viewed set."""
    pages, _ = _stale_at(monkeypatch, lambda t, tf: _bar("2026-12-18"), lambda t: ["2026-12-17", "2026-12-18"])
    assert pages == []


def test_a_stock_that_traded_after_its_last_bar_is_behind(monkeypatch):
    pages, _ = _stale_at(monkeypatch, lambda t, tf: _bar("2026-12-18"), lambda t: ["2026-12-18", "2026-12-21"])
    assert [k for k, _, _ in pages] == ["intraday_hotset_stale"] and "15 stale" in pages[0][2]


def test_a_provider_that_names_no_day_proves_nothing(monkeypatch):
    """A failed request and an unknown ticker both answer []: the charts stay stale."""
    pages, _ = _stale_at(monkeypatch, lambda t, tf: _bar("2026-12-18"), lambda t: [])
    assert "15 stale" in pages[0][2]
    pages, _ = _stale_at(monkeypatch, lambda t, tf: _bar("2026-12-18"), lambda t: 1 / 0)
    assert "15 stale" in pages[0][2]


def test_a_feed_that_stopped_for_everyone_is_not_a_quiet_stock(monkeypatch):
    """The provider has nothing after 12-18 for any stock, SPY included: that is the outage this check is for."""
    for spy in (("2026-12-18",), ()):
        pages, _ = _stale_at(monkeypatch, lambda t, tf: _bar("2026-12-18"), lambda t: ["2026-12-18"], spy=spy)
        assert "15 stale" in pages[0][2] and "Not traded" not in pages[0][2]


def test_each_chart_answers_for_its_own_last_bar(monkeypatch):
    """The 60m a week behind the other four is still behind, though the stock has not traded since theirs."""
    pages, _ = _stale_at(monkeypatch, lambda t, tf: _bar("2026-12-11" if tf == "60" else "2026-12-18"),
                         lambda t: ["2026-12-10", "2026-12-11", "2026-12-18"])
    assert [k for k, _, _ in pages] == ["intraday_hotset_stale"]
    assert "3 stale" in pages[0][2] and "NVDA 60" in pages[0][2] and "NVDA 5" not in pages[0][2]
    assert "Not traded since their last bar, so not counted: " in pages[0][2]


def test_charts_read_from_this_store_are_judged_by_it(monkeypatch):
    pages, asked = _run_hot_check(monkeypatch, read_here=True, served=5000)
    assert asked == [] and [k for k, _, _ in pages] == ["intraday_hotset_stale"]


def test_one_viewed_ticker_is_no_verdict_on_the_pipeline(monkeypatch):
    """Minutes after a boot one ticker had been opened: "80% of ACTIVELY-VIEWED charts (4/5)" (2026-12-22)."""
    monkeypatch.setitem(globals(), "VIEWED", ["NVDA"])
    pages, _ = _run_hot_check(monkeypatch, read_here=True, served=100)
    assert pages == []


def _http(monkeypatch, answers):
    """`answers(url)` -> a payload, or an int status to raise. Records (url, headers)."""
    import io
    import json
    import urllib.error
    import urllib.request
    asked = []

    def urlopen(req, timeout=None):
        asked.append((req.full_url, {k.lower(): v for k, v in req.header_items()}))
        got = answers(req.full_url)
        if isinstance(got, int):
            raise urllib.error.HTTPError(req.full_url, got, "", {}, io.BytesIO(b"{}"))
        return io.BytesIO(json.dumps(got).encode())
    monkeypatch.setenv("BARS_ORIGIN_URL", "http://tier")
    monkeypatch.setenv("PORT", "8123")
    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    return asked


def test_a_symbol_the_tier_hands_to_web_is_judged_by_webs_answer(monkeypatch):
    """FUSD, an ETF shaped like a currency pair: 501 from the tier, a complete chart from web."""
    asked = _http(monkeypatch, lambda url: 501 if url.startswith("http://tier") else {"bars": [{"t": 5000}]})
    assert bca._served_last_ts("FUSD", "5") == 5000
    assert [u.split("/api")[0] for u, _ in asked] == ["http://tier", "http://127.0.0.1:8123"]
    assert asked[1][1]["x-bars-edge-fallback"] == "1"            # web serves it itself, never back to the tier


def test_a_failing_tier_is_still_no_answer_and_web_is_not_asked(monkeypatch):
    for status in (500, 503, 401):
        asked = _http(monkeypatch, lambda url, s=status: s)
        assert bca._served_last_ts("NVDA", "5") is None and len(asked) == 1, status
    asked = _http(monkeypatch, lambda url: 501)
    assert bca._served_last_ts("FUSD", "5") is None and len(asked) == 2


# ── the baseline line never reads the whole store (2027-01-02) ───────────────

def _run_baseline(monkeypatch, caplog, last_ts, names=("AAA", "BBB", "CCC")):
    """One 5-min check with nobody viewing anything: what the baseline asked of the store, and its log line."""
    import logging
    from api.services import bars_fetch, bars_prewarm, bars_sqlite, jobs_split
    asked = []
    monkeypatch.setattr(jobs_split, "in_jobs_process", False)
    monkeypatch.setattr(bars_sqlite, "store_health", lambda: {"ok": True})
    monkeypatch.setattr(bars_prewarm, "daily_freshness_report", lambda: {"stale": False})
    monkeypatch.setattr(bars_fetch, "get_hot_intraday_tickers", lambda n: [])
    monkeypatch.setattr(bars_fetch, "_is_cold_stale_intraday", lambda tf, ts, now=None: ts < 1000)
    monkeypatch.setattr(bars_sqlite, "get_all_tickers", lambda: asked.append("THE WHOLE STORE") or [(n, "5") for n in names])
    monkeypatch.setattr(bars_sqlite, "get_last_ts", lambda t, tf: asked.append((t, tf)) or last_ts(t, tf))
    monkeypatch.setattr(bca, "_universe", lambda: list(names))
    with caplog.at_level(logging.INFO, logger=bca._logger.name):
        bca._run_5min_check()
    return asked, [r.getMessage() for r in caplog.records if "universe baseline" in r.getMessage()]


def test_the_baseline_asks_for_its_charts_and_never_for_the_list_of_all(monkeypatch, caplog):
    asked, lines = _run_baseline(monkeypatch, caplog, lambda t, tf: 100 if t == "AAA" else 5000)
    assert "THE WHOLE STORE" not in asked, "SELECT DISTINCT over the clustered table reads every page of bars.db"
    assert sorted(asked) == sorted((t, tf) for t in ("AAA", "BBB", "CCC") for tf in ("60", "30", "15", "5", "1"))
    assert len(lines) == 1 and "5/15 long-tail intraday cold (33%)" in lines[0]


def test_the_baseline_is_a_sample_of_a_large_universe(monkeypatch, caplog):
    asked, lines = _run_baseline(monkeypatch, caplog, lambda t, tf: 100, names=[f"T{i}" for i in range(4000)])
    assert len(asked) == len(set(asked)) == bca.BASELINE_CHARTS
    assert f"{bca.BASELINE_CHARTS}/{bca.BASELINE_CHARTS} long-tail intraday cold (100%)" in lines[0]


def test_a_chart_nobody_ever_requested_is_not_counted(monkeypatch, caplog):
    _, lines = _run_baseline(monkeypatch, caplog, lambda t, tf: None if t == "CCC" else 5000)
    assert "0/10 long-tail intraday cold (0%)" in lines[0]
    caplog.clear()
    _, lines = _run_baseline(monkeypatch, caplog, lambda t, tf: None)
    assert lines == [], "no chart held: nothing to say, and no division by zero"


def test_the_universe_is_the_sweeps_own_list():
    names = bca._universe()
    assert len(names) > 1000 and "AAPL" in names
