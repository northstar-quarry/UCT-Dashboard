"""Which sessions after Massive's newest daily bar the tail fill may lay, and from what (api/services/daily_tail_proof.py,
`bars_fetch._fill_daily_tail_with_yf`).

The defect (replay, read only, 338 audit symbols + FJET over 34 published sessions): the Yahoo tail fill would add 393
rows on sessions Massive's grouped daily LACKS the ticker (no trade bar), and found no session where Massive's per-ticker
daily lagged its grouped daily. Pinned:
  * published and holding the ticker: Massive's GROUPED bar, never Yahoo's; published and lacking it: no row;
  * not known: the newest session alone from Yahoo (a flat no-trade row refused), older ones no row; beyond WINDOW none;
  * the grouped answer is read off the request thread, once per session per process (single flight, LRU, retry
    after a failure), an R2 copy read on a later day than its session used first;
  * the fill: on by default; dry and off keep the old fill (dry counts what it would refuse); no Massive answer at all
    keeps the old whole-history path.
"""
from __future__ import annotations

import gzip
import json
from datetime import date

import pytest

from api.services import bars_fetch as bf, daily_tail_proof as tp

_REAL_READ = tp._read                                       # (tests/conftest.py refuses it for every other test)


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.delenv(tp.ENV, raising=False)
    tp._cache.clear()
    tp._failed.clear()
    tp._inflight.clear()
    tp._counts.clear()
    yield
    tp._cache.clear()
    tp._failed.clear()
    tp._inflight.clear()


def weekday(d: date) -> bool:
    return d.weekday() < 5


G = {20261216: {"ZZZ": (1.0, 2.0, 0.5, 1.5, 300)}, 20261217: {}, 20261218: None}     # 12-18: not published


def look(d):
    return {**G[d], "OTHER": (1, 1, 1, 1, 1)} if G.get(d) is not None else None


def test_the_verdicts_of_each_session_after_massives_newest_bar():
    v = tp.verdicts("zzz", 20261215, 20261218, is_session=weekday, look=look)
    assert {d: why for d, (why, _b) in v.items()} == {20261216: "lag", 20261217: "none", 20261218: "open"}
    assert v[20261216][1] == {"t": "2026-12-16", "o": 1.0, "h": 2.0, "l": 0.5, "c": 1.5, "v": 300}
    old = tp.verdicts("ZZZ", 20261201, 20261218, is_session=weekday, look=lambda d: None)
    assert [why for why, _b in old.values()].count("far") == len(old) - tp.WINDOW
    assert old[20261217][0] == "unknown" and old[20261218][0] == "open"


def test_the_tail_takes_the_grouped_bar_and_yahoo_only_for_the_open_newest_session():
    yahoo = [{"t": "2026-12-16", "o": 9, "h": 9, "l": 9, "c": 9, "v": 5},          # a lag day: the grouped bar wins
             {"t": "2026-12-17", "o": 3, "h": 4, "l": 2, "c": 3, "v": 7},          # no trade bar: refused
             {"t": "2026-12-18", "o": 5, "h": 6, "l": 4, "c": 5, "v": 9}]          # open: Yahoo's
    out, counts = tp.tail("ZZZ", 20261215, 20261218, lambda: yahoo, bf._no_trade, is_session=weekday, look=look)
    assert sorted(out) == ["2026-12-16", "2026-12-18"]
    assert out["2026-12-16"]["c"] == 1.5 and out["2026-12-18"]["c"] == 5
    assert counts == {"lag": 1, "none": 1, "open": 1}
    flat = [{"t": "2026-12-18", "o": 5, "h": 5, "l": 5, "c": 5, "v": 0}]
    out, _c = tp.tail("ZZZ", 20261215, 20261218, lambda: flat, bf._no_trade, is_session=weekday, look=look)
    assert "2026-12-18" not in out


def test_yahoo_is_not_asked_when_no_session_is_open():
    asked = []
    out, _c = tp.tail("ZZZ", 20261215, 20261217, lambda: asked.append(1) or [], bf._no_trade, is_session=weekday,
                      look=look)
    assert asked == [] and sorted(out) == ["2026-12-16"]


# ---- the grouped answer ----------------------------------------------------------------------------------------

def test_one_background_read_per_session_then_the_cache():
    jobs, reads = [], []

    def read(d):
        reads.append(d)
        return {"A": (1, 1, 1, 1, 1)}
    assert tp.grouped(20261216, read=read, spawn=jobs.append) is None
    assert tp.grouped(20261216, read=read, spawn=jobs.append) is None          # single flight
    assert len(jobs) == 1
    jobs[0]()
    assert tp.grouped(20261216, read=read, spawn=jobs.append) == {"A": (1, 1, 1, 1, 1)} and reads == [20261216]


def test_a_failed_read_is_retried_only_after_retry_s(monkeypatch):
    jobs = []
    clock = {"t": 1000.0}
    monkeypatch.setattr(tp.time, "monotonic", lambda: clock["t"])

    def fail(d):
        raise ValueError("not published")
    tp.grouped(20261218, read=fail, spawn=jobs.append)
    jobs.pop()()
    assert tp.grouped(20261218, read=fail, spawn=jobs.append) is None and jobs == []
    clock["t"] += tp.RETRY_S + 1
    tp.grouped(20261218, read=fail, spawn=jobs.append)
    assert len(jobs) == 1


def test_the_cache_keeps_the_newest_used_sessions():
    for d in range(20261101, 20261101 + tp.KEEP + 2):
        tp._store(d, {})
    assert len(tp._cache) == tp.KEEP and 20261101 not in tp._cache


def test_an_r2_copy_counts_only_when_read_after_its_session(monkeypatch):
    from api.services import bars_daily_holes as dh, data_sync
    monkeypatch.setattr(dh, "MARKET", 1)
    store = {}
    monkeypatch.setattr(data_sync, "get_bytes", lambda k: store.get(k))
    key = "daily-holes/session-20261216.json.gz"
    store[key] = gzip.compress(json.dumps({"read": "2026-12-16", "bars": {"A": [1, 1, 1, 1, 1]}}).encode())
    assert tp._kept_copy(20261216) is None
    store[key] = gzip.compress(json.dumps({"read": "2026-12-17", "bars": {"A": [1, 1, 1, 1, 1]}}).encode())
    assert tp._kept_copy(20261216) == {"A": (1, 1, 1, 1, 1)}


# ---- the fill ----------------------------------------------------------------------------------------------------

MASSIVE = [{"t": "2026-12-14", "o": 1, "h": 1, "l": 1, "c": 1, "v": 1},
           {"t": "2026-12-15", "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}]
YAHOO = [{"t": "2026-12-16", "o": 9, "h": 9, "l": 9, "c": 9, "v": 5},
         {"t": "2026-12-17", "o": 3, "h": 4, "l": 2, "c": 3, "v": 7},
         {"t": "2026-12-18", "o": 5, "h": 6, "l": 4, "c": 5, "v": 9}]


@pytest.fixture
def fill(monkeypatch):
    monkeypatch.setattr(bf, "_expected_latest_session_yyyymmdd", lambda now=None: 20261218)
    monkeypatch.setattr(bf, "_fetch_daily_yf", lambda t, timeout=20.0: list(YAHOO))
    monkeypatch.setattr(bf, "_is_trading_day_ymd", weekday)
    monkeypatch.setattr(tp, "grouped", look)


def test_on_by_default_the_fill_lays_only_proven_sessions(fill):
    out = bf._fill_daily_tail_with_yf("ZZZ", list(MASSIVE))
    assert [b["t"] for b in out] == ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-18"]
    assert out[2]["c"] == 1.5                                       # Massive's grouped bar, not Yahoo's 9


@pytest.mark.parametrize("how", ["dry", "0"])
def test_dry_and_off_keep_the_old_fill(fill, monkeypatch, how):
    monkeypatch.setenv(tp.ENV, how)
    out = bf._fill_daily_tail_with_yf("ZZZ", list(MASSIVE))
    assert [b["t"] for b in out] == ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]
    assert out[2]["c"] == 9
    if how == "dry":
        assert tp._counts.get("yahoo_rows_refused") == 2                 # 12-16 (Yahoo's) and 12-17
    else:
        assert tp._counts == {}


def test_no_massive_answer_keeps_the_whole_history_path(fill):
    out = bf._fill_daily_tail_with_yf("ZZZ", [])
    assert [b["t"] for b in out] == ["2026-12-16", "2026-12-17", "2026-12-18"]


def test_the_background_read_is_not_paced_by_the_settles_bucket(monkeypatch):
    """A request path's background read never waits on the settle's token bucket (`take=False`); the settle's own reads
    still do."""
    from datetime import datetime, timezone

    from api.services import bars_daily_holes as dh, bars_live_store as bls, data_sync
    took = []
    monkeypatch.setattr(bls, "_settle_take", lambda: took.append(1))
    monkeypatch.setattr(bf._roles, "leader_only", lambda what: None)
    monkeypatch.setattr(dh, "MARKET", 1)
    monkeypatch.setattr(data_sync, "get_bytes", lambda k: None)
    end = int(datetime(2026, 12, 17, 0, 30, tzinfo=timezone.utc).timestamp() * 1000)      # 12-16, 19:30 ET

    class Client:
        _api_key = "k"

        def _get(self, url):
            return {"status": "OK", "adjusted": True, "resultsCount": 1,
                    "results": [{"T": "ZZZ", "t": end, "o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 300}]}
    monkeypatch.setattr(bf, "_get_client", lambda: Client())
    assert _REAL_READ(20261216)["ZZZ"][3] == 1.5 and took == []
    dh.read_session(20261216)
    assert took == [1]
