"""Continuity is the default: a HOLDER cut needs positive evidence of another ENTITY (2026-12-23, QQQ).

The first LAKE_IDENTITY_PROVEN=1 publish (2026-12-23 10:30 CT) cut QQQ at 2011-03-23. Its prior-holder record of
2004-11-30 ("NASDAQ-100 SHARES", type INDEX, no CIK, FIGI BBG000F1C7Y4) differed from today's Invesco QQQ Trust (CIK
1067839, FIGI BBG000BSWKH7) by FIGI alone, and QQQ was dark 2004-12 to 2011-03 because the SAME trust traded as QQQQ.
The audit of all 1,360 HOLDER / DARK cuts (C:/uct-runs/builders/series-start-false-cuts-1223.md) found the same
business cut under a new CIK after an LBO, a bankruptcy or a spin (DELL, HCA, GM, BFAM, SAIL, MBLY, DOW ...).

Controls (never cut): QQQ (round trip), DELL / HCA / MBLY (similar names: DOUBT, reviewed KEEP), an INDEX record, a
FIGI-only disagreement. Positives (still cut): CZR 2020-07-21, WZRD 2025-06-25, MB, two CIKs that differ under
unrelated names, a SPAC series ("Ares Acquisition" / "... III").
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools" / "history_lake"))
sys.path.insert(0, str(ROOT))
import identity as I  # noqa: E402
from tools.history_lake import series_start as S  # noqa: E402


def e(first_day, last_day):
    return {"bars": 10, "bytes": 100, "crc": 1, "first": I.et_midnight(first_day) + 9 * 3600 + 1800,
            "last": I.et_midnight(last_day) + 16 * 3600, "off": 0}


def doc(sym, *spans):
    return {"v": 1, "symbol": sym, "series": {"1": {a[:7] + f"#{i}": e(a, b) for i, (a, b) in enumerate(spans)}}}


QQQ_REC = {"ticker": "QQQ", "status": "ok", "name": "Invesco QQQ Trust, Series 1", "composite_figi": "BBG000BSWKH7",
           "cik": "0001067839", "events": [{"date": "2018-06-04", "ticker": "QQQ"}]}
QQQ_HELD = {"asof": "2004-11-30", "name": "NASDAQ-100 SHARES", "cik": None, "composite_figi": "BBG000F1C7Y4",
            "type": "INDEX", "list_date": "1999-03-10"}
QQQQ_IN_GAP = {"sym": "QQQQ", "asof": "2008-01-26", "name": "POWERSHARES QQQ TR UNIT SER 1", "cik": "0001067839",
               "composite_figi": None, "type": None, "list_date": None}


def qqq_lake():
    return {"QQQ": doc("QQQ", ("2003-09-10", "2004-11-30"), ("2011-03-23", "2026-12-21")),
            "QQQQ": doc("QQQQ", ("2004-11-30", "2011-03-22")),
            "NOISE": doc("NOISE", ("2004-12-03", "2006-01-31"))}


def plan(idx, records, holders, doubts=None, keep=None):
    runs = I.current_runs(idx, records)
    return I.plan(records, have=idx.keys(), holders=holders, runs=runs, keep=keep or {},
                  dark=I.dark_symbols(idx, records, runs=runs), doubts=doubts)


def test_qqq_is_a_round_trip_and_keeps_its_history():
    idx = qqq_lake()
    doubts = {}
    p = plan(idx, [QQQ_REC], {"QQQ": dict(QQQ_HELD, via=[QQQQ_IN_GAP])}, doubts)
    assert "QQQ" not in p
    assert doubts["QQQ"]["kind"] == "round-trip" and "QQQQ" in doubts["QQQ"]["why"]


def test_without_the_round_trip_qqq_is_still_cut_by_dark():
    """The clause that keeps QQQ is the round trip: the INDEX record says nothing, so DARK (6 years) would cut it."""
    idx = qqq_lake()
    assert plan(idx, [QQQ_REC], {"QQQ": QQQ_HELD})["QQQ"]["proof"] == "dark"
    other = dict(QQQQ_IN_GAP, cik="0000000123")                 # a record in the gap under OTHER ids proves nothing
    assert plan(idx, [QQQ_REC], {"QQQ": dict(QQQ_HELD, via=[other])})["QQQ"]["proof"] == "dark"


def test_an_index_record_says_nothing():
    assert I.holder_says(QQQ_HELD, QQQ_REC) is None
    assert I.holder_says(dict(QQQ_HELD, cik="0000000999"), QQQ_REC) is None   # an index's CIK names no holder
    as_cs = dict(QQQ_HELD, type="CS", cik="0000000999")         # the same record as a security under another CIK
    assert I.holder_says(as_cs, QQQ_REC) is False


def test_a_figi_alone_never_names_another_entity():
    figi_only = dict(QQQ_HELD, type="CS")                       # no CIK on the holder: FIGIs differ, cannot say
    assert I.holder_says(figi_only, QQQ_REC) is None
    no_cik_now = dict(QQQ_REC, cik=None)
    assert I.holder_says(dict(figi_only, cik="0000000999"), no_cik_now) is None
    assert I.holder_says(dict(figi_only, cik="0000000999"), QQQ_REC) is False


def test_the_round_trip_finder_needs_the_whole_gap_filled():
    idx = qqq_lake()
    assert S.round_trips(idx, [QQQ_REC]) == {"QQQ": ["QQQQ"]}   # NOISE starts in the window but ends years early
    late = qqq_lake()
    late["QQQQ"] = doc("QQQQ", ("2004-12-10", "2011-03-22"))    # starts 10 days after the last bar: not a trip
    assert S.round_trips(late, [QQQ_REC]) == {}


def test_the_via_read_keeps_only_records_with_ids():
    holders = {"QQQ": dict(QQQ_HELD)}
    asked = []

    def read(sym, day):
        asked.append((sym, day))
        return {"QQQQ": {"name": "POWERSHARES QQQ TR UNIT SER 1", "cik": "0001067839"}}.get(sym)
    assert S.via_reads(holders, {"QQQ": ["ABC", "QQQQ"]}, read, {"QQQ": "2011-03-23"}) == 2
    assert asked == [("ABC", "2008-01-26"), ("QQQQ", "2008-01-26")]
    assert [v["sym"] for v in holders["QQQ"]["via"]] == ["QQQQ"] and holders["QQQ"]["via"][0]["cik"] == "0001067839"


def held(name, cik, type_="CS"):
    return {"asof": "2013-10-29", "name": name, "cik": cik, "composite_figi": None, "type": type_, "list_date": None}


def test_a_similar_name_under_a_new_cik_is_doubt_not_a_cut():
    for old, new in (("DELL INC", "Dell Technologies Inc."), ("HCA INC", "HCA Healthcare, Inc."),
                     ("Mobileye N.V.", "Mobileye Global Inc. Class A Common Stock"),       # "N.V." is not series V
                     ("SailPoint Technologies Holdings, Inc.", "SailPoint, Inc. Common Stock")):
        assert I.holder_says(held(old, "1"), {"name": new, "cik": "2"}) == I.DOUBT, old
    for old, new in (("Ares Acquisition Corporation", "Ares Acquisition Corporation III"),     # another vehicle
                     ("FIRST MERCHANTS CORP", "First Trust Developed Markets ex-US ETF"),     # a generic first word
                     ("LIN MEDIA LLC CLASS A COM", "Linde plc Ordinary Share"),
                     ("ANTEON INTERNATIONAL CORPORATION", "Anthropic, PBC Class A Common Stock")):
        assert I.holder_says(held(old, "1"), {"name": new, "cik": "2"}) is False, old
    # a preferred's similar name proves nothing either way (another series): the old rule stands
    assert I.holder_says(held("DUKE ENERGY 6.375% PFD-A", "1", "PFD"), {"name": "Duke Energy Corporation", "cik": "2"}) \
        is False


def test_a_similar_name_after_a_long_gap_needs_a_reviewed_verdict():
    idx = {"DELL": doc("DELL", ("2003-09-10", "2013-10-29"), ("2018-12-28", "2026-12-21"))}
    rec = {"ticker": "DELL", "status": "ok", "name": "Dell Technologies Inc.", "cik": "0001571996",
           "composite_figi": "BBG00DW3SZS1", "events": [{"date": "2018-12-26", "ticker": "DELL"}]}
    h = {"DELL": held("DELL INC", "0000826083", None)}
    doubts = {}
    assert plan(idx, [rec], h, doubts) == {}
    assert doubts["DELL"]["kind"] == "similar-name" and I.needs_verdict(doubts) == ["DELL"]
    cut = {"DELL": {"asof": "2013-10-29", "verdict": "cut"}}
    assert plan(idx, [rec], h, keep=cut)["DELL"]["proof"] == "holder"     # a reviewed cut still cuts
    assert plan(idx, [rec], h, keep={"DELL": {"asof": "2013-10-29"}}) == {}


def test_the_shipped_table_keeps_the_true_reuses_and_drops_the_audited_false_cuts():
    table = json.loads(S.TABLE.read_text(encoding="utf-8"))
    days = S._days(table)
    assert days["CZR"][0] == "2020-07-21" and days["WZRD"][0] == "2025-06-25" and "MB" in days
    for t in ("ANT", "SHOP", "MRNA", "B", "S", "LIN", "TT", "BUD", "JEF", "COHR"):
        assert t in days, t                                              # true reuses and acquirer-took-the-name
    keeps = "QQQ TBLU GM JILL DELL HCA BFAM SAIL MBLY DOW TRMD AMBO RJET".split()
    for t in keeps:
        assert t not in days and t in table["retired"].split(), t
    keep = I.load_keep()
    assert all(t in keep and keep[t].get("verdict") != "cut" and "false-cut audit" in keep[t]["basis"] for t in keeps)
    assert table["version"] >= 4


def test_the_shipped_holder_file_carries_qqqs_round_trip():
    h = I.load_holders()["QQQ"]
    assert any(v.get("sym") == "QQQQ" and I._cik(v.get("cik")) == "1067839" for v in h.get("via") or ())


# ---- the publish guards (2026-12-23): a refused run writes nothing; an unreviewed cut of a liquid name stops it ----

def _raw(tmp_path, rows, day="2026-12-22"):
    import gzip
    d = tmp_path / "raw" / day[:4]
    d.mkdir(parents=True, exist_ok=True)
    with gzip.open(d / f"{day}.csv.gz", "wt", encoding="utf-8") as f:
        f.write("ticker,volume,open,close,high,low,window_start,transactions\n")
        for t, v, c in rows:
            f.write(f"{t},{v},1,{c},1,1,0,1\n")
    return tmp_path / "raw"


def test_the_liquid_ranking_is_dollar_volume_over_the_newest_days(tmp_path):
    import publish as P
    _raw(tmp_path, [("OLD", 10 ** 9, 100)], day="2026-12-01")              # outside the newest LIQUID_DAYS
    for i, day in enumerate(("2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22")):
        raw = _raw(tmp_path, [("QQQ", 1000, 500), ("CZR", 1000, 40), ("TINY", 1, 1)], day=day)
    assert P.liquid_symbols(raw, top=2) == {"QQQ": 1, "CZR": 2}
    import pytest
    with pytest.raises(P.BuildError):
        P.liquid_symbols(tmp_path / "nothing")                               # fails closed


def _runs(**last):
    return {t: {"last": I.et_midnight(d) + 16 * 3600, "first": 0} for t, d in last.items()}


def test_an_unreviewed_cut_of_a_liquid_name_is_skipped_and_the_rest_publishes():
    """(review of #6233, F7 + F4) An unreviewed HOLDER / DARK cut of a liquid name keeps its history and is named on
    one line; the rest of the plan stands. A verdict covers only the gap it was given for (its asof)."""
    import publish as P
    plans = {"QQQ": {"since": "2011-03-23", "cut": True, "segments": [], "proof": "holder"},
             "CZR": {"since": "2020-07-21", "cut": True, "segments": [], "proof": "holder"},
             "META": {"since": "2022-06-09", "cut": False, "segments": [{"sym": "FB"}]},          # events: not judged
             "MMA": {"since": "2024-03-28", "cut": True, "segments": []},           # an events cut: not judged
             "AAA": {"since": "2020-09-09", "cut": True, "segments": [], "proof": "dark"}}         # not liquid
    base = {"META": plans["META"], "MMA": plans["MMA"], "QQQ": {"since": "2018-06-04", "cut": False,
                                                                "segments": [{"sym": "QQQQ"}]}}
    liquid = {"QQQ": 3, "CZR": 400, "META": 7, "MMA": 9}
    keep = {"CZR": {"asof": "2020-07-17", "verdict": "cut"}}
    runs = _runs(QQQ="2004-11-30", CZR="2020-07-17", MMA="2008-02-05", AAA="2019-01-02")
    said = []
    out = P.skip_unreviewed_liquid_cuts(plans, base, liquid, keep, runs, say=said.append)
    assert out["QQQ"] == base["QQQ"]                       # skipped: the events' plan (no cut) stands for it
    assert out["CZR"] is plans["CZR"] and out["AAA"] is plans["AAA"] and out["MMA"] is plans["MMA"]
    assert len(said) == 1 and "SKIPPED" in said[0] and said[0].endswith(": QQQ(#3)") and "\n" not in said[0]
    assert "QQQ" not in P.skip_unreviewed_liquid_cuts(plans, {}, liquid, keep, runs, say=said.append)
    # a KEEP entry is not a cut verdict, and a verdict of ANOTHER gap covers nothing (F4)
    assert I.unreviewed_liquid_cuts(plans, liquid, dict(keep, QQQ={"asof": "2004-11-30"}), runs) == ["QQQ", "CZR"][:1]
    moved = _runs(QQQ="2004-11-30", CZR="2023-01-05", MMA="2008-02-05", AAA="2019-01-02")
    assert I.unreviewed_liquid_cuts(plans, liquid, keep, moved) == ["QQQ", "CZR"]
    assert I.unreviewed_liquid_cuts(plans, liquid, dict(keep, QQQ={"asof": "2004-11-30", "verdict": "cut"}), runs) == []
    assert P.skip_unreviewed_liquid_cuts({"AAA": plans["AAA"]}, {}, liquid, keep, runs, say=said.append) \
        == {"AAA": plans["AAA"]}


def test_a_proven_publish_needs_the_liquid_ranking_and_skips_through_it(monkeypatch):
    import publish as P
    import pytest
    idx = qqq_lake()
    monkeypatch.setattr(I, "load_holders", lambda path=None: {"QQQ": QQQ_HELD})   # no via: DARK would cut it
    monkeypatch.setattr(I, "load_keep", lambda path=None: {})
    with pytest.raises(P.BuildError):
        P.proven_plans(idx, [QQQ_REC], "1", say=lambda m: None)
    assert P.proven_plans(idx, [QQQ_REC], "1", say=lambda m: None, liquid={})["QQQ"]["proof"] == "dark"
    said = []
    assert "QQQ" not in P.proven_plans(idx, [QQQ_REC], "1", say=said.append, liquid={"QQQ": 2})
    assert said[-1].endswith(": QQQ(#2)")


def test_a_short_line_in_a_raw_file_is_skipped(tmp_path):
    import gzip
    import publish as P
    raw = _raw(tmp_path, [("QQQ", 1000, 500)])
    with gzip.open(raw / "2026" / "2026-12-23.csv.gz", "wt", encoding="utf-8") as f:
        f.write("ticker,volume,open,close,high,low,window_start,transactions\nCZR,10,1,40,1,1,0,1\n\nTORN,5\n")
    assert P.liquid_symbols(raw) == {"QQQ": 1, "CZR": 2}


def test_a_similar_name_after_a_short_gap_needs_a_verdict_too():
    """(review of #6233, F3) COHR: II-VI took Coherent's name after 70 dark days. The same or a similar name under two
    KNOWN, different CIKs is a DOUBT the table refuses unreviewed at ANY gap; with one CIK unknown, after 150 days."""
    idx = {"COHR": doc("COHR", ("2003-09-10", "2022-06-30"), ("2022-09-08", "2026-12-21"))}
    rec = {"ticker": "COHR", "status": "ok", "name": "Coherent Corp.", "cik": "0000820318",
           "composite_figi": "BBG000FQRVM3", "events": [{"date": "2022-09-08", "ticker": "COHR"}]}
    h = {"COHR": dict(held("COHERENT INC", "0000021510"), asof="2022-06-30")}
    doubts = {}
    assert plan(idx, [rec], h, doubts) == {}
    assert doubts["COHR"]["kind"] == "same-name" and doubts["COHR"]["dark_days"] < I.DARK_DAYS
    assert I.needs_verdict(doubts) == ["COHR"]
    assert I.needs_verdict({"X": dict(doubts["COHR"], kind="similar-name")}) == ["X"]
    assert I.needs_verdict({"X": dict(doubts["COHR"], same_cik=True)}) == []
    assert I.needs_verdict({"X": dict(doubts["COHR"], current_cik=None)}) == []   # one CIK unknown: 150 days
    assert I.needs_verdict({"X": dict(doubts["COHR"], current_cik=None, dark_days=I.DARK_DAYS)}) == ["X"]
    assert I.needs_verdict({"X": dict(doubts["COHR"], kind="short-gap")}) == []
    assert plan(idx, [rec], h, keep={"COHR": {"asof": "2022-06-30", "verdict": "cut"}})["COHR"]["proof"] == "holder"


def test_a_round_trip_needs_the_same_series_not_just_the_trusts_cik():
    """(review of #6233, F2) A fund trust's CIK is shared by every fund of it: a record in the gap under the SAME CIK
    and another fund's name (or FIGI) is not this fund's round trip; an operating company's CIK still is."""
    idx = qqq_lake()
    sibling = dict(QQQQ_IN_GAP, sym="QLD", name="PROSHARES ULTRA QQQ TR")       # same trust CIK, another series
    assert plan(idx, [QQQ_REC], {"QQQ": dict(QQQ_HELD, via=[sibling])})["QQQ"]["proof"] == "dark"
    other_figi = dict(QQQQ_IN_GAP, composite_figi="BBG000AAAAAA")
    assert plan(idx, [QQQ_REC], {"QQQ": dict(QQQ_HELD, via=[other_figi])})["QQQ"]["proof"] == "dark"
    same_figi = dict(QQQQ_IN_GAP, name="SOMETHING ELSE TRUST", composite_figi=QQQ_REC["composite_figi"])
    assert "QQQ" not in plan(idx, [QQQ_REC], {"QQQ": dict(QQQ_HELD, via=[same_figi])})
    assert I._same_series({"cik": "0000100591", "name": "ARGAN INC COM"}, {"cik": "0000100591", "name": "Argan, Inc"})
    assert not I._same_series({"cik": "0001100663", "name": "ISHARES TR MSCI EAFE"},
                              {"cik": "0001100663", "name": "iShares Gold Trust"})


def test_both_lake_writers_apply_the_same_proven_plan(tmp_path, monkeypatch):
    """(review of #6233, F5) The PC publish (publish.main, LAKE_IDENTITY_PROVEN=1, --liquid-ref) and the cloud writer
    (cloud_daily.identity_plans from the PC's identity reference in lake_state) produce identical indexes."""
    import copy
    import cloud_daily as CD
    import lake_state as LS
    import publish as P
    lake = {**qqq_lake(), "TRIP": doc("TRIP", ("2003-09-10", "2004-11-30"), ("2011-03-23", "2026-12-21"))}
    trip = {"ticker": "TRIP", "status": "ok", "name": "Trip Co", "cik": "0000000777", "composite_figi": None,
            "events": [{"date": "2018-06-04", "ticker": "TRIP"}]}
    records = [QQQ_REC, trip]
    events = tmp_path / "ticker_events.jsonl"
    events.write_text("\n".join(json.dumps(r) for r in records) + "\n", encoding="utf-8")
    monkeypatch.setattr(I, "load_holders", lambda path=None: {"QQQ": QQQ_HELD, "TRIP": dict(QQQ_HELD, type="CS")})
    monkeypatch.setattr(I, "load_keep", lambda path=None: {})
    ref = P.identity_ref("1", {"QQQ": 1})                 # QQQ liquid and unreviewed: skipped; TRIP: dark cut
    (tmp_path / "identity.json").write_bytes(ref)
    monkeypatch.setattr(P, "collect_packs", lambda roots: {("1", "2024-03"): Path("x")})
    monkeypatch.setattr(P, "build_indexes", lambda packs, **k: copy.deepcopy(lake))
    pc = {}
    monkeypatch.setattr(P, "write_indexes", lambda indexes, out: pc.update(indexes) or len(indexes))
    monkeypatch.setenv(P.PROVEN_ENV, "1")
    assert P.main(["--from", str(tmp_path), "--out", str(tmp_path / "o"), "--ticker-events", str(events),
                   "--liquid-ref", str(tmp_path / "identity.json")]) == 0
    assert pc["TRIP"]["identity"]["cut"] and "identity" not in pc["QQQ"]

    class State:
        def __init__(self, data):
            self.data = data

        def get_ref(self, name):
            if self.data is None:
                raise LS.RefMismatch(f"{name} is not in the reference manifest")
            return self.data
    monkeypatch.delenv(P.PROVEN_ENV)                      # the runner's own environment never chooses
    cloud = copy.deepcopy(lake)
    I.apply(cloud, CD.identity_plans(cloud, events, State(ref), log=lambda m: None))
    assert cloud == pc
    # no reference (a PC that never wrote one): dry, the events' plan only, as such a PC publishes
    none = copy.deepcopy(lake)
    I.apply(none, CD.identity_plans(none, events, State(None), log=lambda m: None))
    assert "identity" not in none["TRIP"] or not none["TRIP"]["identity"].get("proof")
    import pytest
    with pytest.raises(LS.RefMismatch):                    # a reference failing its hash is never read as "dry"

        class Torn(State):
            def get_ref(self, name):
                raise LS.RefMismatch(f"{name}: bytes in R2 are not the manifest's")
        CD.identity_plans(copy.deepcopy(lake), events, Torn(ref), log=lambda m: None)


def test_the_table_refuses_an_index_a_refused_proven_run_cut(monkeypatch):
    """(review of #6233, F8) The refused 11:20 CT run left QQQ cut in the local index: reading it back would put QQQ
    in the table again. A cut a KEEP of an earlier gap releases, or a liquid cut no verdict covers, refuses."""
    import pytest
    idx = qqq_lake()
    idx["QQQ"]["identity"] = {"cut": True, "proof": "holder", "since": "2011-03-23", "stitched": []}
    with pytest.raises(SystemExit) as no:
        S.starts(idx, [QQQ_REC], {}, keep={"QQQ": {"asof": "2004-11-30"}})
    assert "REFUSED: 1 index" in str(no.value) and str(no.value).endswith("QQQ")
    with pytest.raises(SystemExit):
        S.starts(idx, [QQQ_REC], {}, keep={}, liquid={"QQQ": 2})
    cut = {"QQQ": {"asof": "2004-11-30", "verdict": "cut"}}
    assert S.starts(idx, [QQQ_REC], {}, keep=cut, liquid={"QQQ": 2})["QQQ"]["since"] == "2011-03-23"
    assert S.starts(idx, [QQQ_REC], {}, keep={})["QQQ"]["proof"] == "holder"          # a published cut stays
    idx["QQQ"]["identity"]["proof"] = None                                            # an events cut: not judged
    assert S.starts(idx, [QQQ_REC], {}, keep={"QQQ": {"asof": "2004-11-30"}}, liquid={})["QQQ"]["proof"] == "events"


def test_the_table_leaves_out_an_unreviewed_liquid_cut(monkeypatch):
    idx = qqq_lake()
    h = {"QQQ": QQQ_HELD}
    assert S.starts(idx, [QQQ_REC], h, keep={})["QQQ"]["proof"] == "dark"
    skipped = []
    assert "QQQ" not in S.starts(idx, [QQQ_REC], h, keep={}, liquid={"QQQ": 2}, skipped=skipped)
    assert skipped == ["QQQ"]
    cut = {"QQQ": {"asof": "2004-11-30", "verdict": "cut"}}
    assert S.starts(idx, [QQQ_REC], h, keep=cut, liquid={"QQQ": 2})["QQQ"]["proof"] == "holder"   # (the verdict's)


def test_a_refused_publish_writes_no_local_index(tmp_path, monkeypatch):
    import publish as P
    monkeypatch.setattr(P, "collect_packs", lambda roots: {("1", "2024-03"): Path("x")})
    monkeypatch.setattr(P, "build_indexes", lambda packs, **k: qqq_lake())
    monkeypatch.setattr(P, "s3_client_from_env", lambda: object())
    monkeypatch.setattr(P, "index_client_from_env", lambda: object())
    written = []
    monkeypatch.setattr(P, "write_indexes", lambda indexes, out: written.append(out) or len(indexes))

    def refuse(*a, **k):
        raise P.BuildError("QQQ's live index names 29 pieces the new one does not")
    monkeypatch.setattr(P, "refuse_lost_history", refuse)
    argv = ["--from", str(tmp_path), "--out", str(tmp_path / "o"), "--upload", "--bucket", "b"]
    assert P.main(argv) == 2 and written == []
    monkeypatch.setattr(P, "refuse_lost_history", lambda *a, **k: None)
    monkeypatch.setattr(P, "upload", lambda *a, **k: None)
    assert P.main(argv) == 0 and written == [tmp_path / "o"]


def test_the_shipped_verdicts_cover_every_liquid_cut_the_audit_found():
    """The 73 cuts of top-1,000 names the 2026-12-23 audit read are reviewed cut verdicts, and the 7 owner calls are
    recorded as cuts (the owner's ruling, 2026-12-23)."""
    keep = I.load_keep()
    for t in "ANT MRNA SHOP APP V IBIT NOW ARM LIN B S CRTO HZN Q CEG FOX DOLE VXX GRN NRGU NRGD MDA".split():
        assert (keep.get(t) or {}).get("verdict") == "cut", t
    # the review's rulings (2026-12-23): DRS (the whole business re-listed) and AGX (Argan, by its 2003 price) KEEP
    for t, asof in (("DRS", "2008-10-22"), ("AGX", "2003-11-24")):
        assert keep[t]["asof"] == asof and keep[t].get("verdict") is None and "KEEP" in keep[t]["basis"], t
    assert keep["DMRC"].get("verdict") is None                     # (coordinator, 2026-12-23) DMRC stays KEEP


def test_the_pc_records_its_identity_inputs_for_the_cloud_writer(tmp_path, monkeypatch):
    """(review of #6233, F5) daily.py writes the mode and, under "1", the liquid ranking to ref/identity.json and to
    lake_state, the reference cloud_daily.identity_plans applies."""
    import daily as D
    import publish as P
    root = tmp_path
    (root / "ref").mkdir()
    _raw(root, [("QQQ", 1000, 500), ("CZR", 10, 40)])
    sent = {}

    class State:
        def put_ref(self, name, data, by):
            sent[name] = data
    monkeypatch.setenv(P.PROVEN_ENV, "1")
    assert D._sync_identity_ref(root, State(), "pc:x", print) is None
    assert json.loads(sent["identity.json"]) == {"mode": "1", "liquid": {"QQQ": 1, "CZR": 2},
                                                 "inputs": I.inputs_sha256()}
    assert (root / "ref" / "identity.json").read_bytes() == sent["identity.json"]
    monkeypatch.delenv(P.PROVEN_ENV)
    D._sync_identity_ref(root, State(), "pc:x", print)
    assert json.loads(sent["identity.json"]) == {"mode": "dry", "liquid": None, "inputs": I.inputs_sha256()}


def test_ids_that_disagree_with_one_cik_unknown_are_a_doubt_even_with_a_dated_listing():
    """(after #6233) One CIK unknown, another FIGI, another name, under DARK_DAYS: never silently kept, and never cut by
    itself: a DOUBT that needs a verdict, even where the vendor dates a listing at the gap (review of #6291, F1: STNC
    moved trusts and is the same fund). An INDEX record still says nothing; the same FIGI, both CIKs unknown, a record
    listed after its day, or a gap of DARK_DAYS+ (F3) is not this case."""
    idx = {"STNC": doc("STNC", ("2021-03-15", "2024-03-01"), ("2024-04-03", "2026-12-21"))}
    rec = {"ticker": "STNC", "status": "ok", "name": "Hennessy Sustainable ETF", "cik": "0000891944",
           "composite_figi": "BBG01MD4C5Q0", "events": []}
    h = {"STNC": {"asof": "2024-03-01", "name": "Stance Equity ESG Large Cap Core ETF", "cik": None,
                  "composite_figi": "BBG00ZPPWJ63", "type": "ETF", "list_date": "2021-03-15"}}
    doubts = {}
    assert plan(idx, [rec], h, doubts) == {}
    assert doubts["STNC"]["kind"] == "unknown-cik" and I.needs_verdict(doubts) == ["STNC"]
    dated = {"STNC": dict(h["STNC"], current={"list_date": "2024-04-03"})}      # the vendor dates a listing AT the gap
    d1 = {}
    assert plan(idx, [rec], dated, d1) == {} and d1["STNC"]["kind"] == "unknown-cik"
    # (F3) the limit is the clause's own, not the caller's `dark` set: a 150+ day gap with STNC left out of `dark`
    far = {"STNC": doc("STNC", ("2021-03-15", "2024-03-01"), ("2024-08-01", "2026-12-21"))}
    runs = I.current_runs(far, [rec])
    d4 = {}
    assert I.plan([rec], have=far.keys(), holders=h, runs=runs, keep={}, dark=set(), doubts=d4) == {}
    assert (d4.get("STNC") or {}).get("kind") != "unknown-cik"
    for change in ({"type": "INDEX"}, {"composite_figi": rec["composite_figi"]}, {"cik": "0000891944"},
                   {"list_date": "2025-01-01"}, {"composite_figi": None}):
        d2 = {}
        p2 = plan(idx, [rec], {"STNC": dict(h["STNC"], **change)}, d2)
        assert (d2.get("STNC") or {}).get("kind") != "unknown-cik" and not (p2.get("STNC") or {}).get("proof"), change
    both_unknown = dict(rec, cik=None)
    d3 = {}
    plan(idx, [both_unknown], h, d3)
    assert (d3.get("STNC") or {}).get("kind") != "unknown-cik"
    assert plan(idx, [rec], h, keep={"STNC": {"asof": "2024-03-01"}}) == {}                  # reviewed KEEP
    assert plan(idx, [rec], h, keep={"STNC": {"asof": "2024-03-01", "verdict": "cut"}})["STNC"]["proof"] == "holder"


def test_the_cloud_writer_applies_a_proven_plan_only_from_its_own_holder_and_keep_files(tmp_path, monkeypatch):
    """(after #6233) ref/identity.json carries the PC's holder / keep hashes; when a PROVEN reference's are not the
    checkout's (a merge between the two runs, or a PC on older code) the cloud writer skips (IdentitySkip)."""
    import cloud_daily as CD
    import publish as P
    lake = {"TRIP": doc("TRIP", ("2003-09-10", "2004-11-30"), ("2011-03-23", "2026-12-21"))}
    trip = {"ticker": "TRIP", "status": "ok", "name": "Trip Co", "cik": "0000000777", "composite_figi": None,
            "events": [{"date": "2018-06-04", "ticker": "TRIP"}]}
    events = tmp_path / "e.jsonl"
    events.write_text(json.dumps(trip) + "\n", encoding="utf-8")
    monkeypatch.setattr(I, "load_holders", lambda path=None: {"TRIP": dict(QQQ_HELD, type="CS")})
    monkeypatch.setattr(I, "load_keep", lambda path=None: {})

    class State:
        def __init__(self, data):
            self.data = data

        def get_ref(self, name):
            return self.data
    said = []
    same = CD.identity_plans(lake, events, State(P.identity_ref("1", {})), log=said.append)
    assert same["TRIP"]["proof"] == "dark" and not any("REFUSED" in m for m in said)
    import pytest
    for inputs in (dict(I.inputs_sha256(), keep="0" * 64), dict(I.inputs_sha256(), holders=None), {}):
        with pytest.raises(CD.IdentitySkip, match="differ"):           # (review of #6291, F2) never dry over a proven lake
            CD.identity_plans(lake, events, State(P.identity_ref("1", {}, inputs)), log=said.append)
    legacy = json.dumps({"mode": "1", "liquid": {}}).encode()                       # a PC on #6233's code
    with pytest.raises(CD.IdentitySkip):
        CD.read_identity_ref(State(legacy))
    assert CD.identity_plans(lake, events, State(P.identity_ref("dry", None, {})), log=said.append) == {}   # dry


def test_the_input_hash_ignores_line_endings(tmp_path, monkeypatch):
    a, b = tmp_path / "a.json", tmp_path / "b.json"
    a.write_bytes(b'{"keep": {"X": 1}}\n')
    b.write_bytes(b'{\r\n "keep": {"X": 1}\r\n}\r\n')
    monkeypatch.setattr(I, "HOLDERS_FILE", a)
    monkeypatch.setattr(I, "KEEP_FILE", a)
    first = I.inputs_sha256()
    monkeypatch.setattr(I, "KEEP_FILE", b)
    assert I.inputs_sha256() == first and first["keep"]
    b.write_bytes(b'{"keep": {"X": 2}}')
    assert I.inputs_sha256()["keep"] != first["keep"]
    monkeypatch.setattr(I, "KEEP_FILE", tmp_path / "missing.json")
    assert I.inputs_sha256()["keep"] is None
    # the same content with its keys in another order hashes the same (sort_keys: a rewrite may reorder them)
    c, e = tmp_path / "c.json", tmp_path / "e.json"
    c.write_text('{"b": 1, "a": {"y": 2, "x": 3}}', encoding="utf-8")
    e.write_text('{"a": {"x": 3, "y": 2}, "b": 1}', encoding="utf-8")
    monkeypatch.setattr(I, "KEEP_FILE", c)
    first = I.inputs_sha256()["keep"]
    monkeypatch.setattr(I, "KEEP_FILE", e)
    assert I.inputs_sha256()["keep"] == first
