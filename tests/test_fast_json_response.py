"""The default JSON answer is encoded by orjson, not FastAPI's jsonable_encoder, on the event loop (2026-12-01).

Measured 2026-12-01 on web's leader: settled event-loop lag max 1.2-4.4 s per minute, 529 of 3,442 sampled
seconds with a slow hop and no task waiting (the interpreter, not a token). The most common loop frame across 336
stored stall captures (`/data/loop_stalls/`, 2026-11-30..12-01) was `fastapi/routing.py serialize_response ->
fastapi/encoders.py jsonable_encoder` (with its `dataclasses.is_dataclass` leaf): FastAPI walks every dict a
route returns, in Python, ON THE LOOP, for every route without a response_model. A 3,000-quote dict: 30.8 ms in
jsonable_encoder + 4.7 ms in json.dumps, against 0.9 ms in orjson, the same bytes parsed.
"""
from __future__ import annotations

import dataclasses
import datetime as dt
import enum
import json
import math
from decimal import Decimal

import pytest
from fastapi import FastAPI
from fastapi.responses import PlainTextResponse
from fastapi.testclient import TestClient
from pydantic import BaseModel

from api.services import fast_json_response as fj


@pytest.fixture()
def app():
    fj.install(force=True)
    a = FastAPI()

    class Color(str, enum.Enum):
        RED = "red"

    @dataclasses.dataclass
    class Pt:
        x: int
        y: float

    class M(BaseModel):
        a: int

    @a.get("/plain")
    def plain():
        return {"quotes": {"NVDA": {"p": 1.5, "v": 10, "flags": [1, 2], "t": None, "ok": True}}, "n": [1, 2.5, "x"]}

    @a.get("/keys")
    async def keys():
        return {1: "a", 2.5: "b", None: "c", dt.date(2026, 12, 1): "d", Color.RED: "e"}

    @a.get("/types")
    def types():
        return {"d": dt.date(2026, 12, 1), "ts": dt.datetime(2026, 12, 1, 15, 0, 0, 123456, tzinfo=dt.timezone.utc),
                "naive": dt.datetime(2026, 12, 1, 15, 0), "e": Color.RED, "pt": Pt(1, 2.0), "tup": (1, 2)}

    @a.get("/fallback/set")
    def a_set():
        return {"s": {3}}

    @a.get("/fallback/decimal")
    def a_dec():
        return {"x": Decimal("1.5")}

    @a.get("/fallback/model")
    def a_model():
        return {"m": M(a=3)}

    @a.get("/fallback/bytes")
    def a_bytes():
        return {"b": b"hi"}

    @a.get("/fallback/timedelta")
    def a_td():
        return {"td": dt.timedelta(seconds=90)}

    @a.get("/model", response_model=M)
    def model():
        return {"a": 7, "extra": "dropped"}

    @a.get("/text", response_class=PlainTextResponse)
    def text():
        return "hello"

    @a.get("/scalar")
    def scalar():
        return "just a string"

    @a.get("/status", status_code=201)
    def status():
        return {"ok": 1}

    yield a
    fj.uninstall()


def _old(content):
    """What the answer was before: jsonable_encoder, then Starlette JSONResponse's own json.dumps."""
    from fastapi.encoders import jsonable_encoder
    return json.dumps(jsonable_encoder(content), ensure_ascii=False, allow_nan=False, indent=None,
                      separators=(",", ":")).encode("utf-8")


def test_a_plain_answer_is_encoded_by_orjson_and_parses_to_the_same_value(app):
    before = fj.STATS["fast"]
    r = TestClient(app).get("/plain")
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/json"
    assert int(r.headers["content-length"]) == len(r.content)
    assert r.json() == json.loads(_old({"quotes": {"NVDA": {"p": 1.5, "v": 10, "flags": [1, 2], "t": None, "ok": True}},
                                         "n": [1, 2.5, "x"]}))
    assert fj.STATS["fast"] == before + 1, "the plain answer did not take the fast path"


def test_non_string_keys_and_rich_types_match_the_old_encoding(app):
    c = TestClient(app)
    before = fj.STATS["fast"]
    assert c.get("/keys").json() == {"1": "a", "2.5": "b", "null": "c", "2026-12-01": "d", "red": "e"}
    got = c.get("/types").json()
    assert got == {"d": "2026-12-01", "ts": "2026-12-01T15:00:00.123456+00:00", "naive": "2026-12-01T15:00:00",
                   "e": "red", "pt": {"x": 1, "y": 2.0}, "tup": [1, 2]}
    assert fj.STATS["fast"] == before + 2, "keys or rich types fell back: the fast path did not take them"


@pytest.mark.parametrize("path,expect", [
    ("/fallback/set", {"s": [3]}),
    ("/fallback/decimal", {"x": 1.5}),
    ("/fallback/model", {"m": {"a": 3}}),
    ("/fallback/bytes", {"b": "hi"}),
    ("/fallback/timedelta", {"td": 90.0}),
])
def test_anything_orjson_refuses_takes_the_old_path_unchanged(app, path, expect):
    before = fj.STATS["fallback"]
    r = TestClient(app).get(path)
    assert r.status_code == 200
    assert r.json() == expect
    assert fj.STATS["fallback"] == before + 1


def test_a_response_model_route_and_a_text_route_are_untouched(app):
    c = TestClient(app)
    assert c.get("/model").json() == {"a": 7}
    t = c.get("/text")
    assert t.text == "hello", "a PlainTextResponse route must not get JSON-quoted bytes"
    assert c.get("/scalar").json() == "just a string"


def test_the_status_code_still_applies(app):
    assert TestClient(app).get("/status").status_code == 201


def test_nan_is_encoded_as_null_rather_than_failing_the_request():
    """⚠️ The one deliberate difference: Starlette's json.dumps(allow_nan=False) raised (a 500); orjson writes null."""
    import orjson
    assert fj._fast({"x": math.nan}) == orjson.dumps({"x": None})


def test_the_kill_switch_restores_the_old_path(monkeypatch):
    import fastapi.routing as fr
    monkeypatch.setenv("FAST_JSON_RESPONSE", "0")
    fj.uninstall()
    assert fj.install() is False
    assert fr.serialize_response is fj._ORIG_SERIALIZE
    monkeypatch.delenv("FAST_JSON_RESPONSE")
    assert fj.install() is True
    assert fr.serialize_response is fj.fast_serialize_response
    fj.uninstall()


def test_web_installs_it_before_the_app_serves():
    import inspect
    import api.main as main
    assert "fast_json_response" in inspect.getsource(main)
