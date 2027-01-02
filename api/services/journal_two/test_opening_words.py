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


def _position(c, pid, notes, *, user="u1", closed=True, source=None, symbol="NVDA", bought="2026-11-02T00:00:00+00:00"):
    c.execute("INSERT INTO j2_positions (id, user_id, symbol, side, entry_date, shares, original_shares, entry_price, stop_price, notes, context_at_entry, created_at, "
              "updated_at, closed_at, source) VALUES (?, ?, ?, 'Long', ?, ?, 10, 100, 95, ?, '{}', 'x', 'x', ?, ?)",
              (pid, user, symbol, bought, 0 if closed else 5, notes, BEFORE if closed else None, source))


def _trade(c, tid, pid, notes, *, user="u1", created=BEFORE, source=None):
    c.execute("INSERT INTO j2_trades (id, user_id, position_id, symbol, side, shares, entry_price, entry_date, exit_price, exit_date, original_stop, notes, pnl_dollar, "
              "pnl_percent, hold_days, result, context_at_entry, created_at, source) VALUES (?, ?, ?, 'NVDA', 'Long', 5, 100, '2026-11-02T00:00:00+00:00', 110, ?, 95, ?, 50, "
              "0.1, 1, 'Win', '{}', ?, ?)", (tid, user, pid, BEFORE, notes, created, source))


def _notes(c):
    return {r["id"]: r["notes"] for r in c.execute("SELECT id, notes FROM j2_trades ORDER BY id")}


def _a_book(c):
    _position(c, "p1", "Breakout over the 50 day, tight")
    _trade(c, "t1", "p1", None)                                       # sold in two parts: both had the words in front of them
    _trade(c, "t2", "p1", None)
    _trade(c, "t3", "p1", "Sold into strength")                       # words of its own
    _trade(c, "emptied", "p1", "")                                    # its member took them off
    _position(c, "p2", "Half is still on", closed=False)
    _trade(c, "t4", "p2", None)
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
    _position(c, "p7", "The second purchase", closed=False, source="broker", bought="2026-12-20T15:00:00+00:00")
    _trade(c, "of-the-first", "p7", None)                             # a part of the first was closed by hand; the broker's row went on
    _position(c, "p11", "The second purchase, and it is closed too", source="broker", bought="2026-12-20T15:00:00+00:00")
    _trade(c, "of-the-first-too", "p11", None)
    _position(c, "p8", "Another stock by now", symbol="AMD")
    _trade(c, "was-nvda", "p8", None)
    _trade(c, "gone", "deleted-since", None)                          # nothing is left to give
    _position(c, "p9", "Only I should read this", user="u4")
    _trade(c, "shared", "p9", None, user="u4")
    c.execute("INSERT INTO j2_settings (id, user_id, data, created_at, updated_at) VALUES ('s4', 'u4', '{\"shareJournalData\": true}', 'x', 'x')")
    _position(c, "p10", "Typed in, and the broker sent it too")
    _trade(c, "kept", "p10", None, source="broker")                   # "Keep one"
    c.execute("INSERT INTO j2_broker_dup_flags (id, user_id, manual_trade_id, broker_trade_id, confidence, status, created_at) VALUES ('f', 'u1', 'x', 'kept', 1, 'merged', 'x')")
    c.commit()


LEFT = {"own": 1, "emptied": 1, "shared": 1, "nothingLeft": 1}


def test_counting_writes_nothing(conn):
    _a_book(conn)
    before = _notes(conn)
    assert ow.count(conn) == {"step": "count", "trades": 5, "members": 2, "givenSoFar": 0, "leftAlone": LEFT}
    assert _notes(conn) == before


def test_only_a_trade_nobody_ever_wrote_on_gets_them(conn):
    _a_book(conn)
    before = _notes(conn)
    assert ow.give(conn) == {"step": "give", "trades": 5, "members": 2, "givenSoFar": 5, "leftAlone": LEFT}
    after = _notes(conn)
    assert {k: after[k] for k in after if after[k] != before[k]} == {
        "t1": "Breakout over the 50 day, tight", "t2": "Breakout over the 50 day, tight", "t4": "Half is still on", "t6": "Gap and go",
        "kept": "Typed in, and the broker sent it too"}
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
    assert ow.take_back(conn) == {"step": "take-back", "trades": 4, "members": 1, "givenSoFar": 1}
    assert _notes(conn) == {**before, "t6": "Gap and go, and a word more"}
    assert ow.give(conn)["trades"] == 4


def test_a_trade_that_closes_today_reads_like_one_that_got_them_back(conn):
    """The same field, the same words: a page cannot tell them apart."""
    _position(conn, "p1", "Breakout over the 50 day, tight", closed=False)
    _trade(conn, "old", "p1", None)
    conn.commit()
    ow.give(conn)
    new = trades.close_position("u1", "p1", {"shares": 5, "exitPrice": 111, "exitDate": "2026-12-31"}, {"breakevenRange": {"enabled": False, "unit": "$", "value": 0}}, conn=conn)["trade"]
    assert new["notes"] == _notes(conn)["old"] == "Breakout over the 50 day, tight"


def test_nothing_is_half_done_when_it_breaks_off(conn):
    _a_book(conn)
    before = _notes(conn)
    conn.execute("CREATE TRIGGER broken BEFORE UPDATE ON j2_trades WHEN NEW.id = 't6' BEGIN SELECT RAISE(ABORT, 'no'); END")
    with pytest.raises(sqlite3.Error):
        ow.give(conn)
    assert _notes(conn) == before and ow.count(conn)["givenSoFar"] == 0


def test_broken_off_between_two_parts_the_next_time_goes_on(conn, monkeypatch):
    _a_book(conn)
    before = _notes(conn)
    monkeypatch.setattr(ow, "_PART", 2)
    conn.execute("CREATE TRIGGER broken BEFORE UPDATE ON j2_trades WHEN NEW.id = 'kept' BEGIN SELECT RAISE(ABORT, 'no'); END")
    with pytest.raises(sqlite3.Error):
        ow.give(conn)
    now = _notes(conn)
    done = {k for k in now if now[k] != before[k]}
    assert 0 < len(done) < 5 and done == {r[0] for r in conn.execute("SELECT trade_id FROM j2_trades_given_words")}
    conn.execute("DROP TRIGGER broken")
    assert ow.give(conn)["trades"] == 5 - len(done) and ow.count(conn)["givenSoFar"] == 5
    assert ow.take_back(conn)["trades"] == 5 and _notes(conn) == before


@pytest.mark.parametrize("step", ["give", "take-back"])
def test_a_save_gets_in_between_two_parts(tmp_path, monkeypatch, step):
    """The one write lock of the site is not held for the whole run. A word typed on a trade whose turn has not come stands."""
    path = str(tmp_path / "auth.db")
    a = sqlite3.connect(path)
    a.row_factory = sqlite3.Row
    j2db.ensure_schema(a)
    _a_book(a)
    if step == "take-back":
        ow.give(a)
    member = sqlite3.connect(path, timeout=0)
    saved = []

    def rest(_seconds):
        if not saved:
            last = a.execute("SELECT id FROM j2_trades WHERE id IN ('t1', 't2', 't4', 't6', 'kept') AND notes IS " + ("NULL" if step == "give" else "NOT NULL")).fetchall()[-1][0]
            member.execute("UPDATE j2_trades SET notes = 'Typed just now' WHERE id = ?", (last,))
            member.commit()
            saved.append(last)

    monkeypatch.setattr(ow, "_PART", 2)
    monkeypatch.setattr(ow.time, "sleep", rest)
    assert ow.STEPS[step](a)["trades"] == 4
    assert _notes(a)[saved[0]] == "Typed just now"
    member.close()
    a.close()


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
