"""speed5 (2026-12-07, diag a8476a4): a small edit re-sent whole is repaired for the minimal ops, only while it fits.

Mutants this file must kill:
  RE-1 `REEMIT_OPS_CHARS` raised past any patch (the guard never fires)       -> test_check_minimal_edit_*
  RE-2 the call site checks on `final` / always (repairs past the hint budget) -> test_no_room_accepts_the_patch_as_it_is
  RE-3 the heavy exemption dropped                                          -> test_a_heavy_ask_is_never_checked
"""
import pytest

from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    CLOSE, RSI_GT_70, conv, emits, env, model, num, op, out, view,
)


def _deep(n=70):
    tree = CLOSE
    for i in range(n):
        tree = op("+", tree, num(i + 1))
    return op(">", tree, num(70))


BIG = [{"op": "set_output_tree", "output": "value", "tree": _deep()}]
SMALL = [{"op": "set_style", "output": "value", "width": 3}]


def _view():
    return view(1, [out("value", RSI_GT_70, label="RSI")])


def test_the_fixture_is_big_and_the_small_one_is_not(conv):
    import json
    assert len(json.dumps(BIG, separators=(",", ":"))) > conv.REEMIT_OPS_CHARS
    assert len(json.dumps(SMALL, separators=(",", ":"))) < conv.REEMIT_OPS_CHARS


def test_check_minimal_edit_raises_only_for_a_big_patch_on_a_small_ask(conv):
    with pytest.raises(conv._Refused) as e:
        conv.check_minimal_edit(env(1, BIG), "make the line thicker", _view())
    assert e.value.gate == conv.REEMIT_GATE
    conv.check_minimal_edit(env(1, SMALL), "make the line thicker", _view())        # small: fine
    conv.check_minimal_edit(env(1, BIG), "make the line thicker", view(1, [out("value", RSI_GT_70)]) | {
        "definition": None})                                                           # nothing carried: fine


def test_a_heavy_ask_is_never_checked(conv):
    heavy = "add a 70 line, a 30 line, shade between them, and mark each cross of either level"
    conv.check_minimal_edit(env(1, BIG), heavy, _view())


#: a VALID patch for the converse runs (the door refuses a formula as deep as `BIG`), past a threshold lowered to it
MID = [{"op": "set_output_tree", "output": "value", "tree": _deep(4)}]


def test_a_reemitted_small_edit_is_repaired(conv, model, monkeypatch):
    monkeypatch.setattr(conv, "soft_repair_fits", lambda *_, **__: True)
    monkeypatch.setattr(conv, "REEMIT_OPS_CHARS", 100)
    client = model([emits(env(1, MID)), emits(env(1, SMALL))])
    r = conv.converse("make the line thicker", user_id="u1", view=_view())
    assert len(client.calls) == 2, (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["envelope"]["ops"] == SMALL


def test_no_room_accepts_the_patch_as_it_is(conv, model, monkeypatch):
    monkeypatch.setattr(conv, "soft_repair_fits", lambda *_, **__: False)
    monkeypatch.setattr(conv, "REEMIT_OPS_CHARS", 100)
    client = model([emits(env(1, MID)), emits(env(1, SMALL))])
    r = conv.converse("make the line thicker", user_id="u1", view=_view())
    assert len(client.calls) == 1, (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["envelope"]["ops"] == MID
