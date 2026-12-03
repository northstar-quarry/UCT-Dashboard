"""Every process follows the volume's rebuild manifest within seconds (bars_rebuild._fresh).

2026-12-01: six tickers were retired (manifest v4) by a sync in a side process; the worker's serving process kept v3
until its own 15-minute tick and served ADP's rebuilt history (still in its series cache) as immutable. Synthetic data.
"""
import gzip
import json
import os
import time

import pytest

from api.services import bars_rebuild as R


@pytest.fixture
def vol(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv(R.ENV_SERVE, raising=False)
    saved, seen = dict(R._state), dict(R._seen)
    R._cache.clear()
    R._state.update(version=0, end=None, symbols=frozenset(), retired=frozenset(), revs={}, loaded=False)
    R._seen.update(mtime=None, checked=0.0)
    monkeypatch.setattr(R, "_MTIME_CHECK_S", 0.0)
    yield tmp_path
    R._state.clear(); R._state.update(saved)
    R._seen.clear(); R._seen.update(seen)
    R._cache.clear()


def _write(tmp, manifest, series=()):
    root = tmp / "bars_rebuild"
    for sym, rv in series:
        p = root / f"v{rv}" / f"{sym}.json.gz"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(gzip.compress(json.dumps({"bars": [["2020-01-02", 1, 1, 1, 1, 1]]}).encode()))
    root.mkdir(parents=True, exist_ok=True)
    (root / "manifest.json").write_text(json.dumps(manifest))
    # a later write gets a later mtime even on a coarse clock
    t = time.time() + manifest["version"]
    os.utime(root / "manifest.json", (t, t))


V3 = {"version": 3, "end": "2026-11-17", "symbols": ["ADP", "ASB"], "revs": {"ADP": 3, "ASB": 1}}
V4 = {"version": 4, "end": "2026-11-17", "symbols": ["ASB"], "retired": ["ADP"], "revs": {"ADP": 4, "ASB": 1}}


def test_a_retire_written_by_another_process_takes_effect_here(vol):
    _write(vol, V3, series=[("ADP", 3), ("ASB", 1)])
    assert R.load_local()
    assert R.active("ADP") and R.series("ADP") is not None           # in this process' series cache
    _write(vol, V4, series=[("ASB", 1)])                              # another process synced v4
    assert not R.active("ADP")
    assert R.history_epoch("ADP", "D") == 4 * R.EPOCH_STEP           # the retired epoch, rising
    assert R.active("ASB") and R.history_epoch("ASB", "D") == 1 * R.EPOCH_STEP + R.WORKER_FIX_EPOCH


def test_vouches_follows_the_volume_too(vol):
    _write(vol, V3, series=[("ADP", 3), ("ASB", 1)])
    R.load_local()
    assert R.vouches("NEW")                                           # not listed by v3: the stored rows are the answer
    v4b = {"version": 4, "end": "2026-11-17", "symbols": ["ADP", "ASB", "NEW"], "revs": {"ADP": 3, "ASB": 1, "NEW": 4}}
    _write(vol, v4b)                                                  # another process listed NEW; its file is not here
    assert not R.vouches("NEW")


def test_a_process_that_never_loaded_picks_up_the_volume_copy(vol):
    _write(vol, V3, series=[("ADP", 3)])
    assert R.active("ADP")


def test_an_unchanged_file_is_not_reread(vol, monkeypatch):
    _write(vol, V3, series=[("ADP", 3)])
    R.load_local()
    calls = []
    monkeypatch.setattr(R, "load_local", lambda: calls.append(1) or True)
    R.active("ADP"); R.history_epoch("ADP", "D")
    assert calls == []


def test_a_state_set_without_the_file_is_not_overwritten_by_an_older_file(vol):
    _write(vol, V3, series=[("ADP", 3)])
    R._set_manifest(V4)                                               # e.g. a sync that set the state in memory
    assert not R.active("ADP")
