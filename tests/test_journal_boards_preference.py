"""The server half of the `journal_boards` preference (Journal workspace).

A member's boards (which widgets, where, with what settings) are one JSON blob under one preference
key; a tablet keeps its own under `journal_boards_tablet`. The client model is
`app/src/pages/journal-2-0/board/boardModel.js`.

The server checks SHAPE and SIZE, never the widget types: a type is a client fact, and one a newer
build writes must survive an older server. The bounds are the ones the client exports, READ from the
JS source rather than retyped, and the largest state the client can write is driven at the real
router. Every refusal is a 400 with the same sentence.
"""
import json
import os
import re

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import auth as auth_router
from api.services.journal_two import board_prefs
from tests.authclients import PAID_MEMBER, authorize

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODEL_JS = os.path.join(REPO, "app", "src", "pages", "journal-2-0", "board", "boardModel.js")
KEY = "journal_boards"
SENTENCE = board_prefs.REFUSAL

#: client constant -> server constant
PINS = {
    "VERSION": "VERSION", "COLS": "COLS", "MAX_BOARDS": "MAX_BOARDS",
    "MAX_WIDGETS": "MAX_WIDGETS", "MAX_ROWS": "MAX_ROWS", "MAX_NAME": "MAX_NAME",
    "MAX_TITLE": "MAX_TITLE", "MAX_ID": "MAX_ID", "MAX_OPTS": "MAX_OPTS",
    "MAX_OPT_TEXT": "MAX_OPT_TEXT", "MAX_OPT_LIST": "MAX_OPT_LIST",
    "MAX_SETTINGS": "MAX_SETTINGS", "MAX_BYTES": "MAX_BYTES",
}


def _js(name):
    with open(MODEL_JS, encoding="utf-8") as fh:
        src = fh.read()
    m = re.search(r"export const " + name + r"\s*=\s*(\d+)\b", src)
    assert m, f"{name} not found in boardModel.js -- the read is broken"
    return int(m.group(1))


def _js_text(name):
    with open(MODEL_JS, encoding="utf-8") as fh:
        m = re.search(r"export const " + name + r"\s*=\s*'([^']+)'", fh.read())
    assert m, f"{name} not found in boardModel.js"
    return m.group(1)


@pytest.fixture(scope="module")
def client():
    from api.services import auth_db

    auth_db.init_db()
    app = FastAPI()
    app.include_router(auth_router.router)
    authorize(app, PAID_MEMBER)
    return TestClient(app)


def _post(client, value, key=KEY):
    return client.post("/api/auth/preferences", json={"key": key, "value": value})


def _widget(i=1, **over):
    return {"id": f"w-{i}", "type": "stat", "x": 0, "y": (i - 1) * 2, "w": 3, "h": 2, **over}


def _state(**over):
    base = {"v": 1, "boardId": "b-1", "settings": {"minSample": 5},
            "boards": [{"id": "b-1", "name": "Overview", "preset": "overview", "changed": False,
                        "widgets": [_widget(1), _widget(2, title="Win rate", opts={"range": "ytd", "sides": ["Long"]})]}]}
    base.update(over)
    return base


def _board(**over):
    return {**_state()["boards"][0], **over}


def test_every_client_ceiling_is_the_servers():
    for js_name, py_name in PINS.items():
        assert _js(js_name) == getattr(board_prefs, py_name), (js_name, py_name)


def test_both_keys_the_client_writes_are_known(client):
    assert _js_text("BOARDS_PREF") == KEY
    for key in (_js_text("BOARDS_PREF"), _js_text("BOARDS_PREF_TABLET")):
        assert _post(client, json.dumps(_state()), key).status_code == 200, key


def test_a_saved_state_reads_back(client):
    value = json.dumps(_state())
    assert _post(client, value).status_code == 200
    assert client.get("/api/auth/preferences").json()[KEY] == value


def test_the_largest_state_the_client_can_write_is_accepted(client):
    opts = {f"k{i}": "x" * 20 for i in range(_js("MAX_OPTS"))}
    widgets = [{"id": f"w-{i}", "type": "t" * 20, "x": 0, "y": i * 2, "w": 12, "h": 2, "opts": opts}
               for i in range(_js("MAX_WIDGETS"))]
    boards = [{"id": f"b-{i}", "name": f"Board {i}", "preset": None, "changed": True, "widgets": widgets[:4]}
              for i in range(_js("MAX_BOARDS"))]
    boards[0]["widgets"] = widgets
    value = json.dumps(_state(boards=boards, boardId="b-0"))
    assert len(value.encode()) <= _js("MAX_BYTES")
    assert _post(client, value).status_code == 200


def test_an_unknown_widget_type_and_unknown_fields_are_carried(client):
    state = _state(future={"a": 1})
    state["boards"][0]["widgets"].append(_widget(3, type="made-by-a-newer-build", extra=True))
    assert _post(client, json.dumps(state)).status_code == 200


def test_clearing_is_allowed(client):
    assert _post(client, "").status_code == 200


BAD = {
    "not json": "{",
    "not an object": "[]",
    "wrong version": json.dumps(_state(v=2)),
    "version true": json.dumps(_state(v=True)),
    "no boards": json.dumps(_state(boards=[])),
    "boards not a list": json.dumps(_state(boards={})),
    "too many boards": json.dumps(_state(boards=[_board(id=f"b-{i}") for i in range(25)])),
    "two boards one id": json.dumps(_state(boards=[_board(), _board()])),
    "open board missing": json.dumps(_state(boardId="b-9")),
    "board id shape": json.dumps(_state(boards=[_board(id="x 1")], boardId="x 1")),
    "blank name": json.dumps(_state(boards=[_board(name="  ")])),
    "long name": json.dumps(_state(boards=[_board(name="n" * 41)])),
    "too many widgets": json.dumps(_state(boards=[_board(widgets=[_widget(i) for i in range(1, 42)])])),
    "two widgets one id": json.dumps(_state(boards=[_board(widgets=[_widget(1), _widget(1)])])),
    "widget id shape": json.dumps(_state(boards=[_board(widgets=[_widget(1, id="1")])])),
    "widget type shape": json.dumps(_state(boards=[_board(widgets=[_widget(1, type="a b")])])),
    "x a float": json.dumps(_state(boards=[_board(widgets=[_widget(1, x=1.5)])])),
    "x true": json.dumps(_state(boards=[_board(widgets=[_widget(1, x=True)])])),
    "past the last column": json.dumps(_state(boards=[_board(widgets=[_widget(1, x=10, w=3)])])),
    "zero wide": json.dumps(_state(boards=[_board(widgets=[_widget(1, w=0)])])),
    "past the last row": json.dumps(_state(boards=[_board(widgets=[_widget(1, y=399)])])),
    "long title": json.dumps(_state(boards=[_board(widgets=[_widget(1, title="t" * 61)])])),
    "nested opts": json.dumps(_state(boards=[_board(widgets=[_widget(1, opts={"a": {"b": 1}})])])),
    "too many opts": json.dumps(_state(boards=[_board(widgets=[_widget(1, opts={f"k{i}": 1 for i in range(25)})])])),
    "long opt text": json.dumps(_state(boards=[_board(widgets=[_widget(1, opts={"a": "x" * 201})])])),
    "long opt list": json.dumps(_state(boards=[_board(widgets=[_widget(1, opts={"a": list(range(31))})])])),
    "list of lists": json.dumps(_state(boards=[_board(widgets=[_widget(1, opts={"a": [[1]]})])])),
    "settings nested": json.dumps(_state(settings={"a": {"b": 1}})),
    "settings too many": json.dumps(_state(settings={f"k{i}": 1 for i in range(61)})),
    "NaN": json.dumps(_state()).replace('"minSample": 5', '"minSample": NaN'),
    "over the size": json.dumps(_state(pad="x" * 131072)),
}


@pytest.mark.parametrize("name", sorted(BAD))
def test_a_malformed_state_is_refused_with_the_one_sentence(client, name):
    good = json.dumps(_state())
    assert _post(client, good).status_code == 200
    r = _post(client, BAD[name])
    assert r.status_code == 400, name
    assert r.json()["detail"] == SENTENCE
    assert client.get("/api/auth/preferences").json()[KEY] == good      # a refusal stores nothing


def test_text_that_cannot_be_encoded_is_refused_not_raised():
    """A lone surrogate cannot be sent through the test client, so the rule is asked directly."""
    with pytest.raises(board_prefs.BoardsRefused):
        board_prefs.check(json.dumps(_state()).replace("Overview", "\ud800"))
    board_prefs.check(json.dumps(_state()))                                 # control: the same state, readable
