"""An earlier holder the vendor's events cannot name is cut by a second proof, and only by one (2026-12-22).

tools/history_lake/identity.py DARK / HOLDER and tools/history_lake/series_start.py. The records are the vendor's
real ones (2026-11-16 events, 2026-12-21 reference reads) for the cases measured in the lake:

  MMA   Mixed Martial Arts Group, listed 2024-03-28; the symbol held Municipal Mortgage & Equity's bars
        2003-09 .. 2008-02 (dark 5,896 days) and the vendor's record of that day has no CIK and no FIGI: cut, by DARK.
  HTZ   Hertz left the exchange 2020-10-29 and came back as HTZ 2021-11-09 (dark 376 days); the record of
        2020-10-29 is Hertz's own shares under the same CIK: its history carries (review of #5858).
  INT   a 2026 ETF whose CURRENT record carries World Fuel Services' ids (the vendor's dirt): the ids match and the
        names do not, so the record cannot say, and DARK cuts.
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
    "B": {"asof": "2025-01-24", "name": "Barnes Group Inc.", "cik": "0000009984", "composite_figi": "BBG000BCSCB1",
          "type": "CS", "list_date": "1963-10-14"},
    "RGA": {"asof": "2008-09-12", "name": "REINSURANCE GROUP OF AMER INC", "cik": "0000898174",
            "composite_figi": None, "type": "CS", "list_date": "1993-05-07"},
    "MMA": {"asof": "2008-02-05", "name": "MUNICIPAL MTG & EQTY LLC GWT", "cik": None, "composite_figi": None,
            "type": "CS", "list_date": None},
}
HTZ = {"ticker": "HTZ", "status": "ok", "name": "Hertz Global Holdings, Inc Common Stock", "cik": "0001657853",
       "composite_figi": "BBG011N57109",
       "events": [{"date": "2021-09-23", "ticker": "HTZZ"}, {"date": "2021-11-09", "ticker": "HTZ"}]}
HTZ_THEN = {"asof": "2020-10-29", "name": "Hertz Global Holdings, Inc.", "cik": "0001657853",
            "composite_figi": "BBG00D5SHJH6", "type": "CS", "list_date": None}
INT = {"ticker": "INT", "status": "ok", "name": "Corgi INTC 2x Daily ETF", "cik": "0000789460",
       "composite_figi": "BBG000GJXSV8", "events": [{"date": "2026-07-10", "ticker": "INT"}]}
INT_THEN = {"asof": "2023-06-15", "name": "World Fuel Services Corporation", "cik": "0000789460",
            "composite_figi": "BBG000GJXSV8", "type": "CS", "list_date": "1990-07-30"}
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
    # an entry that spans the event day: the run is where the BARS start it (2026-12-22, the BEZ shape: the event day
    # can sit inside the current run), and what is quiet AFTER the event day is never read (here the symbol prints
    # nothing for 248 days after 2024-03-29: that is not a handover before the run)
    spans = {"MMA": {"v": 1, "symbol": "MMA", "series": {"1": {
        "2003-09": e("2003-09-10", "2003-09-30"), "2024Q1": e("2024-01-02", "2024-03-29"),
        "2024-12": e("2024-12-02", "2024-12-31")}}}}
    assert I.dark_symbols(spans, [MMA]) == {"MMA": {"last": I.et_midnight("2003-09-30") + 16 * 3600,
                                                    "first": I.et_midnight("2024-01-02") + 9 * 3600 + 1800}}
    # a stitched entry is another symbol's piece: it is never read as this symbol's own bars
    stitched = lake()
    stitched["MMA"]["series"]["1"] = {"2024-03": e("2024-03-28", "2024-03-28"),
                                      "2003-09~OLD": dict(e("2003-09-10", "2003-09-30"), sym="OLD", period="2003-09")}
    assert I.dark_symbols(stitched, [MMA]) == {}


def full(records, idx, **k):
    """identity.plan as the publish and the table call it: the bars' runs and the dark set from them."""
    runs = I.current_runs(idx, records)
    k.setdefault("dark", I.dark_symbols(idx, records, runs=runs))
    return I.plan(records, have=idx.keys(), runs=runs, **k)


def test_the_plan_cuts_on_a_second_proof_and_never_on_doubt():
    idx = lake()
    base = I.plan(RECORDS, have=idx.keys())
    assert base == {}                                        # the events alone name nobody: the known limit
    p = full(RECORDS, idx, holders=HOLDERS)
    assert p == {"B": {"since": "2025-05-09", "cut": True, "segments": [], "proof": "holder"},
                 "MMA": {"since": "2024-03-28", "cut": True, "segments": [], "proof": "dark"}}
    # RGA's prior holder is RGA; a holder with no CIK and no FIGI cannot tell; a record dated on or after the run
    # is not a PRIOR holder; the same company under another FIGI but the same CIK is the same company
    for h in ({"asof": "2025-01-24", "name": "?", "cik": None, "composite_figi": None},
              {"asof": "2025-05-09", "name": "Barnes Group Inc.", "cik": "0000009984", "composite_figi": None},
              {"asof": "2025-01-24", "name": "Barrick", "cik": "0000756894", "composite_figi": "BBG00OTHER00"}):
        assert "B" not in full(RECORDS, idx, holders={"B": h}), h
    # DARK alone cuts nothing (review of #5858): a symbol nobody asked the vendor about is left as it is
    assert full(RECORDS, idx) == {}
    assert "MMA" not in full(RECORDS, idx, holders={"B": HOLDERS["B"]}, dark={"MMA"})
    # a FIGI alone never names another entity (2026-12-23, QQQ: a FIGI changes with a ticker change): with a CIK
    # missing, the record cannot say, and B, dark 104 days, is not cut, even with the vendor's event dated AT the gap
    # (review of #6291, F1); it is a DOUBT that needs a verdict (after #6233), and an INDEX record not even that
    figi_only = {"asof": "2025-01-24", "cik": None, "composite_figi": "BBG000BCSCB1"}
    d = {}
    assert "B" not in full(RECORDS, idx, holders={"B": figi_only}, doubts=d) and d["B"]["kind"] == "unknown-cik"
    d = {}
    assert "B" not in full(RECORDS, idx, holders={"B": dict(figi_only, type="INDEX")}, doubts=d) and "B" not in d
    # a noisy record is never planned, whatever the proofs say
    # (2026-12-22: a noisy record's EVENTS are never read; its symbol is judged on the bars and the holder record alone
    # when its bars are recent. A's stopped in 2012: never judged.)
    assert "A" not in full(RECORDS, idx, dark={"A"},
                           holders={"A": {"asof": "2004-01-30", "cik": "1", "composite_figi": None}})


def test_apply_starts_the_cut_symbols_at_their_run_and_leaves_every_other_index_alone():
    idx = lake()
    plans = full(RECORDS, idx, holders=HOLDERS)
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
    assert said[0].startswith("identity (dry): 2 symbols")
    assert "(1 a prior-holder record names another company, 1 no record can say and dark 150 days" in said[0]
    assert said[0].endswith(": B@2025-05-09 MMA@2024-03-28")
    assert P.proven_plans(lake(), RECORDS, "dry", say=said.append) == {}
    assert P.proven_plans(lake(), RECORDS, "yes", say=said.append) == {}       # an unknown value is dry
    said.clear()
    with pytest.raises(P.BuildError):                     # (2026-12-23) "1" needs the liquid ranking: fails closed
        P.proven_plans(lake(), RECORDS, "1", say=said.append)
    on = P.proven_plans(lake(), RECORDS, "1", say=said.append, liquid={})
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
    seen.clear()
    assert P.main(argv) == 2 and seen == {}              # (2026-12-23) "1" needs the liquid ranking (fails closed)
    import gzip
    (tmp_path / "raw" / "2026").mkdir(parents=True)
    with gzip.open(tmp_path / "raw" / "2026" / "2026-12-22.csv.gz", "wt", encoding="utf-8") as f:
        f.write("ticker,volume,open,close,high,low,window_start,transactions\nSPY,10,1,500,1,1,0,1\n")
    argv += ["--liquid-raw", str(tmp_path / "raw")]
    assert P.main(argv) == 0 and sorted(seen["MMA"]["series"]["1"]) == ["2024-03", "2024-04"]
    assert seen["RGA"] == lake()["RGA"] and seen["WEN"] == lake()["WEN"]


def test_every_symbol_dark_21_days_before_its_run_is_asked_about():
    assert S.holder_candidates(lake(), RECORDS) == {"B": "2025-01-24", "MMA": "2008-02-05", "RGA": "2008-09-12"}


def away():
    """HTZ and INT: both dark more than 150 days before the run (376 and 1,121)."""
    return {
        "HTZ": {"v": 1, "symbol": "HTZ", "series": {
            "1": months(("2020-10-01", "2020-10-29"), ("2021-11-09", "2021-11-30"))}},
        "INT": {"v": 1, "symbol": "INT", "series": {
            "1": months(("2023-06-01", "2023-06-15"), ("2026-07-10", "2026-07-31"))}},
    }


def test_the_same_company_keeps_its_history_however_long_it_was_away():
    idx, recs = away(), [HTZ, INT]
    dark = I.dark_symbols(idx, recs)
    assert set(dark) == {"HTZ", "INT"}
    assert I.holder_says(HTZ_THEN, HTZ) is True
    p = full(recs, idx, holders={"HTZ": HTZ_THEN, "INT": INT_THEN})
    assert "HTZ" not in p                                   # Hertz's own shares, the same CIK: nothing is cut
    # the same ids are not yet the same company: INT's CURRENT record carries World Fuel Services' ids
    assert I.holder_says(INT_THEN, INT) is None
    assert p == {"INT": {"since": "2026-07-10", "cut": True, "segments": [], "proof": "dark"}}
    # ... and each condition of "the same company" is needed: its own shares, the same name, listed by that day.
    # Another NAME, or a record not listed by that day, cannot say: DARK cuts.
    for change in ({"name": "Rental Car Intermediate Holdings"}, {"name": None}, {"list_date": "2021-06-30"}):
        h = dict(HTZ_THEN, **change)
        assert I.holder_says(h, HTZ) is None, change
        assert full(recs, idx, holders={"HTZ": h})["HTZ"]["proof"] == "dark", change
    # The same NAME with ids that cannot prove it (no share type, a fund's type, ANOTHER CIK: identity follows the
    # business, not the CIK, review of #6041) is DOUBT: never cut, listed.
    for change in ({"type": "ETF"}, {"type": None}, {"cik": "0000047129"}, {"cik": "0000047129", "type": None}):
        h = dict(HTZ_THEN, **change)
        assert I.holder_says(h, HTZ) == I.DOUBT, change
        doubts = {}
        assert "HTZ" not in full(recs, idx, holders={"HTZ": h}, doubts=doubts), change
        assert doubts["HTZ"]["asof"] == "2020-10-29" and "same name" in doubts["HTZ"]["why"], change
    assert I.holder_says(dict(HTZ_THEN, list_date="2006-11-16"), HTZ) is True
    # another CIK AND another name: another company
    assert I.holder_says(dict(HTZ_THEN, cik="0000047129", name="Rental Car Intermediate Holdings"), HTZ) is False
    assert I.holder_says(None, HTZ) is None


def test_a_failure_in_the_new_proofs_never_fails_the_publish(monkeypatch):
    base = I.plan(RECORDS, have=lake().keys())

    def boom(*a, **k):
        raise ValueError("a torn index")
    monkeypatch.setattr(I, "dark_symbols", boom)
    said = []
    assert P.proven_plans(lake(), RECORDS, "1", say=said.append, liquid={}) == base
    assert len(said) == 1 and "could not be computed (ValueError: a torn index)" in said[0]
    assert "only the cuts the events prove" in said[0]


def test_the_holder_document_keeps_what_the_vendor_answered_and_loads_back(tmp_path):
    asked = []

    def read(sym, day):
        asked.append((sym, day))
        return None if sym == "RGA" else {"name": "Barnes Group Inc.", "cik": "0000009984", "type": "CS",
                                          "composite_figi": "BBG000BCSCB1", "list_date": "1963-10-14"}
    doc = S.holders_doc({"B": "2025-01-24", "RGA": "2008-09-12"}, read, "2026-12-22")
    assert asked == [("B", "2025-01-24"), ("RGA", "2008-09-12")]
    # a day the vendor holds no record of is written too: the symbol WAS asked about, and the record cannot say
    assert doc["holders"] == {"B": HOLDERS["B"],
                              "RGA": {"asof": "2008-09-12", "name": None, "cik": None, "composite_figi": None,
                                      "type": None, "list_date": None}}
    assert I.holder_says(doc["holders"]["RGA"], RGA) is None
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
    assert doc["counts"] == {"events": 0, "holder": 1, "dark": 1} and doc["stitched"] == {}
    # once the lake has applied the cuts, the indexes hold no earlier bar to measure: their identity block says it
    I.apply(idx, full(RECORDS, idx, holders=HOLDERS))
    assert S.starts(idx, RECORDS, {}) == found


def test_the_table_names_the_day_a_stitched_series_begins():
    """INT cut (its record cannot say, dark) AND stitched from an earlier symbol of the same company: the device holds
    the company's bars from the stitch on, so the table says where that series begins (the server never states its
    own first row as the start of such a series)."""
    renamed = dict(INT, events=[{"date": "2024-01-02", "ticker": "INTX"}, {"date": "2026-07-10", "ticker": "INT"}])
    idx = dict(away(), INTX={"v": 1, "symbol": "INTX", "series": {"1": months(("2024-01-02", "2024-01-31"))}})
    found = S.starts(idx, [renamed], {"INT": INT_THEN})
    assert found == {"INT": {"since": "2026-07-10", "proof": "dark", "from": "2024-01-02"}}
    doc = S.table_doc(found, "2026-12-22")
    assert doc["start"] == {"2026-07-10": "INT"} and doc["stitched"] == {"2024-01-02": "INT"}
    # ... and it still does once the lake has published the cut and the stitch
    I.apply(idx, full([renamed], idx, holders={"INT": INT_THEN}))
    assert S.starts(idx, [renamed], {}) == found


def test_the_shipped_holder_records_are_the_ones_the_plan_can_read():
    holders = I.load_holders()
    assert holders["B"]["cik"] == "0000009984" and holders["B"]["asof"] == "2025-01-24"      # Barnes Group
    assert holders["RGA"]["cik"] == RGA["cik"]                                               # RGA itself
    # the shipped records read as the fixtures above do
    assert I.holder_says(holders["B"], B) is False and I.holder_says(holders["RGA"], RGA) is True
    assert I.holder_says(holders["MMA"], MMA) is None and I.holder_says(holders["HTZ"], HTZ) is True
    assert I.holder_says(holders["INT"], INT) is None
    assert json.loads(I.HOLDERS_FILE.read_text(encoding="utf-8"))["holders"].keys() == holders.keys()


@pytest.mark.parametrize("since,expected", [("2024-03-28", "2024-03-28")])
def test_symbol_since_reads_the_same_run_start(since, expected):
    from tools.history_lake import symbol_since
    assert symbol_since.current_since(MMA) == expected == I.current_since(MMA)
    assert symbol_since.current_since(AGILENT) is None
    assert symbol_since.build([MMA, AGILENT]) == {"2024-03-28": "MMA"}


def test_the_table_keeps_its_version_and_rollbacks_and_a_rollback_is_recorded(tmp_path):
    """Review of #5884, M2: a rewrite keeps the version and the `rolled_back` list of the file it replaces;
    `rolled-back` records the current version; `--next-version` re-arms; a version past MAX_VERSION is refused."""
    from api.services import bars_series_start as B
    assert S.MAX_VERSION == B.MAX_VERSION
    out = tmp_path / "t.json"
    found = {"B": {"since": "2025-05-09", "proof": "holder"}}
    v = max(3, json.loads(S.TABLE.read_text(encoding="utf-8"))["version"])     # never behind the repo's own table
    S._write(out, S.table_doc(found, "2026-12-22", version=v, rolled_back=[2]), indent=0)
    assert S.main(["rolled-back", "--out", str(out)]) == 0
    doc = json.loads(out.read_text(encoding="utf-8"))
    assert doc["version"] == v and doc["rolled_back"] == [2, v]
    with pytest.raises(SystemExit):
        S.table_doc(found, "2026-12-22", version=S.MAX_VERSION + 1)
    with pytest.raises(SystemExit):
        S.main(["table", "--out", str(out)])                                  # (table needs its inputs)
    with pytest.raises(SystemExit, match="needs --liquid-raw"):       # (review of #6233, F7) and the liquid rule
        S.main(["table", "--index", str(out), "--events", str(out), "--out", str(out)])


def test_a_rewrite_never_moves_the_version_back_or_loses_a_rollback(tmp_path, monkeypatch):
    """Review of #5949, M1: the version and the rollbacks are read from the file replaced AND the repo's table, so a
    new --out path or a lagging checkout keeps the highest version and every rollback; `rolled-back` on a file behind
    the repo's table is refused."""
    repo = tmp_path / "repo.json"
    found = {"B": {"since": "2025-05-09", "proof": "holder"}}
    S._write(repo, S.table_doc(found, "2026-12-22", version=5, rolled_back=[3, 4]), indent=0)
    monkeypatch.setattr(S, "TABLE", repo)
    fresh, lagging = tmp_path / "new.json", tmp_path / "old.json"
    S._write(lagging, S.table_doc(found, "2026-12-01", version=2, rolled_back=[]), indent=0)
    assert S._history(fresh) == (5, {3, 4})
    assert S._history(lagging) == (5, {3, 4})
    monkeypatch.setattr(S, "read_indexes", lambda p: {})
    monkeypatch.setattr(S.identity, "liquid_symbols", lambda p: {})
    monkeypatch.setattr(S, "starts", lambda *a, **k: found)
    monkeypatch.setattr(S.identity, "load_records", lambda p: [])
    monkeypatch.setattr(S.identity, "load_holders", lambda *a: {})
    for out, nxt, want in ((fresh, False, 5), (lagging, True, 6)):
        argv = ["table", "--index", str(tmp_path), "--events", str(tmp_path / "e.jsonl"), "--out", str(out),
                "--liquid-raw", str(tmp_path)]
        assert S.main(argv + (["--next-version"] if nxt else [])) == 0
        doc = json.loads(out.read_text(encoding="utf-8"))
        assert (doc["version"], doc["rolled_back"]) == (want, [3, 4]), out.name
    S._write(lagging, S.table_doc(found, "2026-12-01", version=2, rolled_back=[]), indent=0)
    with pytest.raises(SystemExit):
        S.main(["rolled-back", "--out", str(lagging)])
    assert S.main(["rolled-back", "--out", str(repo)]) == 0
    assert json.loads(repo.read_text(encoding="utf-8"))["rolled_back"] == [3, 4, 5]


def test_a_symbol_leaving_or_a_start_moving_earlier_forces_the_next_version_and_keeps_a_tombstone(tmp_path, monkeypatch,
                                                                                                  capsys):
    """Review of #5949 r2, F4/F5: at the same version a device keeps its "whole from" claims at the old start (a short
    chart), and a leaving symbol's history term would fall to 0. The tool bumps the version for either, and keeps the
    leaving symbol in `retired` (its term stays); a symbol back in the table leaves `retired`."""
    repo = tmp_path / "repo.json"
    was = {"B": {"since": "2025-05-09", "proof": "holder"}, "C": {"since": "2024-03-28", "proof": "dark"},
           "D": {"since": "2024-06-03", "proof": "dark", "from": "2020-01-02"}}
    S._write(repo, S.table_doc(was, "2026-12-22", version=5, rolled_back=[4], retired=["E"]), indent=0)
    monkeypatch.setattr(S, "TABLE", repo)
    monkeypatch.setattr(S, "read_indexes", lambda p: {})
    monkeypatch.setattr(S.identity, "liquid_symbols", lambda p: {})
    monkeypatch.setattr(S.identity, "load_records", lambda p: [])
    monkeypatch.setattr(S.identity, "load_holders", lambda *a: {})
    argv = ["table", "--index", str(tmp_path), "--events", str(tmp_path / "e.jsonl"), "--liquid-raw", str(tmp_path)]

    def run(found):
        monkeypatch.setattr(S, "starts", lambda *a, **k: found)
        assert S.main(argv) == 0
        return json.loads(repo.read_text(encoding="utf-8"))
    same = run(dict(was))
    assert same["version"] == 5 and same["retired"] == "E"                     # nothing widened: no bump
    later = run({**was, "B": {"since": "2025-06-02", "proof": "holder"}})
    assert later["version"] == 5                                                # a start moving LATER: no bump
    assert S.widened(later, {**was})[1] == ["B"]
    capsys.readouterr()
    earlier = run(dict(was))                                                    # B back to 05-09: earlier
    said = capsys.readouterr().out                                              # (r3, N6: the switch rule, said)
    assert "FORCED" in said and "NEVER while 0" in said, said
    assert earlier["version"] == 6
    stitched = run({**was, "D": {"since": "2024-06-03", "proof": "dark", "from": "2019-01-02"}})
    assert stitched["version"] == 7                                             # the stitched start moved earlier
    gone = run({k: v for k, v in was.items() if k != "C"})
    assert gone["version"] == 8 and gone["retired"] == "C E"
    back = run({**{k: v for k, v in was.items() if k != "C"}, "E": {"since": "2023-01-03", "proof": "dark"}})
    assert back["version"] == 8 and back["retired"] == "C"                     # (E back in; C stays retired)
