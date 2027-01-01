"""A W / M fetch whose daily starts INSIDE its oldest period never replaces the stored row of that period (2026-12-26).

Production AKAM M 2003-09 (one history_rev, read 2026-12-26): bars=2000 (the deep fetch, yfinance joined) wrote the whole
month, open 4.13, volume 30,077,338; bars=600 (the stale-while-revalidate full fetch, Massive alone, which starts on
2003-09-10) wrote the partial one, 4.48 / 20,673,238, over it. A chart painted one and was restated to the other (the cloud
rig: SOXX M 2010-10 open 5.29 -> 5.01, HON / DVN / ADP / F M 2003-09). `bars_fetch._first_period_partial_add_only`.

(2027-01-01) Nor does a period that stands behind a hole in the vendor's answer (QQQ: nothing for the years as QQQQ, and everything from
2011-03-23 on), nor one of a deep fetch whose second source refused. `bars_fetch._short_of_days_add_only`, by the store's own daily."""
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


# ── a period that lacks days the store's own daily has, wherever it stands (2027-01-01) ──

LONG = _sessions("2003-09-02", "2004-02-27")           # (begins on the first session of a week and of a month)
LATER = [(F._fetch_monthly, "M", 20031201), (F._fetch_weekly, "W", 20031219)]
FIRST = [(F._fetch_monthly, "M", 20030901), (F._fetch_weekly, "W", 20030912)]


def _without(start, end):
    return [d for d in LONG if not start <= d <= end]


HOLE = _without("2003-12-01", "2003-12-15")            # the vendor's answer: nothing for two weeks and a day, everything before and after


def _rows(tf, t="AKAM"):
    return {r[0]: tuple(r[1:]) for r in S.get_bars(t, tf, 500)}


def _held(tf, days=LONG, t="AKAM", zero=(), **k):
    """A store with this daily and its own resample: {key: row}."""
    daily = [{**b, "v": 0} if b["t"] in zero else b for b in _bars(days, **k)]
    S.put_bars(t, "D", daily, date_tf=True)
    S.put_bars(t, tf, (F._resample_monthly_iso if tf == "M" else F._resample_weekly_iso)(daily), date_tf=True)
    return _rows(tf, t)


def _fetched(monkeypatch, days, fetch, tf, deep=False, t="AKAM"):
    """What the store holds after a fetch that got these days, and the keys the fetch may only add."""
    _shallow(monkeypatch, days)
    monkeypatch.setattr(F, "_fetch_daily_yf", lambda *a, **k: [])          # the second source refuses
    got = fetch(t, 1200 if deep else 600, deep=deep)
    S.put_bars(t, tf, got, date_tf=True)
    return _rows(tf, t), [int(b["t"].replace("-", "")) for b in got if isinstance(b, S.AddOnlyBar)]


@pytest.mark.parametrize("fetch, tf, key", LATER)
@pytest.mark.parametrize("days", [HOLE, _without("2003-12-17", "2004-01-30")])
def test_a_period_beside_a_hole_keeps_its_days(store, monkeypatch, fetch, tf, key, days):
    """Behind the hole (QQQ's March 2011) and before it. Every other period of the fetch is written."""
    whole = _held(tf)
    now, added = _fetched(monkeypatch, days, fetch, tf)
    assert added == [key] and now[key] == whole[key], "cut off again"
    assert now.keys() == whole.keys() and now[max(now)] != whole[max(now)], "NON-VACUITY: later rows are the fetch's (other prices)"


@pytest.mark.parametrize("fetch, tf, key", FIRST)
def test_a_deep_fetch_whose_second_source_refused_cuts_nothing(store, monkeypatch, fetch, tf, key):
    whole = _held(tf)
    now, added = _fetched(monkeypatch, [d for d in LONG if d >= "2003-09-10"], fetch, tf, deep=True)
    assert added == [key] and now[key] == whole[key] and now[max(now)] != whole[max(now)]


@pytest.mark.parametrize("fetch, tf, key", FIRST)
@pytest.mark.parametrize("deep", [True, False])
def test_a_fetch_with_every_day_writes_every_period(store, monkeypatch, fetch, tf, key, deep):
    """A restatement (a split's new scale) reaches all of them, the first one too."""
    whole = _held(tf, base=40.0)
    now, added = _fetched(monkeypatch, LONG, fetch, tf, deep=deep)
    assert added == [] and now.keys() == whole.keys() and key in now and all(now[k][0] < 20 < whole[k][0] for k in now)


@pytest.mark.parametrize("fetch, tf, key", LATER)
def test_days_that_are_not_missing(store, monkeypatch, fetch, tf, key):
    """One without a trade (a quote), one on no session, and those after the fetch's newest day: late, not missing."""
    whole = _held(tf, zero=("2003-12-16",), base=40.0)
    c = S._conn()
    c.execute("INSERT INTO ohlcv (ticker, tf, ts, o, h, l, c, v) VALUES ('AKAM', 'D', 20031220, 40, 41, 39, 40, 1000)")       # a Saturday
    c.commit()
    assert 20031220 in {r[0] for r in S.get_bars("AKAM", "D", 500)}, "NON-VACUITY: the store holds it"
    now, added = _fetched(monkeypatch, [d for d in LONG if d <= "2003-12-22" and d != "2003-12-16"], fetch, tf)
    assert added == [] and now[key] != whole[key] and now[key][0] < 20


@pytest.mark.parametrize("fetch, tf, key", LATER)
def test_a_period_the_store_lacks_is_filled(store, monkeypatch, fetch, tf, key):
    S.put_bars("AKAM", "D", _bars(LONG), date_tf=True)
    now, added = _fetched(monkeypatch, HOLE, fetch, tf)
    assert added == [key] and now[key][0] == _bars(HOLE)[HOLE.index("2003-12-16")]["o"]


@pytest.mark.parametrize("fetch, tf, key", LATER)
def test_no_daily_to_go_by_changes_nothing(store, monkeypatch, fetch, tf, key, caplog):
    _shallow(monkeypatch, HOLE)
    want = fetch("AKAM", 600)
    assert key in [int(b["t"].replace("-", "")) for b in want] and not any(isinstance(b, S.AddOnlyBar) for b in want), "the store is empty"
    S.put_bars("AKAM", "D", _bars(LONG), date_tf=True)
    monkeypatch.setattr(S, "get_bars", lambda *a: 1 / 0)
    with caplog.at_level("WARNING", logger="api.services.bars_fetch"):
        got = fetch("AKAM", 600)
    assert got == want and not any(isinstance(b, S.AddOnlyBar) for b in got)
    assert [r.getMessage() for r in caplog.records] == [f"[bars] AKAM {tf}: the store's daily cannot be read beside the fetch (ZeroDivisionError)"]


def test_another_companys_days_under_the_ticker_are_not_missing(store, monkeypatch):
    """Z: class A until 2015-08-14, class C from the 17th on (`bars_identity`). The store may still hold class A's days; no chart shows them."""
    days = _sessions("2015-08-03", "2015-10-30")
    _held("M", days, "Z", base=70.0)
    now, added = _fetched(monkeypatch, [d for d in days if d >= "2015-08-17"], F._fetch_monthly, "M", deep=True, t="Z")
    assert added == [] and now[20150801][0] < 20, "its own August, from its first day on"


@pytest.mark.parametrize("fetch, tf, key", FIRST)
def test_a_first_period_that_is_add_only_already_costs_nothing_more(store, monkeypatch, fetch, tf, key):
    """A stock older than the vendor's history: its whole daily is not put into its served form for a period that replaces nothing anyway."""
    whole, served = _held(tf), []
    real = F._fmt_sqlite_bars
    monkeypatch.setattr(F, "_fmt_sqlite_bars", lambda *a: served.append(a[1:]) or real(*a))
    now, added = _fetched(monkeypatch, MASSIVE + [d for d in LONG if d > MASSIVE[-1]], fetch, tf)
    assert added == [key] and now[key] == whole[key] and served == []
    _fetched(monkeypatch, [d for d in HOLE if d >= "2003-09-10"], fetch, tf)
    assert served == [("D", "AKAM")], "NON-VACUITY: a later period that lacks days is judged by it"


@pytest.mark.parametrize("delta, tf, last, join, gone", [(F._delta_monthly, "M", 20040201, 20040101, "2004-01-20"),
                                                         (F._delta_weekly, "W", 20040227, 20040220, "2004-02-18")])
def test_a_split_reaches_a_chart_nobody_read_for_months_though_the_vendor_lacks_a_day(store, monkeypatch, delta, tf, last, join, gone):
    """The row before the newest one held is on the old scale, so the series is read again whole (`_joined`). A day of that very period only the
    store has: every period comes in, that one a day short. None stays on the old scale between right ones."""
    whole = _held(tf, base=40.0)
    _shallow(monkeypatch, [d for d in LONG if d != gone])
    monkeypatch.setattr(F, "_fetch_daily_yf", lambda *a, **k: [])
    got = delta("AKAM", last)
    assert not any(isinstance(b, S.AddOnlyBar) for b in got)
    S.put_bars("AKAM", tf, got, date_tf=True)
    now = _rows(tf)
    assert now.keys() == whole.keys() and join in now and all(now[k][0] < 20 < whole[k][0] for k in now)


@pytest.mark.parametrize("delta, tf, last, join, gone", [(F._delta_monthly, "M", 20040201, 20040101, "2004-01-30"),
                                                         (F._delta_weekly, "W", 20040227, 20040220, "2004-02-20")])
def test_a_last_day_only_the_store_has_stays_in_its_period(store, monkeypatch, delta, tf, last, join, gone):
    """It moved the close by far more than `_JOIN_TOL`, so here too the series is read again whole. The stored period is the whole one and holds
    the vendor's: it stays, and all the others come in. (Before this, nothing did, and the chart ended where it was.)"""
    daily = [{**b, "h": b["h"] * 1.05, "c": b["h"] * 1.04} if b["t"] == gone else b for b in _bars(LONG)]
    S.put_bars("AKAM", "D", daily, date_tf=True)
    S.put_bars("AKAM", tf, (F._resample_monthly_iso if tf == "M" else F._resample_weekly_iso)(daily), date_tf=True)
    whole = _rows(tf)
    _shallow(monkeypatch, [d for d in LONG if d != gone])
    monkeypatch.setattr(F, "_fetch_daily_yf", lambda *a, **k: [])
    got = delta("AKAM", last)
    assert [int(b["t"].replace("-", "")) for b in got if isinstance(b, S.AddOnlyBar)] == [join]
    S.put_bars("AKAM", tf, got, date_tf=True)
    now = _rows(tf)
    assert now.keys() == whole.keys() and now[join] == whole[join] and now[max(now)] != whole[max(now)], "NON-VACUITY: the newest is the fetch's"


@pytest.mark.parametrize("base", [40.0, 2.0], ids=["split", "reverse split"])
@pytest.mark.parametrize("fetch, tf, key", LATER)
def test_a_stored_period_on_another_scale_is_replaced_by_one_that_lacks_a_day(store, monkeypatch, fetch, tf, key, base):
    """The daily and its weeks and months were written before the split, and nobody has read them since."""
    whole = _held(tf, base=base)
    now, added = _fetched(monkeypatch, HOLE, fetch, tf)
    new = {k for k in now if 9 < now[k][0] < 20}
    assert added == [] and now.keys() == whole.keys() and key in new
    assert len(now) - len(new) == (0 if tf == "M" else 2), "but the two weeks the vendor has nothing of"


@pytest.mark.parametrize("delta, tf, last", [(F._delta_monthly, "M", 20040201), (F._delta_weekly, "W", 20040227)])
def test_what_only_the_second_source_has_still_replaces_no_series(store, monkeypatch, delta, tf, last):
    """The vendor answers the first time and not the second: what comes back is the other source's alone."""
    _held(tf, base=40.0)
    _shallow(monkeypatch, LONG)
    monkeypatch.setattr(F, "_fetch_daily_yf", lambda *a, **k: [])
    name = "_fetch_monthly" if tf == "M" else "_fetch_weekly"
    real = getattr(F, name)
    monkeypatch.setattr(F, name, lambda *a, **k: [S.AddOnlyBar(b) for b in real(*a, **k)])
    assert delta("AKAM", last) == []
    monkeypatch.setattr(F, name, real)
    assert len(delta("AKAM", last)) == len(_rows(tf)), "NON-VACUITY: as the vendor's own it does"


@pytest.mark.parametrize("fetch, tf, key", LATER)
def test_the_stored_row_is_judged_and_not_what_is_served_in_its_place(store, monkeypatch, fetch, tf, key):
    """A correction that fits the new scale stands in for the row of the old one: it is the row that would stay."""
    from api.services import bars_corrections as cor
    whole = _held(tf, base=40.0)
    real = cor.apply_rows
    monkeypatch.setattr(cor, "apply_rows", lambda ticker, T, rows, *a, **k: [
        (r[0], 10.0, 99.0, 1.0, 10.0, r[5]) if T == tf and r[0] == key and not cor._raw.get() else r      # (a raw read gets the row as stored)
        for r in real(ticker, T, rows, *a, **k)])
    assert _rows(tf)[key][1] == 99.0, "NON-VACUITY: it is served"
    _fetched(monkeypatch, HOLE, fetch, tf)
    with cor.raw_reads():
        assert _rows(tf)[key][0] < 20 < whole[key][0]


@pytest.fixture
def vendor(monkeypatch):
    """The real `get_agg_bars` over a client that answers `vendor.says` (an exception: it is raised), and Yahoo with every day, on a scale of
    its own."""
    import api.services.massive as M
    from types import SimpleNamespace

    def get(url):
        if isinstance(vendor.says, Exception):
            raise vendor.says
        return vendor.says
    vendor = SimpleNamespace(says={"results": []}, yahoo=_bars(LONG))
    monkeypatch.setattr(M, "_get_client", lambda: SimpleNamespace(_api_key="test", _get=get))
    monkeypatch.setattr(F, "_fetch_daily_yf", lambda *a, **k: vendor.yahoo)
    monkeypatch.setattr(F._roles, "leader_only", lambda *a, **k: None)
    return vendor


@pytest.mark.parametrize("fetch, tf, key", LATER)
def test_a_call_the_vendor_did_not_answer_puts_no_second_source_over_the_stored_ones(store, vendor, fetch, tf, key):
    """It fills the period that is missing, and only the newest one may move, as the newest day may."""
    whole = _held(tf, base=40.0)
    c = S._conn()
    c.execute("DELETE FROM ohlcv WHERE ticker = 'AKAM' AND tf = ? AND ts = ?", (tf, key))
    c.commit()
    vendor.says = TimeoutError("no answer")
    S.put_bars("AKAM", tf, fetch("AKAM", 600), date_tf=True)
    now, newest = _rows(tf), max(whole)
    assert now.keys() == whole.keys() and now[key][0] < 20 and now[newest][0] < 20, "NON-VACUITY: its answer was written"
    assert all(now[k] == whole[k] for k in whole if k not in (key, newest))
    vendor.yahoo = []
    assert fetch("AKAM", 600) == [], "neither source answers"


@pytest.mark.parametrize("fetch, tf, key", LATER)
def test_a_ticker_only_the_second_source_knows_is_written_whole_as_before(store, vendor, fetch, tf, key):
    """"Nothing" that is an answer (an empty one, or the vendor's 404 for a ticker it has not): last week's takes its last day, and another
    scale reaches every period."""
    whole = _held(tf, days=[d for d in LONG if d < "2004-02-27"], base=40.0)
    for says in ({"results": []}, type("NotFound", (Exception,), {"response": type("R", (), {"status_code": 404})})()):
        vendor.says = says
        got = fetch("AKAM", 600)
        assert not any(isinstance(b, S.AddOnlyBar) for b in got) and len(got) == len(whole)
    S.put_bars("AKAM", tf, got, date_tf=True)
    now = _rows(tf)
    assert now.keys() == whole.keys() and all(now[k][0] < 20 < whole[k][0] for k in now)
