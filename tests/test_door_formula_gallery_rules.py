"""(2026-12-10) the house gallery readings in the formula lane's own terms."""
from __future__ import annotations
from api.services import definition_conversation as dc
from tests.test_door_sweep_final2_classes_dec3 import provider  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, emits, env, empty_view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


# ── (round 2) the gallery's readings in the FORMULA lane's own terms (#4592 put them in the Pine lane; on the 1531d7
# rig high-52w-proximity was built HERE with `highest(high, 252)[1]` and guides named "0 times Close") ──────────────────
def test_the_formula_prompt_carries_the_gallery_readings():
    from api.services import door_build_rules as rules
    text = dc.system_prompt()
    for rule in (rules.FORMULA_LATEST_EVENT_RULE, rules.FORMULA_FROM_HIGH_RULE, rules.FORMULA_GUIDE_LINE_RULE,
                 rules.FORMULA_DIVERGENCE_RULE, rules.EVERY_CONDITION_RULE):
        assert rule in text
    assert "highest(high, 252)" in rules.FORMULA_FROM_HIGH_RULE and "[1]" in rules.FORMULA_FROM_HIGH_RULE
    assert "set_levels" in rules.FORMULA_GUIDE_LINE_RULE and "0 times Close" in rules.FORMULA_GUIDE_LINE_RULE
    assert "pivothigh(high" in rules.FORMULA_DIVERGENCE_RULE and "valuewhen" in rules.FORMULA_DIVERGENCE_RULE
    assert "MOST RECENT" in rules.FORMULA_LATEST_EVENT_RULE
    # EVERY_CONDITION_RULE is every lane's: the JS contract states it in its own terms, so the block leaves it out there
    from api.services import script_js_conversation as sjs
    assert rules.EVERY_CONDITION_RULE not in rules.text("js") and "EVERY condition" in sjs.contract()


# ── (2026-12-20, P5564 alerts-D006/D007) an alert on a yes/no condition is seen on the candles, not as a 0/1 pane ──────
def test_the_formula_prompt_builds_an_alert_condition_as_marks_on_the_candles():
    from api.services import door_build_rules as rules
    assert rules.FORMULA_ALERT_MARK_RULE in dc.system_prompt()
    assert "set_marker" in rules.FORMULA_ALERT_MARK_RULE and "placement \"price\"" in rules.FORMULA_ALERT_MARK_RULE
    assert "0/1 line" in rules.FORMULA_ALERT_MARK_RULE
    # the formula lane's own words: the script lanes draw marks in their own terms
    assert rules.FORMULA_ALERT_MARK_RULE not in rules.text("js") and rules.FORMULA_ALERT_MARK_RULE not in rules.text("script")
