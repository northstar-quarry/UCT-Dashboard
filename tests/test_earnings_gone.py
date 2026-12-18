"""A company that stopped reporting (earnings_gone): proved by its Form 15, shown as such everywhere."""
from __future__ import annotations

import ast
import pathlib
import time
from datetime import date

import pytest

from api.services import earnings_gone as eg

TODAY = date(2026, 12, 17)
ROOT = pathlib.Path(__file__).resolve().parents[1]


@pytest.fixture(autouse=True)
def disk(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))


def subs(forms, name="AVALONBAY COMMUNITIES INC", tickers=()):
    return {"name": name, "tickers": list(tickers),
            "filings": {"recent": {"form": [f for f, _ in forms], "filingDate": [d for _, d in forms]}}}


# AVB as EDGAR held it on 2026-12-17
AVB = subs([("15-15D", "2026-09-16"), ("15-12G", "2026-08-27"), ("EFFECT", "2026-08-19"), ("4", "2026-08-17"),
            ("10-Q", "2026-07-31"), ("8-K", "2026-07-22"), ("10-Q", "2026-05-01")])


# ── what the filings prove ─────────────────────────────────────────────────────────────────
def test_a_form_15_after_the_last_periodic_report_is_a_company_that_stopped():
    got = eg.stopped(AVB, "AVB")
    assert got == {"kind": eg.DEREGISTERED, "form": "15-15D", "filed": "2026-09-16", "last_periodic": "2026-07-31",
                   "name": "AVALONBAY COMMUNITIES INC"}


def test_a_form_25_alone_proves_nothing():
    # AAPL: a 25-NSE (notes off an exchange) nine days after its 10-K, and it reports on
    aapl = subs([("25-NSE", "2026-11-09"), ("10-K", "2026-10-31"), ("10-Q", "2026-08-01")], "Apple Inc.", ["AAPL"])
    assert eg.stopped(aapl, "AAPL") is None


def test_a_form_15_before_reports_resumed_is_history():
    s = subs([("10-Q", "2026-11-05"), ("10-K", "2026-03-01"), ("15-12G", "2019-01-10")], "Back Inc", ["BACK"])
    assert eg.stopped(s, "BACK") is None


def test_a_company_trading_under_a_new_ticker():
    s = subs([("10-Q", "2026-11-05")], "Renamed Corp", ["NEWT"])
    assert eg.stopped(s, "OLDT") == {"kind": eg.RENAMED, "now": "NEWT", "name": "Renamed Corp"}
    assert eg.stopped(subs([("10-Q", "2026-11-05")], "Berkshire", ["BRK.A", "BRK.B"]), "BRK-B") is None
    assert eg.stopped(subs([("10-Q", "2026-11-05")], "Berkshire", ["BRK-A", "BRK-B"]), "BRK.B") is None


def test_the_sentences():
    got = eg.stopped(AVB, "AVB")
    assert eg.reason("AVB", got) == ("AVB has stopped reporting: AVALONBAY COMMUNITIES INC filed to end its SEC "
                                     "reporting on Sep 16, 2026 (Form 15-15D), most often after a buyout. "
                                     "The table ends with its last results.")
    assert eg.reason("OLDT", {"kind": eg.RENAMED, "now": "NEWT", "name": "Renamed Corp"}) == (
        "OLDT is no longer this company's ticker: Renamed Corp now trades as NEWT.")


# ── reading it ─────────────────────────────────────────────────────────────────────────────
class Sec:
    DATA = "https://data.sec.gov"

    def __init__(self, tickers, subs_by_cik, lookup=None, fail=()):
        self.tickers, self.subs, self.lookup, self.fail, self.asked = tickers, subs_by_cik, lookup or {}, fail, []

    def company_tickers(self):
        return self.tickers

    def get_bytes(self, url, **kw):
        sym = url.split("CIK=")[1].split("&")[0]
        self.asked.append(("lookup", sym))
        cik = self.lookup.get(sym)
        return (f"<feed><company-info><cik>{cik:010d}</cik></company-info></feed>" if cik else "<feed/>").encode()

    def get_json(self, url):
        cik = int(url.rsplit("CIK", 1)[1].split(".")[0])
        self.asked.append(("subs", cik))
        if cik in self.fail:
            raise RuntimeError("SEC down")
        return self.subs[cik]


def test_a_ticker_the_sec_dropped_is_found_through_its_company_lookup():
    sec = Sec({"AAPL": 320193}, {915912: AVB, 320193: subs([("10-K", "2026-10-31")], "Apple Inc.", ["AAPL"])},
              lookup={"AVB": 915912})
    r = eg.refresh(["AVB", "AAPL", "GHOST"], today=TODAY, client=sec)
    assert r["read"] == 3 and r["kinds"] == {"deregistered": 1, "reporting": 2}
    assert ("lookup", "AAPL") not in sec.asked                  # the current list first
    assert eg.held("AVB")["form"] == "15-15D" and eg.held("AAPL") is None and eg.held("GHOST") is None


def test_read_once_a_week_and_one_failure_never_stops_the_rest():
    sec = Sec({"AVB": 915912, "BAD": 1}, {915912: AVB}, fail=(1,))
    assert eg.refresh(["BAD", "AVB"], today=TODAY, client=sec) == {"read": 1, "errors": 1,
                                                                   "kinds": {"deregistered": 1}}
    sec.asked.clear()
    eg.refresh(["AVB"], today=TODAY, client=sec)
    assert sec.asked == []


def test_nothing_to_read_asks_the_sec_nothing():
    class Refuses:
        def company_tickers(self):
            raise AssertionError("asked the SEC with nothing to read")
    assert eg.refresh([], today=TODAY, client=Refuses())["read"] == 0


def test_an_answer_over_a_month_old_is_not_trusted():
    eg.snap_store.put(eg._KIND, "AVB", {"kind": eg.DEREGISTERED, "reason": "x"}, 999,
                      now=time.time() - eg.KEEP_S - 60)
    assert eg.held("AVB") is None


def test_stale_is_the_newest_reported_quarter():
    q = lambda d, rep=True: {"report_date": d, "reported": rep}
    assert eg.stale({"quarters": [q("2026-07-22")]}, TODAY)
    assert not eg.stale({"quarters": [q("2026-11-05")]}, TODAY)
    assert not eg.stale({"quarters": [q("2027-02-01", False), q("2026-11-05")]}, TODAY)
    assert not eg.stale(None, TODAY)
    assert eg.candidates(["A", "B", "C"], {"A": {"quarters": [q("2026-07-22")]}, "B": {"quarters": [q("2026-11-05")]}}.get,
                         TODAY) == ["A"]


# ── what it changes ────────────────────────────────────────────────────────────────────────
def _held_avb():
    eg.snap_store.put(eg._KIND, "AVB", {**eg.stopped(AVB, "AVB"), "reason": "AVB has stopped reporting."}, 999)


def test_the_record_keeps_its_history_and_loses_what_it_promised():
    _held_avb()
    p = {"ticker": "AVB", "quarters": [{"label": "FY2026 Q2"}], "estimates": [{"label": "FY2026 Q4"}],
         "next_report_date": "2027-02-02", "summary": {"eps_beats": 9, "next_report_date": "2027-02-02"}}
    out = eg.mark(p, "AVB")
    assert out["not_applicable"] == eg.DEREGISTERED and out["reason"] == "AVB has stopped reporting."
    assert out["quarters"] == p["quarters"] and out["estimates"] == [] and out["next_report_date"] is None
    assert out["summary"] == {"eps_beats": 9, "next_report_date": None}
    assert eg.mark(p, "AAPL") is None
    assert eg.mark({**p, "not_applicable": "fund"}, "AVB") is None


def test_the_calendar_drops_it_from_today_on():
    _held_avb()
    days = {"2026-07-22": {"bmo": [], "amc": [{"sym": "AVB", "eps_act": 2.9}], "tbd": []},
            "2027-02-02": {"bmo": [], "amc": [{"sym": "AVB"}, {"sym": "EQR"}], "tbd": [{"sym": "AVB"}]}}
    assert eg.prune_calendar(days, TODAY.isoformat()) == 2
    assert days["2027-02-02"]["amc"] == [{"sym": "EQR"}] and days["2027-02-02"]["tbd"] == []
    assert days["2026-07-22"]["amc"] == [{"sym": "AVB", "eps_act": 2.9}]


def test_the_route_says_why_and_shows_no_next_report(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.routers import fundamentals as fund_route
    from api.services import earnings_intel, ticker_search_index as tsi
    monkeypatch.setattr(tsi, "fund_not_applicable", lambda s, why: None)
    monkeypatch.setattr(tsi, "instrument_type", lambda s: "stock")
    monkeypatch.setattr(earnings_intel, "get_earnings", lambda s: {
        "ticker": s, "quarters": [{"label": "FY2026 Q2"}], "estimates": [{"label": "FY2026 Q4"}],
        "next_report_date": "2027-02-02", "summary": {}})
    _held_avb()
    app = FastAPI()
    app.include_router(fund_route.router)
    c = TestClient(app)
    d = c.get("/api/earnings-intel/AVB").json()
    assert d["not_applicable"] == eg.DEREGISTERED and d["estimates"] == [] and d["next_report_date"] is None
    assert d["quarters"] == [{"label": "FY2026 Q2"}]
    assert "not_applicable" not in c.get("/api/earnings-intel/EQR").json()


def test_the_pack_answers_as_the_route_does(monkeypatch):
    from api.services import earnings_intel as ei, earnings_pack as ep, ticker_search_index as tsi
    monkeypatch.setattr(tsi, "is_fund", lambda s: s == "GLD")
    monkeypatch.setattr(ep, "defects", lambda p: [])
    _held_avb()
    rec = {"quarters": [{"label": "FY2026 Q2"}], "estimates": [{"label": "FY2026 Q4"}], "next_report_date": "2027-02-02"}
    for s in ("AVB", "GLD", "EQR"):
        eg.snap_store.put(ei._KIND, s, rec, 9e6)
    got = dict(ep.collect(["AVB", "GLD", "EQR"], {}))
    assert set(got) == {"AVB", "EQR"}                                  # a fund asks the server, which says so
    assert got["AVB"]["not_applicable"] == eg.DEREGISTERED and got["AVB"]["estimates"] == []
    assert got["EQR"] == rec


def test_coverage_counts_it_apart_from_the_gaps(monkeypatch):
    from api.services import earnings_coverage as ec, ticker_search_index as tsi
    monkeypatch.setattr(tsi, "is_fund", lambda s: s == "GLD")
    _held_avb()
    old = {"quarters": [{"label": "FY2026 Q2", "reported": True, "report_date": "2026-07-22",
                         "eps_actual": 2.9, "revenue_actual": 7e8}], "estimates": []}
    t = ec.report(["AVB", "GLD", "OLD"], {"AVB": old, "GLD": old, "OLD": old}, {}, TODAY,
                  lookup=lambda cik: [], tickers={})
    listed = ec.current()["report"]["companies_listed"]
    assert listed["AVB"] == {"state": "not_applicable", "why": ["no table: stopped reporting (deregistered)"]}
    assert listed["GLD"] == {"state": "not_applicable", "why": ["no table: a fund or trust"]}
    assert listed["OLD"]["state"] != "not_applicable"                # a company that reports is judged as one
    assert t["not_applicable"] == 2


def test_the_night_asks_only_about_stale_records(monkeypatch):
    from api.services import earnings_bare as eb, earnings_calendar_estimates as ece, earnings_half
    from api.services import earnings_intel as ei, earnings_pack as ep, earnings_press, earnings_sec
    monkeypatch.setattr(earnings_sec, "refresh", lambda: {"skipped": True})
    monkeypatch.setattr(earnings_press, "refresh", lambda *a, **k: {})
    monkeypatch.setattr(earnings_half, "refresh", lambda *a, **k: {})
    monkeypatch.setattr(ece, "refresh", lambda: {"skipped": True})
    monkeypatch.setattr(ece, "ask_each", lambda syms: {"asked": 0})
    monkeypatch.setattr(ep, "_foreign_in_background", lambda: False)
    monkeypatch.setattr(eb, "refresh", lambda syms: {})
    monkeypatch.setattr(ep, "universe", lambda: ["AVB", "EQR", "NONE"])
    recent = (date.today().replace(day=1)).isoformat()
    eg.snap_store.put(ei._KIND, "AVB", {"quarters": [{"reported": True, "report_date": "2025-07-22"}]}, 9e6)
    eg.snap_store.put(ei._KIND, "EQR", {"quarters": [{"reported": True, "report_date": recent}]}, 9e6)
    seen = []
    monkeypatch.setattr(eg, "refresh", lambda syms, today=None: seen.extend(syms) or {})
    ep._check_sources()
    assert seen == ["AVB"]


def test_both_calendar_builds_drop_it():
    tree = ast.parse((ROOT / "api" / "routers" / "calendar.py").read_text(encoding="utf-8"))
    callers = {fn.name for fn in ast.walk(tree) if isinstance(fn, ast.FunctionDef)
               for n in ast.walk(fn) if isinstance(n, ast.Call) and getattr(n.func, "id", "") == "_prune_stopped"}
    assert len(callers) == 2, callers


# ── an estimate that arrives the same day as the record ────────────────────────────────────
def test_a_young_record_is_rebuilt_the_night_its_consensus_arrives(monkeypatch):
    from api.services import earnings_calendar_estimates as ece, earnings_intel as ei, earnings_pack as ep
    monkeypatch.setattr(ep, "_sources_newer", lambda s, a: False)
    monkeypatch.setattr(ep, "_unshowable", lambda p: False)
    now = time.time()
    eg.snap_store.put(ei._KIND, "ARGX", {"quarters": [{"report_date": "2026-10-22"}], "estimates": []}, 9e6,
                      now=now - 10 * 3600)                              # built this morning
    assert ep._due("ARGX", TODAY) is None
    eg.snap_store.put(ece._KIND, "ARGX", {"date": "2027-02-25", "eps": 7.54}, 9e6, now=now - 3600)
    assert ep._due("ARGX", TODAY) == 1.3
    eg.snap_store.put(ei._KIND, "ARGX", {"quarters": [{"report_date": "2026-10-22"}], "estimates": []}, 9e6)
    assert ep._due("ARGX", TODAY) is None                              # rebuilt after it: asked once


def test_a_ticker_the_sec_still_lists_is_not_renamed():
    # OMSW: the current list maps it to Ohmyswift, whose submissions name OMH
    s = subs([("10-Q", "2026-11-05")], "Ohmyswift Ltd", ["OMH"])
    assert eg.stopped(s, "OMSW") == {"kind": eg.RENAMED, "now": "OMH", "name": "Ohmyswift Ltd"}
    assert eg.stopped(s, "OMSW", listed=True) is None
    sec = Sec({"OMSW": 1944902}, {1944902: s})
    eg.refresh(["OMSW"], today=TODAY, client=sec)
    assert eg.held("OMSW") is None
