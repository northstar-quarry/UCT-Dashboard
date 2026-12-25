"""The server half of the `screener_workspace` preference (the Screener as a workspace of boards).

A member's boards (which widgets, where, with what screens and settings) are one JSON blob under one
preference key; a tablet keeps its own under `screener_workspace_tablet`. The client model is
`app/src/pages/screener/workspace/boardModel.js`.

The server checks SHAPE and SIZE, never the widget types or what their options mean. The bounds are
the ones the client exports, READ from the JS source rather than retyped, and every state is driven
at the real router. Every refusal is a 400 with the same sentence and stores nothing.
"""
import json
import os
import re

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import auth as auth_router
from api.services import board_bound
from api.services.screener import workspace_prefs
from tests.authclients import PAID_MEMBER, authorize

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODEL_JS = os.path.join(REPO, "app", "src", "pages", "screener", "workspace", "boardModel.js")
KEY = "screener_workspace"
PINS = ("VERSION", "COLS", "ROWS", "MAX_BOARDS", "MAX_TABS", "MAX_NAME", "MAX_TITLE", "MAX_ID",
        "MAX_DEPTH", "MAX_KEYS", "MAX_LIST", "MAX_TEXT", "MAX_BYTES")


def _js_source():
    with open(MODEL_JS, encoding="utf-8") as fh:
        return fh.read()


def _js(name):
    m = re.search(r"export const " + name + r"\s*=\s*(?:(\d+)\b|'([^']+)')", _js_source())
    assert m, f"{name} not found in boardModel.js -- the read is broken"
    return int(m.group(1)) if m.group(1) else m.group(2)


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


SPEC = {"filters": [{"key": "price", "op": "gte", "min": 10}],
        "logic": {"all": [{"any": [{"key": "rs_rank", "op": "gte", "min": 80}, {"key": "sector", "op": "in", "values": ["Technology"]}]}]},
        "sort": {"key": "rs_rank", "dir": "desc"}}


def _widget(i=1, **over):
    return {"id": f"w-{i}", "type": "screenResults", "x": 0, "y": 0, "w": 7, "h": 12, "color": "A", **over}


def _state(**over):
    return {"v": 1, "boardId": "b-1", "settings": {"look": {"density": "tight"}},
            "boards": [{"id": "b-1", "name": "Board", "preset": "board", "changed": False,
                        "widgets": [_widget(1, opts={"spec": SPEC, "rows": "line"}, title="Leaders"),
                                    _widget(2, type="chart", x=7, w=17, color="N", activeWtab=1, wtabOrder=["t1", "__main__"],
                                            wtabs=[{"id": "t1", "type": "news", "color": "B", "opts": {}, "name": "News"}])]}], **over}


def _one(**over):
    """A state whose one widget is changed."""
    return _state(boards=[{**_state()["boards"][0], "widgets": [_widget(1, **over)]}])


def _board(**over):
    return _state(boards=[{**_state()["boards"][0], **over}])


def _nest(depth):
    v = 1
    for _ in range(depth):
        v = [v]
    return v


def test_every_client_ceiling_is_the_servers():
    for name in PINS:
        assert _js(name) == getattr(workspace_prefs, name), name


def test_the_widget_limit_is_the_charts_boards_on_both_sides():
    assert workspace_prefs.MAX_WIDGETS == board_bound.MAX_BOARD_WIDGETS
    assert "export const MAX_WIDGETS = MAX_BOARD_WIDGETS" in _js_source()


def test_every_key_the_client_writes_is_known_and_read_back(client):
    assert _js("WORKSPACE_PREF") == KEY
    value = json.dumps(_state())
    keys = re.findall(r"export const (WORKSPACE_PREF\w*) =", _js_source())
    assert len(keys) == 3  # a computer's, a tablet's and a phone's
    for key in map(_js, keys):
        assert _post(client, value, key).status_code == 200, key
        assert client.get("/api/auth/preferences").json()[key] == value


GOOD = {
    "at every limit": _state(
        boardId="b-0", settings={f"k{i}": 1 for i in range(workspace_prefs.MAX_KEYS)},
        boards=[{"id": f"b-{b}", "name": "n" * 40, "widgets": [
            _widget(i, title="t" * 60, opts={"list": list(range(1000)) if b == i == 0 else [], "text": "x" * (8000 if b == i == 0 else 10),
                                             "deep": _nest(13)}) for i in range(workspace_prefs.MAX_WIDGETS)]} for b in range(24)]),
    "a widget type this server has never heard of": _one(type="made-by-a-newer-build", extra=True),
    "unknown fields": _state(future={"a": 1}),
    "an empty board": _board(widgets=[]),
}


@pytest.mark.parametrize("name", sorted(GOOD))
def test_a_state_the_client_can_write_is_accepted(client, name):
    r = _post(client, json.dumps(GOOD[name]))
    assert r.status_code == 200, r.text


def test_clearing_is_allowed(client):
    assert _post(client, "").status_code == 200


BAD = {
    "not json": "{",
    "not an object": "[]",
    "wrong version": _state(v=2),
    "version true": _state(v=True),
    "no boards": _state(boards=[]),
    "boards not a list": _state(boards={}),
    "too many boards": _state(boards=[{**_state()["boards"][0], "id": f"b-{i}"} for i in range(1, 26)]),
    "two boards one id": _state(boards=_state()["boards"] * 2),
    "open board missing": _state(boardId="b-9"),
    "open board not text": _state(boardId=["b-1"]),
    "board id shape": _board(id="x 1"),
    "board id ends in a newline": _state(boardId="b-1\n", boards=[{**_state()["boards"][0], "id": "b-1\n"}]),
    "blank name": _board(name="  "),
    "long name": _board(name="n" * 41),
    "changed not a flag": _board(changed=1),
    "too many widgets": _board(widgets=[_widget(i) for i in range(workspace_prefs.MAX_WIDGETS + 1)]),
    "two widgets one id": _board(widgets=[_widget(1), _widget(1)]),
    "widget id shape": _one(id="1"),
    "widget type shape": _one(type="a b"),
    "x a float": _one(x=1.5),
    "x true": _one(x=True),
    "past the last column": _one(x=18),
    "past the last row": _one(y=9),
    "zero wide": _one(w=0),
    "no colour": {**_state(), "boards": [{**_state()["boards"][0], "widgets": [{k: v for k, v in _widget(1).items() if k != "color"}]}]},
    "a colour that is no group": _one(color="Z"),
    "long title": _one(title="t" * 61),
    "opts a list": _one(opts=[1]),
    "opts too deep": _one(opts={"a": _nest(14)}),
    "too many keys": _one(opts={f"k{i}": 1 for i in range(401)}),
    "long text": _one(opts={"a": "x" * 8001}),
    "long list": _one(opts={"a": list(range(1001))}),
    "too many tabs": _one(wtabs=[{"id": f"t{i}", "type": "news", "color": "A"} for i in range(13)]),
    "two tabs one id": _one(wtabs=[{"id": "t", "type": "news", "color": "A"}] * 2),
    "open tab past the end": _one(activeWtab=1),
    "tab type shape": _one(wtabs=[{"id": "t", "type": "a b", "color": "A"}]),
    "long tab name": _one(wtabs=[{"id": "t", "type": "news", "color": "A", "name": "t" * 61}]),
    "long option name": _one(opts={"k" * 8001: 1}),
    "preset shape": _board(preset="a b"),
    "tab order not ids": _one(wtabOrder=[1]),
    "settings a list": _state(settings=[]),
    "NaN": json.dumps(_state()).replace('"min": 10', '"min": NaN'),
    "over the size": _state(pad="x" * 524288),
}


@pytest.mark.parametrize("name", sorted(BAD))
def test_a_malformed_state_is_refused_with_the_one_sentence(client, name):
    good = json.dumps(_state())
    assert _post(client, good).status_code == 200
    bad = BAD[name] if isinstance(BAD[name], str) else json.dumps(BAD[name])
    r = _post(client, bad)
    assert r.status_code == 400, name
    assert r.json()["detail"] == workspace_prefs.REFUSAL
    assert client.get("/api/auth/preferences").json()[KEY] == good      # a refusal stores nothing


def test_text_that_cannot_be_encoded_is_refused_not_raised():
    """A lone surrogate cannot be sent through the test client, so the rule is asked directly."""
    with pytest.raises(workspace_prefs.WorkspaceRefused):
        workspace_prefs.check(json.dumps(_state(), ensure_ascii=False).replace("Leaders", "\ud800"))
    workspace_prefs.check(json.dumps(_state()))                          # control: the same state, readable


def test_a_value_that_is_not_text_is_refused_not_raised():
    """The route's own model only lets text through; a direct caller gets the same refusal."""
    for value in (_state(), 7, [], True):
        with pytest.raises(workspace_prefs.WorkspaceRefused):
            workspace_prefs.check(value)
