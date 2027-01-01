"""The words typed at the opening go back on the trades closed before they were taken along: only where there is nothing, and with a way back."""
import sqlite3
import threading

import pytest

from api.services.journal_two import db as j2db
from api.services.journal_two import opening_words as ow
from api.services.journal_two import trades

BEFORE, AFTER = "2026-11-03T15:00:00+00:00", "2027-01-01T15:00:00+00:00"


@pytest.fixture
def conn():
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    j2db.ensure_schema(c)
    yield c
    c.close()


def _position(c, pid, notes, *, user="u1", closed=True, source=None):
    c.execute("INSERT INTO j2_positions (id, user_id, symbol, side, entry_date, shares, original_shares, entry_price, stop_price, notes, context_at_entry, created_at, "
              "updated_at, closed_at, source) VALUES (?, ?, 'NVDA', 'Long', '2026-11-02T00:00:00+00:00', ?, 10, 100, 95, ?, '{}', 'x', 'x', ?, ?)",
              (pid, user, 0 if closed else 5, notes, BEFORE if closed else None, source))


def _trade(c, tid, pid, notes, *, user="u1", created=BEFORE, source=None):
    c.execute("INSERT INTO j2_trades (id, user_id, position_id, symbol, side, shares, entry_price, entry_date, exit_price, exit_date, original_stop, notes, pnl_dollar, "
              "pnl_percent, hold_days, result, context_at_entry, created_at, source) VALUES (?, ?, ?, 'NVDA', 'Long', 5, 100, '2026-11-02T00:00:00+00:00', 110, ?, 95, ?, 50, "
              "0.1, 1, 'Win', '{}', ?, ?)", (tid, user, pid, BEFORE, notes, created, source))


def _notes(c):
    return {r["id"]: r["notes"] for r in c.execute("SELECT id, notes FROM j2_trades ORDER BY id")}


def _a_book(c):
    _position(c, "p1", "Breakout over the 50 day, tight")
    _trade(c, "t1", "p1", None)                                       # sold in two parts: both had the words in front of them
    _trade(c, "t2", "p1", "  \n")
    _trade(c, "t3", "p1", "Sold into strength")                       # words of its own
    _position(c, "p2", "Half is still on", closed=False)
    _trade(c, "t4", "p2", "")
    _position(c, "p3", "  ")                                          # nothing was written
    _trade(c, "t5", "p3", None)
    _position(c, "p4", "Gap and go", user="u2")
    _trade(c, "t6", "p4", None, user="u2")
    _trade(c, "t7", "p4", None, user="u2", created=AFTER)             # took them along, and its member took them off
    _trade(c, "t8", "manual-9", None)                                 # typed in as a whole
    _position(c, "p5", "A broker's", source="broker")
    _trade(c, "t9", "p5", None, source="broker")
    _position(c, "p6", "Somebody else's", user="u3")
    _trade(c, "u1-of-p6", "p6", None)                                 # another member's position
    c.commit()


def test_counting_writes_nothing(conn):
    _a_book(conn)
    before = _notes(conn)
    assert ow.count(conn) == {"step": "count", "trades": 4, "members": 2, "keepTheirOwn": 1, "keepTheirOwnMembers": 1, "givenSoFar": 0}
    assert _notes(conn) == before


def test_only_a_trade_without_a_word_gets_them(conn):
    _a_book(conn)
    before = _notes(conn)
    assert ow.give(conn) == {"step": "give", "trades": 4, "members": 2, "keepTheirOwn": 1, "keepTheirOwnMembers": 1, "givenSoFar": 4}
    after = _notes(conn)
    assert {k: after[k] for k in after if after[k] != before[k]} == {
        "t1": "Breakout over the 50 day, tight", "t2": "Breakout over the 50 day, tight", "t4": "Half is still on", "t6": "Gap and go"}
    assert ow.give(conn)["trades"] == 0 and _notes(conn) == after                     # a second time does nothing


def test_what_a_member_takes_off_again_stays_off(conn):
    _a_book(conn)
    ow.give(conn)
    conn.execute("UPDATE j2_trades SET notes = NULL WHERE id = 't1'")
    conn.commit()
    assert ow.count(conn)["trades"] == ow.give(conn)["trades"] == 0
    assert _notes(conn)["t1"] is None


def test_the_way_back_is_exact_and_leaves_what_was_written_since(conn):
    _a_book(conn)
    before = _notes(conn)
    ow.give(conn)
    conn.execute("UPDATE j2_trades SET notes = 'Gap and go, and a word more' WHERE id = 't6'")
    conn.commit()
    assert ow.take_back(conn) == {"step": "take-back", "trades": 3, "members": 1, "keepTheirOwn": 0, "keepTheirOwnMembers": 0, "givenSoFar": 1}
    assert _notes(conn) == {**before, "t6": "Gap and go, and a word more"}
    assert ow.give(conn)["trades"] == 3


def test_a_trade_that_closes_today_reads_like_one_that_got_them_back(conn):
    """The same field, the same words: a page cannot tell them apart."""
    _position(conn, "p1", "Breakout over the 50 day, tight", closed=False)
    _trade(conn, "old", "p1", None)
    conn.commit()
    ow.give(conn)
    new = trades.close_position("u1", "p1", {"shares": 5, "exitPrice": 111, "exitDate": "2027-01-04"}, {"breakevenRange": {"enabled": False, "unit": "$", "value": 0}}, conn=conn)["trade"]
    assert new["notes"] == _notes(conn)["old"] == "Breakout over the 50 day, tight"


def test_nothing_is_half_done_when_it_breaks_off(conn):
    _a_book(conn)
    before = _notes(conn)
    conn.execute("CREATE TRIGGER broken BEFORE UPDATE ON j2_trades WHEN NEW.id = 't6' BEGIN SELECT RAISE(ABORT, 'no'); END")
    with pytest.raises(sqlite3.Error):
        ow.give(conn)
    assert _notes(conn) == before and ow.count(conn)["givenSoFar"] == 0


def test_a_word_typed_meanwhile_is_never_lost(tmp_path):
    """Two connections, as on the live site: whoever comes second waits, and the member's word stands in the end."""
    path = str(tmp_path / "auth.db")
    a = sqlite3.connect(path, timeout=10, check_same_thread=False)
    a.row_factory = sqlite3.Row
    j2db.ensure_schema(a)
    _position(a, "p1", "From the opening")
    _trade(a, "t1", "p1", None)
    a.commit()
    a.execute("BEGIN IMMEDIATE")
    a.execute("UPDATE j2_trades SET notes = 'Typed just now' WHERE id = 't1'")
    said = {}

    def other():
        b = sqlite3.connect(path, timeout=10)
        b.row_factory = sqlite3.Row
        said.update(ow.give(b))
        b.close()

    th = threading.Thread(target=other)
    th.start()
    th.join(0.3)
    assert th.is_alive()
    a.commit()
    th.join(10)
    assert said["trades"] == 0 and _notes(a) == {"t1": "Typed just now"}
    a.close()
