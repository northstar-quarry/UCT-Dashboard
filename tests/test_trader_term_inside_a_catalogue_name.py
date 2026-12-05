"""A TRADER TERM INSIDE A CATALOGUE READ'S NAME, WRITTEN WHOLE, IS THAT READ (2026-12-04, capability matrix A2357).

"show me Weinstein stage 2 flag" was asked, before any model call, "UCT has no published rule for Stage 2 yet. What
should it mark?", though UCT serves that very flag (SCR:STAGE2, "the Weinstein stage 2 flag"). The term alone is still
asked about. No paid calls.
"""
from __future__ import annotations

from api.services import definition_conversation as dc
from api.services import trader_terms
from tests.test_p2_truth_server import conv, emits, empty_view, env, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

ASK = "show me Weinstein stage 2 flag"
READ = {"type": "sym", "value": "SCR:STAGE2", "args": [{"type": "series", "name": "close"}]}


def test_THE_PRECONDITION_the_term_is_one_the_door_asks_about():
    hits = trader_terms.found(ASK)
    assert hits and trader_terms.open_question(hits, ASK) is not None


def test_THE_CASE_the_catalogue_read_is_built_never_asked_about(conv, clean_env, model):
    create = {"op": "create", "name": "Weinstein stage 2 flag", "placement": "pane", "primary": "s",
              "outputs": [{"key": "s", "label": "Weinstein stage 2 flag", "tree": READ}]}
    client = model([emits(env(0, [create], reply="Plotted UCT's Weinstein stage 2 flag."))])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart={"sym": "NVDA", "tf": "D"}, admin=True)
    assert r.get("asked_by") != "door", r
    assert len(client.calls) == 1 and r.get("disposition") == "change", (r.get("gate"), r.get("reason"))


def test_CONTROL_the_term_alone_is_still_asked_about():
    assert dc.term_inside_a_catalogue_name("stage 2", "mark stage 2 breakouts") is False
    assert dc.term_inside_a_catalogue_name("stage 2", ASK) is True
