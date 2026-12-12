"""(2026-12-11, consistency study on the 14 flip ids, blind grade pairI) two self-check classes:

* house_gallery-011 (2 of 3 samples): the asked zero guide line, an output the build named `0`, was found "the same value
  (0) on every bar"; the repair then made the reply say "a flat zero line can't be plotted" (a false limit) and drop it.
  A flat output named by its own value or role (a guide) is flat by design.
* stats_table-023: a hold rate of 100 on every bar (the touch bar's own close counted) was found flat, and its repair
  now carries the outcome-after-event rule."""
from api.services import door_build_rules as rules
from api.services import door_self_verify as dsv


def _flat(label, value=0.0):
    meta = {"outputs": {"g": {"type": "line", "label": label}}}
    return dsv.check_plots(meta, {"g": [value] * 200}, dsv.intent_of("plot how far the close is below the high"))


def test_A_GUIDE_NAMED_BY_ITS_VALUE_OR_ROLE_is_flat_by_design():
    for label in ("0", "-15", "70", "50%", "Zero line", "midline", "Upper level", "threshold"):
        assert _flat(label) == [], label


def test_CONTROL_a_flat_measure_is_still_found():
    assert [f.code for f in _flat("Hit rate %", 100.0)] == ["plots-flat"]
    assert [f.code for f in _flat("Distance from high")] == ["plots-flat"]


def test_A_RATE_STUCK_AT_0_OR_100_is_repaired_with_the_outcome_rule():
    found = _flat("Hit rate %", 100.0)
    assert rules.OUTCOME_AFTER_EVENT_RULE in dsv.repair_note({}, found)
    assert rules.OUTCOME_AFTER_EVENT_RULE not in dsv.repair_note({}, _flat("Distance from high", 3.5))


def test_THE_REGISTRY_a_guide_line_is_never_a_limit():
    """(house_gallery-011) "a flat zero line can't be plotted" is false on every lane: the repair is asked to draw it"""
    from api.services import capability_registry as c
    for lane in ("formula", "js", "pine"):
        got = c.claims("A flat zero line can't be plotted here, so I left it out.", lane)
        assert [x["verdict"] for x in got] == ["false-limit"] and got[0]["topic"] == "guide_lines", (lane, got)
