"""A Terminal board as a member shares it (api/services/terminal_shared_board.py), and the Screener gallery's store that holds it.

  * Every board the client writes is taken whole (the fixture is what sharedBoard.js writes for the ready-made boards).
  * What is not named by the shape is never stored: no stock, note, position or typed words.
  * Neither Screener page is ever sent one, and the Terminal is sent nothing else.
"""
from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest

from api.services import terminal_shared_board as tb
from tests.test_screener_layout_gallery import (  # noqa: F401 -- the fixtures and the signed-in members of the gallery's own file
    A, ADMIN, B, BASE, _fresh_limiter, app, approve, as_user, client, db_path, publish, shared, svc,
)

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "terminal_shared_boards.json"


def board(*panels, arr=None, **more):
    return {"v": 3, "count": len(panels), "arr": arr or f"{len(panels)}a", "panels": list(panels), **more}


def test_every_board_the_client_shares_is_taken_whole():
    boards = json.loads(FIXTURE.read_text(encoding="utf-8"))
    assert len(boards) >= 7
    for name, sent in boards.items():
        assert tb.validate(copy.deepcopy(sent)) == sent, name


def test_what_the_shape_does_not_name_is_never_stored():
    sent = board({"code": "GP", "args": ["W"], "sym": "SECRET", "channel": "A", "note": "SECRET",
                  "view": {"sort": {"key": "price", "dir": "asc", "x": "SECRET"}, "cols": {"hidden": ["a", "SECRET WORDS", 5]},
                           "filters": {"min": 5, "q": "SECRET words typed", "on": True, "n": float("nan")}, "SECRET": 1}},
                 syms={"A": "SECRET"}, closed=["SECRET"])
    got = tb.validate(sent)
    assert "SECRET" not in json.dumps(got)
    assert got["panels"] == [{"code": "GP", "args": ["W"], "view": {"sort": {"key": "price", "dir": "asc"}, "cols": {"hidden": ["a"]},
                                                                   "filters": {"min": 5, "on": True}}}]


@pytest.mark.parametrize("bad", [
    None, {}, {"v": 2}, board(), {**board({"code": "GP"}), "count": True}, {**board({"code": "GP"}), "count": 2},
    board(*[{"code": "GP"}] * 5), board({"code": "GP"}, arr="2a"), board({"code": "GP"}, arr="1z"), board({"code": "gp"}),
    board({"code": "<b>"}), board("GP"), board({"code": "GP", "args": "W"}), board({"code": "GP", "args": ["a b"]}),
    board({"code": "GP", "args": ["W"] * 7}), board({"code": "GP", "args": [5]}),
])
def test_what_is_not_a_board_is_refused(bad):
    with pytest.raises(tb.TerminalBoardRefused):
        tb.validate(bad)


def test_a_board_waits_for_review_and_only_the_terminal_is_sent_one(app, client):
    sent = board({"code": "GP", "args": ["W"]}, {"code": "FLWL"})
    got = publish(app, client, A, "Swing desk", sent)
    assert got.status_code == 200 and got.json()["item"]["layout"] == sent, got.text
    older = shared(app, client, A, "Scan board")
    read = lambda who, q="": (as_user(app, who), client.get(BASE + q).json())[1]
    names = lambda who, q, key: [i["name"] for i in read(who, q)[key]]
    assert names(ADMIN, "?kind=terminal", "queue") == ["Swing desk"] and names(B, "?kind=terminal", "items") == []
    approve(app, client, got.json()["item"]["id"])
    assert names(B, "?kind=terminal", "items") == ["Swing desk"]
    for q in ("", "?boards=1"):
        assert [i["id"] for i in read(B, q)["items"]] == [older] and names(A, q, "mine") == ["Scan board"] and names(ADMIN, q, "queue") == []


def test_a_board_that_is_refused_is_a_400_with_its_sentence(app, client):
    got = publish(app, client, A, "Broken", board({"code": "gp"}))
    assert (got.status_code, got.json()["detail"]) == (400, tb.S_PANEL)


GOOD = {"filters": [{"key": "price", "op": "lte", "max": 50}], "columns": ["ticker", "price"]}


def test_a_tables_setup_keeps_only_what_the_shape_names():
    got = tb.validate(board({"code": "TABLE", "table": {**GOOD, "name": "SECRET", "filters": [{"key": "price", "op": "lte", "max": 50, "x": "SECRET"}]}}))
    assert got["panels"] == [{"code": "TABLE", "table": GOOD}]
    assert "table" not in tb.validate(board({"code": "GP", "table": GOOD}))["panels"][0]


@pytest.mark.parametrize("bad", [
    {"filters": [{"key": "tickers", "op": "in", "values": ["NVDA"]}]}, {"filters": [{"key": "list", "op": "in", "value": "abc"}]},
    {"filters": [{"key": "scan", "op": "in", "value": "abc"}]}, {"filters": [{"key": "price", "op": "drop", "max": 5}]},
    {"filters": [{"key": "price", "op": "lte", "max": {"a": 1}}]}, {"filters": [{"key": "price", "op": "lte", "max": float("inf")}]},
    {"filters": [{"key": ["price"], "op": "lte"}]}, {"filters": "x"}, {"columns": []}, {"columns": ["ind:abc"]}, {"columns": [5]},
])
def test_a_table_that_names_a_members_stocks_or_cannot_be_read_is_refused(bad):
    with pytest.raises(tb.TerminalBoardRefused):
        tb.validate(board({"code": "TABLE", "table": {**GOOD, **bad}}))
