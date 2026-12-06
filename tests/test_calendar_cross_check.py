"""Rails for the calendar's second-source cross-check and the official-schedule backfill.

Every provider is faked; nothing here reaches a network. The W49 case (CPI Thursday
2026-12-10, FMP holding Continuing Jobless Claims beside the CPI rows) is the
fixture the backfill and the FMP-cap rails are built on.
"""
from __future__ import annotations

from datetime import date
from unittest import mock

import pytest

from api.services import calendar_cross_check as xc
from api.services import econ_release_schedule as ers
from api.services import econ_calendar_fmp as fmp
from api.services import provider_errors as pe
from api.services.calendar_week_poster import curate_econ_day

MON = date(2026, 12, 7)
TUE, WED, THU, FRI = "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"


def _day(**buckets):
    d = {"bmo": [], "amc": [], "tbd": [], "econ": [], "fed": []}
    d.update(buckets)
    return d


def _week(**by_day):
    days = {f"2026-12-{7 + i:02d}": _day() for i in range(5)}
    for ds, d in by_day.items():
        days[ds] = d
    return days


def _ev(event, time="8:30 AM", **kw):
    return {"time": time, "event": event, "estimate": kw.pop("estimate", "1"),
            "prior": kw.pop("prior", "1"), "is_key": kw.pop("is_key", False), **kw}


@pytest.fixture
def seams(monkeypatch):
    """Every provider seam, faked; a test overrides the one it is about."""
    state = {
        "payload": {"days": _week(), "source": "range_finnhub"},
        "fmp": {},              # ds -> rows (missing ds -> [] i.e. answered, empty)
        "fmp_down": set(),      # ds that do not answer
        "finnhub": [],
        "metrics": {},
        "caps": {},
        "schedule": {"families": {}, "unreachable": []},
    }
    monkeypatch.setattr(xc, "_load_payload", lambda monday: state["payload"])
    monkeypatch.setattr(xc, "_cap_universe", lambda: set())
    monkeypatch.setattr(xc, "_fmp_day", lambda d: None if d.isoformat() in state["fmp_down"]
                        else state["fmp"].get(d.isoformat(), []))
    monkeypatch.setattr(xc, "_finnhub_week", lambda a, b: state["finnhub"])
    monkeypatch.setattr(xc, "_day_metrics", lambda ds: state["metrics"].get(ds))
    monkeypatch.setattr(xc, "_finviz_caps", lambda syms: {s: c for s, c in state["caps"].items() if s in syms})
    monkeypatch.setattr(xc, "_official_schedule", lambda a, b: state["schedule"])
    return state


def _run(state):
    return xc.cross_check(MON.isoformat(), use_cache=False)


def _kinds(res, scope):
    return [(f["kind"], f.get("sym") or f.get("release"), f["day"]) for f in res[scope]["findings"]]


# ── earnings ─────────────────────────────────────────────────────────────────

def test_a_date_FMP_disagrees_with_is_a_date_differs_finding(seams):
    seams["payload"]["days"] = _week(**{TUE: _day(bmo=[{"sym": "AZO"}])})
    seams["fmp"] = {THU: [{"symbol": "AZO", "date": THU}]}
    res = _run(seams)
    f = res["earnings"]["findings"]
    assert [(x["kind"], x["sym"], x["day"], x["theirs"]["day"]) for x in f] == [
        ("date_differs", "AZO", TUE, THU)]
    assert f[0]["text"] == "AZO: we show Tue Dec 8 before the open; FMP has Thu Dec 10."
    assert res["earnings"]["checked"] == 1


def test_agreeing_sources_produce_no_finding(seams):
    seams["payload"]["days"] = _week(**{TUE: _day(amc=[{"sym": "LULU"}])})
    seams["fmp"] = {TUE: [{"symbol": "LULU", "date": TUE}]}
    seams["finnhub"] = [{"symbol": "LULU", "date": TUE, "hour": "amc"}]
    res = _run(seams)
    assert res["earnings"]["findings"] == []
    assert res["unreachable"] == []


def test_a_session_Finnhub_disagrees_with_is_a_session_finding_only_when_both_are_known(seams):
    seams["payload"]["days"] = _week(**{TUE: _day(amc=[{"sym": "LULU"}], tbd=[{"sym": "UNK"}])})
    seams["fmp"] = {TUE: [{"symbol": "LULU", "date": TUE}, {"symbol": "UNK", "date": TUE}]}
    seams["finnhub"] = [{"symbol": "LULU", "date": TUE, "hour": "bmo"},
                        {"symbol": "UNK", "date": TUE, "hour": "amc"}]   # ours unknown: no finding
    res = _run(seams)
    assert _kinds(res, "earnings") == [("session_differs", "LULU", TUE)]
    assert "Finnhub has it before the open" in res["earnings"]["findings"][0]["text"]


def test_a_name_FMP_lacks_is_reported_only_at_meaningful_size(seams):
    seams["payload"]["days"] = _week(**{WED: _day(amc=[{"sym": "BIGCO"}, {"sym": "TINY"},
                                                       {"sym": "LIQUID"}, {"sym": "NOSIZE"}])})
    seams["metrics"] = {WED: {"BIGCO": {"mc_b": 5.0}, "TINY": {"mc_b": 0.4, "price": 2, "avg_vol": 1000},
                              "LIQUID": {"mc_b": None, "price": 50, "avg_vol": 1_000_000}}}
    res = _run(seams)
    assert sorted(_kinds(res, "earnings")) == [("absent_from_second_source", "BIGCO", WED),
                                               ("absent_from_second_source", "LIQUID", WED)]
    assert res["earnings"]["stats"]["size_unknown"] == 1


def test_a_day_FMP_did_not_answer_is_unreachable_never_absent(seams):
    seams["payload"]["days"] = _week(**{WED: _day(amc=[{"sym": "BIGCO"}])})
    seams["metrics"] = {WED: {"BIGCO": {"mc_b": 50.0}}}
    seams["fmp_down"] = {WED}
    res = _run(seams)
    assert res["earnings"]["findings"] == []
    assert any(u["source"] == "FMP earnings calendar" and "Wed Dec 9" in u["reason"]
               for u in res["unreachable"])


def test_a_big_FMP_reporter_missing_from_ours_is_a_finding(seams):
    seams["fmp"] = {WED: [{"symbol": "ORCL", "date": WED}, {"symbol": "SMALL", "date": WED}],
                    "2026-12-15": [{"symbol": "NEXTWK", "date": "2026-12-15"}]}
    seams["caps"] = {"ORCL": 450.0, "SMALL": 3.0, "NEXTWK": 900.0}
    res = _run(seams)
    assert _kinds(res, "earnings") == [("big_reporter_missing", "ORCL", WED)]
    assert res["earnings"]["findings"][0]["text"] == (
        "FMP has ORCL ($450B market cap) reporting Wed Dec 9; it is not on our calendar this week.")


# ── econ ─────────────────────────────────────────────────────────────────────

def _sched(**fams):
    return {"families": {k: {"dates": v, "source": "fred"} for k, v in fams.items()},
            "unreachable": []}


def test_econ_missing_day_mismatch_and_FOMC_findings(seams):
    seams["payload"]["days"] = _week(**{
        THU: _day(econ=[_ev("Core Inflation Rate YoY (Nov)"), _ev("Continuing Jobless Claims (Nov/28)"),
                        _ev("PPI MoM (Nov)")]),
    })
    seams["schedule"] = _sched(cpi=[THU], claims=["2026-12-03", THU], ppi=[FRI], fomc=[WED])
    res = _run(seams)
    assert sorted(_kinds(res, "econ")) == sorted([
        ("release_missing", "Initial Jobless Claims", THU),
        ("release_day_mismatch", "PPI", FRI),
        ("release_missing", "FOMC rate decision", WED),
    ])
    assert res["econ"]["checked"] == 4
    mm = [f for f in res["econ"]["findings"] if f["kind"] == "release_day_mismatch"][0]
    assert mm["text"] == "PPI: the official schedule has it Fri Dec 11; we list it Thu Dec 10."


def test_econ_a_release_on_a_week_the_schedule_has_none_is_unscheduled(seams):
    seams["payload"]["days"] = _week(**{TUE: _day(econ=[_ev("JOLTs Job Openings (Oct)", "10:00 AM")])})
    seams["schedule"] = _sched(jolts=["2026-12-01"])
    res = _run(seams)
    assert _kinds(res, "econ") == [("release_unscheduled", "JOLTS job openings", TUE)]
    assert "nearest: Tue Dec 1" in res["econ"]["findings"][0]["text"]


def test_econ_a_backfilled_row_is_not_counted_as_ours_and_the_finding_says_so(seams):
    seams["payload"]["days"] = _week(**{THU: _day(econ=[
        _ev("Initial Jobless Claims", estimate=None, prior=None, source="fred-schedule")])})
    seams["schedule"] = _sched(claims=[THU])
    res = _run(seams)
    f = res["econ"]["findings"]
    assert [(x["kind"], x["backfilled"]) for x in f] == [("release_missing", True)]
    assert "now shows it from the official schedule" in f[0]["text"]


def test_econ_a_holiday_week_the_rule_cannot_date_is_skipped_not_judged(seams):
    seams["payload"]["days"] = _week(**{WED: _day(econ=[_ev("Initial Jobless Claims")])})
    seams["schedule"] = {"families": {"claims": {"dates": [], "source": "dol_claims_rule",
                                                 "uncertain": [WED]}}, "unreachable": []}
    res = _run(seams)
    assert res["econ"]["findings"] == [] and res["econ"]["checked"] == 0
    assert any("holiday week" in u["reason"] for u in res["unreachable"])


# ── never raises ─────────────────────────────────────────────────────────────

def test_the_endpoint_never_raises_with_every_provider_down(monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("provider down")
    for name in ("_load_payload", "_cap_universe", "_fmp_day", "_finnhub_week",
                 "_day_metrics", "_finviz_caps", "_official_schedule"):
        monkeypatch.setattr(xc, name, boom)
    from api.routers.calendar import get_calendar_cross_check
    from api.services.cache import cache
    cache.invalidate("calendar_cross_check::2026-12-07")
    res = get_calendar_cross_check(week="2026-12-09")
    assert set(res) == {"week_start", "checked_at", "earnings", "econ", "sources", "unreachable"}
    assert res["week_start"] == "2026-12-07"
    assert res["earnings"]["findings"] == [] and res["econ"]["findings"] == []
    assert res["unreachable"], "a provider outage must be named, never read as clean"


def test_every_provider_down_with_a_payload_still_names_each_outage(seams, monkeypatch):
    seams["payload"]["days"] = _week(**{TUE: _day(bmo=[{"sym": "AZO"}])})
    seams["fmp_down"] = {f"2026-12-{d:02d}" for d in range(4, 15)}
    seams["finnhub"] = None
    seams["schedule"] = {"families": {}, "unreachable": [
        {"source": "FRED release calendar", "scope": "econ", "reason": "down"}]}
    res = _run(seams)
    srcs = {u["source"] for u in res["unreachable"]}
    assert {"FMP earnings calendar", "Finnhub earnings calendar", "FRED release calendar"} <= srcs
    assert res["earnings"]["findings"] == [] and res["econ"]["findings"] == []


# ── the official schedule ────────────────────────────────────────────────────

@pytest.fixture
def no_network(monkeypatch):
    ers.clear_cache()
    monkeypatch.setattr(ers, "_bea_doc", mock.Mock(side_effect=RuntimeError("HTTP 503")))
    monkeypatch.setattr(ers, "_census_doc", mock.Mock(side_effect=RuntimeError("HTTP 503")))
    yield
    ers.clear_cache()


def test_FRED_ids_are_checked_against_the_names_FRED_returns(monkeypatch, no_network):
    monkeypatch.setattr(ers, "_fred_key", lambda: "k")
    monkeypatch.setattr(ers, "_fred_permitted", lambda: (True, "ok"))
    rows = [{"release_id": 180, "release_name": "Unemployment Insurance Weekly Claims Report", "date": THU},
            {"release_id": 10, "release_name": "Something Renamed", "date": THU},
            {"release_id": 50, "release_name": "Employment Situation", "date": "2026-12-04"}]
    monkeypatch.setattr(ers, "fetch_fred_release_dates", lambda a, b: rows)
    s = ers.official_schedule(MON, date(2026, 12, 11))
    fam = s["families"]
    assert fam["claims"] == {"dates": [THU], "source": "fred"}
    assert fam["empsit"]["dates"] == ["2026-12-04"]
    # CPI's id failed its name check: FRED's dates are not used; the BLS file answers instead.
    assert fam["cpi"]["source"] == "bls_2026" and THU in fam["cpi"]["dates"]
    assert any("FRED release 10" == u["source"] for u in s["unreachable"])
    assert fam["fomc"]["dates"] == [WED]
    # BEA / Census down and FRED answered GDP/PCE/retail with no dates: FRED stands.
    assert fam["gdp"]["dates"] == [] and fam["gdp"]["source"] == "fred"


def test_without_a_FRED_key_the_agency_calendars_answer_and_outages_are_named(monkeypatch, no_network):
    monkeypatch.setattr(ers, "_fred_key", lambda: None)
    s = ers.official_schedule(MON, date(2026, 12, 11))
    fam = s["families"]
    assert fam["claims"]["dates"][1:2] == [THU] and fam["claims"]["source"] == "dol_claims_rule"
    assert fam["cpi"]["dates"] == [THU]
    assert {"gdp", "pio", "retail"}.isdisjoint(fam)          # their sources are down
    srcs = [u["source"] for u in s["unreachable"]]
    assert "FRED release calendar" in srcs and "BEA release_dates.json" in srcs


def test_a_FRED_failure_never_carries_the_key(monkeypatch, no_network):
    # A FAKE value, assembled at run time so no key-shaped literal sits in the repo.
    fake = "-".join(["fake", "fred", "value", "for", "test"])
    monkeypatch.setenv("FRED_API_KEY", fake)
    monkeypatch.setattr(ers, "_fred_permitted", lambda: (True, "ok"))
    resp = mock.Mock(status_code=403, content=(fake + " is not valid").encode())
    with mock.patch("requests.get", return_value=resp) as got:
        s = ers.official_schedule(MON, date(2026, 12, 11))
    assert got.called, "the FRED leg must have been asked"
    text = repr(s)
    assert fake not in text
    assert any(u["source"] == "FRED release calendar" and "403" in u["reason"] for u in s["unreachable"])


def test_release_family_tells_the_initial_claims_print_from_its_neighbours():
    f = ers.release_family
    assert f("Initial Jobless Claims (Dec/05)") == "claims"
    assert f("Unemployment Claims") == "claims"
    assert f("Continuing Jobless Claims (Nov/28)") is None
    assert f("Jobless Claims 4-Week Average (Dec/05)") is None
    assert f("Core Inflation Rate YoY (Nov)") == "cpi"
    assert f("Cleveland CPI MoM (Nov)") is None
    assert f("Nonfarm Productivity QoQ (Q3)") is None
    assert f("Non Farm Payrolls (Nov)") == "empsit"
    assert f("Core PCE Prices QoQ Adv") is None
    assert f("Fed Interest Rate Decision") == "fomc"
    assert f("FOMC Economic Projections") is None


# ── the backfill ─────────────────────────────────────────────────────────────

def _cpi_thursday(*extra):
    return _week(**{THU: _day(econ=[
        _ev("Core Inflation Rate YoY (Nov)", is_key=False),
        _ev("Continuing Jobless Claims (Nov/28)"),
        _ev("Cleveland CPI MoM (Nov)", "11:00 AM", is_key=True),
        *extra,
    ])})


@pytest.fixture
def backfill_on(monkeypatch):
    monkeypatch.setenv(ers.BACKFILL_FLAG, "1")


def test_backfill_adds_Initial_Jobless_Claims_to_a_CPI_Thursday_that_lacks_it(backfill_on):
    days = _cpi_thursday()
    added = ers.backfill_rows(days, MON.isoformat(), FRI,
                              schedule=_sched(cpi=[THU], claims=[THU]))
    assert added == [{"day": THU, "family": "claims", "event": "Initial Jobless Claims",
                      "source": "fred-schedule"}]
    rows = days[THU]["econ"]
    new = [r for r in rows if r["event"] == "Initial Jobless Claims"]
    assert new == [{"time": "8:30 AM", "event": "Initial Jobless Claims", "estimate": None,
                    "prior": None, "actual": None, "is_key": False, "source": "fred-schedule",
                    "schedule_source": ers.SOURCE_LABELS["fred"]}]
    # CPI was held by FMP under another name: never a second CPI row.
    assert sum(1 for r in rows if ers.release_family(r["event"]) == "cpi") == 1
    # clock order kept: the 8:30 rows before the 11:00 one
    assert rows[-1]["event"] == "Cleveland CPI MoM (Nov)"


def test_backfill_does_not_duplicate_when_FMP_has_the_release(backfill_on):
    days = _cpi_thursday(_ev("Initial Jobless Claims (Dec/05)"))
    assert ers.backfill_rows(days, MON.isoformat(), FRI, schedule=_sched(claims=[THU])) == []
    # …nor when only FMP's full cover holds it (an impact-filtered row)…
    days = _cpi_thursday()
    assert ers.backfill_rows(days, MON.isoformat(), FRI, cover={THU: ["Initial Jobless Claims"]},
                             schedule=_sched(claims=[THU])) == []
    # …nor when FMP has it on ANOTHER day of the week (a finding, not a second row).
    days = _week(**{WED: _day(econ=[_ev("Initial Jobless Claims")])})
    assert ers.backfill_rows(days, MON.isoformat(), FRI, schedule=_sched(claims=[THU])) == []


def test_backfill_FOMC_and_a_key_release_carry_their_time_and_key(backfill_on):
    days = _week()
    ers.backfill_rows(days, MON.isoformat(), FRI,
                      schedule={"families": {"fomc": {"dates": [WED], "source": "fomc_calendar"},
                                             "cpi": {"dates": [THU], "source": "bls_2026"}}})
    fomc = days[WED]["econ"][0]
    cpi = days[THU]["econ"][0]
    assert (fomc["event"], fomc["time"], fomc["is_key"], fomc["source"]) == (
        "Fed Interest Rate Decision", "2:00 PM", True, "fomc-schedule")
    assert (cpi["event"], cpi["time"], cpi["is_key"], cpi["source"]) == (
        "CPI", "8:30 AM", True, "agency-schedule")


def test_backfill_is_off_switchable(monkeypatch):
    monkeypatch.setenv(ers.BACKFILL_FLAG, "0")
    days = _cpi_thursday()
    assert ers.backfill_rows(days, MON.isoformat(), FRI, schedule=_sched(claims=[THU])) == []
    assert not any(r["event"].startswith("Initial") for r in days[THU]["econ"])


def test_the_calendar_econ_merge_runs_the_backfill(backfill_on, monkeypatch):
    from api.routers import calendar as cal
    fmp_rows = {THU: [dict(_ev("Core Inflation Rate YoY (Nov)"), is_fed=False),
                      dict(_ev("Continuing Jobless Claims (Nov/28)"), is_fed=False)]}
    monkeypatch.setattr(fmp, "fetch_us_econ_week_with_cover",
                        lambda a, b: (fmp_rows, {"vendor": "fmp"},
                                      {THU: ["Core Inflation Rate YoY (Nov)", "Continuing Jobless Claims (Nov/28)"]}))
    monkeypatch.setattr(cal, "_fetch_ff_events", lambda *a, **k: {})
    monkeypatch.setattr(ers, "official_schedule", lambda a, b: _sched(cpi=[THU], claims=[THU]))
    days = {f"2026-12-{7 + i:02d}": _day() for i in range(5)}
    cal._curate_econ_events(MON.isoformat(), FRI, days)
    assert [r["event"] for r in days[THU]["econ"]].count("Initial Jobless Claims") == 1


# ── the card keeps a backfilled release ──────────────────────────────────────

def test_the_card_keeps_a_backfilled_key_release_and_initial_claims_under_its_cap():
    events = [
        {"time": "8:30 AM", "event": f"Ordinary Print {i}", "is_key": False, "is_fed": False}
        for i in range(4)
    ] + [
        {"time": "8:30 AM", "event": "Continuing Jobless Claims (Nov/28)", "is_key": False, "is_fed": False},
        {"time": "8:30 AM", "event": "Initial Jobless Claims", "is_key": False, "is_fed": False},
        {"time": "8:30 AM", "event": "CPI", "is_key": True, "is_fed": False},
    ]
    shown = [e["event"] for e in curate_econ_day(events, 2)[:2]]
    assert shown == ["CPI", "Initial Jobless Claims"]


# ── the FMP leg: the cap never cuts a headline release FMP holds ─────────────

def _fmp_row(event, impact="High", est=1.0, prev=2.0, when="2026-12-10 13:30:00"):
    return {"event": event, "date": when, "impact": impact, "country": "US",
            "estimate": est, "previous": prev}


def test_the_FMP_per_day_cap_keeps_the_rates_and_initial_claims_over_CPI_index_levels():
    # W49's Thursday, in an order that puts the headline rows LAST in FMP's feed.
    rows = [
        _fmp_row("CPI s.a (Nov)", est=337.8, prev=337.476),
        _fmp_row("Core CPI (Nov)", est=340.6, prev=339.9),
        _fmp_row("CPI (Nov)", est=336.4, prev=337.51),
        _fmp_row("Continuing Jobless Claims (Nov/28)"),
        _fmp_row("Jobless Claims 4-Week Average (Dec/05)"),
        _fmp_row("Real Earnings MoM (Nov)", impact="Medium"),
        _fmp_row("Core Inflation Rate YoY (Nov)"),
        _fmp_row("Inflation Rate YoY (Nov)"),
        _fmp_row("Core Inflation Rate MoM (Nov)"),
        _fmp_row("Inflation Rate MoM (Nov)"),
        _fmp_row("Initial Jobless Claims (Dec/05)"),
        _fmp_row("Cleveland CPI MoM (Nov)", when="2026-12-10 16:00:00"),
    ]
    res = pe.ProviderResult(value=rows, provenance=pe.ProvenanceRecord(vendor="fmp", source_activity="t"),
                            licensing_class="R", freshness="end_of_day")
    with mock.patch("api.services.fmp_client.get_economic_calendar", return_value=res):
        out, _meta, cover = fmp.fetch_us_econ_week_with_cover(MON.isoformat(), FRI, limit_per_day=6)
    names = [e["event"] for e in out[THU]]
    # Six slots: the four CPI rates, initial claims and the (key) Cleveland row.
    # Index levels, continuing claims and the 4-week average are what the cap cuts.
    assert sorted(names) == sorted([
        "Initial Jobless Claims (Dec/05)", "Inflation Rate YoY (Nov)", "Core Inflation Rate YoY (Nov)",
        "Inflation Rate MoM (Nov)", "Core Inflation Rate MoM (Nov)", "Cleveland CPI MoM (Nov)"]), names
    assert "CPI s.a (Nov)" in cover[THU]          # cut from the list, still counted as held
    # `is_key` (the bold) is unchanged by the ranking
    assert {e["event"]: e["is_key"] for e in out[THU]}["Initial Jobless Claims (Dec/05)"] is False


def test_the_FMP_cap_never_removes_a_headline_family_even_when_full():
    rows = [_fmp_row(f"FOMC Statement {i}", when="2026-12-09 19:00:00") for i in range(3)]
    rows.append(_fmp_row("Existing Home Sales (Nov)", when="2026-12-09 15:00:00"))
    rows.append(_fmp_row("JOLTs Job Openings (Oct)", impact="Medium", when="2026-12-09 15:00:00"))
    res = pe.ProviderResult(value=rows, provenance=pe.ProvenanceRecord(vendor="fmp", source_activity="t"),
                            licensing_class="R", freshness="end_of_day")
    with mock.patch("api.services.fmp_client.get_economic_calendar", return_value=res):
        out = fmp.fetch_us_econ_week(MON.isoformat(), FRI, limit_per_day=1)
    names = [e["event"] for e in out[WED]]
    # The cap of 1 holds JOLTS (the earlier headline row); the FOMC decision's
    # family had no row inside it and gets its best row back. Filler stays cut.
    assert names == ["JOLTs Job Openings (Oct)", "FOMC Statement 0"]


# ── the ForexFactory backup's "same release?" test ───────────────────────────

def test_continuing_claims_does_not_hold_the_initial_claims_print():
    assert not fmp.holds_release(["Continuing Jobless Claims (Nov/28)"], "Unemployment Claims")
    assert not fmp.holds_release(["Jobless Claims 4-Week Average (Dec/05)"], "Unemployment Claims")
    assert fmp.holds_release(["Initial Jobless Claims (Dec/05)"], "Unemployment Claims")
