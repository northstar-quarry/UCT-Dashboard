"""(2026-12-25) WHAT IS ON THE CHART FIRST, THEN WHAT TO CHECK; SHORT; SETTINGS ONLY WHEN ASKED; NO OFFER ON EVERY TURN
(`reply_brief`).

The script lanes' writer, the reply check and the JavaScript contract's rule 6 are asked for the new order, length,
settings and offer rules; two door steps follow them with no model call (a follow-up's closing offer is taken out, no
settings inventory on a first build). ``DOOR_REPLY_BRIEF=off`` gives every instruction and step exactly as before. The
formula lane is unchanged. The replies below are written for this test.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys

import pytest

from api.services import reply_brief as rb
from api.services import reply_voice as rv
from api.services import reply_voice_shape as sh
from api.services import script_reply as sr

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIRST = ("A blue line is the 20-day average and a green arrow marks each close back above it. "
         "Want an alert when an arrow prints?")
FOLLOW = "The arrows are now orange. Want them bigger too?"
JS = ("indicator({ name: 'Reclaim', pane: 'price', inputs: { n: { type: 'int', default: 20, label: 'Average length' } }, "
      "outputs: { a: { type: 'line', label: 'Average', color: '#2962ff' } }, compute(bar) { return { a: bar.close } } })")


def _prompts(env: str) -> dict:
    """The prompt texts a process started with ``DOOR_REPLY_BRIEF=<env>`` builds (they are read once, at import)."""
    code = ("import json, re\n"
            "from api.services import reply_voice as rv, script_reply as sr, script_js_conversation as sjs\n"
            "from api.services import script_conversation as sc, definition_conversation as dc\n"
            "print(json.dumps({'rules': rv.SCRIPT_REPLY_RULES, 'master_rules': rv.MASTER_SCRIPT_REPLY_RULES,\n"
            "  'edit': rv.EDIT_SHORT_RULE, 'master_edit': rv.MASTER_EDIT_SHORT_RULE, 'check': sr.CHECK_SYSTEM,\n"
            "  'master_check': sr.MASTER_CHECK_SYSTEM, 'contract': sjs.contract(), 'ask': sr.REPLY_ASK,\n"
            "  'js': sjs.TOOL['input_schema']['properties']['reply']['description'],\n"
            "  'pine': sc.TOOL['input_schema']['properties']['reply']['description'], 'formula': dc.REPLY_DESCRIPTION}))\n")
    env_vars = {**os.environ, "DOOR_REPLY_BRIEF": env, "PYTHONPATH": ROOT, "PYTHONIOENCODING": "utf-8"}
    out = subprocess.run([sys.executable, "-c", code], cwd=ROOT, env=env_vars, capture_output=True, text=True,
                         encoding="utf-8", timeout=300)
    assert out.returncode == 0, out.stderr[-2000:]
    return json.loads(out.stdout.strip().splitlines()[-1])


@pytest.fixture(scope="module")
def both():
    return {"on": _prompts("on"), "off": _prompts("off")}


def test_SWITCH_OFF_every_instruction_is_master_s_exactly(both):
    off = both["off"]
    assert off["rules"] == off["master_rules"] == " ".join(
        (rv.READ_IT_RULE, rv.DEFAULTS_RULE, rv.PLAIN_WORDS_RULE, rv.ONE_NEXT_STEP_RULE, sh.REPLY_SHAPE_RULE))
    assert off["edit"] == off["master_edit"] and off["check"] == off["master_check"]
    assert rb.MASTER_CONTRACT_REPLY in off["contract"] and rb.CONTRACT_REPLY not in off["contract"]
    raw = open(os.path.join(ROOT, "api", "data", "script_lane_contract.md"), encoding="utf-8").read()
    assert raw.count(rb.MASTER_CONTRACT_REPLY) == 1


def test_ON_the_script_lanes_are_asked_for_the_new_order_settings_and_offer(both):
    on = both["on"]
    for part in (rb.ORDER_RULE, rb.SETTINGS_RULE, rb.OFFER_RULE):
        assert part in on["rules"] and part in on["js"] and part in on["pine"] and part in on["ask"]
    for old in (rv.ONE_NEXT_STEP_RULE, rv.DEFAULTS_RULE, sh.REPLY_SHAPE_RULE):
        assert old not in on["rules"] and old not in on["js"] and old not in on["pine"]
    assert on["edit"] == rb.EDIT_RULE and "no offer" in rb.EDIT_RULE and "then the one offer" not in on["js"]
    assert rb.CONTRACT_REPLY in on["contract"] and rb.MASTER_CONTRACT_REPLY not in on["contract"]
    assert "under 80 words" in rb.ORDER_RULE.replace("Under about", "under") and "50 on a change" in rb.ORDER_RULE


def test_ON_the_formula_lane_is_not_changed(both):
    assert both["on"]["formula"] == both["off"]["formula"] and rv.ONE_NEXT_STEP_RULE in both["on"]["formula"]


def test_ON_the_reply_check_says_the_new_rules_and_keeps_every_truth_rule(both):
    on, master = both["on"]["check"], both["off"]["check"]
    for old, new in rb.CHECK_EDITS:
        assert master.count(old) == 1 and old not in on and new in on
    # every other sentence of the check is as it was: its truth rules among them
    assert on.replace(rb.CHECK_EDITS[0][1], "").replace(rb.CHECK_EDITS[1][1], "").replace(rb.CHECK_EDITS[2][1], "") == \
        master.replace(rb.CHECK_EDITS[0][0], "").replace(rb.CHECK_EDITS[1][0], "").replace(rb.CHECK_EDITS[2][0], "")
    assert "Your first job is to take out or correct what is not true." in on


def test_ON_the_instructions_are_no_longer_than_before(both):
    def size(p):
        rule6 = rb.CONTRACT_REPLY if rb.CONTRACT_REPLY in p["contract"] else rb.MASTER_CONTRACT_REPLY
        return len(p["rules"]) + len(p["edit"]) + len(p["check"]) + len(rule6)
    assert size(both["on"]) <= size(both["off"])


# ── the door steps ─────────────────────────────────────────────────────────────────────────────────────────────────
def test_a_follow_up_s_closing_offer_is_taken_out():
    assert rb.without_followup_offer(FOLLOW, first=False) == "The arrows are now orange."


@pytest.mark.parametrize("said, first", [
    (FIRST, True),                                                     # a first build keeps its one offer
    ("The arrows are now orange. Which average did you mean, the 20 or the 50?", False),   # a question, not an offer
    ("Want them bigger too?", False),                                  # nothing but the question
    ("The arrows are now orange.", False),
])
def test_CONTROL_what_is_not_a_follow_up_s_offer_is_kept(said, first):
    assert rb.without_followup_offer(said, first=first) == said


def test_SWITCH_OFF_a_follow_up_keeps_its_offer(monkeypatch):
    monkeypatch.setenv(rb.ENV, "off")
    assert rb.without_followup_offer(FOLLOW, first=False) == FOLLOW


@pytest.mark.parametrize("lane", ["js", "pine"])
def test_the_shape_step_takes_a_script_follow_up_s_offer_out(lane):
    assert sh.shaped(FOLLOW, "make the arrows orange", lane=lane, built=JS, first=False) == "The arrows are now orange."


def test_CONTROL_the_formula_lane_keeps_its_follow_up_offer():
    assert sh.shaped(FOLLOW, "make the arrows orange", lane="formula", built=None, first=False) == FOLLOW


def test_a_first_script_build_gets_no_settings_inventory(monkeypatch):
    # (with the switch off the shape step adds "You can change these ..." and the lane adds "Numbers I chose ...")
    said = "A blue line is the average of the closes."
    assert sh.shaped(said, "draw an average", lane="js", built=JS, first=True) == said
    assert rv.settings_line(JS, "draw an average", said, "js") == ""
    monkeypatch.setenv(rb.ENV, "off")                                 # CONTROL: as before with the switch off
    assert rv.settings_line(JS, "draw an average", said, "js").startswith("Numbers I chose")
    assert "You can change these" in sh.shaped(said, "draw an average", lane="js", built=JS, first=True)


def test_the_door_s_cut_is_a_route_name_and_is_traced():
    from api.services import definition_conversation as dconv, reply_voice_truth
    assert "followup_offer_cut" in dconv.JS_STEP_FLAGS
    assert dconv.routes_of({"js": {"followup_offer_cut": True}}) == "js:followup_offer_cut"
    trace = {"js": {}}
    said = "The average line is now blue. Want it thicker too?"   # true of `JS`, which draws one blue line
    result = {"ok": True, "turn": "js", "reply": said, "script": {"name": "Reclaim", "source": JS}}
    out = reply_voice_truth.truthful(result, "make the line blue", script={"source": JS}, trace=trace)
    assert out["reply"] == "The average line is now blue." and trace["js"]["followup_offer_cut"] is True
    first = {"js": {}}                                 # CONTROL: a first build keeps its offer and is not traced
    out = reply_voice_truth.truthful({**result, "reply": "A blue line is the average. Want it on the 50 too?"},
                                     "draw an average", view={"empty": True}, trace=first)
    assert out["reply"].endswith("Want it on the 50 too?") and "followup_offer_cut" not in first["js"]


def test_the_fixture_program_runs_on_the_server_lane():
    # the replies above are judged against `JS`: it is a program the lane runs, one blue line on the price chart
    from api.services import script_server_lane as ssl
    bars = [{"t": 20260102 + i, "o": 10 + i, "h": 11 + i, "l": 9 + i, "c": 10.5 + i, "v": 1000} for i in range(30)]
    run = ssl.run(JS, bars)
    assert run["meta"]["pane"] == "price" and run["meta"]["outputs"]["a"]["color"] == "#2962ff"
