"""A call to the market-data vendor that is never answered must end.

`massive._get` and `_typed_get` handed httpx `timeout=None` for every caller that named no limit, with the comment "use
client-level timeout". httpx reads that as NO limit. A connection that had died without a word then kept its thread for
ever: a chart's fetch held its ticker's lock, a repair of the live candles held up every later repair.
"""
from __future__ import annotations

import ast
import pathlib
import socket
import threading
import time

import httpx
import pytest

from api.services import massive

KEY = "made-up-key"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("MASSIVE_API_KEY", KEY)
    monkeypatch.setattr(massive, "_client", None)
    monkeypatch.setattr(massive, "_take_token", lambda: True)
    return massive._get_client()


@pytest.fixture
def server():
    """`server(script)`: a real local server that runs `script(connection)` for each caller; returns its address."""
    opened = []

    def start(script):
        srv = socket.socket()
        srv.bind(("127.0.0.1", 0))
        srv.listen(8)
        opened.append(srv)

        def serve():
            while True:
                try:
                    conn, _ = srv.accept()
                except OSError:
                    return
                opened.append(conn)
                conn.recv(65536)
                threading.Thread(target=script, args=(conn,), daemon=True).start()
        threading.Thread(target=serve, daemon=True).start()
        return f"http://127.0.0.1:{srv.getsockname()[1]}"
    yield start
    for s in opened:
        s.close()


def _short(monkeypatch, seconds):
    """The real client with its four limits shortened, so that a test need not wait a minute."""
    monkeypatch.setattr(massive._http, "timeout", httpx.Timeout(seconds))


def _ended(call, within=20.0):
    """What `call()` returned or raised. A call that still waits after `within` seconds fails the test, instead of
    holding the whole run until the runner's own limit."""
    out = {}

    def run():
        try:
            out["value"] = call()
        except BaseException as e:      # noqa: BLE001 - handed to the test below
            out["error"] = e
    t = threading.Thread(target=run, daemon=True)
    t.start()
    t.join(within)
    assert not t.is_alive(), f"the call still waits after {within:.0f} s"
    if "error" in out:
        raise out["error"]
    return out["value"]


def _silent(conn):
    """Takes the request and says nothing."""


def _half(conn):
    conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 400\r\n\r\n{\"results\": [")


def _slow_but_alive(conn):
    body = b'{"status": "OK", "results": []}'
    conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: %d\r\n\r\n" % len(body))
    for k in range(0, len(body), 4):
        time.sleep(0.3)
        conn.sendall(body[k:k + 4])


def test_a_caller_that_names_no_limit_has_the_clients_and_its_own_when_it_names_one(client, monkeypatch):
    seen = []

    def wire(request):
        seen.append(request.extensions["timeout"])
        return httpx.Response(200, json={"status": "OK", "results": []})
    monkeypatch.setattr(massive, "_http", httpx.Client(transport=httpx.MockTransport(wire), timeout=massive._http.timeout))
    client._get("https://vendor.invalid/a")
    client._typed_get("/v2/a")
    client._get("https://vendor.invalid/a", timeout=5.0)
    client._typed_get("/v2/a", timeout=8.0)
    client.get_rest_json("/v3/a")
    whole = massive._http.timeout.as_dict()
    assert seen[0] == seen[1] == whole and None not in whole.values()
    assert [set(t.values()) for t in seen[2:]] == [{5.0}, {8.0}, {12.0}]


@pytest.mark.parametrize("script", [_silent, _half], ids=["never a word", "stops in the middle"])
def test_an_answer_that_never_comes_ends_the_call(client, server, monkeypatch, script):
    _short(monkeypatch, 0.5)
    url = server(script)
    with pytest.raises(httpx.ReadTimeout):
        _ended(lambda: client._get(url + "/a"))
    monkeypatch.setattr(massive, "_REST_BASE", url)
    with pytest.raises(Exception, match="Massive request failed: ReadTimeout") as e:
        _ended(lambda: client._typed_get("/a?apiKey=" + KEY))
    assert KEY not in str(e.value)


def test_a_slow_answer_is_read_to_its_end(client, server, monkeypatch):
    """The limit is the silence between two pieces, not the length of the answer."""
    _short(monkeypatch, 1.5)
    t0 = time.monotonic()
    assert client._get(server(_slow_but_alive) + "/a") == {"status": "OK", "results": []}
    assert time.monotonic() - t0 > 1.5                  # longer than the limit, and it came


def test_a_charts_fetch_ends_and_says_so(client, server, monkeypatch):
    """The call of a chart's history and of the live store's repairs."""
    from api.services import bars_fetch
    _short(monkeypatch, 0.5)
    monkeypatch.setattr(bars_fetch, "_REST_BASE", server(_silent))
    with pytest.raises(httpx.ReadTimeout):
        _ended(lambda: bars_fetch._fetch_intraday_range("ZZLIM", "5", "2026-12-28", "2026-12-28", raise_errors=True))


def test_a_charts_first_fetch_does_not_take_the_silence_for_no_such_ticker(client, server, monkeypatch):
    """The first look at a ticker swallows the error and asks the next source. When those have nothing either, the answer
    is "not known", never "no source has this ticker", which would be remembered and shown as an empty chart."""
    from api.services import bars_fetch, provider_fault_scope
    _short(monkeypatch, 0.5)
    monkeypatch.setattr(bars_fetch, "_REST_BASE", server(_silent))

    def first_fetch():
        with provider_fault_scope.scope() as faults:
            return bars_fetch._fetch_intraday_massive("ZZLIM", "5", 50), faults.clean
    assert _ended(first_fetch) == ([], False)
    for other in ("_fetch_intraday_fmp", "_fetch_intraday_yfinance"):
        monkeypatch.setattr(bars_fetch, other, lambda *a, **k: [])
    _ended(lambda: bars_fetch._do_cold_fetch("ZZLIM", "5", 50, False), within=60.0)
    assert not bars_fetch.cold_negative("ZZLIM", "5")


def test_the_clients_limits_are_wide():
    """They were written as 3 / 25 / 5 / 10 s while none was in force. A busy minute's handshake or a wait for a free
    connection must not become an empty answer: only a dead connection may reach them."""
    t = massive._http.timeout
    assert t.connect >= 10 and t.write >= 10 and t.read >= 40 and t.pool >= 45


def test_a_silent_request_ends_before_the_process_that_asked_is_ended_for_it():
    """The price server asks for a ticker's first minutes in a process of its own and ends that process when one of them
    stays unanswered for SEED_CHILD_LIMIT_S; three times in a day, and every first look of the day is made in the price
    server itself again. The silence has to be reported before that."""
    from api.services import ingest_runtime
    t = massive._http.timeout
    assert t.connect + t.read < ingest_runtime.SEED_CHILD_LIMIT_S


def test_every_call_of_the_shared_connections_goes_through_the_limit():
    tree = ast.parse(pathlib.Path(massive.__file__).read_text(encoding="utf-8"))
    calls = [n for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)
             and isinstance(n.func.value, ast.Name) and n.func.value.id == "_http"]
    assert len(calls) >= 2
    for c in calls:
        got = next((k.value for k in c.keywords if k.arg == "timeout"), None)
        assert isinstance(got, ast.Call) and getattr(got.func, "id", "") == "_own_limit", f"line {c.lineno}"
