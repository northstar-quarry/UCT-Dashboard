"""/api/ticker-search on a web FOLLOWER (2026-12-01).

Measured 2026-12-01 14:00-17:40Z (request_timing, the leader's settled minutes): /api/ticker-search p50 1,000 ms and
p95 10,000 ms on the GIL-bound leader, every keystroke of every symbol box. The search itself is a ~15K-row Python
scan (sub-10 ms alone); it was the leader's interpreter it waited for. A follower now answers it from the same index:
the leader's disk snapshot (`ticker_search_index.json`, already written on every build) and the dollar-volume ranking
map, which the leader now also writes to the volume (`ticker_search_liquidity.json`), re-read when either file
changes. No index yet = the leader answers. A follower never queues the name backfill (a vendor read).
"""
from __future__ import annotations

import json

import pytest
from starlette.responses import Response

from api.routers import ticker_search as ts
from api.services import ticker_search_index as tsi
from api.services import web_follower_proxy as wfp
from api.services import web_roles


def _row(sym, name="", typ="stock"):
    return {"sym": sym, "name": name, "name_lc": name.lower(), "type": typ, "exch": "", "entity_id": None}


ROWS = [_row(s, n) for s, n in (("NVA", ""), ("NVDA", "NVIDIA Corp"), ("NVO", "Novo Nordisk"), ("NVDL", "GraniteShares 2x NVDA"))]
LIQ = {"NVDA": 3.0e10, "NVO": 1.2e9}


@pytest.fixture
def volume(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(tsi, "_SNAP_PATH", str(tmp_path / "ticker_search_index.json"))
    monkeypatch.setattr(tsi, "_INDEX", [])
    monkeypatch.setattr(tsi, "_BY_SYM", {})
    monkeypatch.setattr(tsi, "_LIQ", {})
    monkeypatch.setattr(tsi, "_FOLLOWER_SEEN", {}, raising=False)
    monkeypatch.setattr(tsi, "_grouped_dollar_volume", lambda today, **k: {})
    yield tmp_path
    monkeypatch.setattr(web_roles, "_role", "solo")


def _leader_writes(monkeypatch, tmp_path):
    """What the leader's build and liquidity loop leave on the volume."""
    from api.services import bars_sqlite
    monkeypatch.setattr(tsi, "_collect_rows", lambda: [dict(r) for r in ROWS])
    assert tsi.build_index() == len(ROWS)
    monkeypatch.setattr(bars_sqlite, "avg_dollar_volume_bulk", lambda *a: dict(LIQ))
    assert tsi.refresh_liquidity() == len(LIQ)
    leader_answer = tsi.search("NV", limit=4)
    monkeypatch.setattr(tsi, "_INDEX", [])            # a FOLLOWER process: nothing in memory
    monkeypatch.setattr(tsi, "_BY_SYM", {})
    monkeypatch.setattr(tsi, "_LIQ", {})
    return leader_answer


def test_the_leader_keeps_its_ranking_map_on_the_volume(volume, monkeypatch):
    _leader_writes(monkeypatch, volume)
    doc = json.loads((volume / tsi.LIQ_FILE).read_text(encoding="utf-8"))
    assert doc["liq"] == LIQ


def test_a_follower_answers_exactly_what_the_leader_would(volume, monkeypatch):
    leader_answer = _leader_writes(monkeypatch, volume)
    monkeypatch.setattr(web_roles, "_role", "follower")
    backfills = []
    monkeypatch.setattr(ts, "_enqueue_name_backfill", lambda t: backfills.append(t))
    out = ts.ticker_search(q="NV", limit=4, type="stock", uct_session=None, response=Response())
    assert not isinstance(out, Response), "the follower handed it off"
    assert [r["ticker"] for r in out["results"]] == [r["ticker"] for r in leader_answer]
    assert [r["ticker"] for r in out["results"]][:2] == ["NVDA", "NVO"], "the ranking map did not reach the follower"
    assert backfills == [], "a follower queued a vendor read"


def test_a_follower_re_reads_a_rebuilt_index(volume, monkeypatch):
    _leader_writes(monkeypatch, volume)
    monkeypatch.setattr(web_roles, "_role", "follower")
    tsi.follower_sync(force=True)
    assert tsi.contains("NVDA")
    import os
    import time
    monkeypatch.setattr(tsi, "_INDEX", list(tsi._INDEX))
    snap = json.loads((volume / "ticker_search_index.json").read_text(encoding="utf-8"))
    snap["rows"].append({"s": "NEWCO", "n": "New Co", "t": "stock", "e": "", "eid": None, "mt": None})
    (volume / "ticker_search_index.json").write_text(json.dumps(snap), encoding="utf-8")
    later = time.time() + 5
    os.utime(volume / "ticker_search_index.json", (later, later))
    tsi.follower_sync(force=True)
    assert tsi.contains("NEWCO")


def test_no_index_on_the_volume_is_the_leaders(volume, monkeypatch):
    monkeypatch.setattr(web_roles, "_role", "follower")
    out = ts.ticker_search(q="NV", limit=4, type="stock", uct_session=None, response=Response())
    assert isinstance(out, Response) and out.headers.get(wfp.HAND_OFF_HEADER.decode()) == "1"


def test_the_route_is_a_follower_route():
    assert "/api/ticker-search" in wfp.FOLLOWER_ROUTES


def test_under_pytest_without_data_dir_nothing_is_written(monkeypatch):
    monkeypatch.delenv("DATA_DIR", raising=False)
    assert tsi._liq_path() is None
