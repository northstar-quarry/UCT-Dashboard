"""The weekly chart columns (`weekly_chart.weekly_fields`) on invented daily bars. 2026-12-18 is a full week's Friday,
2026-12-24 the Thursday before Christmas (the week's last session), 2026-12-22 a Tuesday."""
from __future__ import annotations

from datetime import date, timedelta

import pytest

from api.services import session_calendar
from api.services.screener import filters, live_tier, methodology, snapshot_db, technicals, weekly_chart as wc


def _days(end, n):
    out, d = [], end
    while len(out) < n:
        if session_calendar.is_trading_day(d):
            out.append(d)
        d -= timedelta(days=1)
    return out[::-1]


def _bars(end, closes_by_week, vol=lambda d: 1000):
    """Daily bars ending at ``end``; every session of a week closes at that week's value (newest week last)."""
    days = _days(end, len(closes_by_week) * 5)
    weeks = sorted({d.isocalendar()[:2] for d in days})[-len(closes_by_week):]
    at = dict(zip(weeks, closes_by_week))
    return [{"t": int(d.strftime("%Y%m%d")), "o": at[k], "h": at[k] + 1, "l": at[k] - 1, "c": at[k], "v": vol(d)}
            for d in days if (k := d.isocalendar()[:2]) in at]


FRI, THU_BEFORE_HOLIDAY, TUE = date(2026, 12, 18), date(2026, 12, 24), date(2026, 12, 22)


def test_the_lines_are_the_average_of_the_weekly_closes_with_the_current_week():
    closes = [100.0] * 36 + [100.0, 102.0, 104.0, 106.0, 108.0]
    for end in (FRI, TUE):
        got = wc.weekly_fields(_bars(end, closes))
        assert got["pct_vs_10wk"] == round((108 / ((500 + 100 + 102 + 104 + 106 + 108) / 10) - 1) * 100, 2)
        assert got["pct_vs_40wk"] == round((108 / ((3600 + 420) / 40) - 1) * 100, 2)
    assert wc.weekly_fields(_bars(FRI, closes[-39:]))["pct_vs_40wk"] is None, "39 weeks is not a 40-week line"


def test_a_week_in_progress_is_not_judged_and_a_thursday_before_a_holiday_is_a_finished_week():
    closes = [100.0] * 20 + [101.0, 102.0, 103.0]
    assert wc.weekly_fields(_bars(FRI, closes))["weeks_up"] == 3
    assert wc.weekly_fields(_bars(THU_BEFORE_HOLIDAY, closes))["weeks_up"] == 3
    tue = wc.weekly_fields(_bars(TUE, closes[:-1] + [50.0]))
    assert tue["weeks_up"] == 2 and tue["weekly_tight_pct"] == 2.0, "Tuesday's fall is not a week yet"
    assert wc.weekly_fields(_bars(FRI, closes[:-1] + [50.0]))["weeks_up"] == 0


def test_a_calendar_that_cannot_say_leaves_the_finished_week_columns_blank_and_the_lines_filled(monkeypatch):
    monkeypatch.setattr(wc.rs_columns, "_week_over", lambda *_a: None)
    got = wc.weekly_fields(_bars(FRI, [100.0] * 45))
    assert all(got[c] is None for c in wc.WEEK_COLUMNS) and got["pct_vs_10wk"] == 0.0


def test_a_weeks_volume_is_its_average_day_so_a_holiday_week_is_not_a_quiet_one():
    """Christmas week has four sessions. The same volume a day is 1.0x, not 0.8x; twice the volume a day is 2.0x."""
    closes = [100.0] * 20
    assert wc.weekly_fields(_bars(THU_BEFORE_HOLIDAY, closes))["weekly_vol_ratio"] == 1.0
    heavy = lambda d: 2000 if d.isocalendar()[:2] == THU_BEFORE_HOLIDAY.isocalendar()[:2] else 1000
    assert wc.weekly_fields(_bars(THU_BEFORE_HOLIDAY, closes, heavy))["weekly_vol_ratio"] == 2.0
    none = lambda d: 0 if d.isocalendar()[:2] == date(2026, 12, 4).isocalendar()[:2] else 1000
    assert wc.weekly_fields(_bars(THU_BEFORE_HOLIDAY, closes, none))["weekly_vol_ratio"] is None
    assert wc.weekly_fields(_bars(FRI, closes[:10]))["weekly_vol_ratio"] is None, "ten weeks have no ten before them"


def test_where_the_week_closed_and_the_rsi():
    bars = _bars(FRI, [100.0 + (i % 3) for i in range(60)])
    bars[-1].update(h=110.0, l=90.0, c=105.0)
    got = wc.weekly_fields(bars)
    assert got["weekly_close_pos"] == 75.0
    closes = [w["c"] for w in wc.rs_columns._weekly(bars)]
    assert got["rsi14_weekly"] == round(technicals._rsi(closes), 1)
    flat = [{**b, "h": 100.0, "l": 100.0, "c": 100.0} for b in _bars(FRI, [100.0] * 20)]
    assert wc.weekly_fields(flat)["weekly_close_pos"] is None


def test_no_bars_is_blank_never_zero():
    for bars in ([], None):
        assert wc.weekly_fields(bars) == dict.fromkeys(wc.COLUMNS)


def test_the_build_writes_them_and_refuses_a_series_that_contradicts_itself(monkeypatch):
    from api.services.screener import snapshot_builder as b
    bars = _bars(FRI, [100.0 + i * 0.2 for i in range(80)])
    build = lambda: b.build_row("TST", bars, {}, {})
    row = build()
    want = wc.weekly_fields(bars)
    assert {c: row[c] for c in wc.COLUMNS} == want and want["weeks_up"] == 79
    monkeypatch.setattr(technicals, "seam_withheld_columns", lambda _b: {"rsi14"})
    assert all(build()[c] is None for c in wc.COLUMNS)


@pytest.mark.parametrize("col", ["pct_vs_10wk", "pct_vs_30wk", "pct_vs_40wk"])
def test_the_line_distances_follow_the_live_price(col):
    from tests.test_screener_live_tier import YMD, _nightly_row, _quote
    row = _nightly_row(**{col: 25.0})                       # 100 is 25% above a line at 80
    assert live_tier.derive_row(row, _quote(last=110.0), YMD, 1.0)[col] == 37.5
    assert live_tier.derive_row(_nightly_row(**{col: None}), _quote(last=110.0), YMD, 1.0)[col] is None


def test_every_column_is_a_filter_in_its_own_family_with_its_method_and_a_place_in_the_table():
    assert set(wc.COLUMNS) <= set(snapshot_db.COLUMNS)
    assert {k for k, f in filters.FILTERS.items() if f["category"] == "weekly_chart"} == set(wc.COLUMNS)
    assert set(wc.COLUMNS) <= set(filters.VIEWS["weekly_chart"]["columns"])
    assert set(wc.COLUMNS) <= {m["column"] for m in methodology.all_methods()["methods"]}


_GOOD = {"company": "A Company", "is_etf": 0, "security_type": "Common Stock", "price": 50.0, "rs_rank": 90,
         "above_50sma": 1, "dollar_vol_30d": 5e7, "pct_vs_10wk": 1.0, "pct_vs_40wk": 12.0, "weeks_up": 1,
         "weekly_vol_ratio": 1.8, "weekly_close_pos": 88.0}


@pytest.mark.parametrize("sid, off", [
    ("starter_10_week_line", {"BELOW": {"pct_vs_10wk": -0.5}, "FAR": {"pct_vs_10wk": 2.5}, "DOWN": {"pct_vs_40wk": -1.0},
                              "WEAK": {"rs_rank": 70}, "NOLINE": {"pct_vs_40wk": None}}),
    ("starter_big_up_week", {"FELL": {"weeks_up": 0}, "QUIET": {"weekly_vol_ratio": 1.4}, "FADED": {"weekly_close_pos": 60.0},
                             "WEAK": {"rs_rank": 70}, "THIN": {"dollar_vol_30d": 5e6}}),
])
def test_each_weekly_screen_lists_what_its_words_say(monkeypatch, tmp_path, sid, off):
    from api.services.screener import query, saved_screens
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    snapshot_db.init_db()
    snapshot_db.upsert_rows([{**_GOOD, "ticker": "GOOD", "snapshot_date": "2026-12-24"}]
                            + [{**_GOOD, "ticker": t, "snapshot_date": "2026-12-24", **ch} for t, ch in off.items()])
    screen = next(s for s in saved_screens._starter_defs() if s["id"] == sid)
    assert [r["ticker"] for r in query.run_scan(dict(screen["spec"]))["rows"]] == ["GOOD"]
    assert screen["spec"]["view"] == "weekly_chart"
