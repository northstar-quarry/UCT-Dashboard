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


def test_an_unreviewed_cut_of_a_liquid_name_stops_the_publish_and_a_reviewed_one_passes():
    import publish as P
    import pytest
    plans = {"QQQ": {"since": "2011-03-23", "cut": True, "segments": [], "proof": "holder"},
             "CZR": {"since": "2020-07-21", "cut": True, "segments": [], "proof": "holder"},
             "META": {"since": "2022-06-09", "cut": False, "segments": [{"sym": "FB"}]},          # events: not judged
             "MMA": {"since": "2024-03-28", "cut": True, "segments": []},           # an events cut: not judged
             "AAA": {"since": "2020-09-09", "cut": True, "segments": [], "proof": "dark"}}         # not liquid
    liquid = {"QQQ": 3, "CZR": 400, "META": 7, "MMA": 9}
    keep = {"CZR": {"asof": "2020-07-17", "verdict": "cut"}}
    with pytest.raises(P.BuildError) as e:
        P.refuse_unreviewed_liquid_cuts(plans, liquid, keep)
    assert "QQQ(#3)" in str(e.value) and "CZR" not in str(e.value) and "\n" not in str(e.value)
    P.refuse_unreviewed_liquid_cuts({t: p for t, p in plans.items() if t != "QQQ"}, liquid, keep)   # passes
    with pytest.raises(P.BuildError):                                       # a KEEP entry is not a cut verdict
        P.refuse_unreviewed_liquid_cuts(plans, liquid, dict(keep, QQQ={"asof": "2004-11-30"}))


def test_a_refused_publish_writes_no_local_index(tmp_path, monkeypatch):
    import publish as P
    monkeypatch.setattr(P, "collect_packs", lambda roots: {("1", "2024-03"): Path("x")})
    monkeypatch.setattr(P, "build_indexes", lambda packs, **k: qqq_lake())
    monkeypatch.setattr(P, "s3_client_from_env", lambda: object())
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
    for t in "ANT MRNA SHOP APP V IBIT NOW ARM LIN B S CRTO HZN Q CEG FOX DOLE VXX GRN NRGU NRGD".split():
        assert (keep.get(t) or {}).get("verdict") == "cut", t
