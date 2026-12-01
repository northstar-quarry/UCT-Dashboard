"""A successful rebuilt-history sync says so in the log, and the boot's first sync reports its duration
(2026-12-01: on the worker a still-downloading first sync looked like one that never started)."""
import gzip
import io
import json
import logging

import pytest

from api.services import bars_rebuild as R


class _S3:
    def __init__(self):
        body = gzip.compress(json.dumps({"bars": [["2020-01-02", 1, 1, 1, 1, 1]]}).encode())
        self.objs = {R.MANIFEST_KEY: json.dumps({"version": 2, "end": "2020-01-02", "symbols": ["ASB"]}).encode(),
                     f"{R.PREFIX}v2/ASB.json.gz": body}

    def get_object(self, Bucket, Key):
        return {"Body": io.BytesIO(self.objs[Key])}


@pytest.fixture
def vol(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv(R.ENV_SERVE, raising=False)
    saved = dict(R._state)
    R._cache.clear()
    yield
    R._state.clear()
    R._state.update(saved)
    R._cache.clear()


def test_a_successful_sync_logs_version_fetched_removed_symbols(vol, caplog):
    with caplog.at_level(logging.INFO, logger=R._log.name):
        assert R.sync(_S3(), "b")["ok"]
    assert "[bars-rebuild] synced v2: fetched=1 removed=0 symbols=1" in caplog.text


def test_the_boot_loop_reports_the_first_sync_and_its_duration(vol, caplog, monkeypatch):
    calls = []
    monkeypatch.setattr(R, "sync", lambda: calls.append(1) or {"ok": True})

    class _Stop(Exception):
        pass

    def _sleep(_s):
        raise _Stop()

    monkeypatch.setattr(R.time, "sleep", _sleep)
    captured = {}

    class _T:
        def __init__(self, target, name, daemon):
            captured["fn"] = target

        def start(self):
            pass

        def is_alive(self):
            return False

    monkeypatch.setattr(R.threading, "Thread", _T)
    monkeypatch.setattr(R, "_thread", None)
    R.start_background_sync()
    with caplog.at_level(logging.INFO, logger=R._log.name):
        with pytest.raises(_Stop):
            captured["fn"]()
    assert calls == [1]                                   # the first sync runs at once, before any wait
    assert "[bars-rebuild] first sync done in" in caplog.text and "(ok)" in caplog.text
