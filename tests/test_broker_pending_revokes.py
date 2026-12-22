"""The SnapTrade half of an account deletion is durable (`broker/pending_revokes.py`, Lane X, 2026-12-21).

`tests/test_account_deletion_end_to_end.py` runs the whole sequence through a real deletion (SnapTrade down on
the day, sent again, accepted, confirmed against SnapTrade's user list). These are the edges it does not reach:
the queue rides the deleting transaction, an unconfigured pod waits instead of dropping, ops is told once, and
a member with no brokerage link queues nothing. No network: SnapTrade is a fake object throughout.
"""
from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone

import pytest

from api.services.journal_two.broker import pending_revokes as pr
from api.services.journal_two.broker import snaptrade_client as snap

NOW = datetime(2026, 12, 21, 12, 0, tzinfo=timezone.utc)
UID = "member-with-a-broker-0001"


class _Fake:
    def __init__(self, users=(), fail=None):
        self.users, self.fail, self.deletes = set(users), fail, []
        self.authentication = self

    def delete_snap_trade_user(self, user_id):
        self.deletes.append(user_id)
        if self.fail:
            raise self.fail
        return {"status": "deleted"}

    def list_snap_trade_users(self):
        if self.fail:
            raise self.fail
        return sorted(self.users)


async def _no_sleep(_s):
    return None


@pytest.fixture
def conn(monkeypatch):
    monkeypatch.setenv("SNAPTRADE_CLIENT_ID", "test-client")
    monkeypatch.setenv("SNAPTRADE_CONSUMER_KEY", "test-key")
    monkeypatch.setattr(snap, "_retry_sleep", _no_sleep)
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    c.execute("CREATE TABLE j2_broker_users (user_id TEXT PRIMARY KEY, snaptrade_user_id TEXT, user_secret_enc TEXT)")
    c.execute("INSERT INTO j2_broker_users VALUES (?, ?, 'enc')", (UID, UID))
    c.commit()
    yield c
    snap.reset()
    c.close()


def test_the_queue_row_rides_the_transaction_that_deletes_the_broker_row(conn):
    assert pr.enqueue_for_user(conn, UID, now=NOW) == UID
    conn.execute("DELETE FROM j2_broker_users WHERE user_id = ?", (UID,))
    conn.rollback()                                        # the deletion failed: neither happened
    assert conn.execute("SELECT COUNT(*) FROM j2_broker_users").fetchone()[0] == 1
    assert pr.pending(conn) == []
    assert pr.enqueue_for_user(conn, UID, now=NOW) == UID
    assert pr.enqueue_for_user(conn, UID, now=NOW) == UID  # asked twice: one row
    conn.commit()
    assert [r["snaptrade_user_id"] for r in pr.pending(conn)] == [UID]


def test_a_member_with_no_brokerage_link_queues_nothing(conn):
    assert pr.enqueue_for_user(conn, "someone-else", now=NOW) is None
    bare = sqlite3.connect(":memory:")                     # a database with no broker tables at all
    assert pr.enqueue_for_user(bare, UID, now=NOW) is None and pr.pending(bare) == []
    bare.close()


def test_an_unconfigured_pod_waits_and_never_drops(conn, monkeypatch):
    pr.enqueue_for_user(conn, UID, now=NOW)
    conn.commit()
    monkeypatch.delenv("SNAPTRADE_CLIENT_ID")
    fake = _Fake({UID})
    snap.configure(fake)
    assert pr.run_due(now=NOW, conn=conn)["skipped"] == "not-configured"
    assert fake.deletes == [] and len(pr.pending(conn)) == 1


def test_ops_is_told_once_and_the_retries_go_on(conn):
    pr.enqueue_for_user(conn, UID, now=NOW)
    conn.commit()
    fake = _Fake({UID}, fail=ConnectionError("down"))
    snap.configure(fake)
    pings, when = [], NOW
    for _ in range(pr.ALERT_AFTER + 3):
        when += timedelta(seconds=pr.MAX_BACKOFF_S + 1)
        assert pr.run_due(now=when, ping=pings.append, conn=conn)["failed"] == 1
    assert len(pings) == 1 and UID not in pings[0]         # one ping, and it names nobody
    row = pr.pending(conn)[0]
    assert row["attempts"] == pr.ALERT_AFTER + 3 and row["alerted"] == 1 and "down" in row["last_error"]
    # ...and the moment SnapTrade answers, the revoke goes through and is confirmed.
    fake.fail = None
    when += timedelta(seconds=pr.MAX_BACKOFF_S + 1)
    assert pr.run_due(now=when, ping=pings.append, conn=conn)["accepted"] == 1
    fake.users.clear()
    assert pr.run_due(now=when + timedelta(hours=1), conn=conn)["confirmed"] == 1
    assert pr.pending(conn) == [] and len(pings) == 1


def test_a_user_snaptrade_no_longer_lists_is_confirmed_without_another_call(conn):
    pr.enqueue_for_user(conn, UID, now=NOW)
    conn.commit()
    fake = _Fake(set())                                    # already gone on their side
    snap.configure(fake)
    assert pr.run_due(now=NOW, conn=conn)["confirmed"] == 1
    assert fake.deletes == [] and pr.pending(conn) == []


def test_an_accepted_revoke_still_listed_after_the_window_is_sent_again(conn):
    pr.enqueue_for_user(conn, UID, now=NOW)
    conn.commit()
    fake = _Fake({UID})
    snap.configure(fake)
    assert pr.run_due(now=NOW, conn=conn)["accepted"] == 1
    assert pr.run_due(now=NOW + timedelta(hours=1), conn=conn)["waiting"] == 1
    assert pr.run_due(now=NOW + timedelta(seconds=pr.RESEND_AFTER_S + 3600), conn=conn)["accepted"] == 1
    assert fake.deletes == [UID, UID]
