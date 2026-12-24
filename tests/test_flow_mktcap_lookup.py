"""FlowDB.get_mktcap_batch: the newest usable cap per symbol, found without reading a symbol's whole history."""
from __future__ import annotations

import sqlite3

from api.flow_db import FlowDB


def _db(tmp_path, rows):
    db = FlowDB(str(tmp_path / "flow.db"))
    with sqlite3.connect(db.db_path) as c:
        for i, (sym, cap) in enumerate(rows):
            c.execute("INSERT INTO flow (Symbol, MktCap, dedup_key) VALUES (?, ?, ?)", (sym, cap, f"k{i}"))
    return db


def test_the_newest_usable_cap_wins_and_a_name_without_one_is_left_out(tmp_path):
    db = _db(tmp_path, [("AAPL", "100"), ("MSFT", "7"), ("AAPL", "340897000000.0"), ("AAPL", "0"), ("AAPL", ""), ("AAPL", None),
                        ("NVDA", "0"), ("NVDA", None), ("TSLA", "n/a")])
    assert db.get_mktcap_batch([" aapl", "MSFT", "msft", "NVDA", "TSLA", "GONE", ""]) == {"AAPL": 340897000000, "MSFT": 7}
    assert db.get_mktcap_batch([]) == {}


def test_it_reads_the_newest_rows_not_all_of_them(tmp_path):
    db = _db(tmp_path, [("AAPL", str(i + 1)) for i in range(20_000)])
    steps = []
    real = sqlite3.connect

    def counting(*a, **k):
        conn = real(*a, **k)
        conn.set_progress_handler(lambda: steps.append(1), 100)
        return conn
    import api.flow_db as m
    from unittest import mock
    with mock.patch.object(m.sqlite3, "connect", counting):
        assert db.get_mktcap_batch(["AAPL"]) == {"AAPL": 20_000}
    assert len(steps) < 20, len(steps) * 100                      # a full read of the 20,000 rows is some 200,000 steps
