"""The Screener's tables are read into memory once at boot (2026-12-25): the first member to open the page after a deploy
waited 11 to 14 s, most of it for the disk. `snapshot_db.read_into_memory` and its place in the boot thread."""
import sqlite3
import threading

import pytest

from api.services.screener import live_tier, snapshot_db


@pytest.fixture
def db(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "screener.db"))
    snapshot_db.init_db()
    return tmp_path / "screener.db"


def _statements(monkeypatch):
    seen, connect = [], snapshot_db.connect

    def traced(*a, **k):
        conn = connect(*a, **k)
        conn.set_trace_callback(seen.append)
        return conn
    monkeypatch.setattr(snapshot_db, "connect", traced)
    return seen


def test_every_column_of_both_tables_is_read_and_a_new_one_joins_by_itself(db, monkeypatch):
    snapshot_db.upsert_rows([{"ticker": "AAA", "price": 10.0}, {"ticker": "BBB", "price": None}])
    with snapshot_db.connect() as conn:
        conn.execute("ALTER TABLE screener_rows ADD COLUMN added_next_year REAL")
        conn.commit()
        cols = {t: [r[1] for r in conn.execute(f"PRAGMA table_info({t})")]
                for t in ("screener_rows", live_tier.LIVE_TABLE)}
    seen = _statements(monkeypatch)

    assert snapshot_db.read_into_memory() == {"screener_rows": 2, live_tier.LIVE_TABLE: 0}

    for table, names in cols.items():
        [read] = [s for s in seen if s.startswith("SELECT") and s.endswith(f"FROM {table}")]
        assert [c for c in names if f'SUM("{c}" > 0)' not in read] == []
    assert "added_next_year" in cols["screener_rows"] and len(cols["screener_rows"]) > 300


def test_the_read_goes_through_the_rows_and_not_an_index(db):
    """`COUNT(*)` alone walks the ticker index: the rows, and the pages after each row's first, stay on the disk."""
    with snapshot_db.connect() as conn:
        def plan(sql):
            return " ".join(r[3] for r in conn.execute("EXPLAIN QUERY PLAN " + sql))
        assert "INDEX" in plan("SELECT COUNT(*) FROM screener_rows")            # the control
        assert "INDEX" not in plan('SELECT COUNT(*), SUM("price" > 0) FROM screener_rows')


def test_no_table_yet_reads_nothing(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "empty.db"))
    assert snapshot_db.read_into_memory() == {}


@pytest.mark.parametrize("fails", [False, True])
def test_boot_reads_them_before_it_waits_and_a_failed_read_stops_nothing(monkeypatch, capsys, fails):
    import api.main as main
    monkeypatch.setenv("SCREENER_SNAPSHOT_WARM_ENABLED", "1")
    monkeypatch.setenv("SCREENER_SNAPSHOT_WARM_DELAY_SECS", "7.25")
    order = []

    def read():
        order.append(("read", threading.current_thread().name))
        if fails:
            raise sqlite3.OperationalError("disk I/O error")
        return {"screener_rows": 5000}
    monkeypatch.setattr(snapshot_db, "init_db", lambda *a, **k: order.append(("init", "")))
    monkeypatch.setattr(snapshot_db, "read_into_memory", read)
    monkeypatch.setattr(snapshot_db, "count_rows", lambda *a, **k: order.append(("count", "")) or 5000)
    monkeypatch.setattr(main.time, "sleep", lambda s: order.append(("sleep", s)) if s == 7.25 else None)

    t = main.start_screener_snapshot_warm()
    t.join(timeout=10)
    assert not t.is_alive()

    assert order == [("init", ""), ("read", "screener-warm"), ("sleep", 7.25), ("init", ""), ("count", "")]
    out = capsys.readouterr().out
    assert ("NOT read into memory: OperationalError" in out) is fails
    assert ("read into memory in" in out) is not fails
