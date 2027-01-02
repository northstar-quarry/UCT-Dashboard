"""Voice write tools — preview + confirm for 5 journal write actions."""

import pytest
from unittest.mock import patch
from api.services.auth_db import init_db
from api.services.auth_service import create_user
from api.services import voice_write_tools as vwt
from api.services.voice_action_signer import verify_action


def _user():
    init_db()
    return create_user(f"vw_{__import__('uuid').uuid4()}@example.com", "p")["id"]


def test_preview_create_position_returns_narration_and_action_id():
    uid = _user()
    out = vwt.preview_create_position(
        user_id=uid, account="Swing", symbol="NVDA",
        shares=100, entry=200.20, stop=199.10,
    )
    assert "NVDA" in out["narration"]
    assert "100" in out["narration"]
    assert "200" in out["narration"] or "200.20" in out["narration"]
    payload = verify_action(out["action_id"])
    assert payload["tool"] == "create_position"


def test_preview_create_position_rejects_bad_shares():
    uid = _user()
    with pytest.raises(ValueError, match="shares"):
        vwt.preview_create_position(
            user_id=uid, account="Swing", symbol="NVDA",
            shares=1_000_000, entry=200.20, stop=199.10,
        )


def test_preview_create_position_rejects_nonpositive_prices():
    uid = _user()
    with pytest.raises(ValueError, match="entry"):
        vwt.preview_create_position(
            user_id=uid, account="Swing", symbol="NVDA",
            shares=100, entry=-1, stop=199.10,
        )


def test_preview_close_position_with_unknown_symbol_says_so():
    uid = _user()
    out = vwt.preview_close_position(user_id=uid, symbol="NONEXISTENT", exit=10.0)
    assert "narration" in out


def test_preview_add_daily_note():
    uid = _user()
    out = vwt.preview_add_daily_note(user_id=uid, text="Felt FOMO on the open")
    assert "note" in out["narration"].lower() or "FOMO" in out["narration"]
    payload = verify_action(out["action_id"])
    assert payload["tool"] == "add_daily_note"


class _ServerDay(__import__("datetime").date):
    """The server's own clock, UTC, in the evening of New York: it has the next day already."""

    @classmethod
    def today(cls):
        return cls(2026, 11, 21)


@pytest.fixture
def evening(monkeypatch):
    monkeypatch.setattr("api.services.journal_two.calendar.et_today", lambda: "2026-11-20")
    monkeypatch.setattr(vwt, "_date", _ServerDay, raising=False)


def _read_back(uid, date="today"):
    from api.services import voice_journal_tools
    return voice_journal_tools.get_my_daily_note(date=date, user_id=uid)["narration"]


def test_what_is_told_in_the_evening_is_read_back_the_same_evening(evening):
    """Until 2026-12-31 the server's day was written: from 7 PM on it stood under the next one, and "read my note" said there was none."""
    uid = _user()
    assert vwt.confirm_add_daily_note({"user_id": uid, "text": "Sold too early", "emotion": ""})["ok"]
    assert vwt.confirm_log_mistake({"user_id": uid, "mistake_type": "fomo", "text": "chased the open"})["ok"]
    assert "Sold too early" in _read_back(uid) and "chased the open" in _read_back(uid)


@pytest.mark.parametrize("said, day", [("today", "2026-11-20"), ("Yesterday", "2026-11-19"), ("2026-11-17", "2026-11-17"), ("", "2026-11-20")])
def test_a_note_for_a_day_said_in_words_stands_under_that_day(evening, said, day):
    """The word itself was taken for the day: such a note stood under "yesterday", where no page looks."""
    uid = _user()
    payload = verify_action(vwt.preview_add_daily_note(user_id=uid, text="Sat on my hands", date=said)["action_id"])
    assert day in vwt.confirm_add_daily_note(payload["args"])["summary"]
    assert "Sat on my hands" in _read_back(uid, day)


def test_preview_log_mistake():
    uid = _user()
    out = vwt.preview_log_mistake(user_id=uid, mistake_type="overtrading", text="Took 8 trades today")
    assert "narration" in out
    payload = verify_action(out["action_id"])
    assert payload["tool"] == "log_mistake"
