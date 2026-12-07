"""Grader diagnostics 262168a, local rig (2026-12-07): a WORDING gate's repair is a hint. Its first attempt ships
softened anyway, so it is not started when the repair would end the turn past `SOFT_REPAIR_BUDGET_S` (a 32 s formula
call's first-claim repair ran the turn out at 93 s). Hard gates still repair. Mutant SF-1 in
`ci/mutants/door-diag-262168a-soft.json`."""
from __future__ import annotations

from api.services import definition_conversation as dc
from tests.test_door_final_sweep_gates_dec2 import N, S, call, create, marker, op, patch
from tests.test_door_sweep_final2_classes_dec3 import provider  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, emits, empty_view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

ABOVE = op(">", S("close"), call("sma", S("close"), N(20)))
EVERY_BAR = patch(create([{"key": "above", "label": "Close above the 20 SMA", "tree": ABOVE}], name="Above"),
                  marker("above"), reply="It marks only the first close above the 20 SMA.")


def _turn(conv, provider):
    client = provider([emits(EVERY_BAR), emits(EVERY_BAR)])
    r = conv.converse("mark closes above the 20 sma", user_id="u1", view=empty_view(0),
                      chart={"sym": "MSFT", "tf": "D"}, admin=True, accepts=["note.by", "offer"])
    return client, r


def test_SF_a_wording_repair_that_would_run_long_is_not_started(conv, clean_env, provider, monkeypatch):
    monkeypatch.setattr(conv, "soft_repair_fits", lambda last_call_s: False)
    client, r = _turn(conv, provider)
    assert len(client.calls) == 1, [c.get("tools") for c in client.calls]
    assert r.get("ok") is True and "envelope:first-claim" in (r.get("softened") or []), r


def test_SF_CONTROL_with_room_the_wording_gate_is_repaired(conv, clean_env, provider):
    client, _r = _turn(conv, provider)
    assert len(client.calls) == 2
