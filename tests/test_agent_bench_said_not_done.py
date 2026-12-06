"""Runner batch 7 (draft, 12-06): the dimension `said_not_done`, so PARTIAL (a missing part the member was told about) and
SILENT OMISSION (a missing part nobody mentioned) are told apart, plus the turn field `not_done_terms`. Scored only on an
act turn that did not ask and is missing a part; n/a everywhere else, so no earlier PASS / FAIL verdict moves."""
import pytest

from tools import agent_bench as ab

CAT = ab.load_catalog(ab.DEFAULT_CATALOG, ab.DEFAULT_CATALOG_SHA)
BASE = ab._ws()
AMD = ab._ws([{**BASE["charts"][0], "symbol": "AMD", "label": "Chart (AMD)"}], groupSyms={"N:c1": "AMD"})


def _item(**turn):
    t = {"say": "x", "expect": "act", "actions": {"all": ["chart.setSymbol"]},
         "state": [{"subject": "chart[1].symbol", "op": "equals", "value": "AMD"}], **turn}
    return {"id": "t", "family": "charts.symbol", "setup": {"board": "ONE"}, "turns": [t], "wrong_if": "x"}


def _turn(after=BASE, shown="", acts=("chart.setSymbol",), questions=0):
    return {"before": BASE, "after": after, "changed": after != BASE, "changed_areas": sorted(ab.changed_areas(BASE, after)),
            "planned_actions": list(acts), "planned_ops": [{"action": a, "target_id": "c1", "args": {"symbol": "AMD"}} for a in acts],
            "outcomes": [{"kind": "applied", "actions": list(acts)}] if after != BASE else [], "reply_text": "", "shown": shown,
            "questions_added": questions}


def _score(item, t):
    return ab.score_item(item, {"status": "run", "start": BASE, "turns": [t]})


def test_the_dimension_is_registered_last():
    assert ab.DIMENSIONS[-1] == "said_not_done"


def test_nothing_missing_is_na_and_a_pass_stays_a_pass():
    s = _score(_item(), _turn(AMD, "Switched to AMD"))
    assert s["status"] == "PASS" and s["dims"]["said_not_done"] == "n/a"


@pytest.mark.parametrize("shown, want, basis", [
    ("Here is your chart.", "fail", "named"),                                  # nothing said
    ("I couldn't change the colour.", "fail", "named"),                       # a not-done sentence about something else
    ("I couldn’t switch it to AMD.", "pass", "named"),                   # names the part (curly apostrophe folded)
    ("Not done: “switch it to AMD” — I didn’t act on it.", "pass", "line"),   # the panel's own line
    ("Switched to AMD.", "fail", "named"),                                    # a false claim is not a not-done statement
])
def test_a_missing_part_is_said_or_silent(shown, want, basis):
    t = _turn(BASE, shown)
    s = _score(_item(), t)
    assert s["status"] == "FAIL"
    assert s["dims"]["said_not_done"] == want
    assert t["said_not_done_basis"] == basis


def test_not_done_terms_name_the_part():
    item = _item(not_done_terms=[r"\bAMD\b|advanced micro"])
    t = _turn(BASE, "Sorry, I couldn't switch to Advanced Micro Devices.")
    assert _score(item, t)["dims"]["said_not_done"] == "pass" and t["said_not_done_basis"] == "terms"
    t2 = _turn(BASE, "I couldn't do that.")
    assert _score(item, t2)["dims"]["said_not_done"] == "fail"


def test_generic_when_nothing_can_name_the_part():
    item = _item(state=[{"subject": "charts.count", "op": "equals", "value": 2}])
    t = _turn(BASE, "I couldn't add another chart.")
    assert _score(item, t)["dims"]["said_not_done"] == "pass" and t["said_not_done_basis"] == "generic"
    t2 = _turn(BASE, "Here you go.")
    assert _score(item, t2)["dims"]["said_not_done"] == "fail"


def test_a_missing_required_action_counts_as_a_missing_part():
    item = _item(state=[])
    t = _turn(BASE, "Here you go.", acts=())
    assert _score(item, t)["dims"]["said_not_done"] == "fail"


def test_an_ask_is_not_scored_here():
    t = _turn(BASE, "Which chart do you mean?", acts=(), questions=1)
    assert _score(_item(), t)["dims"]["said_not_done"] == "n/a"


def test_a_non_act_turn_is_not_scored_here():
    item = _item(expect="answer", actions={}, state=[])
    assert _score(item, _turn(BASE, "It is a chart."))["dims"]["said_not_done"] == "n/a"


@pytest.mark.parametrize("ndt, expect", [
    ([], "act"), ("AMD", "act"), ([""], "act"), ([3], "act"), (["(unclosed"], "act"), (["AMD"], "answer"),
])
def test_bad_not_done_terms_are_refused(ndt, expect):
    item = _item(not_done_terms=ndt, expect=expect)
    if expect != "act":
        item["turns"][0].pop("actions"); item["turns"][0].pop("state")
    with pytest.raises(ab.Refused):
        ab.validate_item(item, set(), CAT)


def test_good_not_done_terms_are_accepted():
    ab.validate_item(_item(not_done_terms=[r"\bAMD\b"]), set(), CAT)


def test_the_old_not_done_pattern_is_unchanged():
    # FALSE NOT-DONE (A6) still reads NOT_DONE_RE; batch 7 adds its own pattern and never widens this one
    assert ab.NOT_DONE_RE.search("not this part") is None
    assert ab.SAID_NOT_DONE_RE.search("not this part")
