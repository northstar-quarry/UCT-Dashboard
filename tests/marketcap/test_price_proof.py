"""M3.4 (2026-12-23): a split the raw official price proves is applied whatever the counts look like; a count that is
unchanged across it is withheld; the checks know a detector that has not caught up with a split."""
from __future__ import annotations

import json
import math
import sqlite3
from datetime import date
from types import SimpleNamespace as NS

from api.services.marketcap import adjudication_records as AR
from api.services.marketcap import build as Bd
from api.services.marketcap import magnitude_scan as MS
from api.services.marketcap.identity import foreign_ticker_end


def S(ex, ratio):
    return NS(ex_date=ex, ratio=ratio)


def O(as_of, value):
    return NS(as_of=as_of, value=value)


def test_a_split_the_prices_were_rebased_for_is_proven():
    ev = {"RBNE": [(date(2026, 11, 24), 75.0)], "OLD": []}
    assert Bd.price_proven(S(date(2026, 11, 24), 1 / 75), 1, ev)
    assert not Bd.price_proven(S(date(2026, 11, 24), 1 / 7.5), 1, ev)         # another factor
    assert not Bd.price_proven(S(date(2026, 11, 23), 1 / 75), 1, ev)          # another day
    assert not Bd.price_proven(S(date(2013, 6, 17), 100.0), 2, ev)            # INVA: nothing proves it
    fwd = {"BUUU": [(date(2026, 10, 26), 0.1)]}
    assert Bd.price_proven(S(date(2026, 10, 26), 10.0), 1, fwd)


def test_the_hand_read_split_really_moved_the_raw_price_by_its_factor():
    for (_cik, _d), (ratio, before, after) in Bd.PRICE_PROVEN_SPLITS.items():
        assert abs(math.log(after / before * ratio)) < math.log(1.5)
    assert Bd.price_proven(S(date(2026, 8, 31), 1 / 35), 1948864, {})
    assert not Bd.price_proven(S(date(2026, 8, 31), 1 / 35), 7, {})


def test_a_count_equal_to_the_share_across_a_proven_split_is_undecided():
    s = S(date(2026, 10, 26), 10.0)
    assert Bd.unchanged_across(s, [O(date(2025, 6, 30), 5e6), O(date(2026, 10, 26), 5e6)]) == date(2026, 10, 26)
    assert Bd.unchanged_across(s, [O(date(2025, 6, 30), 1e7), O(date(2026, 10, 26), 14878000)]) is None
    assert Bd.unchanged_across(s, [O(date(2026, 10, 26), 5e6)]) is None                          # nothing before it
    assert Bd.unchanged_across(S(date(2026, 10, 26), 1.05), [O(date(2025, 6, 30), 5e6), O(date(2026, 10, 27), 5e6)]) is None


def test_an_offering_after_a_reverse_split_stops_an_old_count():
    s = S(date(2026, 4, 13), 0.05)
    offers = [date(2026, 1, 5), date(2026, 8, 10)]
    assert Bd.offering_after_split(s, [date(2025, 9, 30)], offers) == date(2026, 8, 10)          # PN
    assert Bd.offering_after_split(s, [date(2025, 9, 30), date(2026, 5, 10)], offers) is None    # recounted after it
    assert Bd.offering_after_split(s, [date(2026, 3, 31)], offers) is None                       # a recent count
    assert Bd.offering_after_split(S(date(2026, 4, 13), 4.0), [date(2025, 9, 30)], offers) is None


def test_relisting_events_to_the_same_symbol_are_not_another_company():
    """OLOX: rows from its own list_date, one event to OLOX on its split day, after a long trading break."""
    days = [date(2017, 6, 22), date(2025, 9, 5), date(2026, 5, 8), date(2026, 5, 11)]
    ev = [(date(2026, 5, 8), "ticker_change", "OLOX")]
    assert foreign_ticker_end("OLOX", days, ev, date(2017, 6, 22)) is None
    assert foreign_ticker_end("OLOX", days, ev, date(2026, 5, 8)) is not None                    # listed only then
    cor = [(date(2003, 9, 10), "ticker_change", "ABC"), (date(2023, 8, 30), "ticker_change", "COR")]
    assert foreign_ticker_end("COR", [date(2020, 1, 2), date(2023, 8, 29), date(2023, 8, 30)], cor, date(2020, 1, 2))


def test_the_detector_before_a_split_is_recognised_only_in_its_own_direction(tmp_path):
    assert MS.detector_pre_split(0.1, [0.1]) and MS.detector_pre_split(0.058, [0.1])             # IGC, DGNX
    assert not MS.detector_pre_split(0.1, [10.0])                                                # BUUU: ours is behind
    assert not MS.detector_pre_split(0.092, []) and not MS.detector_pre_split(0.01, [0.1])
    (tmp_path / "ref.jsonl").write_text(json.dumps(["IGC", {}, [["2013-04-19", 10, 1], ["2026-12-15", 10, 1]], []]) + "\n")
    assert MS._recent_splits(str(tmp_path), 20261222) == {"IGC": [0.1]}
    assert MS._recent_splits(str(tmp_path), 20270222) == {}                                      # it had time to catch up


def test_a_count_before_the_split_bridges_real_issuance():
    B = sqlite3.connect(":memory:")
    B.execute("CREATE TABLE observation(issuer_id, class_key, as_of, raw_value, accession)")
    B.execute("INSERT INTO observation VALUES('cik:1','COMMON','2026-08-14',6506860,'a')")
    c = {"issuer": "cik:1", "class": "COMMON", "split_ex": "2026-10-01", "split_ratio": 0.1, "price_step": [None, None, 1.04],
         "before": {"served_sessions": 62, "obs": ["2026-05-14", "", "", 626860.0, 62686.0]},
         "after": {"served_sessions": 10, "obs": ["2026-12-08", "", "", 650967.0, 650967.0]}}
    assert AR.classify_new(c, B)[1:3] == ("PROVEN_CORRECT", "BRIDGED_BY_PRE_SPLIT_COUNT")
    assert AR.classify_new({**c, "split_ratio": 0.5}, B)[1] == "UNRESOLVED_REVIEW"
    assert AR.classify_new(c)[1] == "UNRESOLVED_REVIEW"


def _gap(k, lo, hi, direction="FORWARD"):
    return {"k": k, "direction": direction, "prev_asof": lo, "next_asof": hi, "date": hi}


def _closes(*pairs):
    d = {date.fromisoformat(a): b for a, b in pairs}
    return sorted(d), d


def test_new_shares_are_not_a_split_when_the_real_price_never_fell_by_the_factor():
    lo, hi = date(2026, 10, 30), date(2026, 11, 9)
    calm = _closes(("2026-10-29", 10.0), ("2026-11-02", 9.5), ("2026-11-06", 9.8), ("2026-11-10", 9.1))
    fell = _closes(("2026-10-29", 10.0), ("2026-11-02", 9.5), ("2026-11-06", 4.7), ("2026-11-10", 4.6))
    assert Bd.price_shows_no_split(_gap(2, lo, hi), 1, *calm)
    assert not Bd.price_shows_no_split(_gap(2, lo, hi), 1, *fell)                        # a 2-for-1 is still possible
    assert not Bd.price_shows_no_split(_gap(2, lo, hi, "REVERSE"), 1, *calm)             # a count that fell stays held
    assert not Bd.price_shows_no_split(_gap(2, date(2026, 9, 1), hi), 1, *calm)          # adjusted rows prove nothing
    holed = _closes(("2026-10-29", 10.0), ("2026-11-10", 9.1))
    assert not Bd.price_shows_no_split(_gap(2, lo, hi), 1, *holed)                       # a break could hide it
    assert not Bd.price_shows_no_split(_gap(2, lo, date(2026, 11, 20)), 1, *calm)        # the rows end too early


def test_a_hand_read_window_answers_only_for_its_own_counts():
    lo, hi = date(2026, 7, 24), date(2026, 10, 30)
    assert Bd.price_shows_no_split(_gap(2, lo, hi), 906107, [], {})                      # EQR + AVB
    assert not Bd.price_shows_no_split(_gap(2, lo, date(2026, 10, 31)), 906107, [], {})
    assert not Bd.price_shows_no_split(_gap(2, lo, hi), 1, [], {})
    assert all(f < 1.5 and lo_ <= Bd.PRICE_ROOT_LAST < hi_ for (_c, lo_, hi_), f in Bd.RAW_FALLS_READ.items())


def test_a_split_the_counts_deny_and_the_price_shows_is_seen():
    """OPNW 2026-09-29: 0.9766 -> 8.14 on its 1-for-10, counts 13.17M then 13.47M."""
    days, c = _closes(("2026-09-28", 0.9766), ("2026-09-29", 8.14))
    assert Bd.price_moved_by(S(date(2026, 9, 29), 0.1), days, c)
    assert not Bd.price_moved_by(S(date(2026, 9, 29), 1 / 50), days, c)
    flat, f = _closes(("2026-09-28", 0.98), ("2026-09-29", 1.01))
    assert not Bd.price_moved_by(S(date(2026, 9, 29), 0.1), flat, f)


def test_a_symbol_taken_from_another_company_is_dated():
    """Indivior (INDV) took the symbol SUPN on 2026-11-03; SUPN had been Supernus Pharmaceuticals since 2012."""
    from api.services.marketcap.identity import Ref
    ev = [(date(2012, 5, 2), "ticker_change", "SUPN"), (date(2026, 11, 3), "ticker_change", "SUPN")]
    supn = Ref("SUPN", cik=1625297, share_class_figi="F", events=ev)
    indv = Ref("INDV", cik=1625297, share_class_figi="F")
    o, p = [date(2014, 12, 29), date(2026, 11, 2)], [date(2012, 5, 1), date(2026, 11, 2), date(2026, 11, 3)]
    assert Bd.symbol_taken_on(supn, indv, 1625297, o, p) == date(2026, 11, 3)
    assert Bd.symbol_taken_on(supn, Ref("INDV", cik=1625297, share_class_figi="G"), 1625297, o, p) is None   # another class
    assert Bd.symbol_taken_on(supn, Ref("INDV", cik=1625297), 1625297, o, p) is None                         # not recorded
    assert Bd.symbol_taken_on(supn, indv, 7, o, p) is None
    assert Bd.renamed_on(supn, indv, 1625297) == date(2026, 11, 3) and Bd.renamed_on(indv, supn, 1625297) is None
    assert Bd.symbol_taken_on(supn, indv, 1625297, o + [date(2026, 11, 5)], p) is None                       # both still trade
    assert Bd.symbol_taken_on(supn, indv, 1625297, o, [date(2026, 11, 3)]) is None                           # nothing to cut


def test_a_hand_read_offering_states_a_multiple_of_the_count_in_force():
    for rows in Bd.ISSUANCE_READ.values():
        for _day, accn, before, after in rows:
            assert after >= 3 * before and len(accn) == 20
