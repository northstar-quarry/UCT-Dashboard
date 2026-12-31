"""⭐⭐ (2026-12-31) WHAT A CHART'S DATA READ HOLDS, found by drawing the indicators members asked for:

  * a source that is not ready YET is asked again soon and never written down as "none" for 12 hours (no symbol had an insider
    value: the filings were fetched after each copy was made and gone again before the next), and never wipes what is held;
  * a stock with more insider filings than one read takes has its series from the day the read is whole;
  * the jobless rate, jobless claims and the fed funds rate reach back through each release as first published, not to the day
    UCT began capturing them (a Sahm rule had three months of a series it needs fifteen of).
"""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import pine_financial as pf
from api.services import pine_financial_econ as pe
from api.services import pine_financial_uct as pu

ET = ZoneInfo("America/New_York")
KEY = "UCT_INSIDER_NET:D"


def et(y, m, d, hh, mm=0) -> int:
    return int(datetime(y, m, d, hh, mm, tzinfo=ET).timestamp())


FILED = {"state": "ok", "since": "2026-01-05", "fetched_at": et(2026, 1, 9, 12), "rows": [
    {"filing_date": "2026-01-05", "type": "buy", "amount": 1000.0}, {"filing_date": "2026-01-07", "type": "sell", "amount": 400.0}]}


@pytest.fixture
def copies(tmp_path, monkeypatch):
    """A symbol whose copy is made from `state`: what the insider store answers, and whether the options log can be read."""
    monkeypatch.setenv("PINE_FINANCIAL_DIR", str(tmp_path / "pf"))
    pf._MEM.clear()
    state = {"insider": {"state": "pending"}, "iv_down": False}
    monkeypatch.setattr(pf, "_read_store", lambda sym: {"company": {"cik": 1, "name": "X"}, "metrics": {}, "source": {}})

    def iv(sym):
        if state["iv_down"]:
            raise RuntimeError("the options log is still being copied to this server")
        return None
    monkeypatch.setattr(pf, "_read_iv", iv)
    for name in ("_read_short", "_read_straddle"):
        monkeypatch.setattr(pf, name, lambda sym: None)
    monkeypatch.setattr(pf, "_read_tide", lambda: None)
    monkeypatch.setattr(pf, "_current_fields", lambda sym: {})

    def uct(sym):
        out = {"insider": state["insider"]}
        return {**out, "late": ["insider"]} if pu.insider_late(state["insider"]) else out
    monkeypatch.setattr(pf, "_read_uct", uct)
    kicked = []
    monkeypatch.setattr(pf, "kick", lambda sym: kicked.append(sym) or True)
    yield state, kicked
    pf._MEM.clear()


def test_a_source_still_on_its_way_is_asked_again_in_seconds_then_the_values_are_there(copies):
    state, kicked = copies
    doc = pf.refresh("CELH", now=1_000)
    assert doc["late"] == ["insider"] and doc["lateTries"] == 1 and doc["fields"][KEY]["state"] == "none"
    assert pf.read("CELH", now=1_000 + 5)["refreshing"] is False and kicked == []
    assert pf.read("CELH", now=1_000 + pf.LATE_RETRY_S + 1)["refreshing"] is True and kicked == ["CELH"]
    state["insider"] = FILED
    doc = pf.refresh("CELH", now=1_040)
    assert "late" not in doc and [p["v"] for p in doc["fields"][KEY]["points"]] == [1000.0, 0.0, -400.0, 0.0]


def test_it_is_not_asked_for_ever(copies):
    _, kicked = copies
    now = 1_000
    for n in range(1, pf.LATE_TRIES + 2):
        assert pf.refresh("CELH", now=now)["lateTries"] == n
        now += pf.LATE_RETRY_S * 2 ** n + 1
    kicked.clear()
    pf.read("CELH", now=now)
    assert kicked == [], "after the last try it waits for the copy's own age, as any other does"


def test_a_late_source_never_wipes_the_values_held(copies):
    state, _ = copies
    state["insider"] = FILED
    first = pf.refresh("CELH", now=1_000)["fields"][KEY]
    state["insider"] = {"state": "pending"}
    assert pf.refresh("CELH", now=60_000)["fields"][KEY] == first
    # CONTROL: a settled answer of none is not a late one, so nothing old is kept over it
    state["insider"] = {"state": "not_found"}
    assert pf.refresh("CELH", now=120_000)["fields"][KEY]["points"] == []


def test_a_read_that_failed_is_late_too(copies):
    state, _ = copies
    state.update(insider=FILED, iv_down=True)
    assert pf.refresh("CELH", now=1_000)["late"] == ["iv"]


def test_what_is_late_and_what_is_settled():
    for doc in ({"state": "pending"}, {"state": "unavailable"}, {"state": "partial", "filings_unread": [{"accession": "a"}]}):
        assert pu.insider_late(doc) is True, doc
    for doc in (None, FILED, {"state": "not_found"}, {"state": "partial", "filings_unread": [], "truncated_at_cap": True}):
        assert pu.insider_late(doc) is False, doc


def test_more_filings_than_one_read_takes_begin_where_the_read_is_whole():
    cut = {**FILED, "state": "partial", "complete_from": "2026-01-06"}
    assert [(p["knownFrom"], p["v"]) for p in pu.insider_points(cut)] == [("2026-01-07", 0.0), ("2026-01-08", -400.0), ("2026-01-09", 0.0)]


def test_the_filing_reader_says_where_it_is_whole(monkeypatch):
    from api.services import edgar_ownership as eo
    listed = [{"accession": f"0-{n}", "form": "4", "filing_date": f"2026-01-{30 - n:02d}", "primary_document": "a.xml", "accepted": None}
              for n in range(3)]
    monkeypatch.setattr(eo, "MAX_FILINGS", 2)
    monkeypatch.setattr(eo, "_resolve_cik", lambda s: "1")
    monkeypatch.setattr(eo, "_sec_get", lambda url: b"{}")
    monkeypatch.setattr(eo, "list_form4_filings", lambda sub, since: {"filings": listed, "index_short": False})
    monkeypatch.setattr(eo, "parse_form4", lambda *a, **k: {"issuer": {"cik": "9"}})
    snap = eo.snapshot_from_result(eo.fetch_form4_activity("X"))
    assert (snap["state"], snap["truncated_at_cap"], snap["complete_from"]) == ("partial", True, "2026-01-30")
    monkeypatch.setattr(eo, "MAX_FILINGS", 3)
    assert eo.snapshot_from_result(eo.fetch_form4_activity("X"))["complete_from"] is None, "CONTROL: every filing was read"


# ── each release as first published, before UCT's own capture ─────────────────────────────────────
OWN = [["2026-08-01", "2026-08-31", et(2026, 9, 28, 9), 4.9, "L", 1],          # a later history: never read
       ["2026-09-01", "2026-09-30", et(2026, 10, 2, 8, 31), 4.2, "V", 2]]
EARLIER = [["2026-06-01", "2026-06-30", et(2026, 7, 2, 23, 59), 4.0, "V", 10],
           ["2026-07-01", "2026-07-31", et(2026, 8, 7, 23, 59), 4.1, "V", 11],
           ["2026-06-01", "2026-06-30", et(2026, 8, 7, 23, 59), 4.05, "V", 12],   # that release's revision of June
           ["2026-08-01", "2026-08-31", et(2026, 9, 4, 23, 59), 4.3, "L", 13],    # not as published: never read
           ["2026-09-01", "2026-09-30", et(2026, 10, 2, 23, 59), 4.25, "V", 14]]  # UCT captured this one itself


def test_the_earlier_releases_come_first_and_ucts_own_stand():
    pts = pe.econ_points("unemployment_rate", pe.with_earlier_releases(OWN, EARLIER))
    assert [(p["knownFrom"], p["v"]) for p in pts] == [("2026-07-06", 4.0), ("2026-08-10", 4.1), ("2026-10-02", 4.2)]
    assert pe.with_earlier_releases(OWN, None) == OWN and pe.with_earlier_releases(None, None) is None


def test_the_reader_joins_the_two_and_a_record_it_lacks_costs_nothing(monkeypatch):
    from api.services import fred_series as fs
    monkeypatch.setattr(pe, "read_release", lambda sym: OWN)
    asked = []
    monkeypatch.setattr(fs, "ask", lambda sid: asked.append(sid) or True)
    monkeypatch.setattr(fs, "read_doc", lambda sid: {"rows": EARLIER} if sid == "UNRATE" else None)
    assert len(pe.read_series("unemployment_rate", "USUNRATE")) == 4
    assert pe.read_series("initial_claims", "USICSA") == OWN and asked == ["ICSA"]
    assert pe.read_series("cpi_yoy", "USCPIYOY") == OWN and asked == ["ICSA"], "CPI's own history is unrevised"
    monkeypatch.setattr(fs, "licence_refusal", lambda sid: "not cleared")
    assert pe.read_series("unemployment_rate", "USUNRATE") == OWN


def test_a_sahm_rule_is_handed_the_published_reading():
    from api.services import definition_conversation as dc
    assert dc.econ_phrase_reads("sahm rule on my chart") == ["FRED:SAHMREALTIME", "FRED:UNRATE"]
    assert {"FRED:SAHMREALTIME", "FRED:UNRATE"} <= set(dc.formula_data_reads())
