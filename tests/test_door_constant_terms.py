"""(2026-12-10, house gallery d30b49-h, trend-template-check graded 84) The build carried a no-op `&& (1 > 0)`.

A comparison of two written numbers is a constant. One that is TRUE inside an `&&` changes nothing and says nothing:
the formula lane drops it (`definition_conversation.mend_constant_terms`). A constant-false term or an `||` is left
alone: dropping it would change what the condition means."""
from __future__ import annotations

from api.services import definition_conversation as dc
from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    call, conv, emits, empty_view, env, model, num, op,
)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CLOSE = {"type": "series", "name": "close"}
A = op(">", CLOSE, call("sma", CLOSE, num(50)))
B = op(">", call("sma", CLOSE, num(50)), call("sma", CLOSE, num(150)))
TRUE = op(">", num(1), num(0))


def build(tree):
    return env(0, [{"op": "create", "name": "Template", "placement": "price", "primary": "tt",
                    "outputs": [{"key": "tt", "label": "Passed", "tree": tree}]}], reply="ok")


def tree_of(e):
    return e["ops"][0]["outputs"][0]["tree"]


def test_THE_FINDING_a_constant_true_term_of_an_and_is_dropped():
    after, n = dc.mend_constant_terms(build(op("&&", op("&&", A, B), TRUE)))
    assert n == 1 and tree_of(after) == op("&&", A, B)


def test_on_either_side_and_nested():
    after, n = dc.mend_constant_terms(build(op("&&", op("&&", op("<=", num(2), num(2)), A), B)))
    assert n == 1 and tree_of(after) == op("&&", A, B)


def test_CONTROL_what_a_constant_would_change_is_left():
    for tree in (op("&&", A, op("<", num(1), num(0))),          # constant false: the build never fires -- not ours to hide
                 op("||", A, TRUE),                               # an `or`: dropping it changes the meaning
                 op("&&", A, op(">", CLOSE, num(0))),            # a series: not a constant
                 op("&&", A, B)):
        e = build(tree)
        assert dc.mend_constant_terms(e) == (e, 0)


def test_at_the_door_the_shipped_tree_has_no_constant_term(conv, clean_env, model):
    model([emits(build(op("&&", op("&&", A, B), TRUE)))])
    r = conv.converse("colour the background when close is above the 50 and the 50 above the 150",
                      user_id="u1", view=empty_view(0), chart={"sym": "AAPL", "tf": "D"})
    assert r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert tree_of(r["envelope"]) == op("&&", A, B)
    assert conv.MEND_CONSTANT_TERM in str(r["usage"]["mended"])
