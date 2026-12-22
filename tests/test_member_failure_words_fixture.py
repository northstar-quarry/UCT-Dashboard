"""The browser rewords a build the door's own checks refused (`failureWords.plainCheckFailure`): the plain outcome first,
then what the check found, no longer as a first-person confession. It recognises such a sentence BY ITS SHAPE, the one
`definition_conversation.member_voice` writes: "I ... , so I changed nothing." / "My ... , and I changed nothing."

Two rails:
  1. THE SHAPE. Every member sentence of the door that speaks of changing nothing in the first person has that shape
     in its first sentence. A sentence that broke it would reach the member as the confession again, unreworded.
  2. THE RECORD. `failureWords.test.js` runs the rule over a recorded copy of the door's sentences. The copy may lag a
     new or reworded gate (the rule is by shape, so nothing breaks), but it must stay mostly the door's own.

To refresh the record:  python tests/test_member_failure_words_fixture.py --write
"""
from __future__ import annotations

import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "app/src/components/chart/builder/authoring/doorRefusals.recorded.json"

#: `failureWords.js` CONFESSION, in Python
SHAPE = re.compile(r"^(I|My)\b(.*?),? (?:so|and) I changed nothing\.?$")


def live() -> dict:
    from api.services import definition_conversation as dc
    return {gate: said for gate, said in sorted({**dc.REFUSALS, **dc.GUARD_REFUSALS}.items()) if isinstance(said, str)}


def first_sentence(said: str) -> str:
    return re.split(r"(?<=[.!?])\s+", said.strip())[0]


def test_every_first_person_refusal_has_the_shape_the_browser_rewords():
    odd = {gate: said for gate, said in live().items()
           if "I changed nothing" in said and not SHAPE.match(first_sentence(said))}
    assert not odd, f"these would reach the member as a confession, unreworded: {odd}"


def test_the_shape_rail_can_fail():
    assert SHAPE.match("I looked back one bar more than you asked for, so I changed nothing.")
    assert SHAPE.match("My change named a part that does not exist, and I changed nothing.")
    assert not SHAPE.match("Nothing was built because I changed nothing here, sadly")
    assert not SHAPE.match("I ran out of time building that, so nothing changed.")


def test_the_record_is_mostly_the_doors_own_and_not_vacuous():
    recorded = json.loads(FIXTURE.read_text(encoding="utf-8"))
    now = live()
    same = [g for g, s in recorded.items() if now.get(g) == s]
    confessions = [s for s in recorded.values() if SHAPE.match(first_sentence(s))]
    assert len(recorded) >= 90 and len(confessions) >= 70
    assert len(same) >= 0.85 * len(recorded), "the recorded sentences have drifted far from the door's: refresh them (see the docstring)"


if __name__ == "__main__" and "--write" in sys.argv:
    sys.path.insert(0, str(ROOT))
    FIXTURE.write_text(json.dumps(live(), indent=1, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote {FIXTURE}")
