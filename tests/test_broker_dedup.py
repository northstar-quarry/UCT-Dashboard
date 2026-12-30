"""Tests for manual↔broker duplicate detection + flag resolution."""

from __future__ import annotations

import pytest

from api.services import auth_db
from api.services.journal_two.db import ensure_schema
from api.services.journal_two.broker import dedup


@pytest.fixture
def env(tmp_path, monkeypatch):
    dbfile = tmp_path / "auth.db"
    monkeypatch.setattr(auth_db, "_DB_PATH", str(dbfile))
    conn = auth_db.get_connection()
    ensure_schema(conn)
    conn.close()


_COLS = ("id,user_id,position_id,symbol,side,shares,entry_price,entry_date,"
         "exit_price,exit_date,original_stop,pnl_dollar,pnl_percent,hold_days,"
         "result,context_at_entry,created_at,account_id,source,setup,notes")


def _ins(tid, *, symbol="AAPL", side="Long", shares=10, ep=100.0,
         ed="2026-04-01T00:00:00Z", xp=110.0, xd="2026-04-03T00:00:00Z",
         source=None, setup=None, notes=None, user="u1"):
    conn = auth_db.get_connection()
    conn.execute(
        f"INSERT INTO j2_trades ({_COLS}) VALUES "
        "(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (tid, user, f"pos-{tid}", symbol, side, shares, ep, ed, xp, xd, ep,
         (xp - ep) * shares, 0.1, 2, "Win", "{}", ed, "acct1", source, setup, notes),
    )
    conn.commit(); conn.close()


def _flag_count(user="u1", status="pending"):
    conn = auth_db.get_connection()
    try:
        return conn.execute(
            "SELECT COUNT(*) AS n FROM j2_broker_dup_flags WHERE user_id=? AND status=?",
            (user, status),
        ).fetchone()["n"]
    finally:
        conn.close()


def _trade_ids(user="u1"):
    conn = auth_db.get_connection()
    try:
        return {r["id"] for r in conn.execute("SELECT id FROM j2_trades WHERE user_id=?", (user,)).fetchall()}
    finally:
        conn.close()


def test_exact_match_flagged(env):
    _ins("manual1", source=None, setup="VCP", notes="my thesis")
    _ins("broker1", source="broker")
    out = dedup.scan_for_duplicates("u1")
    assert out["flagged"] == 1
    assert _flag_count() == 1


def test_different_symbol_not_flagged(env):
    _ins("manual1", symbol="AAPL", source=None)
    _ins("broker1", symbol="TSLA", source="broker")
    assert dedup.scan_for_duplicates("u1")["flagged"] == 0


def test_different_side_not_flagged(env):
    _ins("manual1", side="Long", source=None)
    _ins("broker1", side="Short", source="broker")
    assert dedup.scan_for_duplicates("u1")["flagged"] == 0


def test_far_dates_not_flagged(env):
    _ins("manual1", ed="2026-01-01T00:00:00Z", xd="2026-01-03T00:00:00Z", source=None)
    _ins("broker1", ed="2026-04-01T00:00:00Z", xd="2026-04-03T00:00:00Z", source="broker")
    assert dedup.scan_for_duplicates("u1")["flagged"] == 0


def test_scan_idempotent(env):
    _ins("manual1", source=None)
    _ins("broker1", source="broker")
    dedup.scan_for_duplicates("u1")
    dedup.scan_for_duplicates("u1")  # re-run
    assert _flag_count() == 1  # no duplicate flags


def test_a_pair_that_lost_one_side_is_not_counted_as_to_sort_out(env):
    """The list leaves it out, so "1 to sort out" stood over an empty list for good."""
    from api.services.journal_two import trades
    from api.services.journal_two.broker import service
    _ins("manual1", source=None)
    _ins("broker1", source="broker")
    dedup.scan_for_duplicates("u1")
    assert (service.status("u1")["dupFlagsPending"], len(dedup.list_flags("u1"))) == (1, 1)
    assert trades.delete_trade("u1", "manual1") is True
    assert (service.status("u1")["dupFlagsPending"], len(dedup.list_flags("u1"))) == (0, 0)


def test_merge_keeps_broker_folds_notes(env):
    _ins("manual1", source=None, setup="VCP", notes="my thesis")
    _ins("broker1", source="broker", setup=None, notes=None)
    dedup.scan_for_duplicates("u1")
    flags = dedup.list_flags("u1")
    assert len(flags) == 1
    res = dedup.resolve_flag("u1", flags[0]["id"], "merge")
    assert res["status"] == "merged"
    # Manual trade gone; broker trade survives with manual's notes folded in.
    ids = _trade_ids()
    assert "manual1" not in ids and "broker1" in ids
    conn = auth_db.get_connection()
    r = conn.execute("SELECT setup, notes, source FROM j2_trades WHERE id='broker1'").fetchone()
    conn.close()
    assert r["setup"] == "VCP" and r["notes"] == "my thesis" and r["source"] == "broker"


def test_dismiss_keeps_both(env):
    _ins("manual1", source=None)
    _ins("broker1", source="broker")
    dedup.scan_for_duplicates("u1")
    flags = dedup.list_flags("u1")
    res = dedup.resolve_flag("u1", flags[0]["id"], "dismiss")
    assert res["status"] == "dismissed"
    assert {"manual1", "broker1"}.issubset(_trade_ids())
    assert _flag_count(status="pending") == 0
    assert _flag_count(status="dismissed") == 1


def test_resolve_bad_action(env):
    _ins("manual1", source=None)
    _ins("broker1", source="broker")
    dedup.scan_for_duplicates("u1")
    fid = dedup.list_flags("u1")[0]["id"]
    with pytest.raises(dedup.DupFlagError):
        dedup.resolve_flag("u1", fid, "nonsense")


def test_list_skips_stale_flag(env):
    # Flag references a manual trade that gets deleted → list skips it.
    _ins("manual1", source=None)
    _ins("broker1", source="broker")
    dedup.scan_for_duplicates("u1")
    conn = auth_db.get_connection()
    conn.execute("DELETE FROM j2_trades WHERE id='manual1'")
    conn.commit(); conn.close()
    assert dedup.list_flags("u1") == []


# ── the scan after a hand entry or a file import (Journal workspace 1d) ───────

def test_a_dismissed_pair_is_not_flagged_again_and_only_the_same_symbol_and_side_is_scored(env, monkeypatch):
    _ins("m1"); _ins("b1", source="broker")
    _ins("m2", symbol="MSFT"); _ins("b2", symbol="MSFT", source="broker")
    _ins("b3", symbol="NVDA", source="broker"); _ins("b4", side="Short", source="broker")
    scored = []
    real = dedup.confidence
    monkeypatch.setattr(dedup, "confidence", lambda m, b: scored.append((m["id"], b["id"])) or real(m, b))
    assert dedup.scan_for_duplicates("u1")["flagged"] == 2
    assert sorted(scored) == [("m1", "b1"), ("m2", "b2")]            # 2 scores, not 2 x 4
    flag = [f for f in dedup.list_flags("u1") if f["manual"]["id"] == "m1"][0]
    dedup.resolve_flag("u1", flag["id"], "dismiss")
    assert dedup.scan_for_duplicates("u1")["flagged"] == 0
    assert _flag_count() == 1 and _flag_count(status="dismissed") == 1


def test_scan_soon_runs_off_the_request_once_at_a_time_and_once_more_if_asked_meanwhile():
    runs, started = [], []

    def scan(uid):
        runs.append(uid)
        if len(runs) == 1:
            # a second entry arrives while the first scan runs: not a second thread, one more pass
            assert dedup.scan_soon(uid, scan=scan, start=started.append) is False
        if len(runs) == 2:
            raise RuntimeError("db locked")                         # a failed pass leaks nothing

    assert dedup.scan_soon("u9", scan=scan, start=lambda th: (started.append(th), th.run())) is True
    assert runs == ["u9", "u9"] and len(started) == 1
    assert started[0].daemon is True
    assert "u9" not in dedup._scanning
    # and the next entry starts a fresh one
    assert dedup.scan_soon("u9", scan=lambda uid: runs.append("again"), start=lambda th: th.run()) is True
    assert runs[-1] == "again"


def test_a_hand_entry_a_close_and_a_file_import_each_ask_for_the_scan(monkeypatch):
    from api.routers import journal_two as r
    asked = []
    monkeypatch.setattr(dedup, "scan_soon", lambda uid: asked.append(uid))
    monkeypatch.setattr(r.accounts_service, "get_or_migrate_default_account", lambda uid: {"id": "a1"})
    monkeypatch.setattr(r.accounts_service, "get_account_settings", lambda uid, aid: {})
    monkeypatch.setattr(r.trades_service, "create_trade_manual", lambda uid, p, s: {"id": "t1"})
    assert r.create_trade_manual(payload={"symbol": "AAPL"}, user={"id": "u1"}) == {"id": "t1"}
    monkeypatch.setattr(r.positions_service, "get_position", lambda uid, pid: {"accountId": "a1"})
    monkeypatch.setattr(r.trades_service, "close_position", lambda **k: {"id": "t2"})
    assert r.close_position("p1", payload={}, user={"id": "u2"}) == {"id": "t2"}
    monkeypatch.setattr(r.trades_service, "assign_csv_external_ids", lambda t: None)
    monkeypatch.setattr(r.trades_service, "bulk_insert_trades", lambda *a, **k: {"imported": 1, "skipped": 0})
    row = {"symbol": "AAPL", "side": "Long", "shares": 1, "entryPrice": 1, "entryDate": "2026-04-01",
           "exitPrice": 2, "exitDate": "2026-04-02"}
    assert r.import_confirm(payload={"trades": [row], "accountId": "a1"}, user={"id": "u3"})["imported"] == 1
    assert asked == ["u1", "u2", "u3"]
    # a scan that cannot even start never fails the entry
    monkeypatch.setattr(dedup, "scan_soon", lambda uid: (_ for _ in ()).throw(RuntimeError("no threads")))
    assert r.create_trade_manual(payload={"symbol": "AAPL"}, user={"id": "u1"}) == {"id": "t1"}
