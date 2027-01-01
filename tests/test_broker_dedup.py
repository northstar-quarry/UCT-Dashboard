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


def _flags(user="u1"):
    conn = auth_db.get_connection()
    try:
        return [dict(r) for r in conn.execute("SELECT * FROM j2_broker_dup_flags WHERE user_id=?", (user,))]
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


@pytest.mark.parametrize("odd", ("2026-06-01T09:30:00", "2026-06-01", "some day", ""))
def test_a_date_that_reads_oddly_does_not_stop_the_search(env, odd):
    """Until 2026-12-31 one stamp without a time zone ended it for all trades, and nobody heard of it."""
    _ins("odd", ed=odd, source=None)
    _ins("manual1", symbol="AMD", source=None)
    _ins("broker1", source="broker")
    _ins("broker2", symbol="AMD", source="broker")
    dedup.scan_for_duplicates("u1")
    assert ("manual1", "broker2") in {(f["manual_trade_id"], f["broker_trade_id"]) for f in _flags()}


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


CLOSED = "\n\n---\nClose: "


@pytest.mark.parametrize("sent, typed, kept", [
    ("Breakout", "Breakout" + CLOSED + "sold half", "Breakout" + CLOSED + "sold half"),
    ("Breakout" + CLOSED + "sold half", "Breakout", "Breakout" + CLOSED + "sold half"),
    ("Breakout" + CLOSED + "sold half", "Breakout" + CLOSED + "sold the rest", "Breakout" + CLOSED + "sold half" + CLOSED + "sold the rest"),
    ("Breakout" + CLOSED + "sold half", "Breakout" + CLOSED + "sold", "Breakout" + CLOSED + "sold half" + CLOSED + "sold"),
    ("Breakout" + CLOSED + "sold", "Breakout" + CLOSED + "sold", "Breakout" + CLOSED + "sold"),
    ("Breakout", "Breakout", "Breakout"),
    ("Breakout", "Breakout of the year", "Breakout\n\nBreakout of the year"),
    ("Close: too early", "Close: on plan", "Close: too early\n\nClose: on plan"),
])
def test_keep_one_says_once_what_was_written_when_the_position_was_opened(env, sent, typed, kept):
    """What stood on a position goes along to every trade it makes, so the typed one and the broker's both have it."""
    _ins("manual1", source=None, notes=typed)
    _ins("broker1", source="broker", notes=sent)
    dedup.scan_for_duplicates("u1")
    dedup.resolve_flag("u1", dedup.list_flags("u1")[0]["id"], "merge")
    assert _sql("SELECT notes FROM j2_trades WHERE id = 'broker1'")[0]["notes"] == kept


def _pair(**typed):
    """One trade, typed in and sent by the broker; the flag that asks about it."""
    _ins("typed", source=None)
    _ins("sent", source="broker")
    _sql("UPDATE j2_trades SET external_id = 'bk:1' WHERE id = 'sent'")
    if typed:
        _sql(f"UPDATE j2_trades SET {', '.join(f'{c} = ?' for c in typed)} WHERE id = 'typed'", *typed.values())
    dedup.scan_for_duplicates("u1")
    return dedup.list_flags("u1")[0]["id"]


def _sql(sql, *args):
    conn = auth_db.get_connection()
    try:
        rows = [dict(r) for r in conn.execute(sql, args)]
        conn.commit()
        return rows
    finally:
        conn.close()


def _review(trade_id, body):
    _sql("INSERT INTO j2_trade_reviews (id, user_id, account_id, trade_id, body, created_at) VALUES (?, 'u1', 'acct1', ?, ?, 'x')", f"rv-{trade_id}", trade_id, body)


def test_keep_one_keeps_everything_the_typed_one_was_given(env, tmp_path, monkeypatch):
    """Its review, its screenshots, its plan, its ticked rules and the notes that name it were lost with it."""
    from api.services.journal_two import trade_attachments, trade_refs
    monkeypatch.setattr(trade_attachments, "_ATTACHMENT_ROOT", tmp_path / "pictures")
    flag = _pair(setup="VCP", mistake_tags='["chased"]', original_stop=95.0)
    folder = tmp_path / "pictures" / "u1" / "trades" / "id_typed"
    folder.mkdir(parents=True)
    (folder / "p1.png").write_bytes(b"picture")
    _sql("INSERT INTO j2_trade_attachments (id, user_id, trade_ref, filename, created_at) VALUES ('p1', 'u1', 'id:typed', 'p1.png', 'x')")
    _sql("INSERT INTO j2_trade_adherence (user_id, trade_ref, checked_rule_ids, updated_at) VALUES ('u1', 'id:typed', '[\"r1\"]', 'x')")
    _sql("INSERT INTO j2_trade_plan_links (user_id, trade_ref, symbol, source_kind, match_tier, note_id, plan_json, matched_at)"
         " VALUES ('u1', 'id:typed', 'AAPL', 'note', 'x', 'n1', '{}', 'x')")
    _sql("UPDATE j2_trades SET mistake_tags = '[]', notes = 'from the broker''s row' WHERE id = 'sent'")
    _sql("UPDATE j2_trades SET notes = 'my thesis' WHERE id = 'typed'")
    _review("typed", "held too long")
    assert dedup.resolve_flag("u1", flag, "merge") == {"id": flag, "status": "merged"}
    now, = _sql("SELECT * FROM j2_trades")
    assert (now["id"], now["external_id"], now["source"]) == ("typed", "bk:1", "broker")            # the id its review and its notes name
    assert (now["setup"], now["mistake_tags"], now["notes"]) == ("VCP", '["chased"]', "from the broker's row\n\nmy thesis")
    assert (now["original_stop"], now["r_multiple"]) == (95.0, 2.0)                                  # (110 - 100) / (100 - 95)
    assert _sql("SELECT trade_id, body FROM j2_trade_reviews") == [{"trade_id": "typed", "body": "held too long"}]
    for table in ("j2_trade_attachments", "j2_trade_adherence", "j2_trade_plan_links"):
        assert _sql(f"SELECT trade_ref FROM {table}") == [{"trade_ref": "ext:bk:1"}], table
    assert (tmp_path / "pictures" / "u1" / "trades" / "ext_bk_1" / "p1.png").read_bytes() == b"picture"
    conn = auth_db.get_connection()
    try:
        for name in ("id:typed", "id:sent", "ext:bk:1"):
            assert trade_refs.resolve_trade_by_ref("u1", name, conn)["id"] == "typed", name
    finally:
        conn.close()


def test_keep_one_of_a_trade_from_a_file_keeps_its_screenshots_and_ticks(env, tmp_path, monkeypatch):
    """A trade from a file has an external id as well, and still files its things under its own id."""
    from api.services.journal_two import trade_attachments
    monkeypatch.setattr(trade_attachments, "_ATTACHMENT_ROOT", tmp_path / "pictures")
    flag = _pair(source="csv", external_id="csv:1")
    _sql("INSERT INTO j2_trade_attachments (id, user_id, trade_ref, filename, created_at) VALUES ('p1', 'u1', 'id:typed', 'p1.png', 'x')")
    _sql("INSERT INTO j2_trade_adherence (user_id, trade_ref, checked_rule_ids, updated_at) VALUES ('u1', 'id:typed', '[]', 'x')")
    dedup.resolve_flag("u1", flag, "merge")
    for table in ("j2_trade_attachments", "j2_trade_adherence"):
        assert _sql(f"SELECT trade_ref FROM {table}") == [{"trade_ref": "ext:bk:1"}], table


def test_keep_one_keeps_what_the_typed_ones_position_was_given(env):
    """The rules ticked before the entry, a plan's link and Compass's answer to the plan hang on the position, not on the trade."""
    from api.services.journal_two import adherence_store, note_trade_links
    from api.services.journal_two.trade_refs import trade_ref_for_row
    from api.services.journal_two.trader_blocks import adherence_of_trade
    verdict = '{"compass_verdict_id": "v1", "compass_verdict_label": "SKIP"}'
    flag = _pair(context_at_entry=verdict)
    _sql("INSERT INTO j2_trade_adherence (user_id, trade_ref, checked_rule_ids, updated_at) VALUES ('u1', 'pos:pos-typed', '[]', 'x')")
    _sql("INSERT INTO j2_note_embeds (note_id, user_id, position, widget_id, trade_ref, trade_ref_type) VALUES ('n1', 'u1', 0, 'trade', 'pos-typed', 'position')")
    dedup.resolve_flag("u1", flag, "merge")
    now, = _sql("SELECT * FROM j2_trades")
    conn = auth_db.get_connection()
    try:
        ticked = adherence_of_trade(lambda ref: adherence_store.get_adherence("u1", ref, conn=conn), trade_ref_for_row(now), now["position_id"])
        notes = note_trade_links.notes_linked_to_trade(conn, "u1", now["id"], "equity_trade")
    finally:
        conn.close()
    assert (now["context_at_entry"], ticked is not None, notes) == (verdict, True, ["n1"])


def test_keep_one_leaves_the_brokers_id_alone_when_only_that_is_named(env):
    flag = _pair(setup="VCP")
    _review("sent", "sold too early")
    dedup.resolve_flag("u1", flag, "merge")
    now, = _sql("SELECT id, setup FROM j2_trades")
    assert now == {"id": "sent", "setup": "VCP"} and _sql("SELECT trade_id FROM j2_trade_reviews") == [{"trade_id": "sent"}]


def test_keep_one_with_two_reviews_keeps_the_typed_ones(env):
    flag = _pair()
    _review("sent", "sold too early")
    _review("typed", "held too long")
    dedup.resolve_flag("u1", flag, "merge")
    now, = _sql("SELECT id FROM j2_trades")
    assert now["id"] == "typed" and {"trade_id": "typed", "body": "held too long"} in _sql("SELECT trade_id, body FROM j2_trade_reviews")


@pytest.mark.parametrize("typed,sent,stop,r", ((0.0, 100.0, 100.0, None), (100.0, 100.0, 100.0, None), (105.0, 100.0, 100.0, None), (95.0, 98.0, 98.0, 5.0)))
def test_keep_one_takes_the_typed_stop_only_when_it_is_one(env, typed, sent, stop, r):
    """No stop, the placeholder, one on the wrong side of the entry; and the one set on the broker's own row goes first."""
    flag = _pair(original_stop=typed)
    _sql("UPDATE j2_trades SET original_stop = ?, r_multiple = ? WHERE id = 'sent'", sent, r)
    dedup.resolve_flag("u1", flag, "merge")
    now, = _sql("SELECT original_stop, r_multiple FROM j2_trades")
    assert (now["original_stop"], now["r_multiple"]) == (stop, r)


def test_keep_one_deletes_nothing_when_the_brokers_trade_is_gone(env):
    flag = _pair(notes="my thesis")
    _sql("DELETE FROM j2_trades WHERE id = 'sent'")
    with pytest.raises(dedup.DupFlagError, match="Nothing was deleted"):
        dedup.resolve_flag("u1", flag, "merge")
    assert _trade_ids() == {"typed"} and _flag_count() == 1


def test_after_keep_one_the_other_pairs_still_ask_the_right_question(env):
    """The typed trade looked like two of the broker's, and the broker's like two typed ones."""
    _ins("typed2", source=None)
    _ins("sent2", source="broker")
    _sql("UPDATE j2_trades SET external_id = 'bk:2' WHERE id = 'sent2'")
    _pair()
    flag, = [f["id"] for f in dedup.list_flags("u1") if (f["manual"]["id"], f["broker"]["id"]) == ("typed", "sent")]
    _review("typed", "held too long")
    dedup.resolve_flag("u1", flag, "merge")
    dedup.scan_for_duplicates("u1")
    assert sorted((f["manual"]["id"], f["broker"]["id"]) for f in dedup.list_flags("u1")) == [("typed2", "sent2"), ("typed2", "typed")]
    assert all(f["manual"]["source"] is None and f["broker"]["source"] == "broker" for f in dedup.list_flags("u1"))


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
