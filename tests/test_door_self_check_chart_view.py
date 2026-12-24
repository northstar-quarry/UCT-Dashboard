"""The door's self-check reads the bars of the member's session view (api/services/door_chart_view.py, 2026-12-24).

Own fixtures: one synthetic ET trading day of 15m and 5m rows (04:00-20:00) and the 60m rows the store holds for it
(the route's own resampler on the stored grid). The store read is stubbed at `bars_sqlite.get_bars`; everything after
it (the route's formatting, the resampler, the regular-session rule) is the product's own code.
"""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_sqlite, door_chart_view as view, door_self_verify as dsv, local_bars

ET = ZoneInfo("America/New_York")
DAYS = (15, 16, 17)                                        # Mon-Wed, 2026-12: three whole trading days


def _rows(minutes: int):
    out = []
    for d in DAYS:
        t0 = int(datetime(2026, 12, d, 4, 0, tzinfo=ET).timestamp())
        for i in range(16 * 60 // minutes):
            p = 100.0 + d + i * 0.1
            out.append((t0 + i * minutes * 60, p, p + 0.5, p - 0.5, p + 0.25, 10))
    return out


R15, R5 = _rows(15), _rows(5)
STORED60 = [(b["t"], b["o"], b["h"], b["l"], b["c"], b["v"])
            for b in bars_fetch._session_resample_hourly([dict(zip("tohlcv", r)) for r in R15])]   # the stored grid
STORE = {"15": R15, "5": R5, "60": STORED60, "D": [(20261215, 1, 2, 0.5, 1.5, 9), (20261216, 1, 2, 0.5, 1.6, 9)]}


@pytest.fixture(autouse=True)
def store(monkeypatch):
    held = dict(STORE)
    monkeypatch.setattr(bars_sqlite, "get_bars", lambda sym, tf, n: list(held.get(tf, []))[-int(n):])
    monkeypatch.delenv(view.ENV, raising=False)
    yield held
    dsv.chart_of(None)


def _hm(rows):
    return [datetime.fromtimestamp(r["t"], ET).strftime("%H:%M") for r in rows]


def _route_clock(n15):
    """What /api/bars?tf=60&session=eth builds: the route's formatting of the 15m rows, then its resampler."""
    src = bars_fetch._fmt_sqlite_bars(R15[-n15:], "15", "AAPL")
    return bars_fetch._session_resample_hourly(src, grid="eth")


def test_extended_60_reads_the_clock_hours_the_route_builds():
    dsv.chart_of({"sym": "aapl", "tf": "60", "session": "extended"})
    got = dsv.read_bars("AAPL", "60")
    assert got == _route_clock(len(R15))[-dsv.bar_cap("60"):]
    assert "10:00" in _hm(got) and "10:30" not in _hm(got) and "09:30" not in _hm(got)
    # (control) the stored series is the other grid: what master's check read
    assert "10:30" in _hm(local_bars.read_bars("AAPL", "60", 400))


def test_an_old_client_without_the_field_reads_the_chart_default():
    dsv.chart_of({"sym": "AAPL", "tf": "60"})
    assert dsv.read_bars("AAPL", "60") == _route_clock(len(R15))


def test_a_short_read_never_starts_on_a_cut_hour(store):
    store["15"] = R15[:-1]                                 # the newest 28 rows now start at 12:45, inside an hour
    dsv.chart_of({"sym": "AAPL", "tf": "60"})
    got = dsv.read_history("AAPL", "60", 5)
    whole = bars_fetch._session_resample_hourly(bars_fetch._fmt_sqlite_bars(R15[:-1], "15", "AAPL"), grid="eth")
    assert len(got) == 5 and got == whole[-5:] and _hm(got)[0] == "15:00"


def test_regular_60_reads_the_session_bars_the_regular_chart_draws():
    dsv.chart_of({"sym": "AAPL", "tf": "60", "session": "regular"})
    got = dsv.read_bars("AAPL", "60")
    assert _hm(got) == ["09:30", "10:30", "11:30", "12:30", "13:30", "14:30", "15:30"] * len(DAYS)
    assert [g["t"] for g in got] == [r[0] for r in STORED60 if datetime.fromtimestamp(r[0], ET).hour * 60
                                     + datetime.fromtimestamp(r[0], ET).minute >= 570
                                     and datetime.fromtimestamp(r[0], ET).hour < 16]


def test_regular_5_is_cut_to_the_regular_session_and_extended_5_is_as_before():
    dsv.chart_of({"sym": "AAPL", "tf": "5", "session": "regular"})
    got = dsv.read_history("AAPL", "5", 1000)
    assert len(got) == 78 * len(DAYS) and _hm(got)[0] == "09:30" and _hm(got)[77] == "15:55"
    dsv.chart_of({"sym": "AAPL", "tf": "5", "session": "extended"})
    assert dsv.read_history("AAPL", "5", 1000) == local_bars.read_bars("AAPL", "5", 1000)


def test_daily_is_unchanged_on_either_view():
    want = dsv.read_history("AAPL", "D", 10)
    for session in ("extended", "regular", None):
        dsv.chart_of({"sym": "AAPL", "tf": "D", **({"session": session} if session else {})})
        assert dsv.read_history("AAPL", "D", 10) == want
        assert view.few_reason("AAPL", "D") is None


@pytest.mark.parametrize("off", [False, True])
def test_a_daily_weekly_or_monthly_read_costs_the_view_nothing(store, monkeypatch, off):
    # the view changes no D/W/M read, on either view or switched off: its module answers None without a store read, a
    # route format or a session lookup, and the check's read of the chart's own symbol is the one stored read, as before
    from api.services import extended_session
    if off:
        monkeypatch.setenv(view.ENV, "0")
    reads, touched = [], []
    monkeypatch.setattr(bars_sqlite, "get_bars", lambda sym, tf, n: reads.append(tf) or [])
    monkeypatch.setattr(view, "_formatted", lambda *a: touched.append(a) or [])
    monkeypatch.setattr(extended_session, "applies", lambda *a: touched.append(a) or True)
    for tf in ("D", "W", "M"):
        for session in ("extended", "regular", None):
            dsv.chart_of({"sym": "AAPL", "tf": tf, **({"session": session} if session else {})})
            assert view.rows("AAPL", tf, 1500) is None and reads == [] and touched == []
            dsv.read_history("AAPL", tf, 1500)
            assert reads == [tf] and touched == []
            reads.clear()
    # (control) the spies see a read the view does change
    dsv.chart_of({"sym": "AAPL", "tf": "5", "session": "regular"})
    view.rows("AAPL", "5", 10)
    assert touched == ([] if off else [("AAPL",), ("AAPL", "5", 30)])


def test_only_the_charts_own_symbol_is_read_on_its_view():
    dsv.chart_of({"sym": "AAPL", "tf": "60"})
    assert dsv.read_history("MSFT", "60", 400) == local_bars.read_bars("MSFT", "60", 400)


def test_a_name_no_regular_session_cuts_is_read_as_stored():
    dsv.chart_of({"sym": "BTC-USD", "tf": "5", "session": "regular"})
    assert dsv.read_history("BTC-USD", "5", 2000) == local_bars.read_bars("BTC-USD", "5", 2000)


def test_the_kill_switch_reads_as_master(monkeypatch):
    monkeypatch.setenv(view.ENV, "0")
    for session in ("extended", "regular"):
        dsv.chart_of({"sym": "AAPL", "tf": "60", "session": session})
        assert dsv.read_bars("AAPL", "60") == local_bars.read_bars("AAPL", "60", 400)
        assert view.few_reason("AAPL", "240") is None


def test_no_chart_holds_no_view():
    dsv.chart_of({"sym": "AAPL", "tf": "60", "session": "regular"})
    dsv.chart_of(None)
    assert dsv.read_bars("AAPL", "60") == local_bars.read_bars("AAPL", "60", 400)


def test_no_15m_held_is_said_by_name_never_checked_on_the_stored_grid(store):
    store["15"] = []
    dsv.chart_of({"sym": "AAPL", "tf": "60"})
    assert dsv.read_bars("AAPL", "60") == []
    v = dsv._few(dsv.Verdict(), "AAPL", "60", 0)
    assert v.skipped == view.SKIP_NO_15M and "extended-hours 1-hour chart" in dsv.line_for(v)
    dsv.chart_of({"sym": "AAPL", "tf": "60", "session": "regular"})      # (control) the regular view reads the store
    assert len(dsv.read_bars("AAPL", "60")) == 7 * len(DAYS)


def test_a_4_hour_chart_is_left_unchecked_by_name():
    # (2026-12-24) a 4-hour chart is checked on its own bars where they are proven (tests/test_door_chart_buckets.py);
    # where they are not (a pair: no proven rule) or there are too few, the check is undone and said by name
    dsv.chart_of({"sym": "BTC-USD", "tf": "240"})
    assert dsv.read_bars("BTC-USD", "240") == []          # never bars from another timeframe
    dsv.chart_of({"sym": "AAPL", "tf": "240"})
    v = dsv._few(dsv.Verdict(), "AAPL", "240", 0)
    assert v.skipped == view.SKIP_CUSTOM_TF and not v.ran
    assert dsv.line_for(v) == "I couldn't test this one on a 4-hour chart's bars, so check that it looks right."
    assert dsv.public_facts(v) is None
    assert view.chart_name("45") == "45-minute"
    # (control) a native timeframe short of bars stays the unnamed skip it was
    assert dsv._few(dsv.Verdict(), "AAPL", "5", 3).skipped == "few-bars"
    assert dsv.line_for(dsv._few(dsv.Verdict(), "AAPL", "5", 3)) is None


def test_the_formula_runs_are_kept_per_view(monkeypatch):
    def run(lane, payload, message, chart, live, bars, *a):
        dsv.chart_of(chart)
        return dsv.Verdict(ran=True, facts={"view": view.held("AAPL"), "n": len(dsv.read_bars("AAPL", "60"))})
    monkeypatch.setattr(dsv, "_engine_verdict", run)
    dsv._FORMULA_RUNS.clear()
    env = {"ops": [{"op": "create", "id": "keyed-per-view"}]}
    one = dsv._verify_formula(env, "rsi", {"sym": "AAPL", "tf": "60", "session": "regular"})
    two = dsv._verify_formula(env, "rsi", {"sym": "AAPL", "tf": "60"})
    assert one.facts == {"view": "regular", "n": 7 * len(DAYS)}
    assert two.facts == {"view": "extended", "n": 16 * len(DAYS)}


def test_a_follow_up_reads_its_bars_again_on_the_same_view(monkeypatch):
    from api.services import door_selfcheck_followup as fu
    seen = []
    monkeypatch.setattr(fu, "_rows", lambda facts: seen.append(view.held("AAPL")))
    dsv.chart_of({"sym": "AAPL", "tf": "60", "session": "regular"})
    v = dsv.Verdict(ran=True, facts={"sym": "AAPL", "tf": "60", "bars": 40, "to": "2026-12-17"})
    fu.with_changed_parts(v, "plot(close)", "plot(open)")
    assert seen == ["regular"]


def test_the_router_keeps_the_view_beside_sym_and_tf(monkeypatch):
    from api.routers import user_definitions as ud
    from api.services import house_gallery_builds
    seen = {}

    def answer(gallery_id, message, **kw):
        seen.update(kw["chart"])
        return {"ok": True}
    monkeypatch.setattr(house_gallery_builds, "answer", answer)

    class Body:
        chart = {"sym": "AAPL", "tf": "60", "session": "regular", "other": "x"}
        gallery_id = message = view = script = accepts = None
    assert ud._converse_turn(Body(), {"id": 1, "role": "member"}) == {"ok": True}
    assert seen == {"sym": "AAPL", "tf": "60", "session": "regular"}


def test_the_formula_lane_says_a_4_hour_chart_is_unchecked(monkeypatch):
    from api.services import definition_conversation as dc
    dsv.chart_of({"sym": "AAPL", "tf": "240"})
    undone = dsv._few(dsv.Verdict(), "AAPL", "240", 0)
    monkeypatch.setattr(dsv, "verify_formula", lambda *a, **k: undone)
    env = {"ops": [{"op": "set_plot", "id": "x"}]}
    notes = dc.self_verified_notes(env, "rsi", {"sym": "AAPL", "tf": "240"}, None)
    assert notes == ["I couldn't test this one on a 4-hour chart's bars, so check that it looks right."]
    # (control) a short native chart's skip says nothing, as before
    monkeypatch.setattr(dsv, "verify_formula", lambda *a, **k: dsv._few(dsv.Verdict(), "AAPL", "5", 3))
    assert dc.self_verified_notes(env, "rsi", {"sym": "AAPL", "tf": "5"}, None) == []
