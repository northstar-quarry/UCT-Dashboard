"""Runner batch 4 (12-05): the subject `screener.last_run.saved_id`, so an UNDATED saved-screen run through production's
gateway route (which records no conditions, only the saved screen's id) is scored on the screen it named.
The panel already records `last_run.saved_id` (bench.live.test.jsx); this is the runner side only."""
import pytest

from tools import agent_bench as ab

SEEDED = ab.seeded_saved_ids({"saved_screens": [{"name": "A", "filters": []}, {"name": "B", "filters": []}]})


def _p(op, value=None):
    p = {"subject": ab.SAVED_ID_SUBJECT, "op": op}
    if value is not None or op in ("equals", "not_equals"):
        p["value"] = value
    return p


def test_seeded_ids_are_100_plus_the_index():
    assert SEEDED == [100, 101]
    assert ab.seeded_saved_ids({}) == []


def test_the_subject_is_known():
    assert ab.SUBJECT_RE.match(ab.SAVED_ID_SUBJECT)


@pytest.mark.parametrize("p", [_p("equals", 101), _p("not_equals", 100), _p("exists"), _p("absent")])
def test_valid_predicates_are_accepted(p):
    ab._check_predicates([p], {}, "ONE", "w", SEEDED)


@pytest.mark.parametrize("p, why", [
    (_p("equals", 102), "not a seeded id"),
    (_p("equals", 7), "the default screen is not seeded by the item"),
    (_p("equals", "101"), "a string"),
    (_p("equals", True), "a bool"),
    (_p("equals", None), "None"),
    (_p("contains", 101), "an op it does not take"),
    (_p("unchanged"), "an op it does not take"),
])
def test_bad_predicates_are_refused(p, why):
    with pytest.raises(ab.Refused):
        ab._check_predicates([p], {}, "ONE", "w", SEEDED)


def test_with_no_seeded_screens_equals_is_refused():
    with pytest.raises(ab.Refused):
        ab._check_predicates([_p("equals", 100)], {}, "ONE", "w", [])


def test_the_value_read_from_the_record():
    gw = {"filters": [], "sort": None, "saved_id": 101, "route": "gateway"}
    assert ab.subject_value({}, {}, ab.SAVED_ID_SUBJECT, gw) == 101
    assert ab.subject_value({}, {}, ab.SAVED_ID_SUBJECT, {"filters": [{"key": "price"}], "sort": None}) is None
    assert ab.subject_value({}, {}, ab.SAVED_ID_SUBJECT, None) is ab._MISSING


def test_scoring_a_gateway_run():
    base = ab._ws()
    turn = lambda lr: {"after": base, "panel_after": {}, "last_run": lr}  # noqa: E731
    assert ab.check(_p("equals", 101), turn({"filters": [], "saved_id": 101, "route": "gateway"}), base)
    assert not ab.check(_p("equals", 101), turn({"filters": [], "saved_id": 100, "route": "gateway"}), base)
    assert not ab.check(_p("equals", 101), turn({"filters": [], "sort": None}), base)
    assert not ab.check(_p("equals", 101), turn(None), base)
    assert ab.check(_p("exists"), turn({"filters": [], "saved_id": 100}), base)
    assert not ab.check(_p("exists"), turn(None), base)


def test_the_selftest_still_scores_every_planted_failure():
    assert ab.selftest(quiet=True) is None
