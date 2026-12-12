"""(2026-12-11) Each past earnings report's SESSION from the company's own Item 2.02 8-K, so the session read
(`UCT_LAST_EARNINGS_SESSION:D`) and the anchor reads (`UCT_EARNINGS_DAYS_SINCE:D`, `UCT_LATEST_EARNINGS_DAYS_SINCE:D`)
cover the reported quarters, not the earnings calendar's last month.

Measured in production on 2026-12-11: the calendar read (Finnhub `/calendar/earnings`, asked for three years) answered
only about a month back: NVDA (report 24 days back) held one session, CELH / IONQ / SOUN (36 days back) none, and
AAPL / MSFT / AMD / JPM none. A before-the-open reporter older than that (JPM) anchored its latest report one session
late.

What must hold, each going red when it breaks:
  * an 8-K's session is read from the instant EDGAR ACCEPTED it, in New York time: before 09:30 before the open, 16:00
    or later after the close, in between during the session (never earlier than it was public);
  * only an original 8-K carrying Item 2.02 is read; two on one day keep the earlier;
  * a reported quarter the calendar gives no session for takes its 8-K's ON its report date; the calendar's own session
    stands; an 8-K on a day that is not a report date adds nothing;
  * the EDGAR read reaches the company's older submissions files (bounded), is held for a week, and a failed read keeps
    the held copy;
  * end to end: the session read covers every reported quarter with an 8-K, and a before-the-open report older than the
    calendar's month anchors on its OWN session; CONTROL: a symbol with no reported quarters says `none` by name.
"""
from __future__ import annotations

import json
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import pine_financial as pf
from api.services import pine_financial_more as pm
from api.services import pine_financial_uct as pu

ET = ZoneInfo("America/New_York")
NOW = datetime(2026, 12, 11, 12, 0, tzinfo=ET).timestamp()


def z(y, m, d, hh, mm):
    """EDGAR's `acceptanceDateTime` for an instant given in New York time (EDGAR writes UTC, `...Z`)."""
    t = datetime(y, m, d, hh, mm, tzinfo=ET).astimezone(ZoneInfo("UTC"))
    return t.strftime("%Y-%m-%dT%H:%M:%S.000Z")


def block(*rows):
    """A columnar EDGAR submissions block from ``(form, items, accepted)`` rows."""
    return {"form": [r[0] for r in rows], "items": [r[1] for r in rows], "acceptanceDateTime": [r[2] for r in rows]}


# A before-the-open reporter (JPM-like): each 8-K accepted 06:45 ET on the report date (Tuesdays).
BMO_REPORTS = {"state": "ok", "rows": [{"date": "2026-04-14", "actual": 1.0, "estimate": 0.9},
                                       {"date": "2026-07-14", "actual": 1.1, "estimate": 1.0},
                                       {"date": "2026-10-13", "actual": 1.2, "estimate": 1.1}]}
BMO_FILED = {"fetchedAt": NOW, "cik": "19617",
             "sessions": pm.filed_sessions_of([block(("8-K", "2.02,9.01", z(2026, 4, 14, 6, 45)),
                                                     ("8-K", "2.02,9.01", z(2026, 7, 14, 6, 45)),
                                                     ("8-K", "2.02,9.01", z(2026, 10, 13, 6, 45)),
                                                     ("8-K", "7.01", z(2026, 11, 3, 8, 0)))])}


@pytest.fixture(autouse=True)
def _isolated(tmp_path, monkeypatch):
    monkeypatch.setenv("PINE_FINANCIAL_DIR", str(tmp_path / "pine_financial"))


# ── the session of one 8-K ───────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("hh, mm, want", [(6, 45, "bmo"), (9, 29, "bmo"), (9, 30, "dmh"), (15, 59, "dmh"),
                                          (16, 0, "amc"), (16, 31, "amc"), (23, 50, "amc")])
def test_an_8k_session_is_read_from_its_acceptance_instant_in_new_york_time(hh, mm, want):
    assert pm.filed_session(z(2026, 10, 30, hh, mm)) == ("2026-10-30", want)
    # winter (EST) too
    assert pm.filed_session(z(2026, 1, 29, hh, mm)) == ("2026-01-29", want)


def test_an_unreadable_instant_is_no_session():
    assert pm.filed_session("not a time") is None and pm.filed_session(None) is None
    assert pm.filed_session("2026-10-30T16:31:00") is None            # no zone: not guessed


def test_only_an_original_item_202_8k_is_read_and_the_earlier_of_one_day_is_kept():
    got = pm.filed_sessions_of([block(("8-K", "2.02,9.01", z(2026, 10, 30, 16, 31)),
                                      ("8-K/A", "2.02", z(2026, 11, 2, 7, 0)),
                                      ("8-K", "5.02", z(2026, 11, 3, 7, 0)),
                                      ("10-Q", "", z(2026, 10, 31, 7, 0))),
                                block(("8-K", "2.02", z(2026, 7, 30, 12, 0)),
                                      ("8-K", "2.02", z(2026, 7, 30, 18, 0))),
                                block(("8-K", "2.02", z(2026, 4, 30, 18, 0)),
                                      ("8-K", "2.02", z(2026, 4, 30, 7, 0)))])
    assert got == {"2026-04-30": "bmo", "2026-07-30": "dmh", "2026-10-30": "amc"}


# ── merged into the calendar's read ──────────────────────────────────────────────────────────────────────────────
def test_a_report_the_calendar_gives_no_session_takes_its_8k_and_the_calendars_own_stands():
    timing = {"fetchedAt": NOW, "hours": {"2026-10-13": "amc", "2026-07-14": ""}}
    got = pm.with_filed_sessions(timing, BMO_FILED, BMO_REPORTS)
    assert got["hours"] == {"2026-04-14": "bmo", "2026-07-14": "bmo", "2026-10-13": "amc"}
    assert "2026-11-03" not in got["hours"]                           # not a report date
    assert timing["hours"] == {"2026-10-13": "amc", "2026-07-14": ""}  # the calendar's read is not mutated


def test_no_calendar_read_still_takes_the_8k_sessions_and_nothing_filed_leaves_it_alone():
    got = pm.with_filed_sessions(None, BMO_FILED, BMO_REPORTS)
    assert got["fetchedAt"] == NOW and set(got["hours"]) == {"2026-04-14", "2026-07-14", "2026-10-13"}
    timing = {"fetchedAt": NOW, "hours": {}}
    assert pm.with_filed_sessions(timing, None, BMO_REPORTS) is timing
    assert pm.with_filed_sessions(timing, {"sessions": {}}, BMO_REPORTS) is timing


# ── the EDGAR read ───────────────────────────────────────────────────────────────────────────────────────────────
def _sec(pages):
    calls = []

    def fetch(url):
        calls.append(url)
        return json.loads(json.dumps(pages[url]))
    return fetch, calls


SUBS = "https://data.sec.gov/submissions/"
PAGES = {
    SUBS + "CIK0000019617.json": {"filings": {
        "recent": block(("8-K", "2.02", z(2026, 10, 13, 6, 45))),
        "files": [{"name": "CIK0000019617-submissions-001.json", "filingFrom": "2026-06-01", "filingTo": "2026-09-30"},
                  {"name": "CIK0000019617-submissions-002.json", "filingFrom": "2010-01-01", "filingTo": "2012-01-01"}]}},
    SUBS + "CIK0000019617-submissions-001.json": block(("8-K", "2.02", z(2026, 7, 14, 6, 45))),
}


def test_the_edgar_read_reaches_the_older_files_in_its_window_and_is_held_for_a_week():
    fetch, calls = _sec(PAGES)
    doc = pm.read_filed("JPM", now=NOW, fetch=fetch, cik_of=lambda s: "19617")
    assert doc["sessions"] == {"2026-07-14": "bmo", "2026-10-13": "bmo"}
    assert calls == [SUBS + "CIK0000019617.json", SUBS + "CIK0000019617-submissions-001.json"]   # 2012 is outside
    asked = []
    again = pm.read_filed("JPM", now=NOW + 3600, fetch=lambda u: asked.append(u) or {}, cik_of=lambda s: "19617")
    assert again == doc and asked == []                                # held: no EDGAR read within the week
    kept = pm.read_filed("JPM", now=NOW + pm.FILED_TTL_S + 1, fetch=lambda u: 1 / 0, cik_of=lambda s: "19617")
    assert kept == doc                                                 # a failed read keeps the held copy


def test_the_older_files_are_bounded():
    files = [{"name": f"f{i}.json", "filingFrom": "2026-01-01", "filingTo": f"2026-{(i % 12) + 1:02d}-01"}
             for i in range(40)]
    pages = {SUBS + "CIK0000000001.json": {"filings": {"recent": {}, "files": files}}}
    pages.update({SUBS + f["name"]: {} for f in files})
    fetch, calls = _sec(pages)
    pm.read_filed("X", now=NOW, fetch=fetch, cik_of=lambda s: "1")
    assert len(calls) == 1 + pm.FILED_MAX_OLDER_FILES


def test_a_symbol_edgar_does_not_know_holds_no_sessions_and_a_first_failure_says_so():
    assert pm.read_filed("SPY", now=NOW, fetch=lambda u: 1 / 0, cik_of=lambda s: None)["sessions"] == {}
    with pytest.raises(ZeroDivisionError):
        pm.read_filed("JPM", now=NOW, fetch=lambda u: 1 / 0, cik_of=lambda s: "19617")


def test_read_all_reads_the_filed_sessions_beside_the_calendar(monkeypatch):
    for name in ("read_oi", "read_analyst", "read_13f", "read_timing", "read_dp"):
        monkeypatch.setattr(pm, name, lambda sym: None)
    monkeypatch.setattr(pm, "read_filed", lambda sym: BMO_FILED)
    assert pm.read_all("JPM")["filed"] is BMO_FILED


# ── end to end: the reads a chart is served ──────────────────────────────────────────────────────────────────────
def _served(monkeypatch, sym, earn, more):
    for name in ("read_rs_rating", "read_estimates", "read_insider", "read_news"):
        monkeypatch.setattr(pu, name, lambda s: None)
    for name in ("read_uct20", "read_exposure"):
        monkeypatch.setattr(pu, name, lambda: None)
    from api.services import level_history, pine_financial_econ
    monkeypatch.setattr(pine_financial_econ, "read_all", lambda: {})
    monkeypatch.setattr(level_history, "read", lambda s: None)
    monkeypatch.setattr(pu, "read_earnings", lambda s: earn)
    monkeypatch.setattr(pm, "read_all", lambda s: dict(more))
    return pf.build_fields({"company": None, "metrics": {}, "symbol": sym, "uct": pu.read_all(sym)})


def test_the_session_read_covers_every_reported_quarter_and_a_bmo_latest_report_anchors_on_its_own_session(monkeypatch):
    # the calendar answered its last month only: nothing for these reports
    out = _served(monkeypatch, "JPM", BMO_REPORTS, {"timing": {"fetchedAt": NOW, "hours": {}}, "filed": BMO_FILED})
    ls = out["UCT_LAST_EARNINGS_SESSION:D"]
    assert ls["state"] == "ok"
    assert [(p["periodEnd"], p["knownFrom"], p["v"]) for p in ls["points"]] == [
        ("2026-04-14", "2026-04-15", 1.0), ("2026-07-14", "2026-07-15", 1.0), ("2026-10-13", "2026-10-14", 1.0)]
    latest = out["UCT_LATEST_EARNINGS_DAYS_SINCE:D"]
    assert latest["state"] == "ok" and [(p["periodEnd"], p["knownFrom"]) for p in latest["points"]] == [
        ("2026-10-13", "2026-10-13")]                                   # its own session, not the next
    every = out["UCT_EARNINGS_DAYS_SINCE:D"]
    assert {p["periodEnd"]: p["knownFrom"] for p in every["points"]}["2026-04-14"] == "2026-04-14"
    # the reported EPS is not an anchor read: still the session after
    eps = out["UCT_EARNINGS_EPS_ACTUAL:D"]
    assert {p["periodEnd"]: p["knownFrom"] for p in eps["points"]}["2026-10-13"] == "2026-10-14"


def test_control_a_symbol_with_no_reported_quarters_says_none_by_name(monkeypatch):
    out = _served(monkeypatch, "NEWCO", {"state": "ok", "rows": []},
                  {"timing": {"fetchedAt": NOW, "hours": {}}, "filed": BMO_FILED})
    ls = out["UCT_LAST_EARNINGS_SESSION:D"]
    assert ls["state"] == "none" and ls["points"] == []
    assert "8-K" in ls["why"] and "calendar" in ls["why"]
    latest = out["UCT_LATEST_EARNINGS_DAYS_SINCE:D"]
    assert latest["state"] == "none" and latest["points"] == [] and "no reported earnings" in latest["why"]


# ── (2026-12-11, after the first production read) the CIK, and a copy that found none ─────────────────────────────────
def test_the_cik_is_the_full_resolver_chain_not_the_bulk_file_alone(monkeypatch):
    """In production JPM and SOUN served `none`: SEC's bulk file maps a CIK to ONE ticker, so a company with a
    preferred share or warrant listed lost its common ticker. The chain (`edgar.resolve_cik`) places it."""
    from api.services import earnings_session_resolver, edgar
    monkeypatch.setattr(earnings_session_resolver, "_cik_for", lambda s: None)       # the bulk file's silence
    monkeypatch.setattr(edgar, "resolve_cik", lambda s: {"JPM": "0000019617"}.get(s))
    assert pm._cik_of("JPM") == "0000019617"


def test_a_copy_that_found_no_cik_is_never_held_and_is_read_again():
    fetch, calls = _sec(PAGES)
    first = pm.read_filed("JPM", now=NOW, fetch=fetch, cik_of=lambda s: None)
    assert first["cik"] is None and first["sessions"] == {} and calls == []
    again = pm.read_filed("JPM", now=NOW + 3600, fetch=fetch, cik_of=lambda s: "19617")
    assert again["sessions"] == {"2026-07-14": "bmo", "2026-10-13": "bmo"}
