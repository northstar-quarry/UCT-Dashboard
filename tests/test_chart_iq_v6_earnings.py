"""Chart IQ earnings truth for every year held (ROADMAP item 4): api/services/chart_iq/pipeline.earnings_calendar /
earnings_dates read the screener's SEC report-date table (earnings_history.db, `reports(ticker, report_date, session)`)
joined with the platform calendar (calendar_dates.db, `calendar_date_history`), so the v6 gap area names PEG / ER Gapper
on OLDER gaps from confirmed dates, and the context strip gets the next report date.

SYNTHETIC files and bars only, built here (the repo is public: no real report dates, no real market data).
"""
import datetime as dt
import sqlite3

import pytest

from api.services.chart_iq import pipeline as P
from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import gap as G


@pytest.fixture
def files(tmp_path, monkeypatch):
    hist, cal = tmp_path / "earnings_history.db", tmp_path / "calendar_dates.db"
    monkeypatch.setenv("CHART_IQ_EARNINGS_HISTORY_DB", str(hist))
    monkeypatch.setenv("CHART_IQ_EARNINGS_DB", str(cal))
    return hist, cal


def write_history(path, rows):
    c = sqlite3.connect(str(path))
    c.execute("CREATE TABLE reports (ticker TEXT NOT NULL, report_date TEXT NOT NULL, session TEXT, "
              "PRIMARY KEY (ticker, report_date)) WITHOUT ROWID")
    c.executemany("INSERT INTO reports VALUES (?,?,?)", rows)
    c.commit()
    c.close()


def write_calendar(path, sym, report_date, prev_date=None):
    c = sqlite3.connect(str(path))
    c.execute("CREATE TABLE calendar_date_history (sym TEXT PRIMARY KEY, report_date TEXT, prev_date TEXT)")
    c.execute("INSERT INTO calendar_date_history VALUES (?,?,?)", (sym, report_date, prev_date))
    c.commit()
    c.close()


FIVE_YEARS = [("TST", "%d-%02d-%02d" % (y, m, 5), s) for y in range(2021, 2026) for m, s in ((2, "amc"), (5, "bmo"),
                                                                                               (8, "tbd"), (11, "amc"))]


# ------------------------------------------------------------------------------------------------------------ the calendar

def test_every_year_held_is_read_not_only_the_latest_two(files):
    hist, cal = files
    write_history(hist, FIVE_YEARS + [("OTHER", "2024-05-05", "bmo")])
    write_calendar(cal, "TST", "2026-02-05", "2025-11-05")
    out = P.earnings_calendar("TST", "2025-12-31")
    dates = [r["date"] for r in out["past"]]
    assert dates[0] == "2021-02-05" and dates[-1] == "2025-11-05" and len(dates) == 20      # 5 years, one row per day
    assert "2024-05-05" in dates and all(d <= "2025-12-31" for d in dates)
    assert out["next"] == {"date": "2026-02-05"}                                             # the calendar's forward date
    assert P.earnings_dates("TST", "2025-12-31") == out["past"]


def test_timing_is_carried_only_when_the_filing_says_so(files):
    hist, _ = files
    write_history(hist, FIVE_YEARS)
    past = {r["date"]: r for r in P.earnings_dates("TST", "2025-12-31")}
    assert past["2023-02-05"] == {"date": "2023-02-05", "timing": "amc"}
    assert past["2023-05-05"] == {"date": "2023-05-05", "timing": "bmo"}
    assert past["2023-08-05"] == {"date": "2023-08-05"}                                      # "tbd" is not a timing


def test_point_in_time_nothing_after_the_day_is_in_the_past_list(files):
    hist, _ = files
    write_history(hist, FIVE_YEARS)
    out = P.earnings_calendar("TST", "2023-06-30")
    assert out["past"][-1]["date"] == "2023-05-05"
    assert out["next"]["date"] == "2023-08-05"                                               # the next one, from history


def test_a_report_on_the_day_is_next_unless_it_was_before_the_open(files):
    hist, _ = files
    write_history(hist, [("TST", "2024-05-06", "bmo"), ("TST", "2024-08-06", "amc")])
    bmo = P.earnings_calendar("TST", "2024-05-06")
    assert bmo["past"][-1]["date"] == "2024-05-06" and bmo["next"]["date"] == "2024-08-06"   # already traded
    amc = P.earnings_calendar("TST", "2024-08-06")
    assert amc["next"] == {"date": "2024-08-06", "timing": "amc"}                            # reacts tomorrow: ER today


def test_class_share_spellings_match(files):
    hist, _ = files
    write_history(hist, [("BRK.B", "2024-05-04", "bmo")])
    assert [r["date"] for r in P.earnings_dates("BRK-B", "2024-12-31")] == ["2024-05-04"]


def test_missing_files_are_empty_never_an_error(files):
    assert P.earnings_calendar("TST", "2025-12-31") == {"past": [], "next": None}
    assert P.earnings_dates("TST", "2025-12-31") == []


def test_calendar_alone_still_works_as_before(files):
    _, cal = files
    write_calendar(cal, "TST", "2026-11-05", "2026-08-05")
    assert P.earnings_dates("TST", "2026-11-30") == [{"date": "2026-08-05"}, {"date": "2026-11-05"}]
    assert P.earnings_dates("TST", "2026-10-01") == [{"date": "2026-08-05"}]                 # the future date is not past


# ------------------------------------------------------------------------------------------------ PEG on an older gap

M = 1_000_000


def gap_bars():
    """200 quiet sessions at 100, a gap up on 3x volume with a strong close, then 150 quiet sessions: the gap is ~150
    sessions old at the end, long before anything a 'latest two dates' calendar would cover."""
    rows = [(100, 100.5, 99.5, 100, M)] * 200 + [(106, 108, 105, 107.8, 3 * M)] + [(107.5, 108, 107, 107.5, M)] * 150
    out, day = [], dt.date(2023, 1, 2)
    for o, h, l, c, v in rows:
        while day.weekday() >= 5:
            day += dt.timedelta(days=1)
        out.append({"t": day.isoformat(), "o": o, "h": h, "l": l, "c": c, "v": v})
        day += dt.timedelta(days=1)
    return out, out[200]["t"]


def gap_mark(bars, d, earnings):
    S = C.build(bars)
    ctx = C.make_ctx(S, "TST", opts={"earnings": earnings} if earnings else None)
    return next((m for m in G.find(S, ctx)["marks"] if m["d0"] == d), None)


def test_an_older_earnings_gap_is_named_peg_from_the_history(files):
    hist, cal = files
    bars, d = gap_bars()
    write_history(hist, [("TST", d, "bmo")])
    write_calendar(cal, "TST", "2099-01-05", "2098-10-05")      # the calendar knows only far-later dates
    m = gap_mark(bars, d, P.earnings_dates("TST", bars[-1]["t"]))
    assert m is not None and m["detail"]["tag_text"] == "PEG"


def test_without_the_history_the_same_gap_is_not_named_peg(files):
    _, cal = files
    bars, d = gap_bars()
    write_calendar(cal, "TST", "2099-01-05", "2098-10-05")
    m = gap_mark(bars, d, P.earnings_dates("TST", bars[-1]["t"]))
    assert m is not None and m["detail"].get("tag_text") != "PEG"      # a confirmed date is what makes the word
