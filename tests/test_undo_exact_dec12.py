"""(2026-12-12, canary A0 edit_followup-001, failed both reps) UNDO RESTORES THE EXACT PRIOR VERSION. "undo that last
change" was not read as an undo, so the turn went to the writer, which rebuilt the version before from memory and lost
the 50's colour. The undo words take a determiner, an optional last/previous and an optional change/edit/step, in the
door (`_UNDO_ASK`) and the browser (`workingScript.UNDO_ASK`, the same text), and the browser restores the saved
version from its history with no model call (`undoCounted.test.js` holds the restored definition equal)."""
from __future__ import annotations

import pathlib
import re

import pytest

from api.services import definition_conversation as dc

ROOT = pathlib.Path(__file__).resolve().parents[1]


# ── 1. undo ─────────────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("words", ["undo that last change", "undo my last edit", "undo the change", "undo this one",
                                   "undo that", "undo the last change", "revert the previous edit"])
def test_THE_FINDING_undo_words_with_a_determiner_are_an_undo(words):
    assert dc.undo_ask(words)


@pytest.mark.parametrize("words", ["undo the 5% and use 8% instead", "undo the red part", "go back to 14",
                                   "Revert to the previous colours"])
def test_CONTROL_an_undo_of_one_part_is_an_edit(words):
    assert not dc.undo_ask(words)


def test_the_browser_reads_the_same_undo_words():
    js = (ROOT / "app/src/components/chart/builder/authoring/workingScript.js").read_text(encoding="utf-8")
    browser = re.search(r"const UNDO_ASK = /(.+)/i\n", js).group(1)
    assert browser == dc._UNDO_ASK.pattern
