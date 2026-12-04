"""THE CREATE INDICATOR DOOR: A TWO-ARGUMENT OP THAT IS NOT AN ORDERING NEVER CRASHES THE NEVER-TOGETHER GATE (2026-12-03).

Found by a sealed run on prod, twice on two commits: a follow-up turn came back ``internal:error``. The stack (types and
frames only; the turn's own words are not used here):

    definition_conversation._converse_turn -> door_shape_gates.check_all -> check_never_together -> never_together
      -> _bounds:  side = {">": ..., ">=": ..., "<": ..., "<=": ...}[op]   KeyError: '=='

``_bounds`` read the side of every two-argument op whose left operand is a price series with ``[op]``, so ANY conjunct of
an ``&&`` that compared a series with ``==`` (or added to one, ``close + x``, or ``!=``) raised out of the gate, and the
door's safety net answered internal:error to a turn it could have judged. Only an ordering bounds a price (and, since the
follow-up review of #3808, ``==``: both non-strict sides, tests/test_door_wording_gaps_dec3.py); every other op
is no bound. Every input below is synthetic.

The rails:
  * every two-argument op the interpreter knows (and one it does not) is judged without raising, both operand orders;
  * the gate still refuses the T129 shape when such a conjunct sits beside it (the fix skips, it does not blind);
  * at the door, a first turn AND a follow-up turn whose answer holds a ``series == x`` conjunct are built, one call each;
  * the door's ERROR line names the exception's type and innermost frame, never its message.
"""
from __future__ import annotations

import logging

import pytest

from api.services import ast_bind
from api.services import ast_interpret
from api.services import definition_concierge
from api.services import definition_conversation as dc
from api.services import door_shape_gates as shapes
from tests.test_door_sweep_themes_b_e import AND, N, S, call, create, offset, op, patch, refused_by  # noqa: F401
from tests.test_p2_truth_server import conv, emits, empty_view, model, out, view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

DAILY = {"sym": "TEST", "tf": "D"}

#: Every two-argument op either evaluator knows, and one neither does: the gate must judge each without raising.
BINARY_OPS = sorted(set(ast_bind._BINARY) | set(ast_interpret._BINARY) | {"==", "!=", "%", "not-an-op"})

#: The orderings, typed here (not read from the module) so the rail holds against the module as it was.
ORDERINGS = (">", ">=", "<", "<=")

#: A bar whose close equals its own high: a real, drawable condition (a close at the high), with a second conjunct.
CLOSE_AT_HIGH = AND(op("==", S("close"), S("high")), op(">", S("volume"), N(0)))


def _one(tree):
    return patch(create([{"key": "s", "label": "S", "tree": tree}]))


# ═══ the unit: no two-argument op raises out of the gate ═════════════════════════════════════════════════════════════

@pytest.mark.parametrize("name", BINARY_OPS)
@pytest.mark.parametrize("order", ["series-left", "series-right"])
def test_THE_ROOT_CAUSE_every_two_argument_op_beside_a_price_is_judged_without_raising(name, order):
    pair = (S("close"), offset(1, S("high")))
    part = op(name, *(pair if order == "series-left" else pair[::-1]))
    bounds = shapes._bounds(part)                                  # raised KeyError for `==` on the left before the fix
    if name in ORDERINGS:
        assert len(bounds) == 1 and bounds[0][0] == "close"
    elif name == "==":                                              # (follow-up review of #3808) AT the level: both
        assert [b[:3] for b in bounds] == [("close", "above", False), ("close", "below", False)]   # non-strict sides
    else:
        assert bounds == []                                         # only an ordering (or `==`) bounds a price
    tree = AND(part, op(">", S("volume"), N(0)))
    assert shapes.never_together(tree) is None
    assert refused_by(shapes.check_never_together, _one(tree)) is None


@pytest.mark.parametrize("name", [None, 7, ["=="]], ids=["none", "number", "list"])
def test_a_malformed_op_name_is_no_bound(name):
    assert shapes._bounds({"type": "op", "name": name, "args": [S("close"), N(1)]}) == []


def test_THE_FIX_SKIPS_NOT_BLINDS_the_same_bar_shape_is_still_refused_beside_an_equality():
    same_bar = AND(op("==", S("close"), S("open")), op("<=", S("high"), offset(1, S("high"))),
                   op(">", S("close"), offset(1, S("high"))))
    got = refused_by(shapes.check_never_together, _one(same_bar))
    assert got is not None and got.gate == shapes.NEVER_TOGETHER_GATE


def test_check_all_passes_a_close_at_its_high():
    assert refused_by(shapes.check_all, _one(CLOSE_AT_HIGH), DAILY) is None


# ═══ at the door: a first turn and a follow-up are built, never internal:error ═══════════════════════════════════════

def test_AT_THE_DOOR_a_first_turn_with_an_equality_conjunct_is_built(conv, clean_env, model):
    client = model([emits(_one(CLOSE_AT_HIGH))])
    r = conv.converse("mark bars that close at their high", user_id="u1", view=empty_view(0), chart=DAILY)
    assert r.get("gate") != "internal:error", r.get("gate")
    assert r["ok"] is True and r["disposition"] == "change" and len(client.calls) == 1, (r.get("gate"), r.get("diagnostic"))


def test_AT_THE_DOOR_a_follow_up_adding_an_equality_conjunct_is_built(conv, clean_env, model):
    working = view(1, [out("value", op(">", S("close"), call("sma", S("close"), N(20))), label="Above SMA")],
                   name="Above SMA")
    follow = patch({"op": "add_output", "key": "ath", "label": "Close at high", "tree": CLOSE_AT_HIGH})
    follow["baseRevision"] = 1
    client = model([emits(follow)])
    r = conv.converse("also mark bars that close at their high", user_id="u1", view=working, chart=DAILY)
    assert r.get("gate") != "internal:error", r.get("gate")
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("diagnostic"))


# ═══ the log: type and frame on the ERROR line, never the message ════════════════════════════════════════════════════

SECRET = "words-that-must-not-reach-the-error-line"


def _raise_value_error(*_a, **_k):
    raise ValueError(SECRET)


def test_crash_site_names_type_and_innermost_frame_never_the_message():
    try:
        _raise_value_error()
    except ValueError:
        site = definition_concierge.crash_site()
    assert site.startswith("ValueError at test_door_shape_gate_equality_crash.py:")
    assert site.endswith("in _raise_value_error") and SECRET not in site
    assert definition_concierge.crash_site(None) == "no exception"


def test_AT_THE_DOOR_the_internal_error_line_carries_the_crash_site(conv, clean_env, model, monkeypatch, caplog):
    monkeypatch.setattr(shapes, "check_all", _raise_value_error)
    model([emits(_one(CLOSE_AT_HIGH))])
    with caplog.at_level(logging.ERROR, logger="api.services.definition_conversation"):
        r = conv.converse("mark bars that close at their high", user_id="u1", view=empty_view(0), chart=DAILY)
    assert r["ok"] is False and r["gate"] == "internal:error"       # the safety net still answers
    lines = [x.getMessage() for x in caplog.records if x.levelno >= logging.ERROR]
    assert any("ValueError at test_door_shape_gate_equality_crash.py:" in m and "_raise_value_error" in m
               for m in lines), lines
    assert not any(SECRET in m for m in lines)
