"""An earlier holder the vendor's events cannot name is cut by a second proof, and only by one (2026-12-22).

tools/history_lake/identity.py DARK / HOLDER and tools/history_lake/series_start.py. The records are the vendor's
real ones (2026-11-16 events, 2026-12-21 reference reads) for the cases measured in the lake:

  MMA   Mixed Martial Arts Group, listed 2024-03-28; the symbol held Municipal Mortgage & Equity's bars
        2003-09 .. 2008-02 (dark 5,896 days): cut, by DARK.
  B     Barrick took B on 2025-05-09; Barnes Group traded as B until 2025-01-24 (dark 104 days, under DARK's
        150): cut only because the prior-holder record names Barnes Group (another CIK).
  RGA   the vendor dates RGA's run 2008-11-26 (its share-class interlude ended); dark 75 days and the prior
        holder is RGA itself: its 2003-2008 history carries.
  WEN   the vendor dates WEN's run 2011-07-12 (a rename of the same security); the bars run through that day:
        its history carries.
  OLDCO no events record (a delisted symbol with two holders): untouched.
"""
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools" / "history_lake"))
sys.path.insert(0, str(ROOT))
import identity as I  # noqa: E402
import publish as P  # noqa: E402
from api.services import listing_break  # noqa: E402
from tools.history_lake import series_start as S  # noqa: E402

MMA = {"ticker": "MMA", "status": "ok", "name": "Mixed Martial Arts Group Limited", "cik": "0001981519",
       "composite_figi": None, "events": [{"date": "2024-03-28", "ticker": "MMA"}]}
B = {"ticker": "B", "status": "ok", "name": "Barrick Mining Corporation", "cik": "0000756894",
     "composite_figi": "BBG000BB07P9", "events": [{"date": "2025-05-09", "ticker": "B"}]}
RGA = {"ticker": "RGA", "status": "ok", "name": "Reinsurance Group of America, Incorporated", "cik": "0000898174",
       "composite_figi": "BBG000BDLCQ0", "events": [{"date": "2008-11-26", "ticker": "RGA"}]}
WEN = {"ticker": "WEN", "status": "ok", "name": "The Wendy's Company", "cik": "0000030697",
       "composite_figi": "BBG000D52545", "events": [{"date": "2011-07-12", "ticker": "WEN"}]}
AGILENT = {"ticker": "A", "status": "ok", "cik": "0001090872", "composite_figi": "BBG000C2V3D6",
           "events": [{"date": "2005-11-23", "ticker": "AWD"}, {"date": "2003-09-10", "ticker": "A"}]}
RECORDS = [MMA, B, RGA, WEN, AGILENT]
HOLDERS = {
    "B": {"asof": "2025-01-24", "name": "Barnes Group Inc.", "cik": "0000009984", "composite_figi": "BBG000BCSCB1"},
    "RGA": {"asof": "2008-09-12", "name": "REINSURANCE GROUP OF AMER INC", "cik": "0000898174",
            "composite_figi": None},
}
DAY = 86400


def e(first_day, last_day, bars=10):
    return {"bars": bars, "bytes": 100, "crc": 1, "first": I.et_midnight(first_day) + 9 * 3600 + 1800,
            "last": I.et_midnight(last_day) + 16 * 3600, "off": 0}


def months(*spans):
    return {first[:7]: e(first, last) for first, last in spans}


def lake():
    return {
        "MMA": {"v": 1, "symbol": "MMA", "splits": [["2005-06-01", 0.5], ["2025-01-02", 2.0]], "series": {
            "1": months(("2003-09-10", "2003-09-30"), ("2008-01-02", "2008-01-31"), ("2008-02-01", "2008-02-05"),
                        ("2024-03-28", "2024-03-28"), ("2024-04-01", "2024-04-30")),
            "15": {"2003": e("2003-09-10", "2003-12-31"), "2008": e("2008-01-02", "2008-02-05"),
                   "2024": e("2024-03-28", "2024-12-31")}}},
        "B": {"v": 1, "symbol": "B", "series": {
            "1": months(("2024-12-02", "2024-12-31"), ("2025-01-02", "2025-01-24"), ("2025-05-09", "2025-05-30"))}},
        "RGA": {"v": 1, "symbol": "RGA", "series": {
            "1": months(("2008-08-01", "2008-08-29"), ("2008-09-02", "2008-09-12"), ("2008-11-26", "2008-11-28"))}},
        "WEN": {"v": 1, "symbol": "WEN", "series": {
            "1": months(("2011-06-01", "2011-06-30"), ("2011-07-01", "2011-07-29"), ("2011-08-01", "2011-08-31"))}},
        "A": {"v": 1, "symbol": "A", "series": {"1": months(("2004-01-02", "2004-01-30"), ("2012-01-03", "2012-01-31"))}},
        "OLDCO": {"v": 1, "symbol": "OLDCO", "series": {
            "1": months(("2004-01-02", "2004-01-30"), ("2019-01-02", "2019-01-31"))}},
    }


def test_the_dark_rule_is_the_daily_charts_own_number():
    assert I.DARK_DAYS == listing_break.GAP_STANDALONE_DAYS
    assert S.HOLDER_MIN_DAYS == listing_break.GAP_DAYS


def test_only_a_symbol_dark_before_its_current_run_is_dark():
    dark = I.dark_symbols(lake(), RECORDS)
    assert set(dark) == {"MMA"}                              # B: 104 days, RGA: 75, WEN: none, A: noise, OLDCO: no record
    assert dark["MMA"] == {"last": I.et_midnight("2008-02-05") + 16 * 3600,
                           "first": I.et_midnight("2024-03-28") + 9 * 3600 + 1800}
    # the boundary, on the run's first bar: 150 days dark is, 149 is not
    def edge(days):
        last = I.et_midnight("2024-03-28") + 9 * 3600 + 1800 - days * DAY
        doc = {"v": 1, "symbol": "MMA", "series": {"1": {
            "old": {"bars": 1, "bytes": 1, "crc": 1, "first": last - 5 * DAY, "last": last, "off": 0},
            "2024-03": e("2024-03-28", "2024-03-28")}}}
        return set(I.dark_symbols({"MMA": doc}, [MMA]))
    assert edge(150) == {"MMA"} and edge(149) == set()
    # an entry that spans the run's first day hides where its bars stop: never dark, whatever is quiet AFTER it
    # (here the symbol prints nothing for 248 days after 2024-03-29: that is not a handover before the run)
    spans = {"MMA": {"v": 1, "symbol": "MMA", "series": {"1": {
        "2003-09": e("2003-09-10", "2003-09-30"), "2024Q1": e("2024-01-02", "2024-03-29"),
        "2024-12": e("2024-12-02", "2024-12-31")}}}}
    assert I.dark_symbols(spans, [MMA]) == {}
    # a run the vendor dates on its own archive floor says nothing
    floor = dict(MMA, events=[{"date": "2003-09-10", "ticker": "MMA"}])
    assert I.dark_symbols(lake(), [floor]) == {}
    # a stitched entry is another symbol's piece: it is never read as this symbol's own bars
    stitched = lake()
    stitched["MMA"]["series"]["1"] = {"2024-03": e("2024-03-28", "2024-03-28"),
                                      "2003-09~OLD": dict(e("2003-09-10", "2003-09-30"), sym="OLD", period="2003-09")}
    assert I.dark_symbols(stitched, [MMA]) == {}


def test_the_plan_cuts_on_a_second_proof_and_never_on_doubt():
    idx = lake()
    base = I.plan(RECORDS, have=idx.keys())
    assert base == {}                                        # the events alone name nobody: the known limit
    p = I.plan(RECORDS, have=idx.keys(), holders=HOLDERS, dark=I.dark_symbols(idx, RECORDS))
    assert p == {"B": {"since": "2025-05-09", "cut": True, "segments": [], "proof": "holder"},
                 "MMA": {"since": "2024-03-28", "cut": True, "segments": [], "proof": "dark"}}
    # RGA's prior holder is RGA; a holder with no CIK and no FIGI cannot tell; a record dated on or after the run
    # is not a PRIOR holder; the same company under another FIGI but the same CIK is the same company
    for h in ({"asof": "2025-01-24", "name": "?", "cik": None, "composite_figi": None},
              {"asof": "2025-05-09", "name": "Barnes Group Inc.", "cik": "0000009984", "composite_figi": None},
              {"asof": "2025-01-24", "name": "Barrick", "cik": "0000756894", "composite_figi": "BBG00OTHER00"}):
        assert "B" not in I.plan(RECORDS, have=idx.keys(), holders={"B": h}), h
    # a FIGI settles it only where a CIK is missing
    assert I.plan(RECORDS, have=idx.keys(), holders={"B": {"asof": "2025-01-24", "cik": None,
                                                           "composite_figi": "BBG000BCSCB1"}})["B"]["proof"] == "holder"
    # a noisy record is never planned, whatever the proofs say
    assert "A" not in I.plan(RECORDS, have=idx.keys(), dark={"A"},
                             holders={"A": {"asof": "2004-01-30", "cik": "1", "composite_figi": None}})


def test_apply_starts_the_cut_symbols_at_their_run_and_leaves_every_other_index_alone():
    idx = lake()
    plans = I.plan(RECORDS, have=idx.keys(), holders=HOLDERS, dark=I.dark_symbols(idx, RECORDS))
    st = I.apply(idx, plans)
    assert sorted(idx["MMA"]["series"]["1"]) == ["2024-03", "2024-04"]
    assert sorted(idx["MMA"]["series"]["15"]) == ["2024"]
    assert idx["MMA"]["splits"] == [["2025-01-02", 2.0]]     # Municipal Mortgage's 2005 split is not MMA's
    assert idx["MMA"]["identity"] == {"since": "2024-03-28", "cut": True, "stitched": [], "proof": "dark"}
    assert sorted(idx["B"]["series"]["1"]) == ["2025-05"] and idx["B"]["identity"]["proof"] == "holder"
    for same in ("RGA", "WEN", "A", "OLDCO"):                # the same company, noise, no record: every entry kept
        assert idx[same] == lake()[same], same
    assert st["cut"] == 2 and st["entries_dropped"] == 3 + 2 + 2


def test_publish_lists_them_dry_by_default_and_applies_them_only_when_switched_on(monkeypatch):
    monkeypatch.setattr(I, "load_holders", lambda path=None: HOLDERS)
    said = []
    dry = P.proven_plans(lake(), RECORDS, None, say=said.append)
    assert dry == {} and len(said) == 1
    assert said[0].startswith("identity (dry): 2 symbols") and "1 dark 150 days" in said[0] and "1 by a prior-holder" in said[0]
    assert said[0].endswith(": B@2025-05-09 MMA@2024-03-28")
    assert P.proven_plans(lake(), RECORDS, "dry", say=said.append) == {}
    assert P.proven_plans(lake(), RECORDS, "yes", say=said.append) == {}       # an unknown value is dry
    said.clear()
    on = P.proven_plans(lake(), RECORDS, "1", say=said.append)
    assert set(on) == {"B", "MMA"} and said[0].startswith("identity: 2 symbols")
    said.clear()
    assert P.proven_plans(lake(), RECORDS, "0", say=said.append) == {} and said == []


def test_publish_reads_the_switch_from_the_environment(tmp_path, monkeypatch):
    events = tmp_path / "ticker_events.jsonl"
    events.write_text("\n".join(json.dumps(r) for r in RECORDS) + "\n", encoding="utf-8")
    monkeypatch.setattr(I, "load_holders", lambda path=None: HOLDERS)
    monkeypatch.setattr(P, "collect_packs", lambda roots: {("1", "2024-03"): Path("x")})
    seen = {}
    monkeypatch.setattr(P, "write_indexes", lambda indexes, out: seen.update(indexes) or len(indexes))
    argv = ["--from", str(tmp_path), "--out", str(tmp_path / "o"), "--ticker-events", str(events)]
    monkeypatch.setattr(P, "build_indexes", lambda packs, **k: lake())
    monkeypatch.delenv(P.PROVEN_ENV, raising=False)
    assert P.main(argv) == 0 and seen["MMA"] == lake()["MMA"]                  # dry: the index as built
    monkeypatch.setenv(P.PROVEN_ENV, "1")
    assert P.main(argv) == 0 and sorted(seen["MMA"]["series"]["1"]) == ["2024-03", "2024-04"]
    assert seen["RGA"] == lake()["RGA"] and seen["WEN"] == lake()["WEN"]


def test_the_holder_candidates_are_the_short_dark_symbols_only():
    assert S.holder_candidates(lake(), RECORDS) == {"B": "2025-01-24", "RGA": "2008-09-12"}


def test_the_holder_document_keeps_what_the_vendor_answered_and_loads_back(tmp_path):
    asked = []

    def read(sym, day):
        asked.append((sym, day))
        return None if sym == "RGA" else {"name": "Barnes Group Inc.", "cik": "0000009984",
                                          "composite_figi": "BBG000BCSCB1", "list_date": "1963-10-14"}
    doc = S.holders_doc({"B": "2025-01-24", "RGA": "2008-09-12"}, read, "2026-12-22")
    assert asked == [("B", "2025-01-24"), ("RGA", "2008-09-12")]
    assert doc["holders"] == {"B": {"asof": "2025-01-24", "name": "Barnes Group Inc.", "cik": "0000009984",
                                    "composite_figi": "BBG000BCSCB1"}}
    p = tmp_path / "h.json"
    S._write(p, doc, indent=1)
    assert I.load_holders(p) == doc["holders"]
    assert I.load_holders(tmp_path / "missing.json") == {}
    (tmp_path / "bad.json").write_text('{"holders": {"B": {"asof": "sometime"}}}', encoding="utf-8")
    assert I.load_holders(tmp_path / "bad.json") == {}


def test_the_server_table_is_the_lakes_plan_and_survives_the_cut_being_published():
    idx = lake()
    found = S.starts(idx, RECORDS, HOLDERS)
    assert found == {"B": {"since": "2025-05-09", "proof": "holder"}, "MMA": {"since": "2024-03-28", "proof": "dark"}}
    doc = S.table_doc(found, "2026-12-22")
    assert doc["start"] == {"2024-03-28": "MMA", "2025-05-09": "B"}
    assert doc["counts"] == {"events": 0, "holder": 1, "dark": 1}
    # once the lake has applied the cuts, the indexes hold no earlier bar to measure: their identity block says it
    I.apply(idx, I.plan(RECORDS, have=idx.keys(), holders=HOLDERS, dark=I.dark_symbols(idx, RECORDS)))
    assert S.starts(idx, RECORDS, {}) == found


def test_the_shipped_holder_records_are_the_ones_the_plan_can_read():
    holders = I.load_holders()
    assert holders["B"]["cik"] == "0000009984" and holders["B"]["asof"] == "2025-01-24"      # Barnes Group
    assert holders["RGA"]["cik"] == RGA["cik"]                                               # RGA itself
    assert json.loads(I.HOLDERS_FILE.read_text(encoding="utf-8"))["holders"].keys() == holders.keys()


@pytest.mark.parametrize("since,expected", [("2024-03-28", "2024-03-28")])
def test_symbol_since_reads_the_same_run_start(since, expected):
    from tools.history_lake import symbol_since
    assert symbol_since.current_since(MMA) == expected == I.current_since(MMA)
    assert symbol_since.current_since(AGILENT) is None
    assert symbol_since.build([MMA, AGILENT]) == {"2024-03-28": "MMA"}
