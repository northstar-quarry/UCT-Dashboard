"""A company with no earnings table says why (earnings_bare): a SPAC, a fund, a foreign filer, a new listing."""
from __future__ import annotations

from datetime import date

import pytest

from api.services import earnings_bare as eb
from api.services import earnings_coverage as ec

TODAY = date(2026, 12, 17)


@pytest.fixture(autouse=True)
def disk(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))


def subs(name="Acme Corp", sic="3570", forms=(("10-Q", "2026-11-12"), ("10-K", "2026-03-01"), ("10-Q", "2025-11-12"),
                                               ("10-Q", "2025-08-12"), ("10-Q", "2025-05-12"), ("S-1", "2019-01-01"))):
    return {"name": name, "sic": sic,
            "filings": {"recent": {"form": [f for f, _ in forms], "filingDate": [d for _, d in forms]}}}


# ── the kind, from the submissions (cases measured on 2026-12-17) ────────────────────────────
@pytest.mark.parametrize("s, kind", [
    (subs("Lafayette Digital Acquisition Corp. I", "6770"), eb.BLANK_CHECK),                  # ZKP: SIC 6770
    (subs("ACP Holdings Acquisition Corp.", "7373", (("10-Q", "2026-11-17"), ("10-Q", "2026-08-01"))), eb.BLANK_CHECK),
    (subs("ARC Group Acquisition I Corp.", "6153", (("10-Q", "2026-11-12"),)), eb.BLANK_CHECK),  # a numeral in the name
    (subs("Osprey Bitcoin Trust", "6221"), eb.FUND),                                            # a commodity trust
    (subs("FS Specialty Lending Fund", "", (("N-CSR", "2026-09-01"), ("N-PORT", "2026-10-01"))), eb.FUND),
    (subs("C1 Fund Inc.", "", (("8-K", "2026-09-01"),)), eb.FUND),
    (subs("Chilwa Minerals Ltd", "1000", (("6-K", "2026-11-01"), ("20-F", "2026-04-01"))), eb.FOREIGN),
    # a company that merged with a SPAC can keep the blank-check code: its 6-Ks make it foreign (VRXA)
    (subs("Veraxa Biotech AG", "6770", (("6-K", "2026-12-16"), ("20-F", "2026-05-01"))), eb.FOREIGN),
    (subs("Talawar Tx Inc.", "2836", (("10-Q", "2026-12-15"), ("S-1", "2026-06-29"))), eb.NEW),
    (subs("ACE Green Holdings, Inc.", "4955"), eb.NOTHING),                                      # years of filings
])
def test_the_kind_is_read_from_what_the_company_files(s, kind):
    assert eb.classify(s, TODAY) == kind


def test_an_acquisition_corp_with_years_of_reports_is_not_called_a_spac():
    forms = tuple(("10-Q", f"20{20 + i // 4}-0{1 + i % 4}-15") for i in range(12))
    assert eb.classify(subs("Old Acquisition Corp", "3570", forms), TODAY) != eb.BLANK_CHECK


def test_the_sentences_a_member_reads():
    assert eb.reason("ZKP", eb.BLANK_CHECK).startswith("ZKP is a blank-check company (SPAC)")
    assert "fund or trust" in eb.reason("OBTC", eb.FUND)
    plain = eb.reason("CHWM", eb.FOREIGN)
    assert "foreign company" in plain and "latest results" not in plain
    told = eb.reason("TGE", eb.FOREIGN, {"period_end": "2026-06-30", "filed": "2026-09-30"})
    assert told.endswith("for the six months to Jun 30, 2026, were filed Sep 30, 2026.")
    assert "listed recently" in eb.reason("TLWR", eb.NEW)
    assert "no earnings per share or sales" in eb.reason("AGXI", eb.NOTHING)


# ── the nightly read ─────────────────────────────────────────────────────────────────────────
class Client:
    DATA = "https://data"

    def __init__(self, by_cik):
        self.by_cik, self.asked = by_cik, []

    def company_tickers(self):
        return {"ZKP": 1, "CHWM": 2, "OLD": 3}

    def get_json(self, url):
        cik = int(url.rsplit("CIK", 1)[1][:10])
        self.asked.append(cik)
        return self.by_cik[cik]


def test_refresh_keeps_each_kind_and_reads_a_company_once_a_fortnight(monkeypatch):
    from api.services import earnings_half
    monkeypatch.setattr(earnings_half, "find", lambda client, cik, after, last: {
        "period_end": "2026-06-30", "filed": "2026-10-15", "url": "https://sec/x.htm", "revenue": None, "eps": None,
        "months": 6} if cik == 2 else None)
    c = Client({1: subs("Lafayette Digital Acquisition Corp. I", "6770"),
                2: subs("Chilwa Minerals Ltd", "1000", (("6-K", "2026-11-01"),))})
    r = eb.refresh(["ZKP", "CHWM", "NOSEC"], today=TODAY, client=c)
    assert r["read"] == 2 and r["kinds"] == {eb.BLANK_CHECK: 1, eb.FOREIGN: 1}
    assert eb.held("ZKP")["kind"] == eb.BLANK_CHECK and eb.held("NOSEC") is None
    assert eb.held("CHWM")["release"]["url"] == "https://sec/x.htm"
    eb.refresh(["ZKP", "CHWM"], today=TODAY, client=c)
    assert c.asked == [1, 2]                                   # read lately: not asked again


def test_one_company_that_cannot_be_read_never_stops_the_rest():
    c = Client({2: subs("Chilwa Minerals Ltd", "1000", (("6-K", "2026-11-01"),))})
    r = eb.refresh(["ZKP", "CHWM"], today=TODAY, client=c)
    assert r["errors"] == 1 and r["read"] == 1


# ── the page: an empty answer says why; a figure is never relabelled ─────────────────────────
def test_an_empty_answer_says_why_with_its_release():
    eb.snap_store.put(eb._KIND, "CHWM", {"kind": eb.FOREIGN, "reason": "CHWM is a foreign company.",
                                         "release": {"period_end": "2026-06-30", "filed": "2026-10-15",
                                                     "url": "https://sec/x.htm"}}, 999)
    out = eb.explain({"ticker": "CHWM", "quarters": [], "estimates": []}, "CHWM")
    assert out["not_applicable"] == eb.FOREIGN and out["reason"] == "CHWM is a foreign company."
    assert out["release"] == {"period_end": "2026-06-30", "filed": "2026-10-15", "url": "https://sec/x.htm"}
    assert eb.explain({"quarters": [{"label": "FY2026 Q3"}], "estimates": []}, "CHWM") is None
    assert eb.explain({"quarters": [], "estimates": [{"label": "FY2027 Q1"}]}, "CHWM") is None
    assert eb.explain({"quarters": [], "estimates": []}, "UNREAD") is None


def test_the_route_says_why_for_a_company_with_nothing(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.routers import fundamentals as fund_route
    from api.services import earnings_intel, ticker_search_index as tsi
    monkeypatch.setattr(tsi, "fund_not_applicable", lambda s, why: None)
    monkeypatch.setattr(tsi, "instrument_type", lambda s: "stock")
    monkeypatch.setattr(earnings_intel, "get_earnings",
                        lambda s: {"ticker": s, "quarters": [1] if s == "ACME" else [], "estimates": []})
    eb.snap_store.put(eb._KIND, "ZKP", {"kind": eb.BLANK_CHECK, "reason": "ZKP is a blank-check company."}, 999)
    eb.snap_store.put(eb._KIND, "ACME", {"kind": eb.NOTHING, "reason": "no"}, 999)
    app = FastAPI()
    app.include_router(fund_route.router)
    c = TestClient(app)
    d = c.get("/api/earnings-intel/ZKP").json()
    assert d["not_applicable"] == eb.BLANK_CHECK and d["reason"] == "ZKP is a blank-check company."
    assert "not_applicable" not in c.get("/api/earnings-intel/ACME").json()


# ── the coverage report: a SPAC or a fund is not a gap; the rest are named ───────────────────
def test_coverage_names_a_company_with_no_record_by_its_kind():
    assert ec.judge(None, None, TODAY, {"kind": eb.BLANK_CHECK}) == (
        "not_applicable", ["no table: a blank-check company (SPAC)"])
    assert ec.judge(None, None, TODAY, {"kind": eb.FUND})[0] == "not_applicable"
    assert ec.judge(None, None, TODAY, {"kind": eb.NEW}) == ("noted", ["no table: listed recently, nothing reported yet"])
    assert ec.judge(None, None, TODAY, {"kind": eb.FOREIGN}) == (
        "missing", ["no table: a foreign filer, results only in its releases"])
    assert ec.judge(None, None, TODAY, {"kind": eb.NOTHING})[0] == "missing"
    assert ec.judge(None, None, TODAY) == ("missing", ["no record built yet"])
    assert ec.judge(None, ["one quarter twice"], TODAY, {"kind": eb.BLANK_CHECK}) == (
        "missing", ["held out: one quarter twice"])


def test_the_report_counts_spacs_and_funds_apart_from_the_share_shown():
    eb.snap_store.put(eb._KIND, "SPAC", {"kind": eb.BLANK_CHECK, "reason": "x"}, 999)
    eb.snap_store.put(eb._KIND, "FRGN", {"kind": eb.FOREIGN, "reason": "x"}, 999)
    shown = {"A": {"estimates": ["e"], "quarters": [
        {"reported": True, "label": f"FY{2026 - i // 4} Q{4 - i % 4}", "eps_actual": 1.0, "revenue_actual": 1e9,
         "report_date": date.fromordinal(TODAY.toordinal() - 30 - 91 * i).isoformat()} for i in range(12)]}}
    t = ec.report(["A", "SPAC", "FRGN"], shown, {}, TODAY, tickers={})
    assert (t["companies"], t["complete"], t["not_applicable"], t["missing"]) == (3, 1, 1, 1)
    assert t["shown_pct"] == 50.0                       # of the two that are companies with results to show
    listed = ec.current()["report"]["companies_listed"]
    assert listed["SPAC"]["state"] == "not_applicable" and listed["FRGN"]["state"] == "missing"


def test_the_night_reads_why_only_for_companies_with_no_record(monkeypatch):
    from api.services import earnings_calendar_estimates as ece, earnings_half, earnings_intel as ei
    from api.services import earnings_pack as ep, earnings_press, earnings_sec
    monkeypatch.setattr(earnings_sec, "refresh", lambda: {"skipped": True})
    monkeypatch.setattr(earnings_press, "refresh", lambda *a, **k: {})
    monkeypatch.setattr(earnings_half, "refresh", lambda *a, **k: {})
    monkeypatch.setattr(ece, "refresh", lambda: {"skipped": True})
    monkeypatch.setattr(ece, "ask_each", lambda syms: {"asked": 0})
    monkeypatch.setattr(ep, "_foreign_in_background", lambda: False)
    monkeypatch.setattr(ep, "universe", lambda: ["HELD", "NONE"])
    eb.snap_store.put(ei._KIND, "HELD", {"quarters": [1], "estimates": []}, 9e6)
    seen = []
    monkeypatch.setattr(eb, "refresh", lambda syms: seen.extend(syms) or {})
    ep._check_sources()
    assert seen == ["NONE"]


def test_nothing_to_read_asks_the_sec_nothing():
    class Refuses:
        def company_tickers(self):
            raise AssertionError("asked the SEC with nothing to read")
    assert eb.refresh([], today=TODAY, client=Refuses())["read"] == 0
