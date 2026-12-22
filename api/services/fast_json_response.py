"""The default JSON answer, encoded by orjson instead of FastAPI's jsonable_encoder on the event loop (2026-12-01).

⚰️ WHY (measured on production 2026-12-01). web's leader showed event-loop lag max 1.2-4.4 s in every settled
minute; 529 of 3,442 sampled seconds had a slow hop with no task waiting (the interpreter, not a token). Across 336
stored stall captures (`/data/loop_stalls/`, 2026-11-30..12-01) the most common loop frame was
`fastapi/routing.py serialize_response -> fastapi/encoders.py jsonable_encoder` (leaf `dataclasses.is_dataclass`).
For every route WITHOUT a response_model, FastAPI 0.115 walks the returned dict in pure Python ON THE LOOP, then
Starlette's JSONResponse json.dumps it, also on the loop. A 3,000-quote dict: 30.8 ms encoder + 4.7 ms dumps, against
0.9 ms for orjson (same bytes once parsed); under the leader's GIL contention the Python walk stretches far further.

WHAT. `install()` replaces `fastapi.routing.serialize_response` (read by the request handler at call time) with one
that, for a route with no response_model whose answer is a dict or list, returns the orjson bytes as a `_Prerendered`
that Starlette's `JSONResponse.render` passes through. Anything orjson refuses (a set, Decimal, bytes, timedelta, a
pydantic model, an int over 64 bits, a non-str key it cannot name) raises TypeError and takes the OLD path, unchanged.
A scalar answer (a str a PlainTextResponse route returns) always takes the old path: never JSON-quoted.

⚠️ ONE DELIBERATE DIFFERENCE: NaN/Infinity. Starlette's json.dumps(allow_nan=False) raised (the request 500'd);
orjson writes null.

Kill switch: FAST_JSON_RESPONSE=0 (read at install; restart to apply).
"""
from __future__ import annotations

import os
from typing import Any

import orjson

#: fast = encoded here; fallback = orjson refused, the old path answered.
STATS = {"fast": 0, "fallback": 0}

_OPTS = orjson.OPT_NON_STR_KEYS | orjson.OPT_SERIALIZE_NUMPY

_ORIG_SERIALIZE = None
_ORIG_RENDER = None


class _Prerendered(bytes):
    """Bytes a JSONResponse sends as they are."""


def _fast(content: Any) -> bytes:
    return orjson.dumps(content, option=_OPTS)


async def fast_serialize_response(*, field=None, response_content: Any, **kw):
    if field is None and isinstance(response_content, (dict, list)):
        try:
            out = _Prerendered(_fast(response_content))
            STATS["fast"] += 1
            return out
        except TypeError:
            STATS["fallback"] += 1
    return await _ORIG_SERIALIZE(field=field, response_content=response_content, **kw)


def _render(self, content: Any) -> bytes:
    if type(content) is _Prerendered:
        return bytes(content)
    return _ORIG_RENDER(self, content)


def enabled() -> bool:
    return os.environ.get("FAST_JSON_RESPONSE", "1").strip().lower() not in ("0", "false", "no", "off")


def installed() -> bool:
    """Is the orjson path the one FastAPI answers with in this process (api.main installs it at import)?"""
    import fastapi.routing as fr
    return fr.serialize_response is fast_serialize_response


def encode(content: Any) -> bytes:
    """The bytes a route with no response_model sends for `content` in this process: orjson's when installed and it
    takes them, else `jsonable_encoder` then Starlette's JSONResponse (the old path). For held_bytes, which must send
    byte for byte what the route would."""
    if installed() and isinstance(content, (dict, list)):
        try:
            return _fast(content)
        except TypeError:
            pass
    from fastapi.encoders import jsonable_encoder
    from starlette.responses import JSONResponse
    return JSONResponse(content=jsonable_encoder(content)).body


def install(force: bool = False) -> bool:
    """Idempotent. True when installed."""
    global _ORIG_SERIALIZE, _ORIG_RENDER
    import fastapi.routing as fr
    from starlette.responses import JSONResponse
    if _ORIG_SERIALIZE is None:
        _ORIG_SERIALIZE = fr.serialize_response
        _ORIG_RENDER = JSONResponse.render
    if not (force or enabled()):
        return False
    fr.serialize_response = fast_serialize_response
    JSONResponse.render = _render
    return True


def uninstall() -> None:
    import fastapi.routing as fr
    from starlette.responses import JSONResponse
    if _ORIG_SERIALIZE is not None:
        fr.serialize_response = _ORIG_SERIALIZE
        JSONResponse.render = _ORIG_RENDER
