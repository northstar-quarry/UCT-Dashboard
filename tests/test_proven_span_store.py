"""A provider's proven span is seen by every process of the store and survives a restart (api/services/proven_span_store.py).

Production 2026-12-19 (bench account, `/api/bars/APAC?tf=60&bars=1152`): 8 rows (first 2026-12-16) with `session=rth`
and 274 rows (first 2026-01-14) without, at the same moment from the same store. bars-api runs 14 processes; only the
leader asks the provider, so only the leader held the proof that lets a thin name's read pass its long gaps
(`bars_fetch._contiguous_tail`). Synthetic store, invented prices. `_restart()` is a new process: its memory holds no proof.
"""
from __future__ import annotations

import datetime as _dt

import pytest

from api.services import bars_fetch, bars_sqlite
from api.services import proven_span_store as pss
from tests.test_bars_no_splice import _et, _halted, store  # noqa: F401 -- fixture + helpers


@pytest.fixture
def persisted(store, monkeypatch):  # noqa: F811
    monkeypatch.setenv("BARS_PROVEN_SPAN_PERSIST", "1")
    yield


def _restart():
    """Another process (or the next boot): nothing in memory."""
    bars_fetch._proven_cache.clear()


def test_S1_a_proof_made_by_one_process_serves_every_other(persisted):
    old, new = _halted("APAC")
    bars_fetch.note_provider_span("APAC", "60", old[0]["t"], new[-1]["t"])
    _restart()
    assert len(bars_fetch.read_newest("APAC", "60", 5000)) == len(old) + len(new)


def test_S1c_control_without_the_store_another_process_cuts(store, monkeypatch):  # noqa: F811
    monkeypatch.setenv("BARS_PROVEN_SPAN_PERSIST", "0")
    old, new = _halted("APAC")
    bars_fetch.note_provider_span("APAC", "60", old[0]["t"], new[-1]["t"])
    _restart()
    assert len(bars_fetch.read_newest("APAC", "60", 5000)) == len(new)


def test_S2_rows_lost_inside_a_span_void_it(persisted):
    old, new = _halted("WIPE")
    bars_fetch.note_provider_span("WIPE", "60", old[0]["t"], new[-1]["t"])
    _restart()
    c = bars_sqlite._conn()
    c.execute("DELETE FROM ohlcv WHERE ticker='WIPE' AND tf='60' AND ts=?", (old[3]["t"],))
    c.commit()
    assert pss.spans("WIPE", "60") == []
    assert len(bars_fetch.read_newest("WIPE", "60", 5000)) == len(new)


def test_S3_rows_added_inside_a_span_keep_it(persisted):
    old, new = _halted("ADDS")
    bars_fetch.note_provider_span("ADDS", "60", old[0]["t"], new[-1]["t"])
    bars_sqlite.put_bars("ADDS", "60", [{"t": old[0]["t"] + 1800, "o": 5, "h": 5, "l": 5, "c": 5, "v": 1}])
    _restart()
    assert pss.spans("ADDS", "60") == [(old[0]["t"], new[-1]["t"])]


def test_S4_a_span_that_does_not_reach_across_the_gap_proves_nothing(persisted):
    old, new = _halted("HALF")
    bars_fetch.note_provider_span("HALF", "60", old[-1]["t"] + 1, new[-1]["t"])
    _restart()
    assert len(bars_fetch.read_newest("HALF", "60", 5000)) == len(new)


def test_S5_touching_windows_noted_apart_join_in_the_store(persisted):
    old, new = _halted("JOIN")
    mid = _et(_dt.date(2025, 4, 1), 0, 0)
    bars_fetch.note_provider_span("JOIN", "60", old[0]["t"], mid - 1)
    _restart()
    bars_fetch.note_provider_span("JOIN", "60", mid, new[-1]["t"])
    _restart()
    assert pss.spans("JOIN", "60") == [(old[0]["t"], new[-1]["t"])]
    assert len(bars_fetch.read_newest("JOIN", "60", 5000)) == len(old) + len(new)


def test_S6_a_seed_build_reads_only_the_state_it_began_with(persisted):
    old, new = _halted("FROZ")
    bars_fetch.note_provider_span("FROZ", "60", old[0]["t"], new[-1]["t"])
    _restart()
    from api.services import bars_sanitize
    tok = bars_sanitize.frozen.set({"meta": {}, "proofs": {}, "at": 0.0})
    try:
        assert bars_fetch.proven_spans("FROZ", "60") == []
    finally:
        bars_sanitize.frozen.reset(tok)


def test_S7_snapshot_names_every_standing_span_and_no_voided_one(persisted):
    old, new = _halted("SNAP")
    bars_fetch.note_provider_span("SNAP", "60", old[0]["t"], new[-1]["t"])
    o2, n2 = _halted("GONE")
    bars_fetch.note_provider_span("GONE", "60", o2[0]["t"], n2[-1]["t"])
    c = bars_sqlite._conn()
    c.execute("DELETE FROM ohlcv WHERE ticker='GONE' AND tf='60'")
    c.commit()
    assert pss.snapshot() == {"vspan_SNAP_60": [(old[0]["t"], new[-1]["t"])]}
