"""What Compass asks before it changes something, what it says it did, and what it looks up: in the words of the app, and true."""
from __future__ import annotations

import importlib
import json
import re
import sqlite3
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

ME = "u_cards"
WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
# A date as a machine writes it, a name out of the code, a Python list, None, True.
RAW = re.compile(r"\d{4}-\d\d-\d\d|[a-z]+_[a-z]+|\b[a-z]+[A-Z]\w*|[\[\]{}']|None|True|chars\b")


@pytest.fixture
def conn(tmp_path, monkeypatch):
    path = str(tmp_path / "auth.db")
    monkeypatch.setenv("AUTH_DB_PATH", path)
    from api.services import auth_db
    importlib.reload(auth_db)
    auth_db.init_db()
    c = sqlite3.connect(path)
    c.row_factory = sqlite3.Row
    yield c
    c.close()


@pytest.fixture
def acc(conn):
    from api.services.journal_two import accounts
    return accounts.get_or_migrate_default_account(ME, conn=conn)["id"]


@pytest.fixture
def the_29th(monkeypatch):
    """29 December 2026, wherever the words ask for the running year."""
    from api.services.journal_two import coach_words
    monkeypatch.setattr(coach_words, "et_today", lambda: "2026-12-29")


def _trade(conn, acc, closed, *, opened=None, pnl=500.0, fees=0.0, stop=95.0, notes=None, day=None):
    tid = str(uuid.uuid4())
    conn.execute(
        "INSERT INTO j2_trades (id, user_id, position_id, symbol, side, shares, entry_price, entry_date, exit_price, exit_date,"
        " original_stop, setup, notes, pnl_dollar, pnl_percent, r_multiple, hold_days, result, context_at_entry, created_at,"
        " account_id, mistake_tags, emotion_tags, fees, trading_day_et)"
        " VALUES (?, ?, 'p', 'META', 'Long', 100, 100, ?, 105, ?, ?, 'VCP', ?, ?, 0.05, 1, 0, ?, '{}', ?, ?, '[]', '[]', ?, ?)",
        (tid, ME, opened or closed, closed, stop, notes, pnl, "Win" if pnl > 0 else "Loss", closed, acc, fees, day))
    conn.commit()
    return tid


def _tool(name, half, conn, acc, args):
    from api.services.journal_two import coach_chat_tools
    return coach_chat_tools.TOOLS[name][half](user_id=ME, account_id=acc, args=args, conn=conn)


def _ask(name, conn, acc, args):
    return _tool(name, "preview", conn, acc, args)


# ── the words themselves ────────────────────────────────────────────────────


def test_a_date_a_number_and_a_list_in_words(the_29th):
    from api.services.journal_two import coach_words as w
    assert [w.day("2026-12-29"), w.day("2027-01-05T10:00:00+00:00"), w.day("soon"), w.day(None)] == ["December 29", "January 5, 2027", "soon", ""]
    assert [w.number(2.0), w.number(0.25), w.number("1.50"), w.number("a lot")] == ["2", "0.25", "1.5", "a lot"]
    assert [w.profit_factor(v) for v in (None, 0.0, 1.5333, 5.0)] == ["—", "0.00", "1.53", "5 or more"]
    assert [w.listed([]), w.listed(["VCP"]), w.listed(["VCP", "Flag"]), w.listed(["VCP", "Flag", "Pullback"])] == ["", "VCP", "VCP and Flag", "VCP, Flag and Pullback"]
    assert [w.setting_value("coolingOffMinutesAfterLoss", n) for n in (1, 30)] == ["1 minute", "30 minutes"]


def test_a_tag_reads_as_it_does_in_the_app():
    from api.services.journal_two import coach_words as w
    assert [w.tag(t) for t in ("no_stop", "fomo", "chased the open", "early-exit", "")] == ["No stop", "FOMO", "Chased the open", "Early exit", ""]
    js = (Path(__file__).parents[3] / "app/src/pages/journal-2-0/lib/tagWords.js").read_text(encoding="utf-8")
    theirs = dict(re.findall(r"(\w+): '([^']+)'", re.search(r"CAPITALS = \{(.*?)\}", js, re.S)[1]))
    assert theirs == w.CAPITALS


# ── the cards ───────────────────────────────────────────────────────────────


def test_every_card_reads_as_a_sentence(conn, acc, the_29th):
    from api.services.journal_two import coach_chat_tools, profile_suggestions
    tid = _trade(conn, acc, "2026-12-25T15:00:00+00:00")
    sid = profile_suggestions.auto_create_from_unhelpful_feedback(
        user_id=ME, account_id=acc, source_type="weekly_review", source_id="r1", source_body="You sized up.", conn=conn)
    conn.execute("UPDATE j2_profile_suggestions SET created_at = '2026-12-12T01:30:00+00:00' WHERE id = ?", (sid,))
    conn.commit()
    asked = {name: _ask(name, conn, acc, args) for name, args in {
        "tag_trade": {"trade_id": tid, "mistake_tags": ["no_stop", "fomo"], "emotion_tags": ["fear"]},
        "record_trade_lesson": {"trade_id": tid, "lesson": "Wait for the close."},
        "set_weekly_focus": {"text": "Fewer trades."},
        "mute_setup": {"setup_name": "VCP", "until_date": "2027-01-15"},
        "unmute_setup": {"setup_name": "VCP"},
        "set_a_plus_setups": {"add": ["VCP", "Breakout"], "remove": ["Flag"]},
        "update_discipline_setting": {"field": "maxRiskPerTradePct", "value": 2},
        "schedule_paper_only_day": {"date": "2027-01-04"},
        "propose_account_settings": {"maxRiskPerTradePct": 1.0, "dailyLossLimitPct": 3, "coolingOffMinutesAfterLoss": 30, "aPlusSetups": ["VCP", "Flag"]},
        "complete_onboarding": {"trader_profile": "# You\nA swing trader.", "this_weeks_focus": "Fewer trades."},
        "update_trader_profile": {"trader_profile": "# You\nA swing trader."},
        "resolve_profile_suggestion": {"suggestion_id": sid},
    }.items()}
    assert {n: (c["narration"], c["confirm_label"]) for n, c in asked.items()} == {
        "tag_trade": ("Add to your META trade of December 25: the mistakes “No stop” and “FOMO” and the feeling “Fear”.", "Add to the trade"),
        "record_trade_lesson": ("Add this lesson to the notes of your META trade of December 25: “Wait for the close.”", "Add it"),
        "set_weekly_focus": ("Make this your focus for the week: “Fewer trades.”", "Set the focus"),
        "mute_setup": ("Mute VCP until January 15, 2027. Until then Compass's check before a trade says no to it.", "Mute it"),
        "unmute_setup": ("Unmute VCP: Compass's check before a trade no longer says no to it.", "Unmute it"),
        "set_a_plus_setups": ("Add VCP and Breakout to your A+ setups and take Flag off them.", "Change the list"),
        "update_discipline_setting": ("Set your max risk per trade to 2%.", "Set it"),
        "schedule_paper_only_day": ("Make January 4, 2027 a paper-only day. On that day Compass's check before a trade says no to every live trade.", "Make it paper-only"),
        "propose_account_settings": ("Set your max risk per trade to 1%, your daily loss limit to 3% and the pause after a loss to 30 minutes. Your A+ setups: VCP and Flag.", "Save these settings"),
        "complete_onboarding": ("Save this as your profile, what Compass knows about you. Your focus for the week: “Fewer trades.”", "Save it"),
        "update_trader_profile": ("Save this as your profile, in place of what Compass knows about you now.", "Save it"),
        "resolve_profile_suggestion": ("Take this off the list of what Compass wants to ask you: You marked a weekly review as not helpful on December 11.", "Take it off"),
    }
    assert asked["complete_onboarding"]["profile"] == asked["update_trader_profile"]["profile"] == "# You\nA swing trader."
    # Every tool that asks is among them, and a new one has to be added here.
    assert set(asked) == {n for n, t in coach_chat_tools.TOOLS.items() if t["requires_confirm"]}


@pytest.mark.parametrize("field, now, then, asks, yes", [
    ("maxRiskPerTradePct", 1, 2.5, "Change your max risk per trade from 1% to 2.5%.", "Yes, raise it"),
    ("dailyLossLimitPct", 2, 4, "Change your daily loss limit from 2% to 4%.", "Yes, raise it"),
    ("coolingOffMinutesAfterLoss", 30, 1, "Change your pause after a loss from 30 minutes to 1 minute.", "Yes, shorten it"),
    ("coolingOffMinutesAfterLoss", 15, 30, "Change your pause after a loss from 15 minutes to 30 minutes.", "Change it"),
    ("aPlusRiskMultiplier", 1.5, 2, "Change your risk on an A+ setup from 1.5 times your max risk to 2 times your max risk.", "Change it"),
])
def test_a_limit_that_is_loosened_says_so(conn, acc, field, now, then, asks, yes):
    _tool("update_discipline_setting", "executor", conn, acc, {"field": field, "value": now})
    card = _ask("update_discipline_setting", conn, acc, {"field": field, "value": then})
    assert (card["narration"], card["confirm_label"], card["elevated"]) == (asks, yes, yes.startswith("Yes"))
    assert card["contextual_warnings"] == (["This loosens a limit you set for yourself."] if card["elevated"] else [])


def test_how_often_the_old_limit_was_broken(conn, acc):
    conn.execute("UPDATE j2_accounts SET account_size = 10000, account_size_set = 1, max_risk_per_trade_pct = 1 WHERE id = ?", (acc,))
    recent = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    _trade(conn, acc, recent)                                    # 100 shares, 5 dollars to the stop: 5%
    card = _ask("update_discipline_setting", conn, acc, {"field": "maxRiskPerTradePct", "value": 2})
    assert card["contextual_warnings"][0] == "You went over 1% on 1 trade in the last 30 days."
    _trade(conn, acc, recent)
    card = _ask("update_discipline_setting", conn, acc, {"field": "maxRiskPerTradePct", "value": 2})
    assert card["contextual_warnings"][0] == "You went over 1% on 2 trades in the last 30 days."


def test_what_was_done_is_said_in_words_too(conn, acc, the_29th):
    tid = _trade(conn, acc, "2026-12-25T15:00:00+00:00")
    did = lambda name, args: _tool(name, "executor", conn, acc, args)["summary"]
    said = [
        did("tag_trade", {"trade_id": tid, "mistake_tags": ["no_stop"], "emotion_tags": ["fear"]}),
        did("record_trade_lesson", {"trade_id": tid, "lesson": "Wait."}),
        did("set_weekly_focus", {"text": "Fewer trades."}),
        did("mute_setup", {"setup_name": "VCP", "until_date": "2027-01-15"}), did("unmute_setup", {"setup_name": "VCP"}),
        did("set_a_plus_setups", {"add": ["VCP", "Flag"]}), did("set_a_plus_setups", {"remove": ["VCP", "Flag"]}),
        did("update_discipline_setting", {"field": "coolingOffMinutesAfterLoss", "value": 30}),
        did("schedule_paper_only_day", {"date": "2027-01-04"}), did("propose_account_settings", {"maxRiskPerTradePct": 1}),
        did("update_trader_profile", {"trader_profile": "A"}), did("complete_onboarding", {"trader_profile": "A"}),
    ]
    assert said[0] == "The trade now has “No stop” and “Fear”."
    assert said[3:9] == ["VCP is muted until January 15, 2027.", "VCP is no longer muted.", "Your A+ setups: VCP, Flag.", "You have no A+ setups now.",
                         "Your pause after a loss is now 30 minutes.", "January 4, 2027 is a paper-only day."]
    assert [s for s in said if RAW.search(s)] == []


def test_a_lesson_is_signed_and_dated_in_words(conn, acc, the_29th, monkeypatch):
    from api.services.journal_two import coach_chat_tools
    monkeypatch.setattr(coach_chat_tools, "et_today", lambda: "2026-12-29")
    for notes, then in ((None, "Compass lesson, December 29: Wait."), ("Mine.", "Mine.\n\nCompass lesson, December 29: Wait.")):
        tid = _trade(conn, acc, "2026-12-25T15:00:00+00:00", notes=notes)
        _tool("record_trade_lesson", "executor", conn, acc, {"trade_id": tid, "lesson": " Wait. "})
        assert conn.execute("SELECT notes FROM j2_trades WHERE id = ?", (tid,)).fetchone()["notes"] == then


@pytest.mark.parametrize("name, args", [
    ("tag_trade", {"trade_id": "gone", "mistake_tags": ["fomo"]}), ("tag_trade", {"trade_id": "HERS"}),
    ("record_trade_lesson", {"trade_id": "gone", "lesson": "x"}), ("record_trade_lesson", {"trade_id": "HERS", "lesson": " "}),
    ("set_weekly_focus", {}), ("mute_setup", {}), ("unmute_setup", {}), ("set_a_plus_setups", {"add": [], "remove": []}),
    ("update_discipline_setting", {"field": "somethingElse", "value": 1}), ("update_discipline_setting", {"field": "maxRiskPerTradePct"}),
    ("schedule_paper_only_day", {"date": "tomorrow"}), ("schedule_paper_only_day", {}), ("propose_account_settings", {}),
    ("complete_onboarding", {"trader_profile": " "}), ("update_trader_profile", {}), ("resolve_profile_suggestion", {"suggestion_id": "gone"}),
])
def test_what_cannot_be_done_is_not_asked(conn, acc, name, args):
    tid = _trade(conn, acc, "2026-12-25T15:00:00+00:00")
    card = _ask(name, conn, acc, {k: tid if v == "HERS" else v for k, v in args.items()})
    assert list(card) == ["error"] and card["error"]


def test_a_limit_that_is_so_already_is_not_asked(conn, acc):
    _tool("update_discipline_setting", "executor", conn, acc, {"field": "maxRiskPerTradePct", "value": 2.0})
    assert _ask("update_discipline_setting", conn, acc, {"field": "maxRiskPerTradePct", "value": 2}) == {"error": "the max risk per trade is 2% already"}


@pytest.mark.parametrize("name, args", [
    ("mute_setup", {"setup_name": "VCP"}), ("unmute_setup", {"setup_name": "VCP"}), ("set_a_plus_setups", {"add": ["VCP"]}),
    ("update_discipline_setting", {"field": "maxRiskPerTradePct", "value": 1}), ("schedule_paper_only_day", {"date": "2027-01-04"}),
    ("propose_account_settings", {"maxRiskPerTradePct": 1}),
])
def test_with_all_accounts_chosen_a_setting_of_one_account_is_not_asked_about(conn, acc, name, args):
    refused = _tool(name, "executor", conn, "_all_", args)
    assert _ask(name, conn, "_all_", args) == {"error": refused["error"]} and refused["ok"] is False


def test_a_suggestion_of_its_own_words_keeps_them(conn, acc):
    from api.services.journal_two import profile_suggestions
    profile_suggestions.create_suggestion(user_id=ME, account_id=acc, source_type="chat", source_id="1", suggestion="You skip Mondays.", conn=conn)
    [held] = profile_suggestions.list_pending(user_id=ME, account_id=acc, conn=conn)["suggestions"]
    assert held["said"] == held["suggestion"] == "You skip Mondays."


# ── what it looks up ────────────────────────────────────────────────────────


def test_the_days_looked_at_end_today(conn, acc):
    from api.services.journal_two.calendar import et_today
    for name, args in (("list_recent_trades", {"days": 30}), ("get_aggregates", {"period": "week"})):
        first, last = _tool(name, "executor", conn, acc, args)["range"].split(" to ")
        assert last == et_today() and first < last


def test_a_position_without_a_stop_has_none(conn, acc):
    for symbol, stop in (("AAA", 0.0), ("BBB", 100.0), ("CCC", 95.0)):
        conn.execute(
            "INSERT INTO j2_positions (id, user_id, symbol, side, entry_date, shares, original_shares, entry_price, stop_price, context_at_entry, created_at, updated_at, account_id)"
            " VALUES (?, ?, ?, 'Long', '2026-12-20T15:00:00+00:00', 10, 10, 100, ?, '{}', '2026-12-20T15:00:00+00:00', '2026-12-20T15:00:00+00:00', ?)",
            (str(uuid.uuid4()), ME, symbol, stop, acc))
    conn.commit()
    held = _tool("get_open_positions", "executor", conn, acc, {})["positions"]
    assert {p["symbol"]: p["stop_price"] for p in held} == {"AAA": None, "BBB": None, "CCC": 95.0}


def test_one_trade_says_what_it_made_after_fees(conn, acc):
    tid = _trade(conn, acc, "2026-12-25T15:00:00+00:00", pnl=100, fees=3)
    one = _tool("get_trade_by_id", "executor", conn, acc, {"trade_id": tid})["trade"]
    assert (one["pnl_dollar"], one["gross_pnl_dollar"]) == (97, 100)


def _monday():
    """The last Monday that is at least three days ago."""
    d = datetime.now(timezone.utc).date() - timedelta(days=3)
    return d - timedelta(days=d.weekday())


def test_hours_and_weekdays_are_new_yorks_and_never_made_up(conn, acc):
    """A trade of Monday 7:30 PM in New York is Tuesday in UTC; one typed with its day only has no hour."""
    mon = _monday()
    late = f"{mon + timedelta(days=1)}T00:30:00+00:00"
    _trade(conn, acc, late, day=str(mon))
    _trade(conn, acc, f"{mon}T00:00:00+00:00", day=str(mon))
    asked = {"days": 30}
    assert {k: v["trade_count"] for k, v in _tool("analyze_day_of_week", "executor", conn, acc, asked)["buckets"].items()} == {"Mon": 2}
    [(hour, group)] = _tool("analyze_time_of_day", "executor", conn, acc, asked)["buckets"].items()
    assert hour in ("19:00", "20:00") and group["trade_count"] == 1
    by = lambda how: {b["key"]: b["trade_count"] for b in _tool("get_aggregates", "executor", conn, acc, {"period": "month", "breakdown_by": how})["breakdown"]}
    assert by("day_of_week") == {"Mon": 2} and by("hour") == {hour: 1}
