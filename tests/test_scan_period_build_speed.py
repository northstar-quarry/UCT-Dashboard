"""A Custom-Period Sort build never waits for what is already in hand (owner 2026-12-29: "needs to load faster").

  - the live snapshot up to PERIOD_SNAPSHOT_STALE_S old is used at once and read again behind; `as_of` says its age
  - the common-stock list and the sector map are held in the module, not only in the shared LRU bar reads empty
  - the two bar-store scans run beside the provider reads, and a date's closes are held for the next range that ends there
  - a weekend is never asked for
"""
from __future__ import annotations

import threading
import time
from datetime import date, datetime, timedelta

import pytest

from api.services import bars_sqlite, scan_period as sp
from api.services.cache import cache


def _reset():
    cache.delete_prefix("scan_period_")
    for d in (sp._period_done, sp._period_old, sp._period_last, sp._period_inflight, sp._static_held, sp._store_held):
        d.clear()
    sp._snap_held.update(client=None, at=0.0, snap=None)


@pytest.fixture(autouse=True)
def _clean(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(sp, "_etf_symbols", lambda: set())
    monkeypatch.setattr(sp, "_kick_period_daily_warm", lambda *a, **k: None)
    monkeypatch.setattr(sp, "_held_reuse_map", lambda: {})
    monkeypatch.setattr(bars_sqlite, "daily_bydate_index_ready", lambda: True)
    _reset()
    yield
    _reset()


class _Client:
    def __init__(self, delay=0.0):
        self.reads, self.delay = 0, delay

    def get_full_market_snapshot(self):
        time.sleep(self.delay)
        self.reads += 1
        return {"AAA": {"last_price": 20.0, "today_vol": 1}}


def _market(monkeypatch, client, delay=0.0, asked=None):
    def grouped(day_iso, adjusted=True):
        if asked is not None:
            asked.append(day_iso)
        time.sleep(delay)
        return {"AAA": 10.0} if day_iso < "2026-12-01" else {"AAA": 20.0}

    def store(hi, lo):
        time.sleep(delay)
        return {"AAA": 10.0 if hi < 20261201 else 20.0}

    reads = {"stocks": 0, "sectors": 0, "store": 0}

    def count(name, val):
        def read(*a):
            reads[name] += 1
            time.sleep(delay)
            return val
        return read

    monkeypatch.setattr(sp.massive, "get_grouped_daily_closes", grouped)
    monkeypatch.setattr(sp.massive, "_get_client", lambda: client)
    monkeypatch.setattr(bars_sqlite, "closes_near_date", lambda hi, lo: (reads.__setitem__("store", reads["store"] + 1), store(hi, lo))[1])
    monkeypatch.setattr(sp, "_common_stock_symbols", count("stocks", {"AAA"}))
    monkeypatch.setattr(sp, "_sector_industry_map", count("sectors", {"AAA": {"sector": "Tech", "industry": "Chips"}}))
    return reads


def _build(start=20261102, end=20261215):
    ck = f"scan_period_{start}_{end}"
    sp._build_period_change(ck, start, end)
    return sp._period_answer(ck)


def test_a_cold_build_reads_everything_at_the_same_time(monkeypatch):
    _market(monkeypatch, _Client(delay=0.2), delay=0.2)
    t0 = time.monotonic()
    out = _build()
    took = time.monotonic() - t0
    assert [r["sym"] for r in out["results"]] == ["AAA"] and out["results"][0]["industry"] == "Chips"
    # seven reads of 0.2 s each; the longest chain is two (a date's closes, then the bar store's there)
    assert took < 1.0, f"{took:.2f}s: the reads ran one after another"


def test_a_second_range_reads_none_of_the_held_parts_again(monkeypatch):
    client = _Client()
    reads = _market(monkeypatch, client)
    _build()
    first = dict(reads)
    cache.delete_prefix("")          # the shared cache emptied, as bar reads do within the hour
    _build(start=20261005)
    assert (reads["stocks"], reads["sectors"], client.reads) == (first["stocks"], first["sectors"], 1)
    assert reads["store"] == first["store"] + 1      # the new start date only; the shared end date is held


def test_an_older_snapshot_is_used_at_once_and_read_again_behind(monkeypatch):
    client = _Client()
    _market(monkeypatch, client)
    _build()
    refreshed = threading.Event()
    real = sp._snapshot
    monkeypatch.setattr(sp, "_snapshot", lambda: (real(), refreshed.set())[0])
    sp._snap_held["at"] -= 200
    out = _build(start=20261005)
    assert out["results"][0]["price"] == 20.0
    age = sp._now_et() - datetime.fromisoformat(out["as_of"])
    assert timedelta(seconds=195) < age < timedelta(seconds=230), "as_of hides how old the prices are"
    assert refreshed.wait(5) and client.reads == 2


def test_a_snapshot_past_its_limit_is_never_used(monkeypatch):
    client = _Client()
    _market(monkeypatch, client)
    _build()
    sp._snap_held["at"] -= sp._SNAP_STALE_DEFAULT_S + 1
    snap, age = sp._snapshot_now()
    assert (client.reads, age) == (2, 0.0) and snap


def test_an_empty_stock_list_is_never_held(monkeypatch):
    answers = [set(), {"AAA"}]
    monkeypatch.setattr(sp, "_common_stock_symbols", lambda: answers.pop(0))
    assert sp._common_stocks() == set()
    assert sp._common_stocks() == {"AAA"} == sp._common_stocks()


def test_an_aged_list_is_served_while_it_is_read_again(monkeypatch):
    answers = [{"AAA"}, {"AAA", "BBB"}]
    monkeypatch.setattr(sp, "_common_stock_symbols", lambda: answers.pop(0))
    sp._common_stocks()
    sp._static_held["common-stocks"]["at"] -= sp._STATIC_TTL_S + 1
    assert sp._common_stocks() == {"AAA"}
    for _ in range(100):
        if sp._common_stocks() == {"AAA", "BBB"}:
            return
        time.sleep(0.02)
    raise AssertionError("never read again")


def test_a_weekend_is_never_asked_for(monkeypatch):
    asked = []
    _market(monkeypatch, _Client(), asked=asked)
    closes, day = sp._grouped_near(date(2026, 11, 29))     # a Sunday
    assert closes and day == date(2026, 11, 27) and asked == ["2026-11-27"]
