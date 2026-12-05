"""A VOCABULARY WORD INSIDE A CATALOGUE READ'S NAME, WRITTEN WHOLE, IS THAT READ (2026-12-04, capability matrix A2552).

"put Small-Cap vs Nasdaq" (UCTSC, IWM/QQQ) was refused as the concept "small cap", with a reason written for the
developers ("no upper bound anywhere in the repo ... this file's opinion"). The name is the read; "small cap" alone
keeps the vocabulary's answer, now in the member's words. No paid calls.
"""
from __future__ import annotations

import pytest

from api.services import concept_vocabulary as cv
from api.services import definition_conversation as conv

CHART = {"sym": "SPY", "tf": "D"}


def test_THE_CASE_A2552_the_catalogue_name_is_understood():
    u = conv.understand_turn("put Small-Cap vs Nasdaq", CHART, None)
    assert u["refusal"] is None and not u["not_understood"], u


def test_CONTROL_the_word_alone_keeps_the_vocabularys_answer():
    u = conv.understand_turn("show small cap stocks above their 50 day", CHART, None)
    assert (u["refusal"] or {}).get("gate") == cv.GATE_AMBIGUOUS


@pytest.mark.parametrize("word", sorted(cv.refused(cv.VOCAB)))
def test_THE_WORDS_every_declined_concept_is_said_to_a_member_never_to_a_developer(word):
    reason = cv.refused(cv.VOCAB)[word]
    for dev in ("codebase", "repo", "this file", "`", "grounded", "can be ground", "rs_rank", "chg_pct", "uct_composite"):
        assert dev not in reason.lower(), (word, dev, reason)
    assert "say " in reason.lower(), (word, reason)          # each ends with what to say instead
