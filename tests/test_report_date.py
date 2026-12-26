"""One next-report date for a stock, in the Screener and in the chart header (`api/services/report_date.py`)."""
from __future__ import annotations

import datetime as dt
import json
from zoneinfo import ZoneInfo

import pytest

from api.services import fundamentals, fundamentals_snapshot_store as store, report_date as R
from api.services.screener import earnings_dates as E

ET = ZoneInfo("America/New_York")
TODAY = "2026-12-25"
AAPL = ["2025-10-30", "2026-01-29", "2026-04-30", "2026-07-30"]
XERS = ["2025-11-06", "2026-03-02", "2026-05-07", "2026-08-06"]


@pytest.fixture(autouse=True)
def _own_files(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_EDATES_ARTIFACT", str(tmp_path / "dates.json"))
    monkeypatch.setattr(R, "_today", lambda: TODAY)
    monkeypatch.setattr(R, "_file", {"key": None, "rows": {}})


def _stamp(day, hour=16):
    return dt.datetime.fromisoformat(f"{day}T{hour:02d}:00").replace(tzinfo=ET).timestamp()


def _info(day, confirmed=False, hour=16):
    return {"symbol": "X", "earningsTimestampStart": _stamp(day, hour), "isEarningsDateEstimate": not confirmed}


def _reported(sym, days):
    from api.services.earnings_intel import _KIND
    store.put(_KIND, sym, {"quarters": [{"report_date": d} for d in days]}, 86400)


@pytest.mark.parametrize("name, fmp, yahoo, past, want", [
    ("the habit stands with Yahoo", "2027-02-04", "2027-01-28", AAPL, "2027-01-28"),
    ("the habit stands with FMP", "2027-03-01", "2027-03-04", XERS, "2027-03-01"),
    ("no habit known: FMP", "2027-02-04", "2027-01-28", [], "2027-02-04"),
    ("the same weekday 52 weeks on, not a week less", "2027-01-21", "2027-01-28", AAPL, "2027-01-28"),
    ("a habit of another quarter says nothing", "2027-01-28", "2027-02-04", ["2026-07-30"], "2027-01-28"),
    ("as near to both: FMP", "2027-01-27", "2027-01-29", AAPL, "2027-01-27"),
    ("weeks apart, one on its habit's day", "2027-02-18", "2027-01-20", ["2026-02-19", "2026-05-07", "2026-10-29"], "2027-02-18"),
    ("weeks apart, the other on it", "2027-02-15", "2027-03-31", ["2026-04-02", "2026-05-18", "2026-11-16"], "2027-03-31"),
    ("two quarters' reports: the next one", "2027-04-29", "2027-01-28", AAPL, "2027-01-28"),
    ("two quarters' reports, the other way", "2027-01-28", "2027-04-29", AAPL, "2027-01-28"),
    ("weeks from every habit: FMP", "2027-02-11", "2027-03-18", ["2026-05-04", "2026-08-12", "2026-11-12"], "2027-02-11"),
    ("both the same", "2027-01-28", "2027-01-28", [], "2027-01-28"),
    ("only Yahoo", None, "2027-03-24", [], "2027-03-24"),
    ("only FMP", "2027-03-24", None, [], "2027-03-24"),
    ("neither", None, None, [], None),
    ("a past day that is not a date", "2027-02-04", "2027-01-28", ["", None, "soon"], "2027-02-04"),
])
def test_the_pick(name, fmp, yahoo, past, want):
    assert R.pick(fmp, yahoo, past) == want


def _pull(monkeypatch, rows):
    def day(start, end, *a, **k):
        return [r for r in rows if r["date"] == str(start)[:10]]
    monkeypatch.setattr(E, "_chunk_windows", lambda start, *a, **k: [(dt.date.fromisoformat(r["date"]),) * 2 for r in rows])
    monkeypatch.setattr(E, "_fetch_window", day)
    return E.run_pull(now=dt.datetime(2026, 12, 25, 2, 50, tzinfo=ET))


def test_the_night_settles_every_stock_and_the_screener_and_the_header_show_the_same_day(monkeypatch):
    for sym, info in {"AAPL": _info("2027-01-28"), "XERS": _info("2027-03-04", hour=8), "STZ": _info("2027-01-07", True),
                      "MU": _info("2027-03-24"), "NVDA": _info("2027-02-24"), "OLD": _info("2026-12-01")}.items():
        R.remember(sym, dt.datetime.fromtimestamp(info["earningsTimestampStart"], ET).date().isoformat(), info)
    _reported("AAPL", AAPL); _reported("XERS", XERS)
    got = _pull(monkeypatch, [{"symbol": s, "date": d} for s, d in (("AAPL", "2027-02-04"), ("XERS", "2027-03-01"),
        ("STZ", "2027-01-06"), ("NVDA", "2027-02-24"), ("OLD", "2027-03-02"), ("ONLY", "2027-02-02"))])
    want = {"AAPL": "2027-01-28", "XERS": "2027-03-01", "STZ": "2027-01-07", "MU": "2027-03-24", "NVDA": "2027-02-24",
            "OLD": "2027-03-02", "ONLY": "2027-02-02"}
    screener = E.read_earnings_dates(list(want))
    assert {s: r["next_earnings_date"] for s, r in screener.items()} == want
    assert {s: R.shown(s, "2027-06-30") for s in want} == want
    assert {s: r["earnings_session"] for s, r in screener.items() if r["earnings_session"] != "tbd"} == {"STZ": "amc"}
    assert got["settled"] == {"yahoo": 5, "announced": 1, "moved": 2, "added": 1}


def test_a_page_stored_before_this_counts_as_yahoos_word_and_one_stored_since_does_not(monkeypatch):
    _reported("AAPL", AAPL)
    store.put("research_snapshot", "AAPL", {"next_earnings": "2027-01-28"}, 1800)
    rows = {"AAPL": {"date": "2027-02-04", "session": "tbd"}}
    R.settle(rows, TODAY)
    assert rows["AAPL"]["date"] == "2027-01-28"
    R.remember("AAPL", None, {})                       # Yahoo gives none now: the page's date is our own pick
    rows = {"AAPL": {"date": "2027-02-04", "session": "tbd"}}
    assert R.settle(rows, TODAY)["yahoo"] == 0 and rows["AAPL"]["date"] == "2027-02-04"


def test_what_yahoo_said_long_ago_is_not_asked():
    import time
    store.put(R.KIND, "AAPL", {"date": "2027-01-28", "confirmed": True}, 1, now=time.time() - R.KEEP_S - 60)
    rows = {"AAPL": {"date": "2027-02-04", "session": "tbd"}}
    R.settle(rows, TODAY)
    assert rows["AAPL"]["date"] == "2027-02-04"


def test_a_store_that_cannot_be_read_leaves_the_calendar_as_it_came(monkeypatch):
    def broken(*a, **k):
        raise OSError("no disk")
    monkeypatch.setattr(store, "rows_of", broken)
    _pull(monkeypatch, [{"symbol": "AAPL", "date": "2027-02-04"}])
    assert E.read_earnings_dates(["AAPL"])["AAPL"]["next_earnings_date"] == "2027-02-04"


def _file(tmp_path, **over):
    blob = {"as_of": TODAY, "picked": True, "rows": {"AAPL": {"date": "2027-01-28", "session": "tbd"}}, **over}
    (tmp_path / "dates.json").write_text(json.dumps(blob), encoding="utf-8")


def test_the_header_keeps_its_own_date_where_the_night_has_none_to_give(tmp_path):
    own = "2027-02-04"
    assert R.shown("AAPL", own) == own                                      # no file
    _file(tmp_path, picked=False)
    assert R.shown("AAPL", own) == own                                      # one source's file, from before this
    _file(tmp_path, as_of="2026-12-20")
    assert R.shown("AAPL", own) == own                                      # nights ago
    _file(tmp_path, rows={"AAPL": {"date": "2026-12-24"}, "MSFT": "2027"})
    assert R.shown("AAPL", own) == own and R.shown("MSFT", own) == own      # behind us, not a row
    _file(tmp_path)
    assert (R.shown("aapl ", own), R.shown("ZZZZ", own), R.shown("ZZZZ", None)) == ("2027-01-28", own, None)
    assert (R.picked("AAPL", "2027-01-28"), R.picked("AAPL", "2027-01-29")) == ("2027-01-28", None)     # the day the caller is on


def test_the_header_and_everything_built_from_it_show_the_picked_day(tmp_path, monkeypatch):
    _file(tmp_path)
    class Ticker:
        info = {**_info("2027-02-04"), "symbol": "AAPL", "longName": "Apple", "earningsGrowth": 0.1, "marketCap": 1e12}
        def __init__(self, sym): pass
    monkeypatch.setattr(fundamentals.yf, "Ticker", Ticker)
    fundamentals._CACHE.invalidate("fund::AAPL")
    assert fundamentals._build_fundamentals("AAPL")["next_earnings"] == "2027-01-28"
    assert store.get(R.KIND, "AAPL")[0] == {"date": "2027-02-04", "confirmed": False, "session": None}


def _says(monkeypatch, by_day):
    """EarningsWhispers' list: {day: [(ticker, confirmed, release time)]}; an exception for a day that does not answer."""
    from api.services import earnings_session_resolver as S
    asked = []
    def day(ds):
        asked.append(ds)
        got = by_day.get(ds, [])
        if isinstance(got, Exception):
            raise got
        return [{"ticker": t, "confirmDate": "2026-12-20T00:00:00" if sure else None, "releaseTime": at} for t, sure, at in got]
    monkeypatch.setenv("CALENDAR_TBD_RESOLVER", "1")
    monkeypatch.setattr(S, "_ew_fetch", day)
    return asked


def test_the_day_a_company_has_confirmed_comes_before_every_guess_and_yahoos_confirmed_day_first(monkeypatch):
    asked = _says(monkeypatch, {"2027-02-11": [("KIM", True, 1), ("AAPL", False, 3)], "2027-02-03": [("WFRD", True, 1)],
                                "2027-02-09": [("NXPI", True, 3), ("NEW", True, 9)], "2027-02-10": OSError("503")})
    R.remember("WFRD", "2027-02-02", _info("2027-02-02", True)); R.remember("NXPI", "2027-02-01", _info("2027-02-01"))
    R.remember("AAPL", "2027-01-28", _info("2027-01-28")); _reported("AAPL", AAPL)
    rows = {s: {"date": d, "session": "tbd"} for s, d in (("KIM", "2027-02-05"), ("WFRD", "2027-02-02"), ("NXPI", "2027-02-01"), ("AAPL", "2027-02-04"))}
    did = R.settle(rows, TODAY)
    assert {s: (r["date"], r["session"]) for s, r in rows.items()} == {"KIM": ("2027-02-11", "bmo"), "WFRD": ("2027-02-02", "amc"),
        "NXPI": ("2027-02-09", "amc"), "AAPL": ("2027-01-28", "tbd"), "NEW": ("2027-02-09", "tbd")}
    assert {s: r["over"] for s, r in rows.items() if "over" in r} == {"WFRD": "2027-02-03"}      # two confirmed days, one passed over
    assert did == {"yahoo": 3, "announced": 4, "moved": 3, "added": 1}
    assert min(asked) == "2026-12-28" and max(asked) == "2027-03-18" and len(asked) == 59 and "2027-02-13" not in asked


def test_a_site_that_does_not_answer_is_left_alone_for_the_night(monkeypatch):
    days = [f"2027-01-{d:02d}" for d in range(1, 32)] + [f"2027-02-{d:02d}" for d in range(1, 29)]
    asked = _says(monkeypatch, {**{d: OSError("timed out") for d in days}, "2026-12-28": [("KIM", True, 1)]})
    rows = {"KIM": {"date": "2027-02-05", "session": "tbd"}, "AAPL": {"date": "2027-02-04", "session": "tbd"}}
    did = R.settle(rows, TODAY)
    assert (rows["KIM"]["date"], rows["AAPL"]["date"], did["announced"]) == ("2026-12-28", "2027-02-04", 1)
    assert len(asked) <= 4 + 3 + 2           # the answered days of December, three failures, and what was already under way


def test_the_confirmed_list_is_not_asked_when_the_calendars_own_reads_are_off(monkeypatch):
    asked = _says(monkeypatch, {"2027-02-11": [("KIM", True, 1)]})
    monkeypatch.setenv("CALENDAR_TBD_RESOLVER", "0")
    rows = {"KIM": {"date": "2027-02-05", "session": "tbd"}}
    R.settle(rows, TODAY)
    assert rows["KIM"]["date"] == "2027-02-05" and not asked


WEEK = ("2027-01-25", "2027-01-29", TODAY)


def test_the_calendars_rows_stand_on_the_picked_day_and_on_that_week_alone(tmp_path):
    _file(tmp_path, rows={s: {"date": d} for s, d in {"AAPL": "2027-01-28", "GONE": "2027-02-04", "SAME": "2027-01-26", "DONE": "2027-01-29",
        "FAR": "2027-01-05", "HERE": "2027-01-27", "OLD": "2026-12-01"}.items()})
    rows = [{"symbol": "AAPL", "date": "2027-01-27", "hour": "amc", "epsEstimate": 2.7}, {"symbol": "GONE", "date": "2027-01-28"},
            {"symbol": "SAME", "date": "2027-01-26"}, {"symbol": "DONE", "date": "2027-01-26", "epsActual": 1.0},
            {"symbol": "FAR", "date": "2027-01-28"}, {"symbol": "NONE", "date": "2027-01-25"}]
    kept = [dict(r) for r in rows]
    got = R.place(rows, *WEEK)
    assert {r["symbol"]: r["date"] for r in got} == {"AAPL": "2027-01-28", "SAME": "2027-01-26", "DONE": "2027-01-26", "FAR": "2027-01-28", "NONE": "2027-01-25"}
    assert got[0] == {"symbol": "AAPL", "date": "2027-01-28", "hour": "amc", "epsEstimate": 2.7, "_date_unsure": True} and "_date_unsure" not in got[1]
    assert rows == kept
    assert {r["symbol"] for r in R.place(rows, *WEEK, add=True)} - {r["symbol"] for r in got} == {"HERE"}
    assert R.place(None, *WEEK, add=True) is None
    twice = R.place([{"symbol": "AAPL", "date": "2027-01-27"}, {"symbol": "AAPL", "date": "2027-01-29"}], *WEEK)
    assert [r["date"] for r in twice] == ["2027-01-28"]


BALY = ["2026-11-09", "2026-08-14", "2026-05-18", "2026-03-16", "2025-11-10"]
FRMI = ["2026-11-12", "2026-08-13", "2026-05-14", "2026-03-30", "2025-11-11", None]
CHRN = ["2026-10-15", "2026-04-28", "2026-02-23", "2025-10-28"]


@pytest.mark.parametrize("name, past, guess, pick, want", [
    ("days apart, no habit asked", [], "2027-01-27", "2027-01-28", True),
    ("a February guess at a March report", BALY, "2027-02-15", "2027-03-15", True),
    ("the same, 46 days apart", FRMI, "2027-02-11", "2027-03-29", True),
    ("45 days apart and the next quarter's", FRMI, "2027-05-13", "2027-03-29", False),
    ("the pick on no day of its habit: a late report, and the one after it", CHRN, "2027-02-22", "2026-12-29", False),
    ("weeks apart, no habit known", [], "2027-02-15", "2027-03-15", False),
    ("a quarter apart", BALY, "2027-05-17", "2027-03-15", False),
    ("further than one report can be", BALY, "2027-01-13", "2027-03-15", False),
    ("not a day", BALY, "", "2027-03-15", False),
])
def test_two_days_are_one_report_by_the_companys_own_habit(name, past, guess, pick, want):
    _reported("X", past)
    assert R.same("X", guess, pick) is want


def test_a_guess_weeks_from_the_picked_day_does_not_stand_beside_it(tmp_path):
    """BALY, 2026-12-26: on Feb 15 as a guess and on Mar 15 as the pick, two weeks of one Calendar."""
    _reported("BALY", BALY); _reported("CHRN", CHRN)
    _file(tmp_path, rows={"BALY": {"date": "2027-03-15"}, "CHRN": {"date": "2026-12-29"}})
    assert R.place([{"symbol": "BALY", "date": "2027-02-15"}], "2027-02-15", "2027-02-19", TODAY, add=True) == []
    assert [r["date"] for r in R.place([], "2027-03-15", "2027-03-19", TODAY, add=True)] == ["2027-03-15"]
    late = [{"symbol": "CHRN", "date": "2027-02-22"}]
    assert R.place(late, "2027-02-22", "2027-02-26", TODAY, add=True) == late


def test_the_day_passed_over_is_known_until_the_list_names_another(tmp_path):
    _file(tmp_path, rows={"WFRD": {"date": "2027-02-02", "session": "amc", "over": "2027-02-03"}, "KIM": {"date": "2027-02-11", "session": "bmo"},
                          "DONE": {"date": "2026-12-01", "over": "2026-12-02"}, "BARE": {"date": "2027-02-02", "over": "2027-02-03"}})
    assert R.overruled("wfrd", "2027-02-03") == ("2027-02-02", "amc") and R.overruled("BARE", "2027-02-03") == ("2027-02-02", "tbd")
    assert R.overruled("WFRD", "2027-02-09") is None                         # said since: news
    assert R.overruled("KIM", "2027-02-12") is None and R.overruled("DONE", "2026-12-02") is None and R.overruled("ZZ", "2027-02-03") is None


def test_today_and_the_past_stay_where_the_vendor_has_them(tmp_path, monkeypatch):
    _file(tmp_path, rows={"AAPL": {"date": "2027-01-28"}, "NOW": {"date": "2027-01-27"}})
    rows = [{"symbol": "AAPL", "date": "2027-01-27"}]
    assert R.place(rows, "2027-01-25", "2027-01-29", "2027-01-27", add=True) == rows
    assert R.place(rows, "2027-01-25", "2027-01-29", "2027-01-26")[0]["date"] == "2027-01-28"


def test_the_calendars_last_step_moves_a_guess_to_the_picked_day_and_a_confirmed_one_to_the_companys(tmp_path, monkeypatch):
    from api.services import earnings_session_resolver as S
    _file(tmp_path, rows={"XERS": {"date": "2027-03-01"}, "SAID": {"date": "2027-03-01"}, "NODATE": {"date": "2027-03-01"}, "OTHER": {"date": "2027-01-05"}})
    guess = {"date": "2027-03-04", "session": "bmo", "confirmed": False}
    assert S._guess("XERS", "2027-03-01", guess, TODAY)["date"] == "2027-03-01"
    assert S._guess("SAID", "2027-03-01", {**guess, "confirmed": True}, TODAY)["date"] == "2027-03-04"
    assert S._guess("NODATE", "2027-03-01", {**guess, "date": None}, TODAY)["date"] is None
    assert S._guess("OTHER", "2027-03-01", guess, TODAY) is guess and S._guess("ZZ", "2027-03-01", guess, TODAY) is guess
    assert S._guess("XERS", "2027-03-01", None, TODAY) is None


def test_the_earnings_table_and_the_stock_page_ask_for_the_picked_day_first(tmp_path, monkeypatch):
    from api.services import earnings_table as T, member_ticker_context as C
    from api.services.cache import cache
    _file(tmp_path)
    monkeypatch.setattr(T.fmp_client, "body_or_none", lambda *a, **k: [{"date": "2027-02-04"}])
    now = dt.datetime(2026, 12, 25, 17, tzinfo=dt.timezone.utc).timestamp()
    assert T._next_report_date("AAPL", now=now) == "2027-01-28" and T._next_report_date("MSFT", now=now) == "2027-02-04"
    day = dt.date(2026, 12, 25)
    cache.set("calendar_next_report_AAPL", {"date": "2027-02-04", "timing": "amc"}, 60)
    try:
        assert C.next_earnings("AAPL", day) == {"date": "2027-01-28", "timing": None}
        cache.set("calendar_next_report_AAPL", {"date": "2027-01-28", "timing": "amc"}, 60)
        assert C.next_earnings("AAPL", day) == {"date": "2027-01-28", "timing": "amc"}
    finally:
        cache.invalidate("calendar_next_report_AAPL")


def test_a_stored_answer_is_given_the_picked_day_as_it_is_served(tmp_path, monkeypatch):
    """The header, its two peeks (the other web processes answer from those) and the stock profile: fresh and stale."""
    from api.routers import fundamentals as F
    from api.services.cache import cache
    from api.services.research import snapshot as P
    _file(tmp_path)
    monkeypatch.setattr(P, "_schedule_refresh", lambda s: None); monkeypatch.setattr(F, "_schedule_snapshot_refresh", lambda s: None)
    monkeypatch.setattr(P, "_stale_missing_mcap", lambda p: False)
    page = {"name": "Apple", "next_earnings": "2027-02-04", "status": "ok"}

    def served(kind, key, read, ttl, sym="AAPL"):
        store.put(kind, sym, page, ttl)
        cache.invalidate(f"{key}::{sym}")
        return read(sym)["next_earnings"]
    for ttl in (1800, -1):
        assert served(P._SNAP_KIND, "research_snapshot", P.get_snapshot, ttl) == "2027-01-28"
        assert served(F._SNAP_KIND, "api_fund", F._fundamentals_payload, ttl) == "2027-01-28"
    assert served(P._SNAP_KIND, "research_snapshot", P.peek_snapshot, 1800) == "2027-01-28"
    assert served(P._SNAP_KIND, "research_snapshot", P.peek_stale_snapshot, -1) == "2027-01-28"
    assert served(P._SNAP_KIND, "research_snapshot", P.get_snapshot, 1800, "MSFT") == "2027-02-04"
    assert store.get(P._SNAP_KIND, "AAPL")[0]["next_earnings"] == "2027-02-04"      # what Yahoo said stays Yahoo's
    assert R.dated("AAPL", None) is None and R.dated("AAPL", {"name": "x"}) == {"name": "x"}


def _record(day, **more):
    return {"ticker": "AAPL", "next_report_date": day, "summary": {"next_report_date": day, "next_report_label": "Q1 2027", "eps_beats": 4},
            "estimates": [{"label": "Q2 2027", "report_date": "2027-04-29"}, {"label": "Q1 2027", "report_date": day}],
            "quarters": [{"report_date": d, "reported": True} for d in AAPL], **more}


def test_an_earnings_record_is_given_the_picked_day_on_its_summary_and_its_own_estimate(tmp_path):
    _file(tmp_path)
    held = _record("2027-01-27"); was = json.loads(json.dumps(held))
    got = R.recorded("AAPL", held)
    assert got["next_report_date"] == got["summary"]["next_report_date"] == "2027-01-28"
    assert [e["report_date"] for e in got["estimates"]] == ["2027-04-29", "2027-01-28"]
    assert (got["summary"]["next_report_label"], got["summary"]["eps_beats"], got["quarters"]) == ("Q1 2027", 4, was["quarters"])
    assert held == was                                                       # the held copy is not written on
    same = _record("2027-01-28")
    assert R.recorded("AAPL", same) is same
    for day in (None, "2026-12-20"):                                         # gone, waiting for its result
        r = _record(day)
        assert R.recorded("AAPL", r) is r
    assert R.recorded("ZZZZ", held) is held and R.recorded("AAPL", None) is None
    assert R.recorded("AAPL", {"next_report_date": "2027-01-27"})["summary"] == {"next_report_date": "2027-01-28"}


def _epac(**undated):
    """EPAC as it was read on 2026-12-26: November's quarter, reported Jan 5, with no day on it."""
    return {"next_report_date": "2027-03-23",
            "summary": {"next_report_date": "2027-03-23", "next_report_label": "FY2027 Q2", "next_eps_estimate": 0.48, "next_revenue_estimate": 207e6, "eps_beats": 5},
            "estimates": [{"label": "FY2027 Q3", "period_end": "2027-05-31", "report_date": None, "eps_estimate": 0.6, "revenue_estimate": 1.0},
                          {"label": "FY2027 Q2", "period_end": "2027-02-28", "report_date": "2027-03-23", "eps_estimate": 0.48, "revenue_estimate": 207e6},
                          {"label": "FY2027 Q1", "period_end": "2026-11-30", "report_date": None, "eps_estimate": 0.34, "revenue_estimate": 150e6, **undated}]}


def test_a_record_that_skipped_the_picked_report_speaks_of_it(tmp_path):
    _file(tmp_path, rows={"EPAC": {"date": "2027-01-05"}, "FAST": {"date": "2026-12-28"}})
    held = _epac(); was = json.loads(json.dumps(held))
    got = R.recorded("EPAC", held)
    assert got["next_report_date"] == "2027-01-05" and held == was
    assert got["summary"] == {"next_report_date": "2027-01-05", "next_report_label": "FY2027 Q1", "next_eps_estimate": 0.34,
                              "next_revenue_estimate": 150e6, "eps_beats": 5}
    assert [e["report_date"] for e in got["estimates"]] == [None, "2027-03-23", "2027-01-05"]


@pytest.mark.parametrize("name, sym, undated", [
    ("it has its result", "EPAC", {"reported": True}),
    ("it has a day of its own", "EPAC", {"report_date": "2026-12-20"}),
    ("its quarter is not over", "EPAC", {"period_end": "2027-01-31"}),
    ("its quarter ended days before", "EPAC", {"period_end": "2026-12-31"}),
    ("nothing says when it ended", "EPAC", {"period_end": None}),
])
def test_with_no_estimate_of_the_picked_report_the_day_stands_alone(tmp_path, name, sym, undated):
    _file(tmp_path, rows={"EPAC": {"date": "2027-01-05"}})
    held = _epac(**undated)
    got = R.recorded(sym, held)
    assert got["next_report_date"] == got["summary"]["next_report_date"] == "2027-01-05"
    assert (got["summary"]["next_report_label"], got["summary"]["next_eps_estimate"], got["summary"]["next_revenue_estimate"]) == (None, None, None)
    assert got["estimates"] == held["estimates"]


def test_a_record_a_quarter_early_keeps_its_day(tmp_path):
    _file(tmp_path, rows={"AAPL": {"date": "2027-04-29"}})
    r = _record("2027-01-28")
    assert R.recorded("AAPL", r) is r


def test_every_read_of_the_earnings_record_gives_the_picked_day(tmp_path, monkeypatch):
    """From memory, from the store, a fresh build, the read that never builds, and the sector pass over its own connection."""
    from api.services import earnings_intel as I, sector_earnings as SE
    from api.services.cache import cache
    _file(tmp_path)
    monkeypatch.setattr(I, "_schedule_refresh", lambda s: None); monkeypatch.setattr(I, "_superseded", lambda s, h: False)
    monkeypatch.setattr(I, "_has_quarterly", lambda p: bool(p.get("quarters")))
    monkeypatch.setattr(I, "_build", lambda s: _record("2027-01-27"))
    key = f"{I._KIND}::AAPL"
    def days():
        cache.invalidate(key)
        first = I.get_earnings("AAPL")                                       # the store's, or a build
        out = [first, I.get_earnings("AAPL"), I.get_earnings_held("AAPL"), dict(SE.held_copies(["AAPL"]))["AAPL"]]     # memory's
        cache.invalidate(key)
        return [r["next_report_date"] for r in out + [I.get_earnings_held("AAPL"), dict(SE.held_copies(["AAPL"]))["AAPL"]]]
    try:
        assert days() == ["2027-01-28"] * 6                                  # built, kept, then read back from the store
        for ttl in (3600, -1):
            store.put(I._KIND, "AAPL", _record("2027-01-27"), ttl)
            assert days() == ["2027-01-28"] * 6
        assert store.get(I._KIND, "AAPL")[0]["next_report_date"] == "2027-01-27"
    finally:
        cache.invalidate(key)
