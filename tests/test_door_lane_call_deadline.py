"""The JS and Pine lanes' model calls end inside the bounded turn, as the formula lane's do.

Before: `script_js_conversation._call_model` and `script_conversation._call_model` used only the shared client's 60 s
read bound. A hand-off call started with 25 s left in the turn ran up to 60 s; `_bounded_turn` stopped waiting at the
90 s ceiling and the member got nothing while the abandoned call kept spending. Now each lane builds its client with
`definition_conversation._call_timeout`: the read bound is what is left of the turn less `TURN_MARGIN_S`.
"""
import time
from types import SimpleNamespace

import httpx
import pytest

from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs


class _Client:
    """The shared client: a 60 s read bound, records the options each call was built with."""

    def __init__(self):
        self.timeout = httpx.Timeout(60.0)
        self.options = []
        outer = self

        class _Messages:
            def create(self, **kw):
                return SimpleNamespace(content=[], usage=SimpleNamespace(input_tokens=1, output_tokens=1))

        self._messages = _Messages()

        class _Bound:
            def __init__(self, opts):
                self.messages = outer._messages

        self._Bound = _Bound

    def with_options(self, **opts):
        self.options.append(opts)
        return self._Bound(opts)


@pytest.fixture
def client(monkeypatch):
    c = _Client()
    from api.services import engine
    monkeypatch.setattr(engine, "_get_anthropic_client", lambda: c)
    return c


@pytest.fixture
def twenty_seconds_left():
    token = dc._TURN_DEADLINE.set(time.monotonic() + 20.0)
    yield
    dc._TURN_DEADLINE.reset(token)


@pytest.mark.parametrize("lane", [sjs, sc], ids=["js", "pine"])
def test_a_lane_call_is_bounded_by_what_is_left_of_the_turn(lane, client, twenty_seconds_left):
    lane._call_model([{"role": "user", "content": "x"}])
    timeout = client.options[-1].get("timeout")
    assert isinstance(timeout, httpx.Timeout), "the lane call was built without the turn's bound"
    assert timeout.read <= 20.0 - dc.TURN_MARGIN_S + 0.01
    assert timeout.connect <= dc.CONNECT_TIMEOUT_S


@pytest.mark.parametrize("lane", [sjs, sc], ids=["js", "pine"])
def test_CONTROL_outside_a_bounded_turn_the_client_bound_stands(lane, client):
    lane._call_model([{"role": "user", "content": "x"}])
    timeout = client.options[-1].get("timeout")
    assert timeout is None or timeout.read == 60.0


@pytest.mark.parametrize("lane", [sjs, sc], ids=["js", "pine"])
def test_the_lane_keeps_its_retry_setting(lane, client, twenty_seconds_left):
    lane._call_model([{"role": "user", "content": "x"}])
    assert client.options[-1].get("max_retries") == dc.dc.MAX_HTTP_RETRIES
