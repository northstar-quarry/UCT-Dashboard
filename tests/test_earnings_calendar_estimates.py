"""The next report's consensus from Finnhub's calendar fills the quarter FMP gives no estimate for.

ARGX, 2026-12-12: FMP held no quarterly estimate, Finnhub's calendar held $7.46 for its 2027-02-25
report, and the record showed no estimates at all.
"""
from __future__ import annotations

from datetime import date
from datetime import timedelta as _td

import pytest

from api.services import earnings_calendar_estimates as ece
from api.services import earnings_intel as ei
from api.services import earnings_pack as ep
from api.services import fundamentals_snapshot_store as store
from api.services.fiscal_calendar import FiscalCalendar

TODAY = date(2026, 12, 12)


@pytest.fixture(autouse=True)
def disk(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))


def _row(sym, d, eps=7.46, rev=1.9e9):
    return {"symbol": sym, "date": d, "epsEstimate": eps, "revenueEstimate": rev, "year": 2026, "quarter": 4}


def _weeks(rows_by_start):
    asked = []

    def fetch(start, end):
        asked.append(start)
        got = rows_by_start.get(start)
        return None if got is None else {"earningsCalendar": got}
    return fetch, asked


# ── the read ────────────────────────────────────────────────────────────────
def test_a_week_as_full_as_an_answer_is_asked_a_day_at_a_time():
    """ARGX, 2026-12-13: Finnhub fills a capped answer from the end backward, so the peak week's
    1,500 rows held no 2027-02-25 and ARGX kept no consensus."""
    filler = [_row(f"F{i}", "2027-02-26") for i in range(ece.FULL)]
    asked = []

    def fetch(start, end):
        asked.append((start, end))
        if start == "2027-02-20" and end == "2027-02-26":
            return {"earningsCalendar": filler}
        if start == end == "2027-02-25":
            return {"earningsCalendar": [_row("ARGX", "2027-02-25")]}
        if start == end == "2027-02-23":
            return None                                   # a day that fails keeps the week's rows for it
        return {"earningsCalendar": []}
    ece.refresh(TODAY, fetch=fetch, sleep=lambda s: None)
    assert ece.next_report("ARGX", TODAY)["eps"] == 7.46
    assert sum(1 for s, e in asked if s == e) == 7
    fetch_small = lambda s, e: {"earningsCalendar": [_row("ARGX", "2027-02-25")]} if s == "2027-02-20" else {"earningsCalendar": []}  # noqa: E731
    store.put(ece._DONE, "*", {"day": "2026-01-01"}, 9e6)
    asked.clear()
    ece.refresh(TODAY + _td(days=1), fetch=lambda s, e: asked.append((s, e)) or fetch_small(s, e), sleep=lambda s: None)
    assert not any(s == e for s, e in asked)              # a week under the cap is one question


def test_each_company_keeps_its_nearest_report_with_a_consensus():
    fetch, asked = _weeks({"2026-12-12": [], "2027-02-20": [_row("ARGX", "2027-02-25"), _row("BRK.B", "2027-02-21")],
                           "2027-02-27": [_row("ARGX", "2027-03-01", eps=9.0)], "2027-01-16": [_row("NIL", "2027-01-19", None, None)]})
    r = ece.refresh(TODAY, fetch=fetch, sleep=lambda s: None)
    assert len(asked) == ece.WEEKS and r["companies"] == 2
    assert ece.next_report("ARGX", TODAY)["eps"] == 7.46 and ece.next_report("BRK-B", TODAY)
    assert ece.next_report("NIL", TODAY) is None          # a report with no consensus is not kept


def test_a_company_listed_only_on_its_home_exchange_is_kept_under_its_us_symbol():
    """2026-12-15: Finnhub lists ARGX as ARGX.BR and NICE as NICE.TA, and the read kept them as
    ARGX-BR and NICE-TA, so neither showed an estimate. A US row, where there is one, wins."""
    fetch, _ = _weeks({"2027-02-20": [{**_row("ARGX.BR", "2027-02-25", eps=7.54)}, _row("NICE.TA", "2027-02-17"),
                                      _row("NICE", "2027-02-18", eps=3.1), _row("BRK.B", "2027-02-21")]})
    ece.refresh(TODAY, fetch=fetch, sleep=lambda s: None)
    argx = ece.next_report("ARGX", TODAY)
    assert argx["eps"] == 7.54 and argx["listing"] == "ARGX.BR"
    nice = ece.next_report("NICE", TODAY)
    assert nice["eps"] == 3.1 and "listing" not in nice
    assert ece.next_report("BRK-B", TODAY) and "listing" not in ece.next_report("BRK-B", TODAY)
    assert ece.next_report("ARGX-BR", TODAY) is None


def test_it_reads_once_a_day_and_a_silent_finnhub_changes_nothing():
    fetch, _ = _weeks({"2026-12-12": [_row("ARGX", "2026-12-15")]})
    ece.refresh(TODAY, fetch=fetch, sleep=lambda s: None)
    assert ece.refresh(TODAY, fetch=fetch, sleep=lambda s: None) == {"skipped": True}
    import time as _t
    store.put(ece._DONE, "*", {"day": "x"}, 9e6, now=_t.time() - 86400)   # yesterday's read
    silent, _ = _weeks({})
    assert ece.refresh(TODAY, fetch=silent, sleep=lambda s: None)["kept"] is False
    assert ece.next_report("ARGX", TODAY)["date"] == "2026-12-15"


def test_last_nights_late_read_does_not_skip_tonights():
    store.put(ece._DONE, "*", {"day": (TODAY - _td(days=1)).isoformat()}, 9e6)   # read 19 hours ago
    fetch, asked = _weeks({"2026-12-12": [_row("ARGX", "2026-12-15")]})
    assert ece.refresh(TODAY, fetch=fetch, sleep=lambda s: None)["companies"] == 1


def test_a_report_that_has_passed_is_not_an_estimate():
    store.put(ece._KIND, "ARGX", {"date": "2026-12-01", "eps": 7.0, "rev": None}, 9e6)
    assert ece.next_report("ARGX", TODAY) is None


# ── the record ──────────────────────────────────────────────────────────────
CAL = FiscalCalendar(["2023-12-31", "2024-12-31", "2025-12-31"])
REPORTED = {(2026, 3): {}, (2026, 2): {}}
QUARTERS = [{"eps_actual": 8.02, "revenue_actual": 1.7e9}, {"eps_actual": 7.44, "revenue_actual": 1.6e9}]


def _held(eps=7.46, rev=1.9e9, d="2027-02-25"):
    store.put(ece._KIND, "ARGX", {"date": d, "eps": eps, "rev": rev, "year": 2026, "quarter": 4}, 9e6)


def test_the_quarter_fmp_left_empty_takes_the_calendars_consensus():
    _held()
    out = ei._calendar_estimate("ARGX", CAL, REPORTED, [], QUARTERS, today=TODAY)
    assert [(e["fiscal_year"], e["fiscal_quarter"], e["eps_estimate"], e["revenue_estimate"]) for e in out] \
        == [(2026, 4, 7.46, 1.9e9)]
    assert out[0]["source"] == "finnhub-calendar" and out[0]["report_date"] == "2027-02-25"


@pytest.mark.parametrize("own_day, used", [
    ("2027-02-25", True),      # ARGX's own schedule agrees: ARGX.BR is ARGX
    ("2027-02-27", True),
    ("2027-04-30", False),     # another company that shares the letters reports another day
    (None, False),             # nothing to tie it by
])
def test_a_home_listing_is_used_only_on_the_companys_own_report_day(monkeypatch, own_day, used):
    from api.services import earnings_table as et
    store.put(ece._KIND, "ARGX", {"date": "2027-02-25", "eps": 7.54, "rev": 1.9e9, "year": 2026, "quarter": 4,
                                  "listing": "ARGX.BR"}, 9e6)
    monkeypatch.setattr(et, "_next_report_date", lambda sym, now=None: own_day)
    out = ei._calendar_estimate("ARGX", CAL, REPORTED, [], QUARTERS, today=TODAY)
    assert [e["eps_estimate"] for e in out] == ([7.54] if used else [])


def test_an_fmp_estimate_is_never_replaced_only_a_blank_half_filled():
    _held()
    fmp = [{"fiscal_year": 2026, "fiscal_quarter": 4, "eps_estimate": 7.10, "revenue_estimate": None}]
    out = ei._calendar_estimate("ARGX", CAL, REPORTED, fmp, QUARTERS, today=TODAY)
    assert out[0]["eps_estimate"] == 7.10 and out[0]["revenue_estimate"] == 1.9e9
    assert out[0]["revenue_estimate_source"] == "finnhub-calendar" and "eps_estimate_source" not in out[0]


def test_a_reported_quarter_or_a_figure_ten_times_off_is_left_out():
    _held()
    assert ei._calendar_estimate("ARGX", CAL, {(2026, 4): {}}, [], QUARTERS, today=TODAY) == []
    _held(eps=120.0, rev=None)                            # a share against an ADS
    assert ei._calendar_estimate("ARGX", CAL, REPORTED, [], QUARTERS, today=TODAY) == []
    _held(eps=None, rev=19e9)
    assert ei._calendar_estimate("ARGX", CAL, REPORTED, [], QUARTERS, today=TODAY) == []


def test_without_a_calendar_or_a_held_report_nothing_is_added():
    assert ei._calendar_estimate("ARGX", CAL, REPORTED, [], QUARTERS, today=TODAY) == []
    _held()
    assert ei._calendar_estimate("ARGX", None, REPORTED, [], QUARTERS, today=TODAY) == []


# ── the nightly order ───────────────────────────────────────────────────────
def test_a_record_with_no_estimates_is_rebuilt_once_the_calendar_holds_one(monkeypatch):
    import time as _t
    monkeypatch.setattr(ep, "_sources_newer", lambda s, a: False)
    monkeypatch.setattr(ep, "_unshowable", lambda p: False)
    store.put(ei._KIND, "ARGX", {"quarters": [{"report_date": "2026-10-30"}], "estimates": []}, 9e6,
              now=_t.time() - 2 * 86400)                  # the record is two days old
    assert ep._due("ARGX", TODAY) is None                 # nothing newer yet
    _held()
    assert ep._due("ARGX", TODAY) == 1.3


def test_the_calendars_consensus_reaches_the_built_record(monkeypatch):
    from api.services import annual_financials as af
    from api.services import earnings_estimates as ee
    from api.services import earnings_table as et
    from api.services import financial_statements as fs
    q = [("2026-09-30", 1.7e9, 8.02), ("2026-06-30", 1.6e9, 7.44), ("2026-03-31", 1.5e9, 5.5),
         ("2025-12-31", 1.4e9, 4.0), ("2025-09-30", 1.3e9, 3.0)]
    monkeypatch.setattr(fs, "get_statements", lambda s: {"meta": {"source": "FMP"}, "income": {
        "quarterly": [{"period": e, "values": {"revenue": r, "eps_diluted": x}} for e, r, x in q],
        "annual": [{"period": "2025-12-31", "values": {"revenue": 5e9, "eps_diluted": 15.0}},
                   {"period": "2024-12-31", "values": {"revenue": 4e9, "eps_diluted": 10.0}}]}})
    monkeypatch.setattr(ee, "get_year_earnings", lambda s, y, **kw: [])
    monkeypatch.setattr(et, "_forward_quarters", lambda *a, **kw: [])
    monkeypatch.setattr(af, "get_annual_financials", lambda s, **kw: [])
    monkeypatch.setattr(ei, "_held", lambda s: None)
    monkeypatch.setattr(ei, "_reporting_currency", lambda s: None)
    store.put(ece._KIND, "ARGX", {"date": "2099-02-25", "eps": 7.46, "rev": 1.9e9}, 9e6)
    monkeypatch.setattr(ei, "_calendar_estimate", ei._calendar_estimate)
    out = ei._build("ARGX")
    assert any(e.get("eps_estimate") == 7.46 and e.get("source") == "finnhub-calendar" for e in out["estimates"])


def test_the_built_record_shows_no_placeholder_estimate(monkeypatch):
    """The same build, its forward quarter a placeholder: no analyst, $0.00."""
    from api.services import annual_financials as af
    from api.services import earnings_estimates as ee
    from api.services import earnings_table as et
    from api.services import financial_statements as fs
    q = [("2026-09-30", 1.7e9, 8.02), ("2026-06-30", 1.6e9, 7.44), ("2026-03-31", 1.5e9, 5.5),
         ("2025-12-31", 1.4e9, 4.0), ("2025-09-30", 1.3e9, 3.0)]
    monkeypatch.setattr(fs, "get_statements", lambda s: {"meta": {"source": "FMP"}, "income": {
        "quarterly": [{"period": e, "values": {"revenue": r, "eps_diluted": x}} for e, r, x in q],
        "annual": [{"period": "2025-12-31", "values": {"revenue": 5e9, "eps_diluted": 15.0}},
                   {"period": "2024-12-31", "values": {"revenue": 4e9, "eps_diluted": 10.0}}]}})
    monkeypatch.setattr(ee, "get_year_earnings", lambda s, y, **kw: [])
    monkeypatch.setattr(et, "_forward_quarters", lambda *a, **kw: [])
    monkeypatch.setattr(af, "get_annual_financials", lambda s, **kw: [])
    monkeypatch.setattr(ei, "_held", lambda s: None)
    monkeypatch.setattr(ei, "_reporting_currency", lambda s: None)
    row = {"fiscal_year": 2026, "fiscal_quarter": 4, "label": "FY2026 Q4", "period_end": "2026-12-31",
           "reported": False, "eps_estimate": 0.0, "eps_analysts": 0, "eps_low": 0, "eps_high": 0,
           "revenue_estimate": 1.9e9, "revenue_analysts": 4, "eps_actual": None, "revenue_actual": None}
    monkeypatch.setattr(ei, "_calendar_estimate", lambda *a, **kw: [dict(row)])
    out = ei._build("ARGX")
    got = [e for e in out["estimates"] if e.get("fiscal_quarter") == 4 and e.get("fiscal_year") == 2026]
    assert got and got[0]["eps_estimate"] is None and got[0]["revenue_estimate"] == 1.9e9



def test_an_estimate_no_analyst_made_is_not_shown():
    """PLAY, 2026-12-15: $0.00 for three quarters of FY2029, no analyst behind any (652 in the pack)."""
    rows = [{"eps_estimate": 0.0, "eps_analysts": 0, "eps_low": 0, "eps_high": 0, "revenue_estimate": 5.2e8,
             "revenue_analysts": 4},
            {"eps_estimate": 0.0, "eps_analysts": 0, "eps_low": 0, "eps_high": 0, "revenue_estimate": 0,
             "revenue_analysts": 0},
            {"eps_estimate": 0.0, "eps_analysts": 2, "eps_low": 0, "eps_high": 0, "revenue_estimate": 1e8},
            {"eps_estimate": 0.27, "eps_analysts": 2, "revenue_estimate": 5.7e8}]
    out = ei._without_placeholders(rows)
    assert len(out) == 3                                          # the row with nothing left goes
    assert out[0]["eps_estimate"] is None and out[0]["revenue_estimate"] == 5.2e8 and "eps_low" not in out[0]
    assert out[1]["eps_estimate"] == 0.0                          # a real $0.00 consensus stays
    assert out[2]["eps_estimate"] == 0.27



def test_a_company_the_weeks_left_out_is_asked_on_its_own():
    """ARGX, 2026-12-16: no week's answer held it; asked alone it is ARGX.BR, $7.54 on 2027-02-25."""
    asked = []

    def ask(sym, today):
        asked.append(sym)
        return {"earningsCalendar": [_row("ARGX.BR", "2027-02-25", eps=7.54), _row("ARGXX", "2027-01-10")]} \
            if sym == "ARGX" else {"earningsCalendar": []}
    store.put(ece._KIND, "HELD", {"date": "2027-02-01", "eps": 1.0}, 9e6)
    r = ece.ask_each(["HELD", "ARGX", "NONE"], TODAY, ask=ask, sleep=lambda s: None)
    assert asked == ["ARGX", "NONE"] and r == {"asked": 2, "kept": 1}       # a company held is not asked
    got = ece.next_report("ARGX", TODAY)
    assert got["eps"] == 7.54 and got["listing"] == "ARGX.BR"
    assert ece.ask_each(["NONE"], TODAY + _td(days=3), ask=ask, sleep=lambda s: None)["asked"] == 0   # a week on
    assert ece.ask_each(["NONE"], TODAY + _td(days=8), ask=ask, sleep=lambda s: None)["asked"] == 1


def test_at_most_so_many_are_asked_a_night(monkeypatch):
    monkeypatch.setattr(ece, "ASK_MAX", 2)
    r = ece.ask_each(["A", "B", "C"], TODAY, ask=lambda s, t: {"earningsCalendar": []}, sleep=lambda s: None)
    assert r["asked"] == 2



def test_the_night_asks_each_company_showing_no_estimate(monkeypatch):
    from api.services import earnings_press, earnings_sec, earnings_half
    monkeypatch.setattr(earnings_sec, "refresh", lambda: {"skipped": True})
    monkeypatch.setattr(earnings_press, "refresh", lambda *a, **k: {})
    monkeypatch.setattr(earnings_half, "refresh", lambda *a, **k: {})
    monkeypatch.setattr(ece, "refresh", lambda: {"skipped": True})
    monkeypatch.setattr(ep, "_foreign_in_background", lambda: False)
    monkeypatch.setattr(ep, "universe", lambda: ["BARE", "FULL"])
    store.put(ei._KIND, "BARE", {"quarters": [1], "estimates": []}, 9e6)
    store.put(ei._KIND, "FULL", {"quarters": [1], "estimates": [{"eps_estimate": 1.0}]}, 9e6)
    seen = []
    monkeypatch.setattr(ece, "ask_each", lambda syms: seen.extend(syms) or {"asked": 0})
    ep._check_sources()
    assert seen == ["BARE"]
