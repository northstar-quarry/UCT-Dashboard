"""trading_day_et / hour_et semantics — the ET spine's contract."""
from datetime import datetime

import pytest

from api.services.journal_two import timeutil
from api.services.journal_two.timeutil import compute_trading_day_et, compute_hour_et


def test_blank_and_none():
    assert compute_trading_day_et(None) is None
    assert compute_trading_day_et("") is None
    assert compute_hour_et(None) is None


def test_bare_date_passes_through_verbatim():
    assert compute_trading_day_et("2026-04-19") == "2026-04-19"
    assert compute_hour_et("2026-04-19") is None


def test_a_day_with_its_time_after_a_blank_is_that_day():
    assert compute_trading_day_et("2026-04-19 22:30:00") == "2026-04-19" and compute_hour_et("2026-04-19 22:30:00") is None
    assert compute_trading_day_et("2026-02-30") is None


def test_utc_midnight_means_date_only_intent():
    # Manual/CSV date-only entries are stored as T00:00:00Z; the user meant
    # THAT calendar day, not 8 PM ET the night before.
    assert compute_trading_day_et("2026-04-19T00:00:00Z") == "2026-04-19"
    assert compute_trading_day_et("2026-04-19T00:00:00+00:00") == "2026-04-19"
    assert compute_hour_et("2026-04-19T00:00:00Z") is None


def test_real_timestamps_bucket_in_et():
    # 14:30Z = 10:30 ET same day
    assert compute_trading_day_et("2026-04-19T14:30:00Z") == "2026-04-19"
    assert compute_hour_et("2026-04-19T14:30:00Z") == 10
    # After-hours 23:00Z = 19:00 ET same day
    assert compute_trading_day_et("2026-04-19T23:00:00Z") == "2026-04-19"
    # Overnight 01:00Z = 21:00 ET PREVIOUS day (matches to_et_date semantics)
    assert compute_trading_day_et("2026-04-20T01:00:00Z") == "2026-04-19"
    # Past midnight ET rolls forward (EDT boundary = 04:00Z)
    assert compute_trading_day_et("2026-04-20T05:00:00Z") == "2026-04-20"


@pytest.mark.parametrize("now, over", (
    ("2026-12-17T23:00:00-05:00", False), ("2026-12-18T16:14:59-05:00", False), ("2026-12-18T16:15:00-05:00", True), ("2026-12-19T00:30:00-05:00", True)))
def test_an_option_is_over_once_its_last_day_has_closed(monkeypatch, now, over):
    class Then(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime.fromisoformat(now).astimezone(tz)
    monkeypatch.setattr(timeutil, "datetime", Then)
    assert timeutil.is_over("2026-12-18") is over
    assert not timeutil.is_over(None) and not timeutil.is_over("")


def test_naive_timestamp_treated_as_utc():
    assert compute_trading_day_et("2026-04-19T14:30:00") == "2026-04-19"
    assert compute_hour_et("2026-04-19T14:30:00") == 10


def test_unparseable_returns_none():
    assert compute_trading_day_et("garbage") is None
    assert compute_hour_et("garbage") is None
