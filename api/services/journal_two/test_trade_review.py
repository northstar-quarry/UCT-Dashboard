"""Tests for the per-trade Compass review service."""
from __future__ import annotations
import importlib, json, os, sqlite3, tempfile, uuid
from datetime import datetime, timezone
import pytest


@pytest.fixture
def db_conn(monkeypatch):
    tmp = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
    tmp.close()
    monkeypatch.setenv("AUTH_DB_PATH", tmp.name)
    from api.services import auth_db
    importlib.reload(auth_db)
    auth_db.init_db()
    conn = sqlite3.connect(tmp.name)
    conn.row_factory = sqlite3.Row
    yield conn
    conn.close()
    os.unlink(tmp.name)


def _seed_account(db_conn, user_id="u_r"):
    from api.services.journal_two import accounts as accounts_service
    return accounts_service.get_or_migrate_default_account(user_id, conn=db_conn)


def _insert_trade(conn, *, user_id, account_id, exit_iso, **kwargs):
    defaults = dict(
        symbol="NVDA", side="Long", shares=100, entry_price=200.0,
        entry_date=exit_iso, exit_price=210.0, exit_date=exit_iso,
        original_stop=198.0, setup="Bull Flag", notes=None,
        pnl_dollar=1000.0, pnl_percent=5.0, r_multiple=2.0,
        hold_days=3, result="Win", context_at_entry="{}",
        created_at=exit_iso, mistake_tags="[]", emotion_tags="[]",
        fees=0, regime="AMBER",
    )
    defaults.update(kwargs)
    tid = str(uuid.uuid4())
    conn.execute(
        """INSERT INTO j2_trades (
            id, user_id, position_id, symbol, side, shares,
            entry_price, entry_date, exit_price, exit_date,
            original_stop, setup, notes, pnl_dollar, pnl_percent,
            r_multiple, hold_days, result, context_at_entry,
            created_at, account_id, mistake_tags, emotion_tags, fees, regime
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (tid, user_id, str(uuid.uuid4()),
         defaults["symbol"], defaults["side"], defaults["shares"],
         defaults["entry_price"], defaults["entry_date"],
         defaults["exit_price"], defaults["exit_date"],
         defaults["original_stop"], defaults["setup"], defaults["notes"],
         defaults["pnl_dollar"], defaults["pnl_percent"], defaults["r_multiple"],
         defaults["hold_days"], defaults["result"], defaults["context_at_entry"],
         defaults["created_at"], account_id, defaults["mistake_tags"],
         defaults["emotion_tags"], defaults["fees"], defaults["regime"]),
    )
    conn.commit()
    return tid


class FakeReviewClient:
    def __init__(self, body):
        self.body = body
        self.calls = []

    def write_review(self, *, system_prompt, user_message, **_kw):
        self.calls.append({"system_prompt": system_prompt, "user_message": user_message})
        return {"body": self.body}


def test_generate_review_writes_row(db_conn):
    from api.services.journal_two import trade_review as tr
    acc = _seed_account(db_conn)
    trade_id = _insert_trade(db_conn, user_id="u_r", account_id=acc["id"],
                              exit_iso="2026-05-11T20:00:00+00:00")
    client = FakeReviewClient(
        "This NVDA Bull Flag at +2.0R landed cleanly. Entry at 200 hit "
        "your stop discipline. The hold of 3 days matches your setup avg. "
        "Takeaway: this is the rhythm — repeat."
    )
    result = tr.generate_review(
        user_id="u_r", account_id=acc["id"], trade_id=trade_id,
        client=client, conn=db_conn,
    )
    assert result["body"].startswith("This NVDA")
    assert result["trade_id"] == trade_id
    row = db_conn.execute(
        "SELECT body, summary FROM j2_trade_reviews WHERE trade_id = ?",
        (trade_id,),
    ).fetchone()
    assert row is not None
    assert "Bull Flag" in row["body"]


def test_compass_is_told_the_result_after_fees_and_that_there_was_no_stop(db_conn):
    from api.services.journal_two import trade_review as tr
    acc = _seed_account(db_conn)
    said = {}
    for name, stop in (("none", 0.0), ("a stop", 198.0)):
        trade_id = _insert_trade(db_conn, user_id="u_r", account_id=acc["id"], exit_iso="2026-05-11T20:00:00+00:00", original_stop=stop)
        db_conn.execute("UPDATE j2_trades SET pnl_dollar = 400, fees = 2.5 WHERE id = ?", (trade_id,))
        client = FakeReviewClient("Fine.")
        tr.generate_review(user_id="u_r", account_id=acc["id"], trade_id=trade_id, client=client, conn=db_conn)
        said[name] = client.calls[0]["user_message"]
    assert "- Stop: (none recorded)" in said["none"] and "- Stop: 198.0" in said["a stop"]
    assert all("- $P&L after fees: 397.5" in words for words in said.values())


def _insert_option(conn, *, user_id, account_id, close=True, **kwargs):
    from api.services.journal_two import options
    leg = {"side": "buy", "contract_type": "call", "strike": 550, "expiration": "2099-01-15", "qty": 2, "entry_price": 8.0}
    s = options.create_strategy(user_id, {
        "underlying": "NVDA", "strategy_type": "vertical_debit_call", "direction": "bullish", "entry_date": "2026-05-01",
        "fees": 2, "setup": "Bull Flag", "notes": "Sold too early.",
        "legs": [leg, {**leg, "side": "sell", "strike": 560, "entry_price": 3.0}], **kwargs,
    }, account_id=account_id, conn=conn)
    if close:
        options.close_strategy(user_id, s["id"], {"exitPrices": {"0": 12.0, "1": 4.0}, "exitDate": "2026-05-11", "exitFees": 1}, conn=conn)
    return s["id"]


def test_a_closed_option_strategy_is_reviewed_from_its_legs(db_conn):
    """The button on a closed option trade looked for it among the share trades only, so it could never work."""
    from api.services.journal_two import trade_review as tr
    acc = _seed_account(db_conn)
    sid = _insert_option(db_conn, user_id="u_r", account_id=acc["id"])
    client = FakeReviewClient("The spread did its job.")
    got = tr.generate_review(user_id="u_r", account_id=acc["id"], trade_id=sid, client=client, conn=db_conn)
    assert (got["body"], got["trade_id"], got["metadata"]["setup"]) == ("The spread did its job.", sid, "Bull Flag")
    said = client.calls[0]["user_message"]
    for words in (
        "Underlying: NVDA", "Option strategy: vertical debit call (bullish)",
        "bought 2 x 550 call expiring 2099-01-15, opened at 8.0, ended at 12.0",
        "sold 2 x 560 call expiring 2099-01-15, opened at 3.0, ended at 4.0",
        "Opened: 2026-05-01, paid $1,000.00", "Ended: 2026-05-11, closed", "$P&L after fees: 597.0", "Hold days: 10",
        "Trader's notes: Sold too early.", "(Bull Flag)",
    ):
        assert words in said, words
    assert "Shares:" not in said and "Stop:" not in said


def test_an_open_or_somebody_elses_option_strategy_is_not_reviewed(db_conn):
    from api.services.journal_two import trade_review as tr
    acc, other = _seed_account(db_conn), _seed_account(db_conn, "u_other")
    client = FakeReviewClient("never written")
    for sid in (_insert_option(db_conn, user_id="u_r", account_id=acc["id"], close=False),
                _insert_option(db_conn, user_id="u_other", account_id=other["id"])):
        got = tr.generate_review(user_id="u_r", account_id=acc["id"], trade_id=sid, client=client, conn=db_conn)
        assert got == {"error": f"trade {sid} not found"}
    assert client.calls == []


def test_generate_review_idempotent(db_conn):
    from api.services.journal_two import trade_review as tr
    acc = _seed_account(db_conn)
    trade_id = _insert_trade(db_conn, user_id="u_r", account_id=acc["id"],
                              exit_iso="2026-05-11T20:00:00+00:00")
    client = FakeReviewClient("First review body.")
    first = tr.generate_review(
        user_id="u_r", account_id=acc["id"], trade_id=trade_id,
        client=client, conn=db_conn,
    )
    second = tr.generate_review(
        user_id="u_r", account_id=acc["id"], trade_id=trade_id,
        client=client, conn=db_conn,
    )
    assert first["id"] == second["id"]
    assert len(client.calls) == 1


def test_generate_review_regen_replaces_existing(db_conn):
    from api.services.journal_two import trade_review as tr
    acc = _seed_account(db_conn)
    trade_id = _insert_trade(db_conn, user_id="u_r", account_id=acc["id"],
                              exit_iso="2026-05-11T20:00:00+00:00")
    tr.generate_review(
        user_id="u_r", account_id=acc["id"], trade_id=trade_id,
        client=FakeReviewClient("First body."), conn=db_conn,
    )
    second = tr.generate_review(
        user_id="u_r", account_id=acc["id"], trade_id=trade_id,
        client=FakeReviewClient("Second body, refreshed."), conn=db_conn,
        regenerate=True,
    )
    assert "refreshed" in second["body"]
    n = db_conn.execute(
        "SELECT COUNT(*) AS n FROM j2_trade_reviews WHERE trade_id = ?",
        (trade_id,),
    ).fetchone()["n"]
    assert n == 1


def test_generate_review_returns_error_for_missing_trade(db_conn):
    from api.services.journal_two import trade_review as tr
    acc = _seed_account(db_conn)
    result = tr.generate_review(
        user_id="u_r", account_id=acc["id"], trade_id="missing-id",
        client=FakeReviewClient("ignored"), conn=db_conn,
    )
    assert result.get("error") is not None


def test_list_reviews_returns_recent_first(db_conn):
    from api.services.journal_two import trade_review as tr
    acc = _seed_account(db_conn)
    t1 = _insert_trade(db_conn, user_id="u_r", account_id=acc["id"],
                       exit_iso="2026-05-10T20:00:00+00:00")
    t2 = _insert_trade(db_conn, user_id="u_r", account_id=acc["id"],
                       exit_iso="2026-05-11T20:00:00+00:00")
    tr.generate_review(user_id="u_r", account_id=acc["id"], trade_id=t1,
                       client=FakeReviewClient("review one"), conn=db_conn)
    tr.generate_review(user_id="u_r", account_id=acc["id"], trade_id=t2,
                       client=FakeReviewClient("review two"), conn=db_conn)
    out = tr.list_reviews(user_id="u_r", account_id=acc["id"], conn=db_conn)
    assert len(out["reviews"]) == 2
    assert out["reviews"][0]["trade_id"] == t2
    # One trade's own, which its page shows when it is opened: whichever account is chosen, never another member's or a forgotten one.
    only = lambda who, trade: [r["body"] for r in tr.list_reviews(user_id=who, account_id="all", trade_id=trade, conn=db_conn)["reviews"]]
    assert (only("u_r", t1), only("somebody else", t1), only("u_r", "no such trade")) == (["review one"], [], [])
    tr.forget_review(out["reviews"][1]["id"], user_id="u_r", conn=db_conn)
    assert only("u_r", t1) == []


def test_the_review_of_a_deleted_trade_is_not_listed(db_conn):
    """The voice reads out the first of this list as "your latest review" (2026-12-30)."""
    from api.services.journal_two import trade_review as tr, trades
    acc = _seed_account(db_conn)
    kept, gone = [_insert_trade(db_conn, user_id="u_r", account_id=acc["id"], exit_iso=f"2026-05-1{i}T20:00:00+00:00") for i in (0, 1)]
    for trade, words in ((kept, "review one"), (gone, "review two")):
        tr.generate_review(user_id="u_r", account_id=acc["id"], trade_id=trade, client=FakeReviewClient(words), conn=db_conn)
    assert trades.delete_trade("u_r", gone, conn=db_conn) is True
    assert [r["body"] for r in tr.list_reviews(user_id="u_r", account_id=acc["id"], conn=db_conn)["reviews"]] == ["review one"]
    assert tr.list_reviews(user_id="u_r", account_id=acc["id"], trade_id=gone, conn=db_conn)["reviews"] == []


def test_set_feedback_updates_row(db_conn):
    from api.services.journal_two import trade_review as tr
    acc = _seed_account(db_conn)
    trade_id = _insert_trade(db_conn, user_id="u_r", account_id=acc["id"],
                              exit_iso="2026-05-11T20:00:00+00:00")
    r = tr.generate_review(user_id="u_r", account_id=acc["id"], trade_id=trade_id,
                            client=FakeReviewClient("body"), conn=db_conn)
    n = tr.set_feedback(r["id"], feedback="helpful", user_id="u_r", conn=db_conn)
    assert n == 1
    row = db_conn.execute("SELECT feedback FROM j2_trade_reviews WHERE id = ?", (r["id"],)).fetchone()
    assert row["feedback"] == "helpful"


def test_forget_review_marks_forgotten(db_conn):
    from api.services.journal_two import trade_review as tr
    acc = _seed_account(db_conn)
    trade_id = _insert_trade(db_conn, user_id="u_r", account_id=acc["id"],
                              exit_iso="2026-05-11T20:00:00+00:00")
    r = tr.generate_review(user_id="u_r", account_id=acc["id"], trade_id=trade_id,
                            client=FakeReviewClient("body"), conn=db_conn)
    n = tr.forget_review(r["id"], user_id="u_r", conn=db_conn)
    assert n == 1
    out = tr.list_reviews(user_id="u_r", account_id=acc["id"], conn=db_conn)
    assert all(rev["id"] != r["id"] for rev in out["reviews"])


def test_review_prompt_names_the_tier_yellow_and_metadata_keeps_the_id(db_conn):
    """F-O8-SERVER: the model reads the member word; the stored id is unchanged."""
    from api.services.journal_two import trade_review as tr
    amb = "am" + "ber"
    acc = _seed_account(db_conn)
    trade_id = _insert_trade(db_conn, user_id="u_r", account_id=acc["id"],
                              exit_iso="2026-05-11T20:00:00+00:00", regime=amb)
    client = FakeReviewClient("body")
    r = tr.generate_review(user_id="u_r", account_id=acc["id"], trade_id=trade_id,
                            client=client, conn=db_conn)
    assert "- Regime: Yellow" in client.calls[-1]["user_message"]
    assert r["metadata"]["regime"] == amb
