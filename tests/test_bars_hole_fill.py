"""A newest-N read cut at an unproven gap queues a bounded background fill that fills or proves it (bars_hole_fill.py).

Production 2026-12-19 (bench GETs + Massive's own answer, C:/uct-runs/builders/HANDOFF-l10.md): 59 of 69 thin series were
short on REST, cut by `bars_fetch._contiguous_tail` at a > 7-day gap nothing proved; LLDR 60m answered 23 rows where
Massive holds ~160 more behind an 8-day gap, OTGAW 60m healed 7 -> 349 rows after one `to=` read filled its hole.
Synthetic store, fake provider, invented prices.

  H1  a cut read queues ONE job for the gap it was cut at (and an uncut read queues nothing)
  H2  dedupe while queued, then a per-series cooldown
  H3  a global budget of vendor reads per minute (a job waits for it, never the member)
  H4  LEADER only: a follower hands the ask to the leader (send_kick) and never reads the vendor
  H5  dry writes nothing (no row, no proof); on fills and proves, and the read is whole
  H6  never across a proven gap; an empty answer proves only when it is CLEAN
  H7  off / not bars-api / a seed build: nothing queued
  H8  `_fetch_intraday_range` hands `facts` down to the 15m base read of a 60m ask
  H9  one job walks the read's next older cut (rounds)
"""
from __future__ import annotations

import datetime as _dt

import pytest

from api.services import bars_api_roles, bars_fetch, bars_hole_fill as hf, bars_sqlite
from tests.test_bars_no_splice import _days, _h60_day, _halted, store  # noqa: F401 -- fixture + helpers


@pytest.fixture
def armed(store, monkeypatch):  # noqa: F811
    monkeypatch.setenv("BARS_HOLE_FILL", "1")
    monkeypatch.setenv("BARS_API_ENABLED", "1")
    monkeypatch.setattr(hf, "_start_worker", lambda: None)      # jobs run only when a test drains them
    monkeypatch.setattr(bars_api_roles, "_role", "solo")
    hf._reset_for_tests()
    yield
    hf._reset_for_tests()


class _Vendor:
    """A fake `_fetch_intraday_range`: answers `rows` inside the asked days, `clean` says whether an empty one is clean."""

    def __init__(self, rows=(), clean=True):
        self.rows, self.clean, self.asks = list(rows), clean, []

    def __call__(self, ticker, tf, frm, to, raise_errors=False, facts=None):
        self.asks.append((ticker, tf, frm, to))
        lo, hi = bars_fetch._et_day_bounds(frm)[0], bars_fetch._et_day_bounds(to)[1]
        got = [dict(b) for b in self.rows if lo <= b["t"] <= hi]
        if facts is not None and not got:
            facts["clean_empty"] = self.clean
        return got


def _gap_rows():
    """Massive's bars inside the HALT-shaped gap (March 2025)."""
    return [b for d in _days(_dt.date(2025, 3, 3), _dt.date(2025, 3, 28)) for b in _h60_day(d, 5.5)]


def _cut(t):
    return len(bars_fetch.read_newest(t, "60", 5000))


def test_H1_a_cut_read_queues_one_job_for_its_gap(armed):
    old, new = _halted("LLDR")
    assert _cut("LLDR") == len(new)
    assert list(hf._queue) == [("LLDR", "60", old[-1]["t"], new[0]["t"], 5000)]


def test_H1c_an_uncut_read_queues_nothing(armed):
    new = [b for d in _days(_dt.date(2025, 5, 1), _dt.date(2025, 6, 30)) for b in _h60_day(d)]
    bars_sqlite.put_bars("DENS", "60", new)
    assert _cut("DENS") == len(new)
    assert not hf._queue


def test_H2_deduped_while_queued_then_cooling(armed):
    _halted("DUP")
    _cut("DUP")
    _cut("DUP")
    assert len(hf._queue) == 1 and hf.STATS["deduped"] == 1
    hf._queue.clear()
    hf._pending.clear()                              # the job ran
    _cut("DUP")
    assert not hf._queue and hf.STATS["cooling"] == 1
    hf._cooldown[("DUP", "60")] = 0.0                # the cooldown is over
    _cut("DUP")
    assert len(hf._queue) == 1


def test_H3_the_budget_caps_vendor_reads_per_minute(armed, monkeypatch):
    monkeypatch.setattr(hf, "BUDGET_PER_MIN", 2)
    assert hf._take_budget(1000.0) == 0.0
    assert hf._take_budget(1000.0) == 0.0
    assert hf._take_budget(1001.0) > 0                # a third read inside the minute waits
    assert hf._take_budget(1061.0) == 0.0            # the minute has passed


def test_H3b_a_job_over_budget_waits_for_it(armed, monkeypatch):
    monkeypatch.setattr(hf, "BUDGET_PER_MIN", 1)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=False))
    slept = []

    def _sleep(s):
        slept.append(s)
        hf._spent.clear()                            # time passes
    for t in ("BUD1", "BUD2"):
        old, new = _halted(t)
        hf.run_job(t, "60", old[-1]["t"], new[0]["t"], sleep=_sleep)
    assert len(slept) == 1


def test_H4_a_follower_hands_the_ask_to_the_leader(armed, monkeypatch):
    old, new = _halted("FOLL")                       # written as the leader (a follower never writes)
    monkeypatch.setattr(bars_api_roles, "_role", "follower")
    kicks = []
    monkeypatch.setattr(bars_api_roles, "send_kick", lambda kind, *a: kicks.append((kind,) + a))
    _cut("FOLL")
    _cut("FOLL")                                     # the follower's own burst dedupe
    assert kicks == [("holefill", "FOLL", "60", old[-1]["t"], new[0]["t"], 5000)]
    assert not hf._queue
    vendor = _Vendor(_gap_rows())                    # a vendor read that would NOT stop a follower by itself
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    with pytest.raises(bars_api_roles.LeaderOnly):
        hf.run_job("FOLL", "60", old[-1]["t"], new[0]["t"])
    assert vendor.asks == []
    monkeypatch.setattr(bars_api_roles, "_role", "leader")
    bars_api_roles._KICKS["holefill"](*kicks[0][1:])    # what the leader's /internal/kick runs
    assert list(hf._queue) == [("FOLL", "60", old[-1]["t"], new[0]["t"], 5000)]


def test_H5_dry_reads_the_vendor_and_writes_nothing(armed, monkeypatch):
    monkeypatch.setenv("BARS_HOLE_FILL", "dry")
    vendor = _Vendor(_gap_rows())
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    old, new = _halted("DRY")
    before = len(bars_sqlite.get_bars("DRY", "60", 100000))
    out = hf.run_job("DRY", "60", old[-1]["t"], new[0]["t"])
    assert len(vendor.asks) == 1 and out["vendor_rows"] == len(_gap_rows()) and out["new_rows"] == len(_gap_rows())
    assert len(bars_sqlite.get_bars("DRY", "60", 100000)) == before
    assert bars_fetch.proven_spans("DRY", "60") == []
    assert _cut("DRY") == len(new)


def test_H5b_on_fills_proves_and_the_read_is_whole(armed, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(_gap_rows()))
    old, new = _halted("ON")
    out = hf.run_job("ON", "60", old[-1]["t"], new[0]["t"])
    assert out["proved"] == 1 and out["new_rows"] == len(_gap_rows())
    assert _cut("ON") == len(old) + len(_gap_rows()) + len(new)


def test_H6_a_clean_empty_answer_proves_the_gap(armed, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))
    old, new = _halted("EMPT")
    hf.run_job("EMPT", "60", old[-1]["t"], new[0]["t"])
    assert _cut("EMPT") == len(old) + len(new)       # the vendor has nothing there: served through


def test_H6b_an_unclear_empty_answer_proves_nothing(armed, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=False))
    old, new = _halted("UNCL")
    out = hf.run_job("UNCL", "60", old[-1]["t"], new[0]["t"])
    assert out["proved"] == 0 and bars_fetch.proven_spans("UNCL", "60") == []
    assert _cut("UNCL") == len(new)


def test_H6c_never_across_a_proven_gap(armed, monkeypatch):
    vendor = _Vendor(_gap_rows())
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    old, new = _halted("PROV")
    bars_fetch.note_provider_span("PROV", "60", old[0]["t"], new[-1]["t"])
    assert _cut("PROV") == len(old) + len(new) and not hf._queue
    hf.run_job("PROV", "60", old[-1]["t"], new[0]["t"])     # a job queued before the proof landed
    assert vendor.asks == []


@pytest.mark.parametrize("env", [{"BARS_HOLE_FILL": "0"}, {"BARS_API_ENABLED": "0"}])
def test_H7_off_or_not_bars_api_queues_nothing(armed, monkeypatch, env):
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    _halted("OFF")
    _cut("OFF")
    assert not hf._queue


def test_H7b_a_seed_build_queues_nothing(armed):
    from api.services import bars_sanitize
    _halted("SEED")
    tok = bars_sanitize.frozen.set({"meta": {}, "proofs": {}, "at": 0.0})
    try:
        _cut("SEED")
    finally:
        bars_sanitize.frozen.reset(tok)
    assert not hf._queue


def test_H8_a_60m_range_read_reports_a_clean_empty_answer(monkeypatch):
    class _Client:
        _api_key = "k"

        def _get(self, url, timeout=None):
            assert "/range/15/minute/" in url
            return {"status": "OK", "resultsCount": 0, "results": []}
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: _Client())
    facts: dict = {}
    assert bars_fetch._fetch_intraday_range("EMPT", "60", "2025-03-01", "2025-03-31", facts=facts) == []
    assert facts.get("clean_empty") is True


def test_H9_one_job_walks_the_next_older_cut(armed, monkeypatch):
    vendor = _Vendor(clean=True)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    oldest = [b for d in _days(_dt.date(2024, 9, 3), _dt.date(2024, 10, 31)) for b in _h60_day(d, 4.0)]
    bars_sqlite.put_bars("ISL", "60", oldest)
    old, new = _halted("ISL")
    _cut("ISL")
    hf.drain_once()
    assert len(vendor.asks) == 2
    assert _cut("ISL") == len(oldest) + len(old) + len(new)
