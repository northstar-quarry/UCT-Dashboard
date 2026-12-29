"""The planner is told the date and whether the US market is open (clock.py)."""
from __future__ import annotations

from datetime import datetime

import pytest

from api.services import session_calendar
from api.services.uct_agent import clock, turn
from tests.test_uct_agent_breadth import CAPS, CTX, ScriptedModel, env


def at(*a):
    return clock.line(datetime(*a, tzinfo=clock.ET))


@pytest.mark.parametrize("when, state, last, nxt", [
    ((2026, 12, 27, 23, 5), "is closed.", "Thursday, December 24, 2026", "Monday, December 28, 2026"),       # a Sunday
    ((2026, 12, 25, 11, 0), "is closed.", "Thursday, December 24, 2026", "Monday, December 28, 2026"),       # a holiday
    ((2026, 12, 28, 8, 0), "pre-market", "Thursday, December 24, 2026", "Monday, December 28, 2026"),
    ((2026, 12, 28, 2, 0), "is closed.", "Thursday, December 24, 2026", "Monday, December 28, 2026"),        # before pre-market
    ((2026, 12, 24, 14, 0), "after-hours", "Thursday, December 24, 2026", "Monday, December 28, 2026"),      # a half day
    ((2026, 12, 28, 21, 0), "is closed.", "Monday, December 28, 2026", "Tuesday, December 29, 2026")])
def test_it_names_the_last_finished_session_and_the_next(when, state, last, nxt):
    said = at(*when)
    assert state in said and f"last finished session was {last};" in said and f"next one opens {nxt}." in said
    assert ('never "today"' in said) is (not said.startswith(f"It is {last}"))


def test_an_open_market_is_just_open():
    assert at(2026, 12, 28, 10, 30) == "It is Monday, December 28, 2026, 10:30 AM Eastern. The US market is open."


def test_without_the_calendar_the_date_still_stands(monkeypatch):
    monkeypatch.setattr(session_calendar, "session_at", lambda *a: 1 / 0)
    assert at(2026, 12, 27, 0, 5) == "It is Sunday, December 27, 2026, 12:05 AM Eastern."


def test_every_question_carries_it_and_the_cached_prompt_does_not(monkeypatch):
    monkeypatch.setattr(clock, "_now", lambda: datetime(2026, 12, 27, 23, 5, tzinfo=clock.ET))
    seen = []

    class Seen(ScriptedModel):
        def __call__(self, **kw):
            seen.append(kw)
            return super().__call__(**kw)
    m = Seen()
    m.queue = [env("answer", reply="A stop is an exit order.")]
    turn.run_turn(message="what is a stop", context=CTX, history=[], capabilities=CAPS, caller=m)
    assert "<clock>It is Sunday, December 27, 2026, 11:05 PM Eastern." in seen[0]["messages"][-1]["content"]
    assert "December 27" not in str(seen[0]["system"])
