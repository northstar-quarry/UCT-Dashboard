"""(2026-12-21, rig set d pine_edit-D001, six gradings of PR 5742) WHERE A PINE SCRIPT'S ALERT CONDITIONS LIVE IS SAID
ONCE, IN A SENTENCE THAT AGREES IN NUMBER.

The door appended "Its alert conditions ('A', 'B') are under Alerts, as on TradingView." under a reply that had just named
both alerts, so the names were read twice (three times where the reply also said where to pick them). The sentence now
reads the reply first (`door_reply_alerts.alerts_line`)."""
from __future__ import annotations

import pytest

from api.services import door_reply_alerts as dra
from api.services import door_self_verify as dsv
from tests.test_door_verify_lanes import (  # noqa: F401  (pytest fixtures, imported by name)
    engine, pine_model, _ok, _pine_turn, FIRES_PINE, SOMETIMES)

UP, DOWN = "VI+ crosses above VI-", "VI- crosses above VI+"
#: the rig's reply, as the model wrote it (its own words about the member's script; no third-party text)
NAMED = (f'Two alerts are added: "{UP}" fires on the bar VI+ moves on top, and "{DOWN}" fires on the bar VI- moves on top.')
PLACED = NAMED + " Pick either in the alert dialog."


def _note(name):
    from api.services import ast_table
    spec = ast_table.alert_notes()
    return spec["memberNote"].replace(spec["namePlaceholder"], name)


def _verdict(*names):
    return dsv.Verdict(ran=True, disclosures=[{"name": "alertcondition", "note": _note(n)} for n in names])


def test_THE_CASE_a_reply_that_named_the_alerts_and_said_where_gets_nothing_more():
    assert dra.alerts_line([UP, DOWN], PLACED) is None
    assert dsv.dropped_line(_verdict(UP, DOWN), PLACED) is None


def test_THE_CASE_a_reply_that_named_the_alerts_gets_the_place_without_the_names_again():
    assert dra.alerts_line([UP, DOWN], NAMED) == "Both alerts are listed under Alerts, as on TradingView."
    line = dsv.dropped_line(_verdict(UP, DOWN), NAMED)
    assert line == "Both alerts are listed under Alerts, as on TradingView." and UP not in line
    assert dra.alerts_line(["Buy"], "An alert named 'Buy' fires on each cross.") == "That alert is listed under Alerts, as on TradingView."
    assert dra.alerts_line(["A1", "B2", "C3"], "Alerts A1, B2 and C3 fire on the crosses.") == (
        "Those alerts are listed under Alerts, as on TradingView.")


@pytest.mark.parametrize("reply", [None, "", "The space between the two lines is now shaded.",
                                   f'An alert "{UP}" fires on the cross.'],
                         ids=["no-reply", "empty", "names-none", "names-one-of-two"])
def test_CONTROL_a_reply_that_did_not_name_them_all_gets_the_names_and_the_place(reply):
    assert dra.alerts_line([UP, DOWN], reply) == (
        f"The alert conditions '{UP}' and '{DOWN}' are listed under Alerts, as on TradingView.")


def test_the_sentence_agrees_in_number_and_is_bounded():
    assert dra.alerts_line(["Buy"]) == "The alert condition 'Buy' is listed under Alerts, as on TradingView."
    assert dra.alerts_line(["A", "B", "C"]) == "The alert conditions 'A', 'B' and 'C' are listed under Alerts, as on TradingView."
    assert dra.alerts_line(list("ABCDE")) == (
        "The alert conditions 'A', 'B', 'C' and 2 more are listed under Alerts, as on TradingView.")
    assert dra.alerts_line([]) is None and dra.alerts_line(None) is None and dra.alerts_line(["", " "]) is None
    for said in (dra.alerts_line(["Buy"]), dra.alerts_line([UP, DOWN]), dra.alerts_line([UP, DOWN], NAMED)):
        assert dsv.member_safe(said) and not said.startswith("Its ")


def test_a_name_is_matched_whatever_the_quote_case_or_spacing():
    assert dra.names_all("The “vi+  crosses above VI-” alert fires on the cross.", [UP])
    assert not dra.names_all("The VI+ alert fires on the cross.", [UP])
    assert not dra.names_all(NAMED, []) and not dra.names_all(None, [UP])


@pytest.mark.parametrize("reply, said", [
    ("Pick either in the alert dialog.", True), ("Both are under Alerts.", True), ("Create an alert to receive it.", True),
    ("Open Alerts and choose it.", True), ("Set up an alert on this indicator.", True),
    ("Two alerts are added.", False), ("An alert fires on that bar.", False), ("It alerts you on the cross.", False),
])
def test_what_counts_as_saying_where(reply, said):
    assert dra.says_where(reply) is said


def test_a_real_drop_is_still_said_beside_a_reply_that_covered_the_alerts():
    note = "`Area` is drawn with a solid line: its `linestyle` (dashed) is not reproduced on an area plot here."
    v = dsv.Verdict(ran=True, disclosures=[{"name": "Area", "note": note}, {"name": "a", "note": _note(UP)},
                                           {"name": "b", "note": _note(DOWN)}])
    assert dsv.dropped_line(v, PLACED) == "Not reproduced on this chart: " + note.rstrip(".") + "."


def _engine_with_alerts(engine_seen, names):
    def answer(req):
        return _ok({"meta": {"pane": "price", "outputs": {"buy": {"type": "marker", "label": "Buy"}}},
                    "columns": {"buy": SOMETIMES},
                    "disclosures": [{"name": "alertcondition", "note": _note(n)} for n in names]})
    engine_seen["answer"] = answer


def test_THE_PINE_TURN_says_the_alert_names_once(pine_model, engine):  # noqa: F811
    _engine_with_alerts(engine, [UP, DOWN])
    pine_model["answers"].append({"disposition": "script", "name": "B", "pine": FIRES_PINE, "reply": NAMED})
    r = _pine_turn()
    assert r["ok"] and r["reply"].count(UP) == 1 and r["reply"].count(DOWN) == 1
    assert "Both alerts are listed under Alerts, as on TradingView." in r["reply"] and "Its alert conditions" not in r["reply"]


def test_THE_PINE_TURN_adds_nothing_when_the_reply_said_it_all(pine_model, engine):  # noqa: F811
    _engine_with_alerts(engine, [UP, DOWN])
    pine_model["answers"].append({"disposition": "script", "name": "B", "pine": FIRES_PINE, "reply": PLACED})
    r = _pine_turn()
    assert r["ok"] and r["reply"].count(UP) == 1 and "listed under Alerts" not in r["reply"]


def test_CONTROL_THE_PINE_TURN_a_reply_silent_on_the_alerts_gets_the_full_sentence(pine_model, engine):  # noqa: F811
    _engine_with_alerts(engine, [UP, DOWN])
    pine_model["answers"].append({"disposition": "script", "name": "B", "pine": FIRES_PINE, "reply": "Marks up bars."})
    r = _pine_turn()
    assert r["ok"] and f"The alert conditions '{UP}' and '{DOWN}' are listed under Alerts, as on TradingView." in r["reply"]
