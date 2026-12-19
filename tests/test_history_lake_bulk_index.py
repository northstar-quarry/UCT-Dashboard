"""DT1: the lake publisher's bulk index (tools/history_lake/publish.py BULK_INDEX_KEY).

Every symbol's index in one gzip object, written LAST and only when every per-symbol index went in; off unless
LAKE_BULK_INDEX=1. The desktop lake mirror reads it instead of one index per symbol (zero-network date jumps).
"""
from __future__ import annotations

import gzip
import json

import pytest

from tools.history_lake import piece
from tools.history_lake import publish as PUB
from tools.history_lake.build import BuildError

IDX = {
    "SPY": {"v": 1, "symbol": "SPY", "series": {"60": {"2026": {"bars": 3, "bytes": 90, "crc": 7, "first": 1, "last": 3, "off": 0}}},
            "splits": [], "splits_as_of": "2026-12-17"},
    "BRK.B": {"v": 1, "symbol": "BRK.B", "series": {}, "splits": [["2010-01-21", 50]], "splits_as_of": "2026-12-18"},
}


def _run(bulk=None, env=None, fail_bulk=0, fail_index=False, monkeypatch=None):
    sent = []
    tries = {"bulk": 0}

    def put_bytes(key, data, ctype):
        if key.endswith("indexes.json.gz"):
            tries["bulk"] += 1
            if tries["bulk"] <= fail_bulk:
                raise RuntimeError("503")
        elif fail_index and key.endswith("s-SPY.json"):
            raise RuntimeError("503")
        sent.append((key, data, ctype))

    if monkeypatch is not None:
        if env is None:
            monkeypatch.delenv(PUB.BULK_INDEX_ENV, raising=False)
        else:
            monkeypatch.setenv(PUB.BULK_INDEX_ENV, env)
    stats = PUB.upload({}, IDX, lambda *a: None, put_bytes, prefix="p/", jobs=1, sleep=lambda s: None, log=lambda *a: None, bulk=bulk)
    return sent, stats, tries


def test_off_by_default(monkeypatch):
    sent, stats, _ = _run(monkeypatch=monkeypatch)
    assert [k for k, _, _ in sent if k.endswith(".gz")] == []
    assert "bulk_bytes" not in stats


def test_on_by_env_written_last_with_every_index_verbatim(monkeypatch):
    sent, stats, _ = _run(env="1", monkeypatch=monkeypatch)
    keys = [k for k, _, _ in sent]
    assert keys[-1] == "p/v1/indexes.json.gz"
    assert sorted(keys[:-1]) == ["p/v1/index/s-BRK_2EB.json", "p/v1/index/s-SPY.json"]
    key, data, ctype = sent[-1]
    assert ctype == "application/gzip"
    doc = json.loads(gzip.decompress(data))
    assert doc["v"] == 1 and doc["count"] == 2 and doc["as_of"] == "2026-12-18"
    # the very documents the edge serves one by one
    for sym, d in IDX.items():
        per = next(x for k, x, _ in sent if k == "p/" + piece.index_relpath(sym))
        assert doc["indexes"][sym] == json.loads(per) == d
    assert stats["bulk_bytes"] == len(data)
    assert PUB.bulk_index_bytes(IDX) == data, "deterministic (no gzip mtime)"
    assert data[4:8] == b"\x00\x00\x00\x00", "the gzip header carries no mtime: one publish, one etag"


def test_other_env_values_are_off_and_the_argument_wins(monkeypatch):
    for v in ("0", "true", ""):
        sent, _, _ = _run(env=v, monkeypatch=monkeypatch)
        assert not any(k.endswith(".gz") for k, _, _ in sent)
    sent, _, _ = _run(bulk=True, monkeypatch=monkeypatch)
    assert sent[-1][0].endswith("indexes.json.gz")


def test_retried_then_named(monkeypatch):
    sent, _, tries = _run(bulk=True, fail_bulk=2, monkeypatch=monkeypatch)
    assert tries["bulk"] == 3 and sent[-1][0].endswith(".gz")
    with pytest.raises(BuildError, match="bulk index failed"):
        _run(bulk=True, fail_bulk=99, monkeypatch=monkeypatch)


def test_never_written_when_a_per_symbol_index_failed(monkeypatch):
    with pytest.raises(BuildError, match="indexes failed"):
        _run(bulk=True, fail_index=True, monkeypatch=monkeypatch)
