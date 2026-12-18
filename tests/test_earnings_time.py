"""The usual time of day a company puts results out (earnings_time), from its own 8-K record."""
from __future__ import annotations

import ast
import pathlib
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import earnings_time as et

ET = ZoneInfo("America/New_York")


@pytest.fixture(autouse=True)
def disk(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))
    monkeypatch.setenv("CALENDAR_RELEASE_TIMES", "1")


def filing(day: str, hhmm: str, form="8-K", items="2.02,9.01", filed: str | None = None):
    """One submissions row, accepted at `hhmm` New York time on `day` (stored in UTC, as EDGAR does)."""
    h, m = map(int, hhmm.split(":"))
    y, mo, d = map(int, day.split("-"))
    acc = datetime(y, mo, d, h, m, 12, tzinfo=ET).astimezone(ZoneInfo("UTC")).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    return (form, items, acc, filed or day)


def subs(*rows):
    return {"filings": {"recent": {"form": [r[0] for r in rows], "items": [r[1] for r in rows],
                                   "acceptanceDateTime": [r[2] for r in rows], "filingDate": [r[3] for r in rows]}}}


# NKE's record as EDGAR held it on 2026-12-17: 16:15 every quarter (and a 16:24 the week before one)
NKE = subs(filing("2026-12-17", "16:15"), filing("2026-10-01", "16:15"), filing("2026-06-30", "16:15"),
           filing("2026-06-23", "16:24"), filing("2026-03-31", "16:15"), filing("2025-12-18", "16:15"))


# ── reading the record ─────────────────────────────────────────────────────────────────────
def test_one_release_per_quarter_newest_first():
    rel = et.releases(NKE)
    assert rel[0] == ("2026-12-17", 16 * 60 + 15)
    assert "2026-06-23" not in [d for d, _ in rel]      # a week before the June release: not a quarter's results
    assert len(rel) == 5


def test_only_results_8ks_count():
    s = subs(filing("2026-12-01", "16:05"), filing("2026-11-01", "08:00", items="5.02"),
             filing("2026-10-01", "08:00", form="10-Q", items=""))
    assert et.releases(s) == [("2026-12-01", 16 * 60 + 5)]


def test_a_filing_accepted_the_evening_before_its_date_has_no_release_time():
    # PEP: accepted ~22:00, dated to the next morning's release, which went out at 06:00
    s = subs(filing("2026-10-08", "22:01", filed="2026-10-09"))
    assert et.releases(s) == []


def test_two_filings_one_day_keep_the_first():
    for rows in ((filing("2026-10-28", "16:12"), filing("2026-10-28", "16:05")),
                 (filing("2026-10-28", "16:05"), filing("2026-10-28", "16:12"))):
        assert et.releases(subs(*rows)) == [("2026-10-28", 16 * 60 + 5)]


def test_an_update_weeks_before_the_results_is_not_a_release():
    # TSLA: deliveries on an Item 2.02 at 09:04, results three weeks later after the close
    s = subs(filing("2026-10-21", "16:41"), filing("2026-10-02", "09:04"), filing("2026-07-22", "16:35"),
             filing("2026-07-02", "09:01"), filing("2026-04-22", "16:10"))
    assert [d for d, _ in et.releases(s)] == ["2026-10-21", "2026-07-22", "2026-04-22"]


# ── the usual time ─────────────────────────────────────────────────────────────────────────
def test_the_usual_time_is_the_earliest_agreeing_filing_rounded_down():
    u = et.usual(et.releases(NKE))
    assert u["minute"] == 16 * 60 + 15 and u["session"] == "amc" and u["spread"] == 0
    mu = [("2026-12-17", 962), ("2026-09-30", 962), ("2026-06-24", 962), ("2026-03-18", 963)]
    assert et.usual(mu)["minute"] == 16 * 60          # 16:02 -> ~4:00: a filing trails its release, never leads it


def test_one_odd_quarter_does_not_void_the_rest():
    # DJCO: 16:17, 16:13, then a 06:09, then 16:31
    rel = [("2026-11-20", 977), ("2026-08-10", 973), ("2026-05-11", 369), ("2026-02-09", 991)]
    u = et.usual(rel)
    assert u and u["minute"] == 16 * 60 + 10 and u["n"] == 3


@pytest.mark.parametrize("minutes", [
    [432, 432, 1032, 1034],          # two morning, two evening: no session wins
    [960, 1000, 1040, 1080],         # all after the close but 2 hours apart
    [960, 961],                      # too few releases to call it usual
])
def test_no_time_when_the_record_does_not_agree(minutes):
    assert et.usual([(f"2026-0{i + 1}-01", m) for i, m in enumerate(minutes)]) is None


def test_the_stamp_carries_that_dates_offset():
    assert et.stamp("2026-12-18", 16 * 60 + 15) == "2026-12-18T16:15-05:00"
    assert et.stamp("2027-07-22", 7 * 60) == "2027-07-22T07:00-04:00"


# ── the calendar ───────────────────────────────────────────────────────────────────────────
def week():
    return {"2026-12-16": {"bmo": [], "amc": [{"sym": "LEN"}], "tbd": []},
            "2026-12-18": {"bmo": [{"sym": "GIS"}],
                           "amc": [{"sym": "NKE"}, {"sym": "NEW"}, {"sym": "BB"}],
                           "tbd": [{"sym": "MIDD"}, {"sym": "EVE"}]}}


def put(sym, minute, session, spread=3):
    et.snap_store.put(et._KIND, sym, {"usual": {"minute": minute, "session": session, "n": 4,
                                                "spread": spread, "last": "2026-10-01"}}, 999)


def test_a_row_gets_its_usual_time_only_where_its_session_agrees(monkeypatch):
    put("NKE", 975, "amc")
    put("GIS", 420, "bmo")
    put("BB", 430, "bmo")         # releases after the close, files the 8-K next morning: the row wins
    put("MIDD", 660, "dmh")       # releases during the session: Time TBD is its place
    put("EVE", 960, "amc")        # Time TBD but the record says after the close: the resolver's call
    put("LEN", 990, "amc")
    monkeypatch.setattr(et, "_fetch", lambda s: {"usual": None})
    days = week()
    st = et.attach(days, "2026-12-17", budget_s=2)
    d = days["2026-12-18"]
    assert d["amc"][0]["time_et"] == "2026-12-18T16:15-05:00" and d["amc"][0]["time_src"] == "usual"
    assert d["bmo"][0]["time_et"] == "2026-12-18T07:00-05:00"
    assert "time_et" not in d["amc"][2]                       # BB
    assert "time_et" not in d["amc"][1]                       # NEW: its record does not agree
    assert d["tbd"][0]["time_et"] == "2026-12-18T11:00-05:00"
    assert "time_et" not in d["tbd"][1]
    assert "time_et" not in days["2026-12-16"]["amc"][0]       # a day already gone
    assert st["timed"] == 3 and st["disagree"] == 1


def test_a_stated_time_is_never_replaced(monkeypatch):
    put("NKE", 975, "amc")
    days = {"2026-12-18": {"bmo": [], "amc": [{"sym": "NKE", "time_et": "2026-12-18T16:30-05:00"}], "tbd": []}}
    et.attach(days, "2026-12-17", budget_s=0)
    assert days["2026-12-18"]["amc"][0] == {"sym": "NKE", "time_et": "2026-12-18T16:30-05:00"}


def test_a_company_not_yet_known_is_read_once_and_kept(monkeypatch):
    calls = []

    def fetch(sym):
        calls.append(sym)
        return {"usual": {"minute": 965, "session": "amc", "n": 4, "spread": 2, "last": "x"}}
    monkeypatch.setattr(et, "_fetch", fetch)
    days = {"2026-12-18": {"bmo": [], "amc": [{"sym": "NEW"}], "tbd": []}}
    et.attach(days, "2026-12-17", budget_s=5)
    assert days["2026-12-18"]["amc"][0]["time_et"] == "2026-12-18T16:05-05:00"
    et.attach({"2026-12-18": {"bmo": [], "amc": [{"sym": "NEW"}], "tbd": []}}, "2026-12-17", budget_s=5)
    assert calls == ["NEW"]


def test_an_answer_over_a_week_old_is_read_again(monkeypatch):
    import time
    et.snap_store.put(et._KIND, "OLD", {"usual": None, "press": None}, 999, now=time.time() - et.KEEP_S - 60)
    et.snap_store.put(et._KIND, "NEW", {"usual": None, "press": None}, 999)
    assert et.known("OLD") is None and et.known("NEW") == {"usual": None, "press": None}
    calls = []
    monkeypatch.setattr(et, "_fetch", lambda s: calls.append(s) or {"usual": None, "press": None})
    et.learn(["OLD", "NEW"], budget_s=5)
    assert calls == ["OLD"]


def test_a_failed_read_leaves_the_row_and_is_tried_again(monkeypatch):
    def boom(sym):
        raise RuntimeError("SEC down")
    monkeypatch.setattr(et, "_fetch", boom)
    days = {"2026-12-18": {"bmo": [], "amc": [{"sym": "NEW"}], "tbd": []}}
    et.attach(days, "2026-12-17", budget_s=2)
    assert days["2026-12-18"]["amc"][0] == {"sym": "NEW"}
    assert et.known("NEW") is None


def test_unset_is_on_in_production_and_off_under_pytest(monkeypatch):
    monkeypatch.delenv("CALENDAR_RELEASE_TIMES")
    assert et.is_enabled() is False                      # pytest sets PYTEST_CURRENT_TEST
    monkeypatch.delenv("PYTEST_CURRENT_TEST")
    assert et.is_enabled() is True


def test_the_switch_turns_it_off(monkeypatch):
    monkeypatch.setenv("CALENDAR_RELEASE_TIMES", "0")
    put("NKE", 975, "amc")
    days = {"2026-12-18": {"bmo": [], "amc": [{"sym": "NKE"}], "tbd": []}}
    et.attach(days, "2026-12-17")
    assert days["2026-12-18"]["amc"][0] == {"sym": "NKE"}


def test_both_calendar_builds_attach_the_times():
    src = pathlib.Path(__file__).resolve().parents[1] / "api" / "routers" / "calendar.py"
    tree = ast.parse(src.read_text(encoding="utf-8"))
    callers = {fn.name for fn in ast.walk(tree) if isinstance(fn, ast.FunctionDef)
               for n in ast.walk(fn) if isinstance(n, ast.Call) and getattr(n.func, "id", "") == "_attach_release_times"}
    assert len(callers) == 2, callers


def test_the_night_learns_every_company(monkeypatch):
    from api.services import earnings_bare as eb, earnings_calendar_estimates as ece, earnings_half
    from api.services import earnings_pack as ep, earnings_press, earnings_sec
    monkeypatch.setattr(earnings_sec, "refresh", lambda: {"skipped": True})
    monkeypatch.setattr(earnings_press, "refresh", lambda *a, **k: {})
    monkeypatch.setattr(earnings_half, "refresh", lambda *a, **k: {})
    monkeypatch.setattr(ece, "refresh", lambda: {"skipped": True})
    monkeypatch.setattr(ece, "ask_each", lambda syms: {"asked": 0})
    monkeypatch.setattr(ep, "_foreign_in_background", lambda: False)
    monkeypatch.setattr(eb, "refresh", lambda syms: {})
    monkeypatch.setattr(ep, "universe", lambda: ["AAA", "BBB"])
    seen = []
    monkeypatch.setattr(et, "learn", lambda syms, budget_s: seen.extend(syms) or 0)
    ep._check_sources()
    assert seen == ["AAA", "BBB"]


def test_the_season_screen_carries_the_time():
    src = (pathlib.Path(__file__).resolve().parents[1] / "api" / "services" / "earnings_season.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    keys = {k.value for n in ast.walk(tree) if isinstance(n, ast.Dict) for k in n.keys if isinstance(k, ast.Constant)}
    assert {"time_et", "time_src"} <= keys


# ── press-release times, for a company with no results 8-K ──────────────────────────────────
def pr(day, hhmm, title="Acme Reports Third Quarter 2026 Results"):
    return {"publishedDate": f"{day} {hhmm}:00", "title": title}


def test_press_releases_keep_the_results_releases_one_a_quarter():
    items = [pr("2026-11-05", "07:00"), pr("2026-11-05", "07:02"),
             pr("2026-09-21", "16:05", "Acme to Report Results on November 5"),   # an announcement, in no release's window
             pr("2026-10-01", "09:00", "Acme Declares Quarterly Dividend"),
             pr("2026-08-06", "07:01"), pr("2026-05-07", "06:59"), {"publishedDate": "bad", "title": "Acme Reports Results"}]
    assert et.press_releases(items) == [("2026-11-05", 420), ("2026-08-06", 421), ("2026-05-07", 419)]


class Calls:
    def __init__(self, monkeypatch, filed=None, press=()):
        from api.services import earnings_session_resolver as r
        self.press_asked = []
        monkeypatch.setattr(r, "_cik_for", lambda s: "1" if filed is not None else None)
        monkeypatch.setattr(r, "_sec_fetch", lambda cik: filed)
        monkeypatch.setattr(et, "_press_items", lambda s: self.press_asked.append(s) or list(press))


PRESS_AMC = [pr("2026-11-05", "16:01"), pr("2026-08-06", "16:02"), pr("2026-05-07", "16:01")]


def test_a_company_with_a_filing_time_reads_press_only_when_sampled(monkeypatch):
    c = Calls(monkeypatch, filed=NKE, press=[pr("2026-12-17", "16:16"), pr("2026-10-01", "16:15"),
                                             pr("2026-06-30", "16:15")])
    assert not et._sampled("NKE")
    assert et._fetch("NKE")["press"] is None and c.press_asked == []
    monkeypatch.setattr(et, "_sampled", lambda s: True)
    got = et._fetch("NKE")
    assert got["usual"]["minute"] == 975 and got["press"]["minute"] == 975
    assert et.checks() == {"compared": 1, "agree": 1, "trusted": False}


def test_a_company_with_no_filing_time_is_timed_from_its_press_releases(monkeypatch):
    c = Calls(monkeypatch, filed=None, press=PRESS_AMC)
    got = et._fetch("ASML")
    assert got["usual"] is None and got["press"]["minute"] == 960 and c.press_asked == ["ASML"]


@pytest.mark.parametrize("n, bad, trusted", [(29, 0, False), (30, 0, True), (30, 3, True), (30, 4, False)])
def test_press_times_are_trusted_only_once_measured(n, bad, trusted):
    for i in range(n):
        et._note_check(i >= bad)
    assert et.checks() == {"compared": n, "agree": n - bad, "trusted": trusted}


def test_agreement_is_one_session_within_a_quarter_hour():
    f = {"minute": 975, "session": "amc"}
    assert et.agree(f, {"minute": 960, "session": "amc"})
    assert not et.agree(f, {"minute": 955, "session": "amc"})
    assert not et.agree({"minute": 420, "session": "bmo"}, {"minute": 420, "session": "dmh"})


def test_a_foreign_row_gets_its_press_time_only_once_press_is_trusted(monkeypatch):
    et.snap_store.put(et._KIND, "ASML", {"usual": None, "press": {"minute": 60, "session": "bmo", "n": 4,
                                                                    "spread": 2, "last": "x"}}, 999)
    days = lambda: {"2026-12-18": {"bmo": [{"sym": "ASML"}], "amc": [], "tbd": []}}
    d = days()
    et.attach(d, "2026-12-17", budget_s=0)
    assert "time_et" not in d["2026-12-18"]["bmo"][0]
    for _ in range(30):
        et._note_check(True)
    d = days()
    et.attach(d, "2026-12-17", budget_s=0)
    assert d["2026-12-18"]["bmo"][0]["time_et"] == "2026-12-18T01:00-05:00"


def test_a_company_read_before_press_times_is_read_again(monkeypatch):
    et.snap_store.put(et._KIND, "OLDF", {"usual": None}, 999)          # stored by the first version
    et.snap_store.put(et._KIND, "DONE", {"usual": None, "press": None}, 999)
    et.snap_store.put(et._KIND, "NKE", {"usual": {"minute": 975, "session": "amc"}}, 999)
    asked = []
    monkeypatch.setattr(et, "_fetch", lambda s: asked.append(s) or {"usual": None, "press": None})
    et.learn(["OLDF", "DONE", "NKE"], budget_s=5)
    assert asked == ["OLDF"]


def test_the_admin_view_reports_the_checks():
    from api.routers import earningspack_router as epr
    for _ in range(3):
        et._note_check(True)
    import json
    assert json.loads(epr.release_times({}).body) == {"compared": 3, "agree": 3, "trusted": False}
