"""The boot pass leaves a PROVEN QUIET intraday series alone (bars_prewarm._proven_quiet, 2026-12-20).

A symbol that did not trade on the as-of session has an intraday series whose newest bar is an earlier session's, so
`_is_cold_stale_intraday` calls it cold-stale and every worker deploy re-fetched it and wrote the same rows back. The
write moves the series' revision, which voids the seed's fill-pass proof (`ffseed_intraday.known_complete`), and the
pre-open rebuild then left ~300-365 ext symbols out of the 15 / 30 / 60 packs members held all day (12-17, 12-18).
These pin: a series the pass proved for the expected session, unwritten since, is skipped outside the data window; any
other answer (written since, another session's ledger, inside the window, 1m, no symbol) runs the job as before."""
import json

import pytest

import api.services.bars_prewarm as bp
from api.services import bars_fetch, ffseed_intraday_proof as ffseed_intraday

ASOF = 20261217
OLD_TS = 1797000000          # a bar of an earlier session (the quiet symbol's newest)


@pytest.fixture
def world(monkeypatch, tmp_path):
    led = tmp_path / ffseed_intraday._LEDGER_FILE
    revs = {("QUIET", "15"): 111, ("QUIET", "60"): 222, ("QUIET", "5"): 333}
    led.write_text(json.dumps({"v": 1, "asof": "2026-12-17", "tfs": {
        "5": {"QUIET": [333, "2026-12-17", 1.0]}, "15": {"QUIET": [111, "2026-12-17", 1.0]},
        "30": {}, "60": {"QUIET": [222, "2026-12-17", 1.0]}}}), encoding="ascii")
    monkeypatch.setattr(ffseed_intraday, "_ledger_path", lambda: str(led))
    monkeypatch.setattr(ffseed_intraday, "_store_rev", lambda s, tf: revs.get((s, tf), 0))
    monkeypatch.setattr(bp, "_expected_session", lambda: ASOF)
    monkeypatch.setattr(bp, "_in_active_data_window", lambda: False)
    monkeypatch.setattr(bars_fetch, "_is_cold_stale_intraday", lambda tf, ts, now=None: True)
    bp._proof_cache.clear()
    return {"revs": revs, "led": led}


def _job(sym, tf):
    fetched = []
    out = bp._warm_job((sym, tf, 500), get_last_ts=lambda s, t: OLD_TS, needs_fresh=lambda ts, t: True,
                       fetch=lambda s, t, n: fetched.append((s, t)), _set_background_caller=lambda v: None)
    return out[0], fetched


def test_a_proven_quiet_series_is_not_refetched_at_boot(world):
    assert bp._boot_can_skip(OLD_TS, "15", "QUIET") is True
    assert bp._boot_can_skip(OLD_TS, "60", "QUIET") is True
    assert _job("quiet", "15") == ("skipped", [])


def test_a_series_written_since_the_proof_is_fetched(world):
    world["revs"][("QUIET", "15")] = 112
    assert bp._boot_can_skip(OLD_TS, "15", "QUIET") is False
    assert _job("QUIET", "15") == ("warmed", [("QUIET", "15")])


def test_an_unproven_symbol_or_timeframe_is_fetched(world):
    assert bp._boot_can_skip(OLD_TS, "30", "QUIET") is False       # no entry at 30
    assert bp._boot_can_skip(OLD_TS, "15", "OTHER") is False
    assert bp._boot_can_skip(OLD_TS, "1", "QUIET") is False        # 1m is not this ledger's
    assert bp._boot_can_skip(OLD_TS, "15") is False                 # no symbol: as before


def test_another_sessions_ledger_proves_nothing(world, monkeypatch):
    monkeypatch.setattr(bp, "_expected_session", lambda: 20261218)
    assert bp._boot_can_skip(OLD_TS, "15", "QUIET") is False


def test_inside_the_data_window_the_job_runs(world, monkeypatch):
    monkeypatch.setattr(bp, "_in_active_data_window", lambda: True)
    assert bp._boot_can_skip(OLD_TS, "15", "QUIET") is False


def test_no_ledger_file_runs_the_job(world):
    world["led"].unlink()
    bp._proof_cache.clear()
    assert bp._boot_can_skip(OLD_TS, "15", "QUIET") is False


def test_a_rewritten_ledger_is_read_again(world):
    assert bp._boot_can_skip(OLD_TS, "15", "QUIET") is True
    import os
    world["led"].write_text(json.dumps({"v": 1, "asof": "2026-12-17", "tfs": {"15": {}}}), encoding="ascii")
    st = os.stat(world["led"])
    os.utime(world["led"], ns=(st.st_atime_ns, st.st_mtime_ns + 10_000_000))
    assert bp._boot_can_skip(OLD_TS, "15", "QUIET") is False
