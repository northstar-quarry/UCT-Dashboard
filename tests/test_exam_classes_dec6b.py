"""2026-12-06 exam failure classes, second half, reproduced with our OWN asks (the sealed set is never read).

F. a date the member SETS ("a start date I can pick") is built as settings, never asked for in words.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc


def _clarify(*texts):
    return {"disposition": "clarify", "ops": [], "questions": [{"id": f"q{i}", "text": t} for i, t in enumerate(texts)]}


# ── F ────────────────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("ask", ["Anchored VWAP from a start date I can pick",
                                 "Plot the percent change since a date I choose in the settings",
                                 "anchored vwap with a date setting for the anchor",
                                 "highest high since a date I can change"])
def test_F_a_date_the_member_sets_is_never_asked_for(ask):
    with pytest.raises(dc._Refused) as e:
        dc.check_date_setting_asked(_clarify("Which date should it start from? Give the day, month and year."), ask)
    assert e.value.gate == dc.DATE_SETTING_GATE
    assert "Start year" in e.value.detail


@pytest.mark.parametrize("ask,env", [
    ("Anchored VWAP from a date", _clarify("Which date should it start from?")),            # no setting asked
    ("Anchored VWAP from a start date I can pick", _clarify("Which price: close or hlc3?")),  # another question
    ("Anchored VWAP from a start date I can pick", {"disposition": "change", "ops": []})])   # a build
def test_F_CONTROL_other_questions_and_builds_stand(ask, env):
    dc.check_date_setting_asked(env, ask)
