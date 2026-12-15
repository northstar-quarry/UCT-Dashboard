"""The open is the members' and the pre-market meets warm pages (2026-12-14).

bars-api production, 2026-12-14:
  * the 20-minute R2 delta merge started 09:25:18 ET and ran to 09:30:03 ET, holding the store write lock 125 s in all
    (longest chunk 10.7 s); the open's live pushes then took 2.6-5.5 s. The pull now never merges 09:00-09:35 ET on a
    trading day (`data_sync.open_hold_s`, `bars_api_main._wait_out_the_open`);
  * 08:1x-08:2x ET, 188 store reads took 0.6-3.1 s in `get_bars` (cold pages, ~1.5 h after a deploy). The hot set's
    5m/15m pages are read at the depths charts ask once after the boot warm and at 08:00 ET on every trading day
    (`bars_boot_warm.page_warm`), bounded and paced.
"""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api import bars_api_main as bam
from api.services import bars_boot_warm as bw
from api.services import data_sync

ET = ZoneInfo("America/New_York")


def _et(y, m, d, hh, mm, ss=0):
    return datetime(y, m, d, hh, mm, ss, tzinfo=ET)


# ── the open hold ────────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("now,want", [
    (_et(2026, 12, 14, 9, 25, 18), 9 * 60 + 42),   # the merge of 2026-12-14 started here
    (_et(2026, 12, 14, 9, 0), 35 * 60),
    (_et(2026, 12, 14, 9, 34, 30), 30),
    (_et(2026, 12, 14, 8, 59, 59), 0),
    (_et(2026, 12, 14, 9, 35), 0),
    (_et(2026, 12, 12, 9, 10), 0),                  # a Saturday
    (_et(2026, 12, 25, 9, 10), 0),                  # Christmas: no open
])
def test_the_pull_never_merges_in_the_open(now, want):
    assert data_sync.open_hold_s(now) == pytest.approx(want)


def test_the_open_hold_has_a_kill_switch(monkeypatch):
    monkeypatch.setenv("DATA_SYNC_OPEN_HOLD", "0")
    assert data_sync.open_hold_s(_et(2026, 12, 14, 9, 25)) == 0


def test_the_bars_api_pull_sleeps_out_the_hold_before_it_merges(monkeypatch):
    slept = []
    monkeypatch.setattr(data_sync, "open_hold_s", lambda now=None: 282.0)
    assert bam._wait_out_the_open(sleep=slept.append) == 282.0 and slept == [282.0]
    slept.clear()
    monkeypatch.setattr(data_sync, "open_hold_s", lambda now=None: 0.0)
    assert bam._wait_out_the_open(sleep=slept.append) == 0.0 and slept == []


def test_the_pull_loop_waits_out_the_open_before_each_merge():
    import inspect
    src = inspect.getsource(bam._start_periodic_pull)
    assert src.index("_wait_out_the_open()") < src.index("data_sync.sync_with_deltas()")


# ── the intraday page warm ───────────────────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def reads(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    from api.services import bars_fetch
    got = []
    monkeypatch.setattr(bars_fetch, "read_newest", lambda t, tf, n: got.append((t, tf, n)) or [(1,)] * 3)
    monkeypatch.setattr(bw, "_writer_busy", lambda: False)
    return got


def test_the_page_warm_reads_the_hot_sets_5m_and_15m_at_the_depths_charts_ask(reads):
    assert bw.persist_hotset(["AAA", "BBB"])
    out = bw.page_warm("test", sleep=lambda s: None)
    assert reads[:4] == [("AAA", "15", 4560), ("AAA", "5", 1199), ("BBB", "15", 4560), ("BBB", "5", 1199)]
    assert out["pairs"] == len(reads) and out["stopped"] is None


def test_the_page_warm_is_bounded_and_paced(reads, monkeypatch):
    t = [0.0]

    def clock():
        return t[0]

    def sleep(s):
        t[0] += 30.0                                       # each pause "takes" 30 s: the budget ends the pass
    out = bw.page_warm("test", clock=clock, sleep=sleep)
    assert out["stopped"] and out["tickers"] == int(bw.PAGE_WARM_BUDGET_S // 30) + (bw.PAGE_WARM_BUDGET_S % 30 > 0)


def test_the_page_warm_waits_while_the_store_writer_holds_its_lock(reads, monkeypatch):
    busy = iter([True, True, False] + [False] * 10000)
    monkeypatch.setattr(bw, "_writer_busy", lambda: next(busy))
    out = bw.page_warm("test", sleep=lambda s: None)
    assert out["writer_waits"] == 2


@pytest.mark.parametrize("now,want_h", [
    (_et(2026, 12, 14, 7, 0), 1.0),                    # Monday 07:00 -> 08:00 today
    (_et(2026, 12, 14, 8, 30), 23.5),                  # after it -> Tuesday 08:00
    (_et(2026, 12, 11, 9, 0), 71.0),                   # Friday 09:00 -> Monday 08:00
    (_et(2026, 12, 24, 9, 0), 95.0),                   # Christmas Eve (Thu) -> Monday the 28th (the 25th is closed)
])
def test_the_page_warm_runs_at_8_et_on_the_next_trading_day(now, want_h):
    assert bw.seconds_until_page_warm(now) == pytest.approx(want_h * 3600)


def test_the_page_warm_never_starts_with_the_boot_warm_off(monkeypatch):
    monkeypatch.setattr(bw, "WARM_ENABLED", False)
    assert bw.start_page_warm_loop() is False


def test_the_leader_starts_the_page_warm():
    import inspect
    assert "bars_boot_warm.start_page_warm_loop()" in inspect.getsource(bam._start_background_work)
