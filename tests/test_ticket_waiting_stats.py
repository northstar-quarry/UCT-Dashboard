"""
How long members have waited on us (2026-12-09, Admin overview).

`get_ticket_stats()` counts the tickets WAITING on a reply, and the time the oldest one started waiting. An open ticket
we already answered is not waiting; a member writing again after our reply starts a new wait; a member writing twice
has waited since the FIRST of the two. The Admin overview leads with this, so a wrong answer here is the console
telling the owner members are fine when they are not (or the reverse).
"""

import uuid

import pytest

from api.services import auth_db
from api.services.auth_db import get_connection
from api.services.auth_service import add_ticket_message, create_ticket, create_user, get_ticket_stats


@pytest.fixture()
def member(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth_test.db"))
    auth_db.init_db()
    return create_user(f"member-{uuid.uuid4().hex[:6]}@example.com", "pw12345", display_name="Pat")


def _restamp(ticket_id, stamps):
    """Give a ticket's messages explicit times, in insertion order (SQLite stamps are one-second; tests need order)."""
    conn = get_connection()
    try:
        rows = conn.execute("SELECT id FROM ticket_messages WHERE ticket_id = ? ORDER BY rowid", (ticket_id,)).fetchall()
        assert len(rows) == len(stamps)
        for (mid,), at in zip(rows, stamps):
            conn.execute("UPDATE ticket_messages SET created_at = ? WHERE id = ?", (at, mid))
        conn.commit()
    finally:
        conn.close()


def _status(ticket_id, status):
    conn = get_connection()
    try:
        conn.execute("UPDATE support_tickets SET status = ? WHERE id = ?", (status, ticket_id))
        conn.commit()
    finally:
        conn.close()


def test_a_new_ticket_is_waiting_since_it_was_written(member):
    t = create_ticket(member["id"], "Chart froze", "It froze")
    _restamp(t["id"], ["2026-12-09 10:00:00"])
    s = get_ticket_stats()
    assert s["waiting"] == 1
    assert s["oldest_waiting_at"] == "2026-12-09 10:00:00"


def test_a_ticket_we_answered_is_open_but_not_waiting(member):
    t = create_ticket(member["id"], "Chart froze", "It froze")
    add_ticket_message(t["id"], "admin-1", "Fixed, try now", sender_role="admin")
    _restamp(t["id"], ["2026-12-09 10:00:00", "2026-12-09 11:00:00"])
    s = get_ticket_stats()
    assert s["open"] == 1
    assert s["waiting"] == 0
    assert s["oldest_waiting_at"] is None


def test_writing_again_after_our_reply_starts_a_new_wait_from_the_first_new_message(member):
    t = create_ticket(member["id"], "Chart froze", "It froze")
    add_ticket_message(t["id"], "admin-1", "Fixed, try now", sender_role="admin")
    add_ticket_message(t["id"], member["id"], "Still frozen")
    add_ticket_message(t["id"], member["id"], "Hello?")
    _restamp(t["id"], ["2026-12-09 08:00:00", "2026-12-09 09:00:00", "2026-12-09 12:00:00", "2026-12-09 14:00:00"])
    s = get_ticket_stats()
    assert s["waiting"] == 1
    assert s["oldest_waiting_at"] == "2026-12-09 12:00:00"   # not 08:00 (answered), not 14:00 (the later nudge)


def test_resolved_tickets_never_wait_and_the_oldest_is_across_tickets(member):
    a = create_ticket(member["id"], "A", "a")
    b = create_ticket(member["id"], "B", "b")
    c = create_ticket(member["id"], "C", "c")
    _restamp(a["id"], ["2026-12-09 09:00:00"])
    _restamp(b["id"], ["2026-12-08 09:00:00"])
    _restamp(c["id"], ["2026-12-01 09:00:00"])
    _status(c["id"], "resolved")
    s = get_ticket_stats()
    assert s["waiting"] == 2
    assert s["oldest_waiting_at"] == "2026-12-08 09:00:00"
