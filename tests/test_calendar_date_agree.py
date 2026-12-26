"""One report, one day: Finnhub's guess at an unannounced date sits a day early (2026-12-24, calendar_date_agree)."""
from __future__ import annotations

import datetime as dt

import pytest

import api.routers.calendar as cal
from api.services import calendar_date_agree as A
from api.services import calendar_date_integrity as cdi
from api.services.screener import earnings_movement as em

TODAY = "2026-12-24"


def fh(sym, ds, hour="amc", act=None):
    return {"symbol": sym, "date": ds, "hour": hour, "epsEstimate": 1.0, "epsActual": act, "revenueEstimate": 1e9}


def fmp(sym, ds):
    return {"symbol": sym, "date": ds, "epsEstimated": 1.0, "revenueEstimated": 1e9}


def test_a_guess_moves_to_the_day_fmp_gives_and_is_an_estimate():
    rows = [fh("META", "2027-01-26"), fh("GM", "2027-01-27", "bmo"), fh("INTC", "2027-01-28")]
    got = A.agree(rows, [fmp("META", "2027-01-27"), fmp("GM", "2027-01-27")], TODAY)
    assert [(r["symbol"], r["date"], A.is_estimate(r, r["hour"])) for r in got] == [
        ("META", "2027-01-27", True),     # the measured day-early guess
        ("GM", "2027-01-27", False),      # announced, both sources agree: confirmed as before
        ("INTC", "2027-01-28", True)]     # FMP does not list it that week: kept, not called confirmed
    assert A.UNSURE not in A.agree(rows, [fmp("META", "2027-01-27")], TODAY, absent_is_unsure=False)[2]
    assert rows[0]["date"] == "2027-01-26" and A.UNSURE not in rows[0]      # the caller's rows are not changed


def test_today_the_past_an_actual_and_a_silent_fmp_are_never_touched():
    rows = [fh("A", TODAY), fh("B", "2026-12-22"), fh("C", "2026-12-28", act=1.1)]
    other = [fmp("A", "2026-12-28"), fmp("B", "2026-12-28"), fmp("C", "2026-12-29")]
    assert A.agree(rows, other, TODAY) == rows
    ahead = [fh("A", "2026-12-28")]
    assert A.agree(ahead, None, TODAY) == ahead and A.agree(ahead, [], TODAY) == ahead
    assert A.is_estimate(fh("A", TODAY), "") and not A.is_estimate(fh("A", TODAY), "dmh")


def test_a_busy_day_drops_the_smallest_companies_not_the_end_of_the_alphabet():
    rows = [{"sym": f"A{i:02d}"} for i in range(5)] + [{"sym": "MSFT"}, {"sym": "ZZZ", "ew": 3}]
    caps = lambda: {"MSFT": 3.4e12, "A01": 5e9, "A03": 4e9, "A00": 1e9}  # noqa: E731
    assert [r["sym"] for r in A.biggest(rows, 4, caps)] == ["A01", "A03", "MSFT", "ZZZ"]     # in the order given
    assert A.biggest(rows, 7, lambda: 1 / 0) is rows                    # it fits: the sizes are never read
    assert [r["sym"] for r in A.biggest(rows, 2, lambda: {})] == ["A00", "A01"]                # no sizes: as before


def test_the_sizes_are_read_once_and_a_failed_read_is_not_kept(monkeypatch):
    from api.services import breadth_server_universe as bsu
    monkeypatch.setattr(A, "_held", {"at": None, "caps": {}})
    asked = []
    monkeypatch.setattr(bsu, "market_caps", lambda: asked.append(1) or 1 / 0)
    assert A._caps() == {}
    monkeypatch.setattr(bsu, "market_caps", lambda: asked.append(1) or {"MSFT": 1.0})
    assert A._caps() == A._caps() == {"MSFT": 1.0} and len(asked) == 2


@pytest.fixture
def week(monkeypatch):
    monkeypatch.setattr(cal, "_today_et", lambda: dt.date.fromisoformat(TODAY))
    monkeypatch.setattr(cal, "_load_cap_universe", lambda: set())
    monkeypatch.setattr(cal, "_is_us_symbol", lambda s: True)
    monkeypatch.setattr(cal, "_finviz_week_filter", lambda monday, today: None)
    for name in ("_curate_econ_events", "_attach_names", "_attach_date_moves", "_attach_entities",
                 "_resolve_tbd_sessions", "_attach_release_times", "_prune_stopped", "_prune_superseded"):
        monkeypatch.setattr(cal, name, lambda *a, **kw: None)

    def build(fh_rows, fmp_rows):
        asked = []
        monkeypatch.setattr(cal, "_fh_get_month", lambda a, b: asked.append((a, b)) or {"earningsCalendar": fh_rows})
        monkeypatch.setattr(cal, "_fmp_range_week", lambda a, b: (fmp_rows, None))
        out = cal._build_range_week(dt.date(2027, 1, 25))
        placed = [(e["sym"], ds, t, e["date_est"]) for ds, d in out["days"].items() for t in ("bmo", "amc", "tbd") for e in d[t]]
        return sorted(placed), asked
    return build


def test_a_later_week_draws_each_report_once_on_fmps_day_with_finnhubs_session(week):
    placed, asked = week(
        [fh("CLF", "2027-01-24", "bmo"), fh("META", "2027-01-26"), fh("GM", "2027-01-26", "bmo")],
        [fmp("CLF", "2027-01-25"), fmp("META", "2027-01-27"), fmp("GM", "2027-01-26"), fmp("MSFT", "2027-01-27")])
    assert placed == [("CLF", "2027-01-25", "bmo", True),       # guessed for the Sunday, so asked from the Sunday
                      ("GM", "2027-01-26", "bmo", False), ("META", "2027-01-27", "amc", True),
                      ("MSFT", "2027-01-27", "tbd", True)]
    assert asked == [("2027-01-24", "2027-01-29")]


def test_a_later_week_with_fmp_down_reads_as_it_did(week):
    placed, _ = week([fh("META", "2027-01-26")], None)
    assert placed == [("META", "2027-01-26", "amc", False)]


def test_a_moved_date_is_a_move_and_a_new_quarter_or_one_day_is_not(tmp_path, monkeypatch):
    monkeypatch.setattr(cdi, "_DB_PATH", str(tmp_path / "d.db"))
    monkeypatch.setattr(cdi, "_INIT_DONE", False)
    for sym, first, then in (("META", "2026-10-21", "2027-01-27"), ("STZ", "2027-01-05", "2027-01-06"), ("PG", "2027-01-20", "2027-01-26")):
        cdi.observe(sym, first)
        cdi.observe(sym, then)
    assert cdi.moves_to_show(["META", "STZ", "PG"]) == {"PG": {"from": "2027-01-20", "to": "2027-01-26"}}
    assert set(cdi.get_moves(["META", "STZ", "PG"])) == {"META", "STZ", "PG"}      # the prune still sees them all
    assert (cdi.MOVE_MIN_DAYS, cdi.ROLLOVER_DAYS) == (em._MIN_MOVE_DAYS, em._ROLLOVER_DAYS)      # one rule, two readers


def test_a_guess_that_changed_is_not_a_report_that_moved(tmp_path, monkeypatch):
    """2026-12-26: the first night of the site's own pick put 55 new "date moved" marks on the Calendar, 51 of them on guesses."""
    monkeypatch.setattr(cdi, "_DB_PATH", str(tmp_path / "d.db"))
    monkeypatch.setattr(cdi, "_INIT_DONE", False)
    was = {"GUESS": "estimated", "TAKEN": "confirmed", "SAID": "estimated", "MOVED": "confirmed", "BARE": "unstated"}
    now = {"GUESS": "estimated", "TAKEN": "estimated", "SAID": "confirmed", "MOVED": "confirmed", "BARE": "unstated"}
    cdi.observe_many([(s, "2027-01-20", st, "t") for s, st in was.items()])
    cdi.observe_many([(s, "2027-01-26", st, "t") for s, st in now.items()])
    assert set(cdi.moves_to_show(list(was))) == {"SAID", "MOVED", "BARE"}
    assert set(cdi.get_moves(list(was))) == set(was)                         # the record and the prune keep every change
    cdi.observe_many([("GUESS", "2027-01-26", "confirmed", "t")])            # announced for the new day: now it has moved
    assert set(cdi.moves_to_show(["GUESS"])) == {"GUESS"}
