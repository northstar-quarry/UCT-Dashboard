"""(2026-12-10, owner principle: lift the class) AN ORDERED SEQUENCE IS A STATE MACHINE, in every lane.

The 60-idea slice's weakest categories were state_machine and drawing_set: state_machine-028 ("Oversold ..., Bounce when
close back above the 5 SMA, Exit when above the 20 SMA") was built FOUR times as independent conditions, so a Bounce
fired on any up bar with no Oversold before it; vcp-contraction-boxes (successive pullbacks, each tighter than the one
before) is the same class over swings. One rule, in the block every lane reads (`door_build_rules.RULES`)."""
from api.services import door_build_rules as rules
from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs


def test_THE_RULE_an_ordered_sequence_is_a_state_machine_in_every_lane():
    r = rules.SEQUENCE_RULE
    assert "STATE MACHINE" in r and "only from the stage before it" in r and "back to the start" in r
    assert "never the signal" in r                                              # the 028 failure, named
    assert "the one before it" in r and "stored" in r                           # successive swings (VCP)
    assert all(lane_word in r for lane_word in ("accum", "`var`", "bar.state"))    # each lane's carried value
    assert all(r in rules.text(lane) for lane in ("formula", "js", "script"))


def test_each_lane_prompt_carries_it():
    assert rules.SEQUENCE_RULE in dc.system_prompt()
    assert rules.SEQUENCE_RULE in "".join(b["text"] for b in sjs.system_blocks())
    assert rules.SEQUENCE_RULE in rules.text()            # the Pine lane's block (`script_conversation`)
    assert "door_build_rules.text()" in open(sc.__file__, encoding="utf-8").read()
