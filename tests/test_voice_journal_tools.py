"""Voice journal deep-read tools — calendar, daily note, weekly review,
accounts, option strategies."""

import uuid

import pytest

from api.services.auth_db import get_connection, init_db
from api.services.auth_service import create_user
from api.services import voice_journal_tools as vjt
from api.services.journal_two import accounts as j2_accounts, calendar as j2_calendar
from tests.test_widget_options_source import add_opt
from tests.test_widget_sources import add_trade


def _user():
    init_db()
    return create_user(f"vjt_{uuid.uuid4()}@example.com", "p")["id"]


@pytest.fixture
def seeded():
    """A member and a connection to write their trades with."""
    uid = _user()
    c = get_connection()
    try:
        yield uid, c
    finally:
        c.close()


# ── _norm_month / _norm_date ───────────────────────────────────────────────

def test_norm_month_named():
    y, m = vjt._norm_month("May 2026")
    assert (y, m) == (2026, 5)


def test_norm_month_short_alias():
    y, m = vjt._norm_month("Jan")
    assert m == 1


def test_norm_month_this_last():
    from datetime import timedelta
    today = vjt._today()
    y, m = vjt._norm_month("this month")
    assert (y, m) == (today.year, today.month)
    prev = today.replace(day=1) - timedelta(days=1)
    y2, m2 = vjt._norm_month("last month")
    assert (y2, m2) == (prev.year, prev.month)


def test_norm_month_invalid_fallback():
    today = vjt._today()
    y, m = vjt._norm_month("Smarch")
    assert (y, m) == (today.year, today.month)


def test_norm_date_aliases():
    from datetime import timedelta
    today = vjt._today()
    assert vjt._norm_date("today") == today.isoformat()
    assert vjt._norm_date("yesterday") == (today - timedelta(days=1)).isoformat()
    assert vjt._norm_date("2026-05-08") == "2026-05-08"
    assert vjt._norm_date("garbage") == today.isoformat()


def test_today_is_new_yorks_day(monkeypatch):
    """On the last evening of a year the server's own clock (UTC) is in the next one already."""
    monkeypatch.setattr(j2_calendar, "et_today", lambda: "2026-12-31")
    assert vjt._norm_date("today") == "2026-12-31" and vjt._norm_date("yesterday") == "2026-12-30"
    assert vjt._norm_month("this month") == (2026, 12) and vjt._norm_month("last month") == (2026, 11)
    assert vjt._norm_month("March") == (2026, 3)


# ── Daily note ─────────────────────────────────────────────────────────────

def test_daily_note_empty_returns_ok_with_empty_flag():
    uid = _user()
    out = vjt.get_my_daily_note(date="today", user_id=uid)
    assert out["ok"] is True
    assert out.get("empty") is True


def test_daily_note_in_the_notebook_is_named_not_read_out():
    from api.services.journal_two import note_daily
    uid, day = _user(), vjt._today().isoformat()
    note_daily.open_daily_note(uid, day)
    out = vjt.get_my_daily_note(date="today", user_id=uid)
    assert out["narration"] == f"Your note for {day} is in your Notebook. Open it there to read it."
    assert (out["ok"], out["empty"], out["in_notebook"]) == (True, True, True)
    j2_calendar.upsert_day_notes(uid, day, {"prepNotes": "Wait for the open."})        # words that are not in the note yet are read out
    assert vjt.get_my_daily_note(date="today", user_id=uid)["narration"] == "Prep: Wait for the open. The rest of your note is in your Notebook."


# ── Weekly review (empty user) ─────────────────────────────────────────────

def test_weekly_review_zero_trades():
    uid = _user()
    out = vjt.get_my_weekly_review(user_id=uid)
    assert out["ok"] is True
    assert out["wins"] == 0
    assert out["losses"] == 0
    assert out["narration"] == "No closed trades this week yet."


def test_a_week_and_a_month_say_what_the_calendar_says(seeded):
    uid, c = seeded
    day = vjt._today().isoformat()
    for pnl in (900.0, 334.5, -100.0):
        add_trade(c, uid, day=day, pnl=pnl)
    add_opt(c, uid, entry=f"{day}T15:00:00Z", closed_at=f"{day}T18:00:00Z", pnl=-34.5)
    want = {"wins": 2, "losses": 2, "net_pnl": 1100.0, "trade_count": 4}
    week, month = vjt.get_my_weekly_review(user_id=uid), vjt.get_my_calendar(user_id=uid)
    assert {k: week[k] for k in want} == want and {k: month[k] for k in want} == want
    assert week["narration"] == "This week — 2 wins, 2 losses, net up $1,100."
    assert month["narration"] == f"{vjt._today():%B %Y} — 1 active day, 2 winning trades and 2 losing trades, net up $1,100."


@pytest.mark.parametrize("net, words", [(1234.5, "up $1,234.50"), (-80.0, "down $80"), (0.0, "flat"), (0.004, "flat")])
def test_a_result_in_words(net, words):
    assert vjt._went(net) == words


# ── Accounts ───────────────────────────────────────────────────────────────

def test_list_my_accounts_includes_default():
    uid = _user()
    # Trigger default account migration
    from api.services.journal_two import accounts as j2_accounts
    j2_accounts.get_or_migrate_default_account(uid)
    out = vjt.list_my_accounts(user_id=uid)
    assert out["ok"] is True
    assert out["count"] >= 1


def test_get_my_account_balance_default():
    uid = _user()
    from api.services.journal_two import accounts as j2_accounts
    j2_accounts.get_or_migrate_default_account(uid)
    out = vjt.get_my_account_balance(user_id=uid)
    assert out["ok"] is True
    assert "balance" in out


def test_an_accounts_balance_is_the_one_its_page_shows(seeded):
    uid, c = seeded
    day = vjt._today().isoformat()
    j2_accounts.get_or_migrate_default_account(uid)
    own = j2_accounts.create_account(uid, {"name": "Swing", "color": "blue", "startingBalance": 50000})["id"]
    add_trade(c, uid, day=day, pnl=1200.0, account=own)
    out = vjt.get_my_account_balance(account_name="swing", user_id=uid)
    assert (out["balance"], out["narration"]) == (51200.0, "Swing balance is $51,200.")
    # A broker's account is worth what the broker says, and before that has come nobody knows it.
    c.execute("UPDATE j2_accounts SET balance_source = 'broker', broker_total_equity = 18250.4 WHERE id = ?", (own,)); c.commit()
    assert vjt.get_my_account_balance(account_name="swing", user_id=uid)["narration"] == "Swing balance is $18,250.40."
    c.execute("UPDATE j2_accounts SET broker_total_equity = NULL WHERE id = ?", (own,)); c.commit()
    out = vjt.get_my_account_balance(account_name="swing", user_id=uid)
    assert (out["ok"], out["balance"], out["narration"]) == (True, None, "Swing is waiting for its first balance from the broker.")


def test_an_account_that_was_never_given_a_size_has_no_balance(seeded):
    uid, c = seeded
    acc = j2_accounts.get_or_migrate_default_account(uid)
    add_trade(c, uid, day=vjt._today().isoformat(), pnl=-250.0, account=acc["id"])
    out = vjt.get_my_account_balance(user_id=uid)
    assert out["balance"] is None
    assert out["narration"] == f"{acc['name']} has no account size yet, so it has no balance. Its closed trades are down $250."


def test_switch_account_unknown_name():
    uid = _user()
    out = vjt.switch_account(account_name="Doesnt Exist", user_id=uid)
    assert out["ok"] is False


def test_switch_account_empty():
    uid = _user()
    out = vjt.switch_account(account_name="", user_id=uid)
    assert out["ok"] is False


def test_switch_account_returns_client_action_on_match():
    uid = _user()
    from api.services.journal_two import accounts as j2_accounts
    acc = j2_accounts.get_or_migrate_default_account(uid)
    name = acc.get("displayName") or acc.get("name")
    out = vjt.switch_account(account_name=name, user_id=uid)
    assert out["ok"] is True
    assert out["client_action"]["type"] == "switch_account"
    assert out["client_action"]["account_id"] == acc["id"]


# ── Option strategies ──────────────────────────────────────────────────────

def test_option_strategies_empty_user():
    uid = _user()
    out = vjt.get_my_option_strategies(user_id=uid)
    assert out["ok"] is True
    assert out.get("strategies", []) == []


def test_option_strategies_by_name_and_the_ended_ones_together(seeded):
    uid, c = seeded
    acc = j2_accounts.get_or_migrate_default_account(uid)["id"]
    add_opt(c, uid, entry="2026-10-20T14:00:00Z", underlying="NVDA", pnl=120.0, account=acc)
    add_opt(c, uid, entry="2026-10-21T14:00:00Z", underlying="SPY", strategy_type="iron_condor", status="expired", pnl=0.0, account=acc)
    add_opt(c, uid, entry="2026-10-22T14:00:00Z", underlying="TSLA", strategy_type="long_put", status="open", account=acc)
    said = lambda status: vjt.get_my_option_strategies(status=status, user_id=uid)["narration"]  # noqa: E731
    assert said("") == "Option strategies — TSLA long put, SPY iron condor, NVDA long call."
    assert said("open") == "Option strategies — TSLA long put."
    out = vjt.get_my_option_strategies(status="closed", user_id=uid)
    assert [(s["symbol"], s["strategy_type"], s["status"], s["pnl"]) for s in out["strategies"]] == [
        ("SPY", "Iron condor", "expired", 0.0), ("NVDA", "Long call", "closed", 120.0)]
    assert vjt.get_my_option_strategies(status="open", user_id=_user())["narration"] == "No open option strategies logged."


def test_option_strategies_rejects_bad_status():
    uid = _user()
    out = vjt.get_my_option_strategies(status="ongoing", user_id=uid)
    assert out["ok"] is False


# ── Calendar (empty user) ──────────────────────────────────────────────────

def test_calendar_for_current_month_empty_user():
    uid = _user()
    out = vjt.get_my_calendar(user_id=uid)
    assert out["ok"] is True
    assert out["wins"] == 0
    assert out["losses"] == 0
