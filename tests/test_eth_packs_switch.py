"""ETH_PACKS_ENABLED -- the server half of the extended-hours device packs' switch (2026-12-28).

Which browsers keep and read the extended-hours device packs was a constant in the bundle (ETH_PACKS_DEFAULT,
app/src/data/deviceStore/ethSwitch.js), so switching them on for every member, and off again, each took a deploy. Now web
reads ETH_PACKS_ENABLED per request and writes the readable cookie `uct_eth_packs=<share>` beside every auth response that
carries the access payload (it rides `_set_chart_speed_cookie`, so tests/test_chart_speed_kill.py's AST rail covers every
such route); ethSwitch.js reads it once per page load (app/src/data/deviceStore/ethSwitch.test.js).

ON polarity, the opposite of the two kills beside it:
    unset / anything not listed      -> OFF, the cookie cleared
    0 / false / no / off             -> OFF, SAID OUT LOUD (2026-12-30): cookie `uct_eth_packs=0`, on the price poll too, so
                                        a page left open stops as well (ethSwitch.js `ethSwitchOffNow`)
    1 / true / yes / on              -> every browser, cookie `uct_eth_packs=100`
    N%  (1% .. 100%)                 -> that share of browsers, cookie `uct_eth_packs=N` (each browser decides by a number
                                        it drew once and keeps for itself; the server sends everyone the same cookie)

What each test proves:
  * polarity: unset is OFF and the default literal is pinned; only the listed spellings switch anything on; a bare number
    (25, not 25%) is OFF, so a typo can never mean "everyone".
  * read PER REQUEST: a flip reaches the running process's next answer.
  * the cookie: readable, site-wide, long-lived when on, carrying the share; 0 when said off; a deletion when not on.
  * it rides /me beside the payload's readout, both ways, and never changes the two kill cookies' own wire.
  * a share NEVER rides the live-prices poll (it is not a kill: it would be a Set-Cookie on every poll for as long as the
    packs are on), and it is not in `_kill_cookie_values`, which that poll reads; the OFF said out loud is on every poll.
  * it never raises, and a switch that cannot be read writes nothing and costs neither kill its cookie.
  * the cookie's name is one fact in two files: pinned equal to ethSwitch.js's ETH_PACKS_COOKIE.
"""

import hashlib
import importlib
import os
import re

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.responses import Response

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
AUTH_PY = os.path.join(REPO, "api", "routers", "auth.py")
ETH_SWITCH_JS = os.path.join(REPO, "app", "src", "data", "deviceStore", "ethSwitch.js")
ENV = "ETH_PACKS_ENABLED"
KILL_ENVS = ("CHART_SPEED_ENABLED", "DEVICE_STORE_ENABLED")
COOKIE = "uct_eth_packs"


@pytest.fixture
def auth():
    return importlib.import_module("api.routers.auth")


@pytest.fixture
def a_member():
    return {"id": "u1", "email": "m@example.com", "role": "member"}


@pytest.fixture(autouse=True)
def _restore_env():
    before = {k: os.environ.get(k) for k in (ENV, *KILL_ENVS)}
    for k in before:
        os.environ.pop(k, None)
    yield
    for k, v in before.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v


def _set(value, name=ENV):
    if value is None:
        os.environ.pop(name, None)
    else:
        os.environ[name] = value


def _cookies(response, name=COOKIE):
    return [h for h in response.headers.getlist("set-cookie") if h.startswith(f"{name}=")]


def _share(auth, value):
    _set(value)
    return auth._eth_packs_share()


# -- polarity and the per-request read ----------------------------------------------------------

def test_unset_is_off(auth):
    assert _share(auth, None) == 0


@pytest.mark.parametrize("value", ["1", "true", "TRUE", "yes", "on", " On "])
def test_the_on_spellings_mean_every_browser(auth, value):
    assert _share(auth, value) == 100


@pytest.mark.parametrize("value, share", [("1%", 1), ("10%", 10), ("25%", 25), (" 50% ", 50), ("99%", 99), ("100%", 100),
                                          ("007%", 7)])
def test_a_share_is_written_with_its_percent_sign(auth, value, share):
    assert _share(auth, value) == share


@pytest.mark.parametrize("value", [
    "0", "", "false", "no", "off", "anything-else", "enabled", "2", "10", "25", "50", "100", "0%", "000%", "101%", "250%",
    "999%", "1000%", "-5%", "2.5%", "10 %", "%", "10%%", "10percent", "1e2%", "10%x", "x10%", "ten%",
])
def test_everything_else_is_off(auth, value):
    """A bare number is OFF: `25` for `25%` must never read as on, let alone as everyone."""
    assert _share(auth, value) == 0


def test_the_switch_is_read_per_request(auth, a_member):
    assert _share(auth, "1") == 100
    assert _share(auth, "0") == 0
    assert _share(auth, "10%") == 10
    assert auth._access_payload(a_member, "free")["eth_packs_share"] == 10
    assert _share(auth, None) == 0
    assert auth._access_payload(a_member, "free")["eth_packs_share"] == 0


def test_the_default_in_source_is_OFF():
    """A default changed to "1" would switch ten more pack downloads on for every member on a variable nobody set."""
    src = open(AUTH_PY, encoding="utf-8").read()
    body = src[src.index("def _eth_packs_share"):]
    body = body[:body.index("\ndef ")]
    assert '"ETH_PACKS_ENABLED", "0"' in body


# -- the cookie ------------------------------------------------------------------------------------

@pytest.mark.parametrize("value, share", [("1", "100"), ("on", "100"), ("10%", "10"), ("100%", "100"), ("1%", "1")])
def test_on_sets_a_readable_site_wide_cookie_carrying_the_share(auth, value, share):
    _set(value)
    r = Response()
    auth._set_chart_speed_cookie(r)
    [c] = _cookies(r)
    low = c.lower()
    assert c.startswith(f"uct_eth_packs={share};"), c
    assert "path=/;" in low or low.endswith("path=/")
    assert "httponly" not in low, "page scripts must be able to read it"
    assert f"max-age={auth.CHART_SPEED_COOKIE_MAX_AGE}" in low
    attrs = [a.strip() for a in low.split(";")]
    assert "samesite=lax" in attrs, c
    assert ("secure" in attrs) is bool(auth.COOKIE_SECURE), c


@pytest.mark.parametrize("value", [None, "", "25", "0%", "101%", "junk"])
def test_not_on_CLEARS_the_cookie(auth, value):
    """Unset, or a value nobody knows, must take the packs away from a browser that holds the cookie."""
    _set(value)
    r = Response()
    auth._set_chart_speed_cookie(r)
    [c] = _cookies(r)
    low = c.lower()
    assert "max-age=0" in low, f"a deletion, not a set: {c}"
    assert not re.match(r"uct_eth_packs=\d", c), c
    assert "path=/;" in low or low.endswith("path=/"), "a deletion must name the path the set used"


@pytest.mark.parametrize("value", ["0", "false", "no", "off", " OFF ", "False"])
def test_OFF_said_out_loud_sets_the_cookie_to_0(auth, value):
    """(2026-12-30) 0 reaches a page that is open (ethSwitch.js `ethSwitchOffNow` looks for exactly this word), and a new
    page reads it as off. The same attributes as the share's: the one overwrites the other."""
    _set(value)
    r = Response()
    auth._set_chart_speed_cookie(r)
    [c] = _cookies(r)
    assert c.startswith("uct_eth_packs=0;"), c
    _set("10%")
    share = Response()
    auth._set_chart_speed_cookie(share)
    [s] = _cookies(share)
    assert c.split(";", 1)[1] == s.split(";", 1)[1]
    assert _share(auth, value) == 0


#: (CHART_SPEED_ENABLED, DEVICE_STORE_ENABLED, ETH_PACKS_ENABLED) -> what the auth path must write, in this order:
#: (uct_chart_speed, uct_device_store, uct_eth_packs); None = a deletion.
AUTH_WIRE = [
    (None, None, None, None, None, None),
    (None, None, "1", None, None, "100"),
    (None, None, "10%", None, None, "10"),
    ("0", None, "1", "0", None, "100"),
    (None, "purge", "25%", None, "purge", "25"),
    ("off", "0", "0", "0", "0", "0"),
    (None, None, "off", None, None, "0"),
    ("1", "1", "25", None, None, None),
]


@pytest.mark.parametrize("speed, device, eth, speed_value, device_value, eth_value", AUTH_WIRE)
def test_the_auth_path_wire_exactly(auth, speed, device, eth, speed_value, device_value, eth_value):
    """The auth path's WHOLE Set-Cookie list, byte for byte and in order: the two kills as they always were, then the
    packs' switch. The three are independent: none moves another."""
    _set(speed, "CHART_SPEED_ENABLED")
    _set(device, "DEVICE_STORE_ENABLED")
    _set(eth)
    r = Response()
    auth._set_chart_speed_cookie(r)
    want = Response()
    auth._set_kill_cookie(want, auth.CHART_SPEED_COOKIE, speed_value)
    auth._set_kill_cookie(want, auth.DEVICE_STORE_COOKIE, device_value)
    auth._set_kill_cookie(want, auth.ETH_PACKS_COOKIE, eth_value)
    assert len(want.headers.getlist("set-cookie")) == 3
    assert r.headers.getlist("set-cookie") == want.headers.getlist("set-cookie")


def test_me_sets_the_cookie_beside_its_payload(auth, a_member, monkeypatch):
    """The real /me handler, its database reads stubbed: the readout and the cookie agree, both ways."""
    monkeypatch.setattr(auth, "get_user_plan", lambda uid: "pro")
    monkeypatch.setattr(auth, "get_subscription", lambda uid: None)
    monkeypatch.setattr(auth, "_set_chart_edge_cookie", lambda *a, **k: None)
    for value, share in (("1", 100), (None, 0), ("10%", 10), ("0", 0), ("on", 100), ("10", 0)):
        _set(value)
        r = Response()
        body = auth.me(r, a_member)
        assert body["eth_packs_share"] == share
        [c] = _cookies(r)
        if share or value == "0":
            assert c.startswith(f"uct_eth_packs={share};")
        else:
            assert "max-age=0" in c.lower()


# -- on the live-prices poll: the OFF said out loud, and nothing else ----------------------------------

def test_a_share_is_not_one_of_the_kill_cookies_the_price_poll_writes(auth):
    """`_kill_cookie_values` is what api/routers/live_prices.py writes on every poll while a kill is in force. The packs'
    switch must not be in it: ON is its normal state, so it would be a Set-Cookie on every price poll of every member."""
    for value in (None, "1", "10%", "0"):
        _set(value)
        names = [name for name, _ in auth._kill_cookie_values()]
        assert names == [auth.CHART_SPEED_COOKIE, auth.DEVICE_STORE_COOKIE]
    for value in (None, "1", "10%", "25", "junk"):
        _set(value)
        r = Response()
        auth.set_kill_cookies_when_killed(r)
        assert r.headers.getlist("set-cookie") == []
        _set("0", "DEVICE_STORE_ENABLED")
        r = Response()
        auth.set_kill_cookies_when_killed(r)
        assert [h.split("=", 1)[0] for h in r.headers.getlist("set-cookie")] == [auth.DEVICE_STORE_COOKIE]
        _set(None, "DEVICE_STORE_ENABLED")


@pytest.mark.parametrize("value", [None, "1", "10%", "25", "0", "off"])
def test_the_live_prices_answer_carries_the_OFF_alone(auth, monkeypatch, value):
    """The route itself, with the poll's whole-request cache answering (no vendor call): no `uct_eth_packs` header while it is
    unset or on, with a kill in force or not; said OFF, the very cookie the auth path writes, on every answer."""
    from api.middleware.auth_middleware import get_current_user
    from api.routers import live_prices as lp
    from api.services.cache import TTLCache

    c = TTLCache(max_size=64)
    c.set(f"live_prices_{hashlib.md5('AAPL'.encode()).hexdigest()}", {"AAPL": {"price": 101.5, "change_pct": 0.4}}, ttl=600)
    monkeypatch.setattr(lp, "cache", c)
    app = FastAPI()
    app.include_router(lp.router)
    app.dependency_overrides[get_current_user] = lambda: {"id": "u1", "email": "m@example.com", "role": "member"}
    client = TestClient(app)
    _set(value)
    for device in (None, "0"):
        _set(device, "DEVICE_STORE_ENABLED")
        r = client.get("/api/live-prices", params={"tickers": "AAPL"})
        assert r.status_code == 200 and r.json()["AAPL"]["price"] == 101.5
        got = r.headers.get_list("set-cookie")
        r = Response()
        auth._set_eth_packs_cookie(r)
        want = r.headers.getlist("set-cookie") if value in ("0", "off") else []
        assert [h for h in got if h.startswith("uct_eth_packs")] == want, got
        assert len(want) == (value in ("0", "off"))
        assert len([h for h in got if h.startswith("uct_device_store=0;")]) == (1 if device else 0), got


# -- it never raises, and costs nothing else -----------------------------------------------------------

def test_the_setter_never_raises(auth):
    class Broken(Response):
        def set_cookie(self, *a, **k):
            raise RuntimeError("boom")

        def delete_cookie(self, *a, **k):
            raise RuntimeError("boom")

    for value in ("1", "0", "10%"):
        _set(value)
        auth._set_eth_packs_cookie(Broken())      # must not raise
        auth._set_chart_speed_cookie(Broken())    # must not raise


def test_an_unreadable_switch_writes_nothing_and_costs_neither_kill(auth, monkeypatch):
    """A switch that cannot be read gets NO header, neither a set nor a deletion: the browser keeps what it holds. Both
    kills are still written."""
    def boom():
        raise RuntimeError("env unreadable")

    _set("1")
    _set("0", "CHART_SPEED_ENABLED")
    _set("purge", "DEVICE_STORE_ENABLED")
    monkeypatch.setattr(auth, "_eth_packs_share", boom)
    r = Response()
    auth._set_chart_speed_cookie(r)    # must not raise
    got = r.headers.getlist("set-cookie")
    assert [h.split("=", 1)[0] for h in got] == [auth.CHART_SPEED_COOKIE, auth.DEVICE_STORE_COOKIE], got
    assert got[0].startswith("uct_chart_speed=0;") and got[1].startswith("uct_device_store=purge;")


def test_an_unreadable_OFF_never_costs_a_price_nor_the_kills(auth, monkeypatch):
    """The poll's own reader: a failure there writes nothing of this switch, and both kills are on the answer."""
    def boom():
        raise RuntimeError("env unreadable")

    _set("0")
    _set("0", "CHART_SPEED_ENABLED")
    _set("purge", "DEVICE_STORE_ENABLED")
    monkeypatch.setattr(auth, "_eth_packs_stopped", boom)
    r = Response()
    auth.set_kill_cookies_when_killed(r)    # must not raise
    assert [h.split(";")[0] for h in r.headers.getlist("set-cookie")] == ["uct_chart_speed=0", "uct_device_store=purge"]


def test_a_kill_that_fails_to_write_does_not_lose_the_switch(auth):
    """Three cookies, three tries: a set that fails for a kill must not skip the packs' switch."""
    class FirstSetFails(Response):
        calls = 0

        def set_cookie(self, *a, **k):
            FirstSetFails.calls += 1
            if FirstSetFails.calls == 1:
                raise RuntimeError("boom")
            return super().set_cookie(*a, **k)

    _set("0", "CHART_SPEED_ENABLED")
    _set("10%")
    r = FirstSetFails()
    auth._set_chart_speed_cookie(r)
    assert [c for c in r.headers.getlist("set-cookie") if c.startswith("uct_eth_packs=10;")]


# -- one name, two files -----------------------------------------------------------------------------

def test_the_cookie_name_is_the_same_on_both_sides(auth):
    js = open(ETH_SWITCH_JS, encoding="utf-8").read()
    m = re.search(r"export const ETH_PACKS_COOKIE = '([^']+)'", js)
    assert m, "data/deviceStore/ethSwitch.js no longer declares ETH_PACKS_COOKIE"
    assert m.group(1) == auth.ETH_PACKS_COOKIE == "uct_eth_packs"


def test_the_bundle_constant_is_still_off():
    """The default at merge is OFF on both sides: the server's variable is unset, and the bundle's constant stays false."""
    js = open(ETH_SWITCH_JS, encoding="utf-8").read()
    assert re.search(r"^export const ETH_PACKS_DEFAULT = false$", js, re.M)
