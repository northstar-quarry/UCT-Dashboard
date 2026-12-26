"""A W / M fetch whose daily starts INSIDE its oldest period never replaces the stored row of that period (2026-12-26).

Production AKAM M 2003-09 (one history_rev, read 2026-12-26): bars=2000 (the deep fetch, yfinance joined) wrote the whole
month, open 4.13, volume 30,077,338; bars=600 (the stale-while-revalidate full fetch, Massive alone, which starts on
2003-09-10) wrote the partial one, 4.48 / 20,673,238, over it. A chart painted one and was restated to the other (the cloud
rig: SOXX M 2010-10 open 5.29 -> 5.01, HON / DVN / ADP / F M 2003-09). `bars_fetch._first_period_partial_add_only`."""
import datetime as dt

import pytest

from api.services import bars_fetch as F
from api.services import bars_sqlite as S


def _sessions(start, end):
    out, d = [], dt.date.fromisoformat(start)
    while d <= dt.date.fromisoformat(end):
        if F._is_trading_day_ymd(dt.datetime(d.year, d.month, d.day)):
            out.append(d.isoformat())
        d += dt.timedelta(days=1)
    return out


def _bars(days, base=10.0, v=1000):
    return [{"t": t, "o": base + i * 0.01, "h": base + i * 0.01 + 1, "l": base + i * 0.01 - 1, "c": base + i * 0.01,
             "v": v} for i, t in enumerate(days)]


WHOLE = _sessions("2003-08-01", "2003-12-31")          # the deep daily: every day of September
MASSIVE = [d for d in WHOLE if d >= "2003-09-10"]       # Massive alone: starts on 2003-09-10


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(S, "_DB_PATH", str(tmp_path / "bars.db"))
    S.bump_db_epoch()
    S.init_db()
    yield tmp_path
    S.bump_db_epoch()


def _shallow(monkeypatch, days):
    import api.services.massive as M
    monkeypatch.setattr(M, "get_agg_bars", lambda *a, **k: [{"_": d} for d in days])
    monkeypatch.setattr(F, "_massive_raw_to_iso", lambda raw, t: _bars([r["_"] for r in raw]) if raw else [])
    monkeypatch.setattr(F, "_fill_daily_tail_with_yf", lambda t, bars: bars)
    monkeypatch.setattr(F._roles, "leader_only", lambda *a, **k: None)


def _deep(monkeypatch, days):
    monkeypatch.setattr(F, "_fetch_daily", lambda t, n, deep=False: _bars(days))
    monkeypatch.setattr(F._roles, "leader_only", lambda *a, **k: None)


@pytest.mark.parametrize("fetch, tf, first", [(F._fetch_monthly, "M", "2003-09-01"), (F._fetch_weekly, "W", "2003-09-12")])
def test_a_shallow_fetch_marks_its_partial_oldest_period_add_only(monkeypatch, fetch, tf, first):
    _shallow(monkeypatch, MASSIVE)
    out = fetch("AKAM", 600, deep=False)
    assert out[0]["t"] == first and isinstance(out[0], S.AddOnlyBar), "the partial oldest period would replace"
    assert not any(isinstance(b, S.AddOnlyBar) for b in out[1:]), "a whole period must still replace"


@pytest.mark.parametrize("fetch, tf, start", [(F._fetch_monthly, "M", "2003-10-01"), (F._fetch_weekly, "W", "2003-09-08"),
                                              (F._fetch_weekly, "W", "2003-09-02")])
def test_a_fetch_that_starts_on_the_periods_first_session_replaces_as_before(monkeypatch, fetch, tf, start):
    """10-01 is October's first session; 09-08 a Monday; 09-02 the Tuesday after Labor Day (the week's first session)."""
    _shallow(monkeypatch, [d for d in WHOLE if d >= start])
    out = fetch("AKAM", 600, deep=False)
    assert not any(isinstance(b, S.AddOnlyBar) for b in out)


def test_a_week_whose_daily_starts_on_the_tuesday_after_a_monday_session_is_add_only(monkeypatch):
    """2003-09-16 is a Tuesday and 09-15 a Monday session: the week of Friday 09-19 starts on the Monday, so it is partial."""
    _shallow(monkeypatch, [d for d in WHOLE if d >= "2003-09-16"])
    out = F._fetch_weekly("AKAM", 600, deep=False)
    assert out[0]["t"] == "2003-09-19" and isinstance(out[0], S.AddOnlyBar)


def test_a_listing_fetched_whole_keeps_its_first_month_for_a_new_store(store, monkeypatch):
    _shallow(monkeypatch, MASSIVE)
    S.put_bars("NEWL", "M", F._fetch_monthly("NEWL", 600, deep=False), date_tf=True)
    rows = S.get_bars("NEWL", "M", 100)
    assert rows[0][0] == 20030901, "an add-only first period still FILLS a store that lacks it"


def test_the_stored_whole_month_survives_a_shallow_refetch(store, monkeypatch):
    """The flip-flop: deep writes the whole month, shallow wrote the partial one over it; now the shallow one is a no-op
    on that row, and the deep one writes it again whole (it starts before the month)."""
    _deep(monkeypatch, WHOLE)
    S.put_bars("AKAM", "M", F._fetch_monthly("AKAM", 2000, deep=True), date_tf=True)
    whole = {r[0]: r for r in S.get_bars("AKAM", "M", 100)}[20030901]
    sept = [b for b in _bars(WHOLE) if b["t"].startswith("2003-09")]
    assert whole[1] == sept[0]["o"] and whole[5] == sum(b["v"] for b in sept)

    _shallow(monkeypatch, MASSIVE)
    S.put_bars("AKAM", "M", F._fetch_monthly("AKAM", 600, deep=False), date_tf=True)
    after = {r[0]: r for r in S.get_bars("AKAM", "M", 100)}
    assert after[20030901] == whole, "a shallow refetch restated the stored whole month to its partial one"
    oct_ = [b for b in _bars(MASSIVE) if b["t"].startswith("2003-10")]
    assert after[20031001][1] == oct_[0]["o"], "the later, whole periods are the fetch's (they still replace)"


def test_a_deep_fetch_still_replaces_its_first_period(store, monkeypatch):
    """The deep fetch's oldest period is the ticker's own (or the deepest held): its write is how a restatement (a split
    re-adjustment, a consolidation) reaches it, so it is never add-only (tests/test_bars_own_from.py)."""
    _deep(monkeypatch, MASSIVE)
    out = F._fetch_monthly("AKAM", 2000, deep=True)
    assert out[0]["t"] == "2003-09-01" and not isinstance(out[0], S.AddOnlyBar)
    _deep(monkeypatch, WHOLE)
    out = F._fetch_weekly("AKAM", 2000, deep=True)
    assert not any(isinstance(b, S.AddOnlyBar) for b in out)
