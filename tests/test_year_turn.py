"""The year to date when the year turns: one base for every surface, the last close before the year (found 2026-12-24)."""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

import pytest

from api.services import theme_performance as tp
from api.services.screener import live_tier
from api.services.session_calendar import is_trading_day


def _bars(first: date, last: date) -> list[dict]:
    """One bar a session; the close is 100 at the end of 2025, 200 at the end of 2026, and moves in between."""
    out, d = [], first
    while d <= last:
        if is_trading_day(d):
            c = {2025: 100.0, 2026: 150.0, 2027: 210.0}[d.year]
            if d == date(2026, 12, 31):
                c = 200.0
            out.append({"t": datetime(d.year, d.month, d.day, 5, tzinfo=timezone.utc).timestamp() * 1000, "c": c})
        d += timedelta(days=1)
    return out


def _at(monkeypatch, utc: datetime):
    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return utc.astimezone(tz) if tz else utc.replace(tzinfo=None)
    monkeypatch.setattr(tp, "datetime", Clock)


@pytest.mark.parametrize("utc, last_bar, want", [
    (datetime(2026, 12, 24, 20, tzinfo=timezone.utc), date(2026, 12, 23), 50.0),     # from the last close of 2025, not January 2
    (datetime(2027, 1, 1, 1, tzinfo=timezone.utc), date(2026, 12, 31), 100.0),       # 20:00 ET on December 31 is still 2026
    (datetime(2027, 1, 2, 15, tzinfo=timezone.utc), date(2026, 12, 31), 0.0),        # no session yet: nothing has moved
    (datetime(2027, 1, 4, 20, tzinfo=timezone.utc), date(2027, 1, 4), 5.0),          # the first session's own move counts
])
def test_themes_watchlists_and_peers_measure_from_the_last_close_before_the_year(monkeypatch, utc, last_bar, want):
    _at(monkeypatch, utc)
    got, refs = tp._compute_returns_with_refs(_bars(last_bar - timedelta(days=400), last_bar))
    assert got["ytd"] == want
    assert refs["ytd"] == (100.0 if utc < datetime(2027, 1, 1, 5, tzinfo=timezone.utc) else 200.0)


def test_a_listing_of_this_year_still_starts_from_its_first_bar(monkeypatch):
    _at(monkeypatch, datetime(2026, 12, 31, 20, tzinfo=timezone.utc))
    got, _ = tp._compute_returns_with_refs(_bars(date(2026, 6, 1), date(2026, 12, 31)))
    assert got["ytd"] == round(50 / 150 * 100, 2)


@pytest.mark.parametrize("asof, ymd, want", [
    ("20261231", 20270104, 100.0),     # the first session of the year: December 31's own close
    ("20270104", 20270105, 80.0),      # inside one year: the level the stored distance gives back
    ("20261223", 20261224, 80.0),
    ("20261230", 20270104, None),      # the anchor missed the last session: the base is not known
    ("", 20270104, 80.0),              # an unreadable date is refused by the sanity gate, as before
])
def test_the_screeners_live_base_on_the_first_session_of_a_year(asof, ymd, want):
    got = live_tier._ytd_level(100.0, {"bars_asof": asof, "chg_pct_ytd": 25.0}, ymd)
    assert got == (None if want is None else pytest.approx(want))


def test_a_live_row_on_january_4_shows_the_days_move_not_last_years_gain():
    row = {"price": 100.0, "bars_asof": "20261231", "chg_pct_ytd": 25.0}
    quote = {"last_price": 103.0, "prev_close": 100.0, "today_vol": 1_000_000, "prev_vol": 1_000_000}
    got = live_tier.derive_row(row, quote, 20270104, 1.0)
    if got is None:                    # the row may only be served when its anchor is young enough to be used at all
        assert live_tier.sanity_reason(row, quote, 20270104) == "stale_anchor"
        pytest.fail("the first session after New Year reads its December 31 anchor as stale")
    assert got["chg_pct_ytd"] == 3.0
