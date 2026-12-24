"""The current run starts where the BARS say; a cut still needs a proof (identity.py, 2026-12-22).

Numbers-only fixtures for the cases the coverage audit measured (C:/uct-runs/builders/series-start-coverage-1222.md):

  BEZ   the vendor dates the run 2026-06-03; the bars come back 2026-02-11 after nothing since 2011-01-27. The old rule
        looked only just before 2026-06-03 (inside the current run) and never asked about BEZ.
  CRTO  the vendor dates the run 2026-07-29 (a redomicile) and the current listing says 2026-07-29 too; the company has
        traded since 2013-10-30, after another company's 2003-2004 bars. The cut is the run's first day, never the
        listing date.
  SAME  a company back under its own symbol after 400 dark days, its record naming itself: kept. Back with a record
        that cannot say (no share type): cut by DARK unless the reviewed keep list names it for that very day.
  THIN  a thin name quiet for 25 days inside its own life: the 25-day gap picks where the run starts, and proves nothing:
        kept, unless the record of that day names ANOTHER company.
  WI    a when-issued event day inside the dark stretch: the cut stays on the event day (the same rows either way).
  NOREC a symbol with no events record: judged on its holder record against the ids read for it now.
"""
import json

import pytest
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools" / "history_lake"))
sys.path.insert(0, str(ROOT))
import identity as I  # noqa: E402
from api.services import listing_break  # noqa: E402
from tools.history_lake import series_start as S  # noqa: E402


def e(first_day, last_day):
    return {"bars": 10, "bytes": 100, "crc": 1, "first": I.et_midnight(first_day) + 9 * 3600 + 1800,
            "last": I.et_midnight(last_day) + 16 * 3600, "off": 0}


def doc(sym, *spans):
    return {"v": 1, "symbol": sym, "series": {"1": {a[:7] + f"#{i}": e(a, b) for i, (a, b) in enumerate(spans)}}}


def rec(sym, cik, since, name=None, figi=None):
    return {"ticker": sym, "status": "ok", "name": name or sym + " Corp", "cik": cik, "composite_figi": figi,
            "events": [{"date": since, "ticker": sym}]}


def held(asof, cik, name="Other Co", type_="CS", list_date=None, **k):
    return dict({"asof": asof, "name": name, "cik": cik, "composite_figi": None, "type": type_, "list_date": list_date}, **k)


#: the lake's newest bar is 2026-12-21 in every fixture (NOW): a symbol's run is "recent" against it
NOW = ("2026-12-01", "2026-12-21")

BEZ = rec("BEZ", "0002000001", "2026-06-03")
CRTO = rec("CRTO", "0001576427", "2026-07-29", name="Criteo S.A.")
SAME = rec("SAME", "0000000042", "2020-08-03", name="Samecorp Holdings Inc")
THIN = rec("THIN", "0000000077", "2026-06-01", name="Thinly Traded Inc")
WI = rec("WI", "0000000088", "2025-09-20")


def lake():
    return {
        "BEZ": doc("BEZ", ("2010-12-01", "2011-01-27"), ("2026-02-11", "2026-02-27"), ("2026-03-02", "2026-12-21")),
        "CRTO": doc("CRTO", ("2003-10-01", "2004-02-09"), ("2013-10-30", "2013-12-31"), ("2014-01-02", "2026-12-21")),
        "SAME": doc("SAME", ("2019-01-02", "2019-06-28"), ("2020-08-03", "2026-12-21")),
        "THIN": doc("THIN", ("2020-01-02", "2024-03-01"), ("2024-03-26", "2026-12-21")),
        "WI": doc("WI", ("2009-01-02", "2010-12-15"), ("2025-09-26", "2026-12-21")),
        "NEW": doc("NEW", ("2005-01-03", "2008-06-10"), ("2026-11-23", "2026-12-21")),
        "GONE": doc("GONE", ("2005-01-03", "2008-06-10"), ("2019-03-01", "2019-12-31")),
        "SPY": doc("SPY", ("2003-09-10", *NOW[1:])),
    }


RECORDS = [BEZ, CRTO, SAME, THIN, WI]


def full(idx, records=RECORDS, **k):
    runs = I.current_runs(idx, records)
    return I.plan(records, have=idx.keys(), runs=runs, dark=I.dark_symbols(idx, records, runs=runs), **k)


def test_the_run_gap_is_the_daily_charts_own_number():
    assert I.RUN_GAP_DAYS == listing_break.GAP_DAYS == S.HOLDER_MIN_DAYS


def test_the_run_starts_after_the_last_gap_before_the_event_day():
    idx = lake()
    # BEZ: the event day is four months into the run; the run is the bars' 2026-02-11, after 15 years
    assert I.run_start(idx["BEZ"], "2026-06-03") == {"last": I.et_midnight("2011-01-27") + 16 * 3600,
                                                     "first": I.et_midnight("2026-02-11") + 9 * 3600 + 1800}
    # a gap AFTER the event day is never the run's (it is not a handover before the run)
    assert I.run_start(idx["BEZ"], "2010-12-20") is None
    # under the rule is no gap: 19.7 days between the pieces; 21.7 is one
    short = doc("X", ("2024-01-02", "2024-03-01"), ("2024-03-21", "2024-12-31"))
    assert I.run_start(short, "2024-06-01") is None
    assert I.run_start(doc("X", ("2024-01-02", "2024-03-01"), ("2024-03-23", "2024-12-31")), "2024-06-01")
    # the symbol with no usable record: its newest run
    assert I.et_day_of(I.run_start(idx["NEW"])["first"]) == "2026-11-23"


def test_bez_and_crto_are_asked_about_at_the_last_bar_before_the_gap():
    asked = S.holder_candidates(lake(), RECORDS)
    assert asked["BEZ"] == "2011-01-27"          # the old rule asked nothing: the stretch before 06-03 is BEZ's own
    assert asked["CRTO"] == "2004-02-09"
    assert asked["THIN"] == "2024-03-01" and asked["SAME"] == "2019-06-28" and asked["WI"] == "2010-12-15"
    assert asked["NEW"] == "2008-06-10"          # no events record, bars recent: asked too
    assert "GONE" not in asked and "SPY" not in asked
    assert S.needs_current(lake(), RECORDS, asked) == ["NEW"]


def test_bez_is_cut_at_the_bars_first_day_not_the_event_day():
    p = full(lake(), holders={"BEZ": held("2011-01-27", "0000009342", "BALDOR ELECTRIC COMPANY")})
    assert p["BEZ"] == {"since": "2026-02-11", "cut": True, "segments": [], "proof": "holder"}
    # a record that cannot say, 15 years dark: DARK, on the same day
    p = full(lake(), holders={"BEZ": held("2011-01-27", None, "BALDOR", None)})
    assert p["BEZ"]["since"] == "2026-02-11" and p["BEZ"]["proof"] == "dark"


def test_crto_is_cut_at_its_run_never_at_its_listing_date():
    h = held("2004-02-09", "0000811640", "CONCERTO SOFTWARE INC", None,
             current={"name": "Criteo S.A.", "cik": "0001576427", "list_date": "2026-07-29"})
    p = full(lake(), holders={"CRTO": h})
    assert p["CRTO"] == {"since": "2013-10-30", "cut": True, "segments": [], "proof": "holder"}
    # Criteo's own 2013-2026 rows stay: the cut is before every one of them
    I.apply(idx := lake(), p)
    assert min(x["first"] for x in idx["CRTO"]["series"]["1"].values()) == I.et_midnight("2013-10-30") + 9 * 3600 + 1800


def test_a_record_of_another_day_proves_nothing():
    # the record the OLD rule read (a day inside the run) is not a record of the day before the gap
    for asof in ("2026-05-29", "2011-01-26", "2011-01-28"):
        assert "BEZ" not in full(lake(), holders={"BEZ": held(asof, "0000009342")}), asof


def test_the_same_company_keeps_its_history_and_the_keep_list_is_per_day():
    mine = held("2019-06-28", "0000000042", "Samecorp Holdings Inc")
    assert "SAME" not in full(lake(), holders={"SAME": mine})                      # names itself: kept
    # the same ids and the same name with no share type: DOUBT, never cut, listed (review of #6041 M4)
    doubts = {}
    assert "SAME" not in full(lake(), holders={"SAME": dict(mine, type=None)}, doubts=doubts)
    assert doubts["SAME"]["back"] == "2020-08-03"
    # a record that cannot say (no ids, another name), 400 days dark: DARK cuts ...
    vague = held("2019-06-28", None, "SC HLDGS", None)
    assert full(lake(), holders={"SAME": vague})["SAME"] == {"since": "2020-08-03", "cut": True, "segments": [],
                                                              "proof": "dark"}
    # ... unless the reviewed keep list names it for THAT day
    assert "SAME" not in full(lake(), holders={"SAME": vague}, keep={"SAME": {"asof": "2019-06-28"}})
    assert full(lake(), holders={"SAME": vague}, keep={"SAME": {"asof": "2018-01-02"}})["SAME"]["proof"] == "dark"
    # the keep list never stops another company's proof the events make (it is read for HOLDER / DARK only)
    other = rec("SAME", "0000000099", "2015-01-02")
    claims = [SAME, dict(other, ticker="SAMEOLD", events=[{"date": "2009-01-02", "ticker": "SAME"},
                                                          {"date": "2009-06-01", "ticker": "SAMEOLD"}])]
    assert full(lake(), records=claims, keep={"SAME": {"asof": "2019-06-28"}})["SAME"]["cut"] is True


def test_a_new_cik_alone_never_proves_a_reuse():
    """Identity follows the BUSINESS (owner policy, review of #6041): SSNC / HLT / JRVR came back under a new CIK after
    an LBO and keep their history; the same name under other ids is DOUBT."""
    reipo = held("2019-06-28", "0000000777", "SAMECORP HLDGS INC COM STK", None)
    doubts = {}
    assert "SAME" not in full(lake(), holders={"SAME": reipo}, doubts=doubts)
    assert "same name" in doubts["SAME"]["why"]
    # another name AND other ids, 400 days dark: another company
    assert full(lake(), holders={"SAME": held("2019-06-28", "0000000777")})["SAME"]["proof"] == "holder"


def test_a_reviewed_different_business_behind_the_same_ids_is_cut():
    """CAPS: Capstone Therapeutics (a biotech shell, dark from 2011) became Capstone Holding (building products): the
    same CIK and the same name start, so the rule says DOUBT; the reviewed `"verdict": "cut"` cuts it at its run."""
    shell = held("2019-06-28", "0000000042", "Samecorp Therapeutics", None)
    assert "SAME" not in full(lake(), holders={"SAME": shell})
    cut = {"SAME": {"asof": "2019-06-28", "verdict": "cut"}}
    assert full(lake(), holders={"SAME": shell}, keep=cut)["SAME"] == {"since": "2020-08-03", "cut": True,
                                                                      "segments": [], "proof": "holder"}
    assert "SAME" not in full(lake(), holders={"SAME": shell}, keep={"SAME": {"asof": "2018-01-02", "verdict": "cut"}})


def test_a_thin_names_short_gap_picks_the_run_and_proves_nothing():
    thin = lake()
    assert I.et_day_of(I.current_runs(thin, RECORDS)["THIN"]["first"]) == "2024-03-26"
    assert "THIN" not in full(thin)                                                       # nobody asked: nothing
    assert "THIN" not in full(thin, holders={"THIN": held("2024-03-01", "0000000077", "Thinly Traded Inc")})
    assert "THIN" not in full(thin, holders={"THIN": held("2024-03-01", None, None, None)})   # 25 days: not DARK
    # other ids over a 25-day gap the vendor dates no change at (its event day is 2026-06-01): DOUBT, not a reuse
    # dated to the quiet stretch (review of #6041 H1)
    doubts = {}
    assert "THIN" not in full(thin, holders={"THIN": held("2024-03-01", "0000000001")}, doubts=doubts)
    assert "25-day gap" in doubts["THIN"]["why"]
    # ... and where the vendor DOES date the change at that gap (the run starts within 21 days of the event day: B)
    at_gap = [dict(THIN, events=[{"date": "2024-04-10", "ticker": "THIN"}]) if r is THIN else r for r in RECORDS]
    assert full(thin, records=at_gap, holders={"THIN": held("2024-03-01", "0000000001")})["THIN"]["since"] == "2024-03-26"
    late = [dict(THIN, events=[{"date": "2024-04-17", "ticker": "THIN"}]) if r is THIN else r for r in RECORDS]
    assert "THIN" not in full(thin, records=late, holders={"THIN": held("2024-03-01", "0000000001")})


def shapes():
    """The review's verified false cuts, as numbers (review of #6041 H1)."""
    idx = {
        # FPXE: a fund since 2018, no events record, quiet 23 days in 2019; the as-of record is its own name, other ids
        "FPXE": doc("FPXE", ("2018-10-04", "2019-09-30"), ("2019-10-23", "2026-12-21")),
        # LSBK: listed 2006, quiet 32 days in 2011; its only event is the 2025-07-21 second-step conversion
        "LSBK": doc("LSBK", ("2006-04-04", "2011-08-12"), ("2011-09-13", "2026-12-21")),
        # PBTP: quiet 40 days in 2018; its event is the 2018-06-04 PowerShares -> Invesco rename, 28 days after the run
        "PBTP": doc("PBTP", ("2017-09-21", "2018-03-28"), ("2018-05-07", "2026-12-21")),
    }
    recs = [rec("LSBK", "0001341318", "2025-07-21", name="Lake Shore Bancorp, Inc."),
            rec("PBTP", "0001209466", "2018-06-04", name="Invesco PureBeta 0-5 Yr US TIPS ETF")]
    holders = {
        "FPXE": held("2019-09-30", "0001383496", "First Trust IPOX Europe Equity Opportunities ETF", "ETF",
                     current={"name": "First Trust IPOX Europe Equity Opportunities ETF", "cik": "0001424212",
                              "list_date": "2018-10-04"}),
        "LSBK": held("2011-08-12", "0001341318x", "LAKE SHORE BANCORP INC COM STK", None),
        "PBTP": held("2018-03-28", "0001224696", "PowerShares PureBeta 0-5 Yr US TIPS Portfolio", "ETF"),
    }
    return idx, recs, holders


def test_the_reviews_false_cuts_are_doubt():
    idx, recs, holders = shapes()
    doubts = {}
    assert full(idx, records=recs, holders=holders, doubts=doubts) == {}
    assert set(doubts) == {"FPXE", "LSBK", "PBTP"}
    assert "same name" in doubts["FPXE"]["why"] and "same name" in doubts["LSBK"]["why"]
    assert "40-day gap" in doubts["PBTP"]["why"]
    # FPXE under ANOTHER name: still doubt, its current listing (2018-10-04) dates no change at the 2019 gap ...
    other = dict(holders["FPXE"], name="Some Other Fund")
    assert full(idx, records=recs, holders=dict(holders, FPXE=other)) == {}
    # ... and a listing that starts at the gap is the witness that lets HOLDER cut there
    listed = dict(other, current=dict(other["current"], list_date="2019-10-22"))
    assert full(idx, records=recs, holders=dict(holders, FPXE=listed))["FPXE"]["since"] == "2019-10-23"


def test_a_when_issued_day_inside_the_dark_stretch_stays_the_cut_day():
    p = full(lake(), holders={"WI": held("2010-12-15", "0000000001")})
    assert p["WI"]["since"] == "2025-09-20"           # the event day, inside the stretch: the same rows as 09-26


def test_a_symbol_with_no_events_record_is_judged_on_its_holder_record():
    other = held("2008-06-10", "0001011696", "AIRNET SYSTEMS INC.",
                 current={"name": "2x Short Daily ETF", "cik": "0002090000", "list_date": "2026-11-20"})
    p = full(lake(), holders={"NEW": other})
    assert p["NEW"] == {"since": "2026-11-23", "cut": True, "segments": [], "proof": "holder"}
    # no current record to compare with (the vendor has none today): never on doubt
    assert "NEW" not in full(lake(), holders={"NEW": dict(other, current={"name": None, "cik": None})})
    assert "NEW" not in full(lake(), holders={"NEW": {k: v for k, v in other.items() if k != "current"}})
    # the same company, by its current ids: kept
    assert "NEW" not in full(lake(), holders={"NEW": dict(other, current={"name": "AirNet Systems", "cik": "0001011696"})})
    # bars that stopped long ago: never judged
    assert "GONE" not in full(lake(), holders={"GONE": held("2008-06-10", "1", current={"cik": "2"})})


def test_a_stitched_rename_with_an_earlier_run_is_doubt():
    renamed = dict(BEZ, events=[{"date": "2024-01-02", "ticker": "BEZX"}, {"date": "2026-06-03", "ticker": "BEZ"}])
    idx = dict(lake(), BEZX=doc("BEZX", ("2024-01-02", "2026-06-02")))
    p = full(idx, records=[renamed], holders={"BEZ": held("2011-01-27", "0000009342")})
    assert p["BEZ"]["cut"] is False and "proof" not in p["BEZ"] and p["BEZ"]["since"] == "2026-06-03"


def test_the_holder_read_stores_the_current_record_only_for_symbols_with_no_events_record():
    asked = []

    def read(sym, day):
        asked.append((sym, day))
        return {"name": f"{sym}@{day}", "cik": "1", "type": "CS", "list_date": "2026-11-20"}
    doc_ = S.holders_doc({"BEZ": "2011-01-27", "NEW": "2008-06-10"}, read, "2026-12-22", current=["NEW"])
    assert asked == [("BEZ", "2011-01-27"), ("NEW", "2008-06-10"), ("NEW", "2026-12-22")]
    assert "current" not in doc_["holders"]["BEZ"]
    assert doc_["holders"]["NEW"]["current"] == {"name": "NEW@2026-12-22", "cik": "1", "composite_figi": None,
                                                 "type": "CS", "list_date": "2026-11-20"}


def test_the_shipped_keep_list_is_readable_and_carries_its_evidence():
    keep = I.load_keep()
    for sym in ("HTZ", "DAL", "CBL", "FISV", "CHTR", "SSNC", "HLT", "JRVR"):
        assert sym in keep and keep[sym].get("verdict") != "cut", sym
    assert keep["CAPS"]["verdict"] == "cut"                       # a different business behind the same CIK
    assert "NOT THE CIK" in json.loads(I.KEEP_FILE.read_text(encoding="utf-8"))["policy"]
    # the re-review's verdicts (r2 of #6041): five shipped cuts that are other businesses, four misses it found, and
    # the owner-confirmed keeps
    for sym in ("BCC", "COHR", "IHS", "MEME", "SUN", "CZR", "SBB", "VXX", "AACIW", "WZRD"):
        assert keep[sym]["verdict"] == "cut", sym
    for sym in ("ADT", "BJ", "KMI", "PFGC", "WMG", "GPOR", "SDRL", "NECB", "SNDK"):
        assert sym in keep and keep[sym].get("verdict") != "cut", sym
    for sym, k in keep.items():
        assert len(k["asof"]) == 10 and k["holder"] and k["current"] and k["basis"], sym
        assert k.get("verdict") in (None, "cut"), sym
        # a keep is a long-dark return, or (review of #6233, F3) a short-gap one under two known CIKs the gate asks about
        assert (k["dark_days"] >= I.DARK_DAYS or k.get("verdict") == "cut"
                or (k["holder_cik"] and k["current_cik"] and "F3" in k["basis"])
                or (bool(k["holder_cik"]) != bool(k["current_cik"]) and "unknown-CIK gate" in k["basis"])), sym
        assert "since" not in k or (k.get("verdict") == "cut" and k["since"] > k["back"]), sym
    assert keep["CZR"]["since"] == "2020-07-21"                    # Eldorado took the name inside the run


def test_the_same_business_is_its_name_not_its_first_letters():
    """The DOUBT name test is the whole business name, not the first 5 letters: a SPAC series, Actuate the software
    company and Actuate Therapeutics, Allegiant Bancorp and Allegion are other companies; an LBO's re-IPO is not."""
    other, same = [], []
    for old, new in (("Armada Acquisition Corp. II Class A Ordinary Shares", "Armada Acquisition Corp. III Class A"),
                     ("ALLEGIANT BANCORP INC", "Allegion Public Limited Company")):
        other.append(I.holder_says(held("2010-01-04", "1", old), {"name": new, "cik": "2"}))
    # (2026-12-23, the false-cut audit) a SIMILAR name is DOUBT too: Actuate the software company and Actuate
    # Therapeutics are two companies, but only a reviewed verdict may say so (DELL INC / Dell Technologies is one)
    assert I.holder_says(held("2010-01-04", "1", "ACTUATE CORPORATION"),
                         {"name": "Actuate Therapeutics, Inc. Common stock", "cik": "2"}) == I.DOUBT
    for old, new in (("SS & C TECHNOLOGIES INC", "SS&C Technologies Holdings, Inc."),
                     ("SEANERGY MARITIME  HLDG CORP COM STK (MH )", "Seanergy Maritime Holdings Corp."),
                     ("KINDER MORGAN,INC", "Kinder Morgan, Inc.")):
        same.append(I.holder_says(held("2010-01-04", "1", old), {"name": new, "cik": "2"}))
    assert other == [False, False] and same == [I.DOUBT] * 3
    # a fund or a note under its issuer's CIK, another name: the CIK is the issuer's, the record cannot say (DARK)
    fund = held("2016-03-29", "1100663", "ISHARES IBONDS MAR 2016 CORPORATE EX-FINANCIALS ETF", "INDEX")
    assert I.holder_says(fund, {"name": "iShares iBonds Dec 2036 Term Corporate ETF", "cik": "1100663"}) is None


SAME_AGAIN = held("2019-06-28", "0000000999", "SAMECORP HOLDINGS INC")       # the same name under a new CIK: DOUBT


def test_a_shipped_cut_never_leaves_on_a_doubt_alone():
    """(re-review r2 of #6041) BCC, COHR, IHS, MEME, SUN were right cuts the new rule could only doubt: a cut in the
    table devices hold leaves it only by a reviewed keep-list KEEP, never on a doubt (or a missing proof) alone."""
    idx, shipped = lake(), {"SAME": ("2020-08-03", "2020-08-03"), "OLD": ("2015-01-02", "2012-01-03")}
    holders = {"SAME": SAME_AGAIN}
    d = {}
    found = S.starts(idx, RECORDS, holders, shipped=shipped, doubts=d, keep={})
    assert found["SAME"] == {"since": "2020-08-03", "proof": "shipped"}
    assert found["OLD"] == {"since": "2015-01-02", "proof": "shipped", "from": "2012-01-03"}   # gone from the lake
    assert d["SAME"]["kind"] == "same-name" and d["SAME"]["same_cik"] is False and d["SAME"]["dark_days"] == 402
    assert "SAME" not in S.starts(idx, RECORDS, holders, keep={})                          # not shipped: not cut
    kept = S.starts(idx, RECORDS, holders, shipped=shipped, keep={"SAME": {"asof": "2019-06-28"}})
    assert "SAME" not in kept and "OLD" in kept                                             # a reviewed KEEP only
    # (round 3) ... of THIS gap: a KEEP written for another gap (its asof not the last bar before the run) holds it
    other = S.starts(idx, RECORDS, holders, shipped=shipped, keep={"SAME": {"asof": "2011-01-03"}})
    assert other["SAME"] == {"since": "2020-08-03", "proof": "shipped"}
    assert "OLD" in S.starts(idx, RECORDS, holders, shipped=shipped, keep={"OLD": {"asof": "2012-01-03"}})  # no run
    cut = S.starts(idx, RECORDS, holders, shipped=shipped, keep={"SAME": {"asof": "2019-06-28", "verdict": "cut"}})
    assert cut["SAME"] == {"since": "2020-08-03", "proof": "holder"}
    # a cut verdict of another gap (its asof no longer the record's) proves nothing now, and removes nothing either
    stale = S.starts(idx, RECORDS, holders, shipped=shipped, keep={"SAME": {"asof": "2011-01-03", "verdict": "cut"}})
    assert stale["SAME"] == {"since": "2020-08-03", "proof": "shipped"}
    assert S.table_doc(found, "2026-12-22")["counts"]["shipped"] == 2


def test_a_same_name_return_under_a_new_cik_needs_a_verdict_before_a_table_ships(tmp_path, monkeypatch):
    """(re-review r2 of #6041) About 1 in 3 long-dark same-name returns under a new CIK is a collision (an acquirer
    that took the name: COHR, SUN): the table refuses until each has a keep-list verdict, and lists them."""
    d = {}
    full(lake(), holders={"SAME": SAME_AGAIN}, keep={}, doubts=d)
    assert I.needs_verdict(d) == ["SAME"]
    for change in ({"same_cik": True}, {"kind": "same-ids"}, {"kind": "short-gap"}):
        assert I.needs_verdict({"SAME": dict(d["SAME"], **change)}) == [], change
    # (review of #6233, F3) two known, different CIKs: asked at ANY gap; one CIK unknown: after DARK_DAYS
    assert I.needs_verdict({"SAME": dict(d["SAME"], dark_days=I.DARK_DAYS - 1)}) == ["SAME"]
    unknown = dict(d["SAME"], holder_cik=None, same_cik=False)                       # a CIK not shown the same
    assert I.needs_verdict({"SAME": unknown}) == ["SAME"]
    assert I.needs_verdict({"SAME": dict(unknown, dark_days=I.DARK_DAYS - 1)}) == []
    d2 = {}
    full(lake(), holders={"SAME": SAME_AGAIN}, keep={"SAME": {"asof": "2019-06-28"}}, doubts=d2)
    assert I.needs_verdict(d2) == []                                                 # reviewed: no longer a doubt
    repo = tmp_path / "repo.json"
    S._write(repo, S.table_doc({"B": {"since": "2025-05-09", "proof": "holder"}}, "2026-12-22", version=5), indent=0)
    before = repo.read_bytes()
    monkeypatch.setattr(S, "TABLE", repo)
    monkeypatch.setattr(S, "read_indexes", lambda p: {})
    monkeypatch.setattr(S.identity, "load_records", lambda p: [])
    monkeypatch.setattr(S.identity, "load_holders", lambda *a: {})

    def starts(*a, doubts=None, **k):
        doubts.update(d)
        return {"B": {"since": "2025-05-09", "proof": "holder"}}
    monkeypatch.setattr(S, "starts", starts)
    monkeypatch.setattr(S.identity, "liquid_symbols", lambda p: {})
    argv = ["table", "--index", str(tmp_path), "--events", str(tmp_path / "e.jsonl"), "--liquid-raw", str(tmp_path)]
    with pytest.raises(SystemExit) as no:
        S.main(argv)
    assert "REFUSED: 1 same-name" in str(no.value) and "SAME(asof 2019-06-28, back 2020-08-03)" in str(no.value)
    assert repo.read_bytes() == before                                               # nothing written
    d.clear()
    assert S.main(argv) == 0


def test_a_reviewed_cut_may_sit_at_the_vendors_event_day_inside_the_run():
    """(round 3 of #6041) CZR: kept from 2012-02-08 as Caesars Entertainment Corp's stock (CIK 858339 through
    2020-07-20); from 2020-07-21 the former Eldorado (CIK 1590895, the vendor's event day): the acquirer took the name
    with no gap. A reviewed cut naming THAT event day cuts there; any other day is ignored (the run's first day)."""
    idx = dict(lake(), CZ=doc("CZ", ("2003-01-02", "2005-06-13"), ("2012-02-08", "2026-12-21")))
    czr = rec("CZ", "0001590895", "2020-07-21", name="Caesars Entertainment, Inc. Common Stock")
    old = held("2005-06-13", "0000858339", "CAESARS ENTERTAINMENT CORP", None)
    base = {"asof": "2005-06-13", "verdict": "cut"}
    for k, day in (({"since": "2020-07-21"}, "2020-07-21"), ({"since": "2020-07-22"}, "2012-02-08"), ({}, "2012-02-08")):
        got = full(idx, records=RECORDS + [czr], holders={"CZ": old}, keep={"CZ": dict(base, **k)})
        assert (got["CZ"]["since"], got["CZ"]["proof"]) == (day, "holder"), k
    # the coverage check does not call the reviewed event-day cut a table day inside the run; any other day it does
    table = {"start": {"2020-07-21": "CZ"}}
    keep = {"CZ": dict(base, since="2020-07-21")}
    import series_coverage as C
    now = I.et_midnight("2026-12-22")
    assert C.check(idx, table, keep, events_read_at=now, now=now)["cuts_run"] == []
    assert [c["t"] for c in C.check(idx, table, {"CZ": base}, events_read_at=now, now=now)["cuts_run"]] == ["CZ"]
