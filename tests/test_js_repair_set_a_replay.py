"""⭐⭐ (2026-12-12, plan-beat-deepvue C) THE SAVED SET A REFUSALS OF A FINISHED JAVASCRIPT PROGRAM, REPLAYED.

The r300 set A run (frontier-2026-12-09/r300-setA-examples, rig logs R300A-rig-8164/8165) refused four turns after the
JavaScript writer had returned a program; each is replayed here at the turn's own logged timing (seconds left, longest
call), with the writer's answers in the same order. Under the old rules all four were refused; each must now be repaired
(a refused program's one repair with the time left) or ship the finished program (a wording hint that never loses it).

| id                  | what happened                                                    | now                          |
| state_machine-023 t0| 1 JS call (~35 s) after the 30 s formula box; check problem; 27 s left; refused unrepaired | repaired |
| picture-013 t0      | 1 JS call (~39 s) after the picture call; check problem; 23 s left; refused unrepaired      | repaired |
| volume-005 t0       | proprietary-name hint repair; the repair failed; nothing shipped                            | first program ships |
| picture-020 t0      | false data-claim hint repair started after a 56 s call; the turn passed its ceiling         | ships, claim corrected |
"""
from __future__ import annotations

import pytest

from tests.test_door_append_only import door, js_writes  # noqa: F401 -- fixture by name
from tests.test_js_repair_not_refuse import BROKEN, GOOD, _turn
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name

CASES = [
    ("state_machine-023", "After an earnings gap up of 5%, mark Drift until it fails", 27.0, 35.0,
     [js_writes(BROKEN), js_writes(GOOD)], 2),
    ("picture-013", "Recreate this indicator", 23.0, 39.0, [js_writes(BROKEN), js_writes(GOOD)], 2),
    ("volume-005", "Show the IBD accumulation/distribution rating A-E from up-volume vs down-volume over 13 weeks",
     54.0, 30.0, [js_writes(GOOD, reply="The accumulation/distribution rating, A to E."), js_writes(BROKEN)], 2),
    ("picture-020", "Recreate this indicator", 36.0, 56.0,
     [js_writes(GOOD, reply="A 14 average of the close. UCT has no GDP data."), js_writes(BROKEN)], 1),
]


@pytest.mark.parametrize("idea, ask, left, longest, answers, calls", CASES, ids=[c[0] for c in CASES])
def test_a_set_a_refusal_of_a_finished_program_now_builds(door, monkeypatch, idea, ask, left, longest, answers, calls):
    client = door(*answers)
    r, js = _turn(monkeypatch, message=ask, left=left, longest=longest)
    assert r["ok"] is True and len(client.calls) == calls, (idea, r.get("gate"), r.get("reason"))
    if idea == "volume-005":
        assert js["hint_fallback"] == ["proprietary"] and "approximation of" in r["reply"]
    if idea == "picture-020":
        assert "has no GDP data" not in r["reply"]
