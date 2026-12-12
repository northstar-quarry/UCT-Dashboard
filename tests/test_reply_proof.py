"""(2026-12-12, canary A0: a false reply in 30 of 38 failing runs) the reply is proofread against the FINISHED build:
a correction replaces one whole sentence, only with evidence that is in the build's own facts (`reply_proof`)."""
from __future__ import annotations

import pytest

from api.services import reply_proof as rp
from tests.test_ai_edit_script_indicators import CHART  # noqa: F401
from tests.test_p2_truth_server import _B, conv, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import ACCEPTS, lane, writes  # noqa: F401 -- `lane` is a fixture

PINE = '//@version=5\nindicator("Vol", overlay=false)\nplot(volume, "Volume", color=color.green, style=plot.style_columns)\n'
REPLY = "Volume is drawn as gold columns. Taller columns mean more shares traded."
WRONG, RIGHT = "Volume is drawn as gold columns.", "Volume is drawn as green columns."


def _c(sentence=WRONG, evidence='"Volume", color=color.green', corrected=RIGHT):
    return {"sentence": sentence, "evidence": evidence, "corrected": corrected}


def _applied(*cs, reply=REPLY):
    return rp.applied(reply, list(cs), rp.facts_text("pine", PINE))[0]


def test_THE_FINDING_an_untrue_sentence_is_made_true_and_the_rest_stays():
    assert _applied(_c()) == RIGHT + " Taller columns mean more shares traded."


@pytest.mark.parametrize("evidence", ["color=color.red", "", "gr"])
def test_CONTROL_evidence_not_in_the_facts_changes_nothing(evidence):
    assert _applied(_c(evidence=evidence)) == REPLY


@pytest.mark.parametrize("sentence", ["drawn as gold columns", "Volume is drawn as silver columns.", "", None])
def test_CONTROL_only_a_whole_sentence_of_the_reply_moves(sentence):
    assert _applied(_c(sentence=sentence)) == REPLY


def test_CONTROL_ucts_own_line_is_never_rewritten():
    line = "Checked on 400 SPY 60 bars: 1 line plots with values."
    assert _applied(_c(sentence=line, corrected="Nothing was checked."), reply=f"{REPLY} {line}") == f"{REPLY} {line}"


def test_CONTROL_the_line_for_a_check_that_did_not_finish_is_never_rewritten(monkeypatch):
    from api.services import door_self_verify as dsv
    line = "I couldn't test this one on your chart's bars, so check that the signals look right."
    change = _c(sentence=line, corrected="The signals were tested.")
    monkeypatch.setattr(dsv, rp.OWN_LINE_NAME, line, raising=False)
    assert _applied(change, reply=f"{REPLY} {line}") == f"{REPLY} {line}"
    monkeypatch.setattr(dsv, rp.OWN_LINE_NAME, "", raising=False)
    assert line not in _applied(change, reply=f"{REPLY} {line}")          # the exemption is the constant, nothing else


@pytest.mark.parametrize("junk", [None, "x", [None, 3, {}], [{"sentence": WRONG}]])
def test_a_malformed_answer_leaves_the_reply(junk):
    assert rp.applied(REPLY, junk, rp.facts_text("pine", PINE)) == (REPLY, [])


def test_the_facts_hold_the_program_the_run_and_the_revision_diff():
    f = rp.facts_text("pine", PINE, record={"drawings": {"labels": 0}}, before=PINE.replace("green", "purple"))
    assert PINE.strip() in f and '"labels": 0' in f and "- Volume (look), before:" in f and "color.purple" in f
    assert rp.facts_text("formula", {"ops": []}) == ""


def _proof(*cs):
    return _B(content=[_B(type="tool_use", id="tu_p", name=rp.TOOL_NAME, input={"corrections": list(cs)})],
              stop_reason="tool_use", usage=_B(input_tokens=100, output_tokens=20))


def _turn(conv):
    return conv.converse("label volume in a table-like pane with a Pine script", user_id="u1", view=empty_view(0), chart=CHART, admin=True,
                         accepts=ACCEPTS)


def test_THE_FINDING_at_the_door_a_rule_the_build_does_not_compute_is_made_true(conv, clean_env, model, lane, monkeypatch):
    """a false rule, which no word pass reads (a wrong colour is already corrected by `reply_claims.colour_claims`)"""
    said, true = "Each column counts only the shares bought.", "Each column is the bar's whole volume."
    seen = {}

    def ask(reply, message, facts, **k):
        seen.update(facts=facts, reply=reply)
        return [_c(sentence=said, evidence='plot(volume, "Volume"', corrected=true)]

    monkeypatch.setenv(rp.FLAG_ENV, "1")
    monkeypatch.setattr(rp, "_ask", ask)
    model([writes(PINE, name="Vol", reply=f"Volume is drawn as green columns. {said}")])
    r = _turn(conv)
    assert r["ok"] is True and said in seen["reply"] and "color=color.green" in seen["facts"], r
    assert true in r["reply"] and said not in r["reply"]


def test_the_call_is_charged_and_its_answer_is_read(conv, clean_env, model, monkeypatch):
    client = model([_proof(_c())])
    calls = []
    got = rp._ask(REPLY, "volume", "facts", user_id="u1", cap_usd=5.0, calls=calls, trace={})
    assert got == [_c()] and len(client.calls) == 1 and calls[0]["reply_proof"] is True
    trace = {}
    assert rp._ask(REPLY, "volume", "facts", user_id="u1", cap_usd=0.0, calls=calls, trace=trace) is None
    assert trace["reply_proof"] == "cap" and len(client.calls) == 1


def test_CONTROL_no_call_is_made_while_the_flag_is_unset(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.delenv(rp.FLAG_ENV, raising=False)
    monkeypatch.setattr(rp, "_ask", lambda *a, **k: pytest.fail("asked"))
    client = model([writes(PINE, name="Vol", reply=REPLY)])
    trace = {}
    result = {"ok": True, "turn": "script", "reply": REPLY, "script": {"pine": PINE}}
    assert rp.proofread(result, "x", user_id="u1", cap_usd=5.0, calls=[{}], trace=trace) is result and trace == {}
    assert _turn(conv)["ok"] is True and len(client.calls) == 1
