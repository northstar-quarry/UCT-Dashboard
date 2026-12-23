"""ONE SOURCE for the members' tracked symbols (2026-12-01, api/services/member_list.py).

The worker's auth.db is a stale May 5 copy: its prewarm and deep-history warm read 0 watchlist symbols from it on 12-01.
Web (the live auth.db) publishes the list to R2; the worker reads it there, falling back to its own auth.db only when
R2 cannot answer, loudly. A failed or empty web read never publishes. No synthetic member data leaves this file.
"""
import ast
import json
import pathlib
import sqlite3

import pytest

from api.services import data_sync, member_list

REPO = pathlib.Path(__file__).resolve().parent.parent


@pytest.fixture
def authdb(tmp_path, monkeypatch):
    p = tmp_path / "auth.db"
    c = sqlite3.connect(p)
    c.execute("CREATE TABLE watchlist_items (sym TEXT)")
    c.execute("CREATE TABLE ticker_tags (sym TEXT)")
    c.executemany("INSERT INTO watchlist_items VALUES (?)", [("aapl",), ("NVDA",), ("ECON:CPI",)])
    c.executemany("INSERT INTO ticker_tags VALUES (?)", [("tsll",)])
    c.commit()
    c.close()
    from api.services import auth_db

    def _conn():
        x = sqlite3.connect(p)
        return x
    monkeypatch.setattr(auth_db, "get_connection", _conn)
    return p


@pytest.fixture
def r2(monkeypatch):
    store = {}

    class _Body:
        def __init__(self, b):
            self.b = b

        def read(self):
            return self.b

    class _Client:
        def put_object(self, Bucket, Key, Body, ContentType):
            store[Key] = Body

        def get_object(self, Bucket, Key):
            if Key not in store:
                raise KeyError(Key)
            return {"Body": _Body(store[Key])}
    monkeypatch.setattr(data_sync, "_client", lambda: _Client())
    monkeypatch.setattr(data_sync, "_bucket", lambda: "bucket")
    return store


def test_web_reads_its_live_auth_db(authdb, monkeypatch):
    monkeypatch.delenv("WORKER_ENABLED", raising=False)
    assert member_list.member_symbols() == {"AAPL", "NVDA", "TSLL"}      # never an ECON:* series


def test_web_publishes_and_the_worker_reads_r2_not_its_stale_auth_db(authdb, r2, monkeypatch):
    monkeypatch.delenv("WORKER_ENABLED", raising=False)
    assert member_list.publish() is True
    assert json.loads(r2["member_lists.json"])["symbols"] == ["AAPL", "NVDA", "TSLL"]
    monkeypatch.setenv("WORKER_ENABLED", "1")
    from api.services import auth_db
    monkeypatch.setattr(auth_db, "get_connection", lambda: (_ for _ in ()).throw(AssertionError("stale auth.db read")))
    assert member_list.member_symbols() == {"AAPL", "NVDA", "TSLL"}
    assert member_list.status()["source"] == "r2"


def test_the_worker_falls_back_to_its_auth_db_loudly_only_when_r2_cannot_answer(authdb, monkeypatch, caplog):
    monkeypatch.setenv("WORKER_ENABLED", "1")
    monkeypatch.setattr(data_sync, "get_member_lists", lambda: None)
    with caplog.at_level("WARNING"):
        assert member_list.member_symbols() == {"AAPL", "NVDA", "TSLL"}
    assert any("UNREADABLE" in r.getMessage() for r in caplog.records)
    assert member_list.status()["source"] == "auth.db-fallback"


def test_an_empty_read_never_publishes(r2, monkeypatch, caplog):
    monkeypatch.delenv("WORKER_ENABLED", raising=False)
    monkeypatch.setattr(member_list, "read_auth_db", lambda: set())
    before = member_list.status()["skipped_empty"]
    with caplog.at_level("WARNING"):
        assert member_list.publish() is False
    assert "member_lists.json" not in r2
    assert member_list.status()["skipped_empty"] == before + 1               # refused HERE, and said so
    assert any("NOT published" in r.getMessage() for r in caplog.records)


def test_the_worker_never_publishes(monkeypatch):
    monkeypatch.setenv("WORKER_ENABLED", "1")
    assert member_list.start_publisher() is False


def test_a_stale_r2_list_is_used_and_said_so(monkeypatch, caplog):
    import time
    monkeypatch.setenv("WORKER_ENABLED", "1")
    monkeypatch.setattr(data_sync, "get_member_lists", lambda: {"symbols": ["X"], "at": time.time() - 10 * 3600})
    with caplog.at_level("WARNING"):
        assert member_list.member_symbols() == {"X"}
    assert any("h old" in r.getMessage() for r in caplog.records)


def test_the_worker_side_readers_go_through_the_one_source(authdb, r2, monkeypatch):
    from api.services import bars_prewarm
    monkeypatch.setenv("WORKER_ENABLED", "1")
    r2["member_lists.json"] = json.dumps({"symbols": ["ONLYR2"], "at": 9e12}).encode()
    assert bars_prewarm._collect_watchlist_and_tag_tickers() == {"ONLYR2"}


def test_the_warm_never_asks_a_provider_for_our_own_symbols(monkeypatch):
    """Theme indexes and breadth symbols sit in members' lists; no provider has them (2026-12-22)."""
    from api.services import bars_prewarm, member_list
    held = {"AAPL", "BRK.B", "UCTT", "SPY", "$IDX:STAPLES", "$IDX:3D-PRINTING", "UCTA50"}
    monkeypatch.setattr(member_list, "member_symbols", lambda: set(held))
    assert bars_prewarm._collect_watchlist_and_tag_tickers() == {"AAPL", "BRK.B", "UCTT", "SPY"}


def test_no_worker_side_module_reads_the_member_tables_itself():
    """ONE source: the member tables are named only by member_list among the worker's warmers."""
    for rel in ("api/services/bars_prewarm.py", "api/services/deep_history_warm.py"):
        tree = ast.parse((REPO / rel).read_text(encoding="utf-8"))
        names = {n.value for n in ast.walk(tree) if isinstance(n, ast.Constant) and isinstance(n.value, str)}
        assert not {"watchlist_items", "ticker_tags"} & names, rel
    src = (REPO / "api" / "main.py").read_text(encoding="utf-8")
    assert '_js_ml.leader_runs("member_list_publish")' in src
    assert '_js.on_handback("member_list_publish", _js_ml2.start_publisher)' in src
    from api.services import jobs_split
    assert jobs_split.MOVABLE["member_list_publish"][0] == "api.services.member_list:start_publisher"
