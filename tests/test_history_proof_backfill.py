"""The bounded, repeating proof backfill for `/api/bars-history`'s "known complete" rule (#3053's review), 2026-11-28.

Before the partial rule is switched on it proves what it can: a cached listing date with no provider call, else ONE
rate-limited provider daily probe per ticker (nothing traded before the stored first bar; a fault proves nothing), and
W/M from the ticker's proven daily with no call. A deep series needs nothing; a floor-pinned one is never proven.
Resumable from a persisted cursor. `coverage()` reports the share known complete. Synthetic store; invented prices.
"""
from __future__ import annotations

from datetime import date, timedelta

import pytest

from api.services import bars_fetch, bars_sanitize, bars_sqlite, history_complete
from api.services import history_proof_backfill as hpb
from api.services import massive


@pytest.fixture
def store(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite._drop_local_conn()
    bars_sqlite.init_db()
    meta = {}
    monkeypatch.setattr(bars_sanitize, "_META_CACHE", meta)
    calls = []

    def provider(t, f, to):                       # the provider's daily: nothing before any stored first bar
        calls.append((t, f, to))
        return []
    monkeypatch.setattr(massive, "get_agg_bars", provider)
    yield meta, calls
    bars_sqlite._drop_local_conn()


def _daily(sym, first: date, last: date = date(2026, 11, 20)):
    rows, d, i = [], first, 0
    while d <= last:
        if bars_fetch._is_trading_day_ymd(d):
            rows.append({"t": d.isoformat(), "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.2, "v": 1000})
            i += 1
        d += timedelta(days=1)
    bars_sqlite.put_bars(sym, "D", rows, date_tf=True)
    for tf, rs in (("W", bars_fetch._resample_weekly_iso), ("M", bars_fetch._resample_monthly_iso)):
        bars_sqlite.put_bars(sym, tf, rs(rows), date_tf=True)
    return rows


def _ymd(d: date) -> int:
    return int(d.strftime("%Y%m%d"))


def test_a_cached_listing_date_proves_the_daily_without_a_provider_call(store):
    meta, calls = store
    _daily("IPOC", date(2019, 5, 10))
    meta[bars_sanitize._META_KEY.format("IPOC")] = {"ipo": "2019-05-10", "splits": []}
    res = hpb.prove_ticker("IPOC", hpb._series()["IPOC"])
    assert res["kinds"] == {"D": "proven", "W": "proven", "M": "proven"} and not res["probed"]
    assert calls == [], "a provider call for a series the held data already proves"


def test_one_probe_per_ticker_proves_the_daily_and_its_weekly_and_monthly(store):
    meta, calls = store
    _daily("YOUNG", date(2021, 3, 2))
    res = hpb.prove_ticker("YOUNG", hpb._series()["YOUNG"])
    assert res["probed"] and len(calls) == 1, calls
    assert res["kinds"] == {"D": "proven", "W": "proven", "M": "proven"}
    assert history_complete.proven_first("YOUNG", "D") == 20210302
    assert history_complete.proven_first("YOUNG", "M") == 20210301


def test_trading_before_the_stored_first_bar_proves_nothing(store, monkeypatch):
    meta, calls = store
    _daily("SHAL", date(2024, 1, 2))
    monkeypatch.setattr(massive, "get_agg_bars", lambda t, f, to: [{"t": 1, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}])
    res = hpb.prove_ticker("SHAL", hpb._series()["SHAL"])
    assert res["kinds"] == {"D": "open", "W": "open", "M": "open"}
    assert history_complete.proven_first("SHAL", "D") is None


def test_a_provider_fault_proves_nothing(store, monkeypatch):
    _daily("FLT", date(2022, 6, 1))

    def faulted(*a, **k):
        from api.services import provider_fault_scope
        provider_fault_scope.note(RuntimeError("daily agg 503"))
        return []
    monkeypatch.setattr(massive, "get_agg_bars", faulted)
    assert hpb.prove_ticker("FLT", hpb._series()["FLT"])["kinds"]["D"] == "open"


def test_deep_and_floor_pinned_series_are_never_probed_or_proven(store):
    meta, calls = store
    _daily("GRAFT", date(1999, 1, 4))
    _daily("FLOOR", date(2003, 9, 10))
    s = hpb._series()
    assert hpb.prove_ticker("GRAFT", s["GRAFT"])["kinds"]["D"] == "deep"
    res = hpb.prove_ticker("FLOOR", s["FLOOR"])
    assert res["kinds"]["D"] == "floor" and not res["probed"] and calls == []
    assert history_complete.proven_first("FLOOR", "D") is None


def test_the_backfill_resumes_from_its_cursor_and_never_re_probes(store, monkeypatch):
    meta, calls = store
    for i, sym in enumerate(("AAA", "BBB", "CCC")):
        _daily(sym, date(2020 + i, 2, 3))

    def provider(t, f, to):                       # BBB traded before its stored first bar: probed, NOT proven
        calls.append((t, f, to))
        return [{"t": 1, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}] if t == "BBB" else []
    monkeypatch.setattr(massive, "get_agg_bars", provider)
    slept = []
    st = hpb.run(limit=2, rate=5, sleep=slept.append)
    assert st["cursor"] == "BBB" and not st.get("done") and len(calls) == 2
    assert slept == [0.2, 0.2], slept                                   # rate-limited: 1 / rate per probe
    st = hpb.run(rate=5, sleep=slept.append)                            # a restart: from the cursor
    # only CCC is new: an unproven BBB behind the cursor is never probed again
    assert st["cursor"] == "CCC" and st.get("done") and [c[0] for c in calls] == ["AAA", "BBB", "CCC"], calls


def test_coverage_counts_the_series_known_complete(store):
    _daily("GRAFT", date(1999, 1, 4))                                   # deep: 3 series known
    _daily("OPEN", date(2018, 1, 2))                                    # open: 3 series not
    c = hpb.coverage()
    assert c["total"] == 6 and c["known"] == 3 and c["pct"] == 50.0, c
    hpb.run(rate=0)
    c = hpb.coverage()
    assert c["known"] == 6 and c["pct"] == 100.0, c


def test_the_background_job_runs_on_the_worker_only_and_only_when_enabled(store, monkeypatch):
    started = []
    monkeypatch.setattr(hpb.threading, "Thread",
                        lambda target, daemon, name: type("T", (), {"start": lambda self: started.append(name)})())
    monkeypatch.delenv("HISTORY_PROOF_BACKFILL_ENABLED", raising=False)
    monkeypatch.setenv("WORKER_ENABLED", "1")
    assert hpb.start_background() is False
    monkeypatch.setenv("HISTORY_PROOF_BACKFILL_ENABLED", "1")
    monkeypatch.delenv("WORKER_ENABLED")
    assert hpb.start_background() is False
    monkeypatch.setenv("WORKER_ENABLED", "1")
    assert hpb.start_background() is True and started == ["history-proof-backfill"]


# ── review of #3053, M2b: faulted tickers are retried, proofs are re-proved before they lapse, a listing outranks ────
def test_a_faulted_ticker_is_kept_for_retry_and_retried_until_a_probe_answers(store, monkeypatch):
    meta, calls = store
    _daily("FLAKY", date(2021, 4, 1))
    _daily("GOOD", date(2022, 4, 1))
    answers = {"FLAKY": ["fault", "fault", "clean"]}

    def provider(t, f, to):
        calls.append(t)
        if t in answers and answers[t].pop(0) == "fault":
            from api.services import provider_fault_scope
            provider_fault_scope.note(RuntimeError("daily agg 503"))
        return []
    monkeypatch.setattr(massive, "get_agg_bars", provider)
    st = hpb.run(rate=0)
    # the walk faulted FLAKY, its retry round faulted it again: still on the list, not proven
    assert st["done"] and st["retry"] == ["FLAKY"] and calls == ["FLAKY", "GOOD", "FLAKY"], (st, calls)
    assert history_complete.proven_first("FLAKY", "D") is None
    st = hpb.run(rate=0)                                                # the next pass: answered clean
    assert st["retry"] == [] and history_complete.proven_first("FLAKY", "D") == 20210401
    assert calls.count("GOOD") == 1, "a fresh proof was probed again"


def test_a_proof_due_for_refresh_is_re_proved_by_the_next_pass(store, monkeypatch):
    import time
    meta, calls = store
    monkeypatch.setenv("BARS_HISTORY_PROOF_TTL_DAYS", "30")
    _daily("AGING", date(2021, 4, 1))
    old = time.time() - 25 * 86400                                      # past 80% of the TTL, still valid
    history_complete.record("AGING", "D", 20210401, now=old)
    assert hpb.classify("AGING", "D", 20210401) == "refresh"
    assert hpb.coverage()["by"].get("D:refresh") == 1                   # still counted known
    hpb.run(rate=0)
    assert calls and calls[0][0] == "AGING"
    assert history_complete.proof("AGING", "D")[1] > old + 86400        # re-proved now
    history_complete.record("AGING", "D", 20210401, now=time.time() - 31 * 86400)
    assert hpb.classify("AGING", "D", 20210401) == "open"               # expired: not known


def test_a_listing_before_the_stored_first_bar_is_shallow_never_probed_never_proven(store):
    meta, calls = store
    _daily("SHALLOW", date(2015, 1, 2))
    meta[bars_sanitize._META_KEY.format("SHALLOW")] = {"ipo": "2001-02-01", "splits": []}
    history_complete.record("SHALLOW", "D", 20150102)                   # a proof the listing contradicts
    res = hpb.prove_ticker("SHALLOW", hpb._series()["SHALLOW"])
    assert res["kinds"]["D"] == "shallow" and not res["probed"] and calls == []
    assert hpb.coverage()["known"] == 0


def test_a_finished_pass_starts_a_new_one(store):
    _daily("ONE", date(2021, 4, 1))
    st = hpb.run(rate=0)
    assert st["done"] and st.get("cycle", 0) == 0
    st = hpb.run(rate=0)
    assert st["done"] and st["cycle"] == 1 and st["cursor"] == "ONE"
