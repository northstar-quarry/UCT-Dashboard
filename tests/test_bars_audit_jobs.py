"""bars-continuous-audit can run in web's jobs process (2026-12-01).

Measured 2026-12-01 (web leader cpu-probe, ~1 h): `bars-continuous-audit` was 6.7% of a core on the GIL-bound leader.
It is a read-only watchdog (store health, freshness, the cached-payload audits; it writes reports, audit_runs rows and
health alerts, never bars), so it may run in the non-serving jobs process once two things are true:
  (a) its priority sweep no longer imports api.main (the resolver is a service, `api.services.priority_tickers`);
  (b) its hot-set freshness alert sees the leader's recently viewed intraday tickers: the leader keeps that set on the
      volume, and the jobs process reads it there. Without it the alert would watch an EMPTY set and never fire.
"""
from __future__ import annotations

import inspect
import os
import subprocess
import sys

import pytest

from api.services import bars_continuous_audit as bca
from api.services import bars_fetch
from api.services import jobs_split


@pytest.fixture
def volume(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    with bars_fetch._recent_intraday_lock:
        saved = dict(bars_fetch._recent_intraday)
        bars_fetch._recent_intraday.clear()
    monkeypatch.setattr(bars_fetch, "_HOT_PERSIST_AT", [0.0])
    yield tmp_path
    with bars_fetch._recent_intraday_lock:
        bars_fetch._recent_intraday.clear()
        bars_fetch._recent_intraday.update(saved)


# ── (a) the resolver ──────────────────────────────────────────────────────────

def test_the_audit_never_imports_api_main():
    src = inspect.getsource(bca)
    assert "from api import main" not in src and "import api.main" not in src


def test_the_audits_import_closure_is_clean_for_the_jobs_process():
    code = ("import sys; sys.path.insert(0, %r); import api.jobs_main; "
            "import api.services.bars_continuous_audit as b, api.services.priority_tickers, api.services.bars_audit, "
            "api.services.bars_fetch, api.services.chart_health_alerts, api.services.bars_prewarm; "
            "bad = [m for m in ('api.main', 'api.massive_stream', 'api.services.bar_stream', "
            "'api.services.realtime_stream', 'api.services.ingest_runtime', 'api.services.live_chain_stream') "
            "if m in sys.modules]; print(bad)" % os.getcwd())
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=180)
    assert out.stdout.strip().splitlines()[-1] == "[]", (out.stdout, out.stderr[-2000:])


def test_main_keeps_its_name_as_the_services_resolver(monkeypatch):
    import api.main as main
    from api.services import priority_tickers
    monkeypatch.setattr(priority_tickers, "resolve", lambda: ["AAA", "BBB"])
    assert main._resolve_priority_tickers() == ["AAA", "BBB"]


# ── (b) the hot intraday set on the volume ─────────────────────────────────────

def test_the_leader_keeps_its_viewed_intraday_set_on_the_volume_and_the_jobs_process_reads_it(volume):
    for t in ("AAA", "BBB", "CCC"):
        bars_fetch._record_intraday_request(t, "5")
    bars_fetch.persist_hot_intraday(force=True)
    with bars_fetch._recent_intraday_lock:
        bars_fetch._recent_intraday.clear()            # the jobs process: nothing in memory
    assert bars_fetch.get_hot_intraday_tickers(10) == []
    assert set(bars_fetch.shared_hot_intraday_tickers(10)) == {"AAA", "BBB", "CCC"}


def test_the_set_is_written_at_most_every_persist_interval(volume):
    bars_fetch._record_intraday_request("AAA", "5")                 # the first record writes it
    assert bars_fetch.shared_hot_intraday_tickers(10) == ["AAA"]
    bars_fetch._record_intraday_request("BBB", "5")                 # inside the interval: not rewritten
    assert bars_fetch.shared_hot_intraday_tickers(10) == ["AAA"]
    bars_fetch._HOT_PERSIST_AT[0] -= bars_fetch.HOT_PERSIST_EVERY_S
    bars_fetch._record_intraday_request("CCC", "5")                 # past it: the whole set again
    assert set(bars_fetch.shared_hot_intraday_tickers(10)) == {"AAA", "BBB", "CCC"}


def test_a_daily_request_is_not_recorded(volume):
    bars_fetch._record_intraday_request("AAA", "D")
    bars_fetch.persist_hot_intraday(force=True)
    assert bars_fetch.shared_hot_intraday_tickers(10) == []


def test_in_the_jobs_process_the_freshness_alert_watches_the_leaders_set(volume, monkeypatch):
    """⭐ THE ALERT-POPULATION RAIL: moved, the alert must see the same tickers, not an empty set."""
    from api.services import bars_sqlite, chart_health_alerts
    for t in ("AAA", "BBB", "CCC", "DDD", "EEE"):          # MIN_VIEWED_TICKERS: fewer is logged, not paged
        bars_fetch._record_intraday_request(t, "5")
    bars_fetch.persist_hot_intraday(force=True)
    with bars_fetch._recent_intraday_lock:
        bars_fetch._recent_intraday.clear()
    monkeypatch.setattr(jobs_split, "in_jobs_process", True)
    monkeypatch.setattr(bars_sqlite, "store_health", lambda: {"ok": True})
    monkeypatch.setattr(bars_sqlite, "get_last_ts", lambda t, tf: 1 if tf == "5" else None)
    monkeypatch.setattr(bars_sqlite, "get_all_tickers", lambda: [])
    monkeypatch.setattr(bars_fetch, "_is_cold_stale_intraday", lambda tf, last: True)
    import api.services.bars_prewarm as bp
    monkeypatch.setattr(bp, "daily_freshness_report", lambda: {})
    emitted = []
    monkeypatch.setattr(chart_health_alerts, "emit", lambda kind, sev, msg, data: emitted.append((kind, sev, data)))
    bca._run_5min_check()
    hot = [e for e in emitted if e[0] == "intraday_hotset_stale"]
    assert hot, "the moved alert watched an empty set"
    assert hot[0][2]["checked"] == 5


# ── the move itself ─────────────────────────────────────────────────────────

def test_the_audit_is_movable():
    assert jobs_split.MOVABLE["bars_continuous_audit"][0] == "api.services.bars_continuous_audit:start_in_jobs"


def test_the_leaders_loop_skips_its_passes_while_the_jobs_process_has_it(monkeypatch):
    ran = []
    monkeypatch.setattr(bca, "_run_5min_check", lambda: ran.append("5"))
    monkeypatch.setattr(bca, "_run_priority_sweep", lambda: ran.append("1h"))
    monkeypatch.setattr(bca, "_run_universe_sweep", lambda: ran.append("24h"))
    monkeypatch.setattr(jobs_split, "produces_here", lambda name: name != bca.JOB_NAME)
    st = {"last_5min": 0, "last_1hr": 0, "last_24hr": 0}
    bca._iteration(st, now=10_000_000)
    assert ran == []
    monkeypatch.setattr(jobs_split, "produces_here", lambda name: True)
    bca._iteration(st, now=10_000_000)
    assert ran == ["5", "1h", "24h"]
