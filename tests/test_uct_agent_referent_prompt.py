"""REFERENT RESOLVER family 2 (#4010, AUDIT-1 ruling b): the server prompt stays MASTER'S, byte for byte. `subject_charts` is
enforced in the browser only (referents.js / useAgent.js); the prompt wording for it is a later PR of its own. This pin fails on
any prompt change, so that later PR has to re-pin it on purpose. Text-only checks: no model call."""
import hashlib

from api.services.uct_agent import turn

# sha256 of turn.system_prompt([]) on master (origin/master turn.py, byte-identical to this branch's)
MASTER_PROMPT_SHA = "cb45130a344ba5954bc10dcfd83abb10053deb46f63c1e35a8524d8b31e64583"


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def test_the_prompt_is_masters_byte_for_byte():
    assert _sha(turn.system_prompt([])) == MASTER_PROMPT_SHA


def test_control_the_pin_sees_a_one_character_change():
    p = turn.system_prompt([])
    assert _sha(p + " ") != MASTER_PROMPT_SHA
    assert _sha(p.replace("clarify", "clarifY", 1)) != MASTER_PROMPT_SHA


def test_no_subject_charts_wording_and_the_this_chart_rule_is_masters():
    p = turn.system_prompt([])
    assert "subject_charts" not in p
    assert "with several charts and none selected, clarify" in p
