"""DEVICE_MORNING_FIRST_ENABLED: the server half of the morning-first switch (2026-12-29).

A returning browser's held bar copies are all expired on its first visit of a trading day, and every chart reads the
server until the night's files have landed on the device. The switch changes the ORDER those files are taken in and WHEN
the page asks (app/src/data/deviceStore/morningFirst.js, workerCore.js "MORNING FIRST"). The browser learns it from the
readable cookie `uct_morning_first` that every auth answer sets beside its payload while the variable names a value
(api/routers/auth.py::_set_morning_first_cookie).

What is load-bearing, and what each test below proves:
  M1  OFF UNLESS SET, and off means NOTHING IS WRITTEN: with the variable unset, an auth answer's whole Set-Cookie list
      is byte for byte the three it is without this switch (the two kills, then the extended-hours packs' share: the
      list tests/test_eth_packs_switch.py and tests/test_device_store_kill.py pin), whatever those three say
  M2  order / 1 / 0 set that value, readable, site-wide, for one day, as a FOURTH cookie after those three, which stay
      byte for byte what they were; anything else writes nothing
  M3  read PER REQUEST: a change reaches the running process's next answer
  M4  it rides the same setter as the kills, so it reaches every response that carries the auth payload (the AST rail
      of tests/test_chart_speed_kill.py covers that setter's call sites)
  M5  it never raises: it rides every sign-in
  M6  the cookie's name and its values are one fact in two files (auth.py, morningFirst.js): pinned equal
  M7  the ledger names the variable and says it is dark
"""

import importlib
import json
import os
import re

import pytest
from starlette.responses import Response

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MORNING_JS = os.path.join(REPO, "app", "src", "data", "deviceStore", "morningFirst.js")
LEDGER = os.path.join(REPO, "docs", "feature_flags.json")
ENV = "DEVICE_MORNING_FIRST_ENABLED"
KILLS = ("CHART_SPEED_ENABLED", "DEVICE_STORE_ENABLED")
ETH = "ETH_PACKS_ENABLED"


@pytest.fixture
def auth():
    return importlib.import_module("api.routers.auth")


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for name in (ENV, *KILLS, ETH):
        monkeypatch.delenv(name, raising=False)


def _answer(auth):
    r = Response()
    auth._set_chart_speed_cookie(r)          # the one setter every auth payload's response goes through
    return r.headers.getlist("set-cookie")


def _morning(cookies):
    return [c for c in cookies if c.startswith("uct_morning_first=")]


def _the_three(auth, speed=None, device=None, eth=None):
    """The auth path's Set-Cookie list WITHOUT this switch, built the way the tests that pin it build it: the two kills
    (a deletion when not killed), then the extended-hours packs' share (a deletion when off)."""
    want = Response()
    auth._set_kill_cookie(want, auth.CHART_SPEED_COOKIE, speed)
    auth._set_kill_cookie(want, auth.DEVICE_STORE_COOKIE, device)
    auth._set_kill_cookie(want, auth.ETH_PACKS_COOKIE, eth)
    got = want.headers.getlist("set-cookie")
    assert [c.split("=", 1)[0] for c in got] == ["uct_chart_speed", "uct_device_store", "uct_eth_packs"]
    return got


def test_M1_unset_writes_nothing_and_the_answer_is_what_it_was(auth, monkeypatch):
    assert _answer(auth) == _the_three(auth), "the whole list, byte for byte: the three, and no fourth cookie"
    # ...and the same with a kill in force and the packs' share on: the switch adds nothing to them either
    monkeypatch.setenv("DEVICE_STORE_ENABLED", "0")
    monkeypatch.setenv(ETH, "10%")
    killed = _answer(auth)
    assert killed == _the_three(auth, device="0", eth="10") and _morning(killed) == []
    assert killed[1].startswith("uct_device_store=0;") and killed[2].startswith("uct_eth_packs=10;")


@pytest.mark.parametrize("value, cookie", [("order", "order"), ("1", "1"), ("0", "0"), (" ORDER ", "order")])
def test_M2_a_named_value_sets_a_readable_site_wide_one_day_cookie(auth, monkeypatch, value, cookie):
    monkeypatch.setenv(ENV, value)
    got = _answer(auth)
    [c] = _morning(got)
    low = c.lower()
    assert c.startswith(f"uct_morning_first={cookie};")
    assert "path=/;" in low or low.endswith("path=/")
    assert "httponly" not in low, "page scripts must be able to read it"
    assert f"max-age={auth.MORNING_FIRST_COOKIE_MAX_AGE}" in low and auth.MORNING_FIRST_COOKIE_MAX_AGE == 86400
    assert "samesite=lax" in low
    # the WHOLE list: the three exactly as they are without it, then this one, LAST (after the packs' share)
    assert got[:3] == _the_three(auth) and got[3] == c and len(got) == 4
    monkeypatch.setenv("CHART_SPEED_ENABLED", "0")
    monkeypatch.setenv(ETH, "on")
    both = _answer(auth)
    assert both[:3] == _the_three(auth, speed="0", eth="100") and both[3] == c and len(both) == 4


def test_M2_secure_follows_the_sites_own_cookie_rule(auth, monkeypatch):
    """`Secure` wherever the site's cookies are (COOKIE_SECURE: on Railway), as the kills' cookies; never forced off."""
    monkeypatch.setenv(ENV, "1")
    for secure in (True, False):
        monkeypatch.setattr(auth, "COOKIE_SECURE", secure)
        [c] = _morning(_answer(auth))
        assert ("secure" in [part.strip().lower() for part in c.split(";")]) is secure


@pytest.mark.parametrize("value", ["", "true", "on", "yes", "start", "2", "order,1", "purge"])
def test_M2_anything_else_writes_nothing(auth, monkeypatch, value):
    monkeypatch.setenv(ENV, value)
    assert _morning(_answer(auth)) == []
    assert auth._morning_first_value() is None


def test_M3_the_variable_is_read_per_request(auth, monkeypatch):
    assert _morning(_answer(auth)) == []
    monkeypatch.setenv(ENV, "order")
    assert [c.split(";")[0] for c in _morning(_answer(auth))] == ["uct_morning_first=order"]
    monkeypatch.setenv(ENV, "0")
    assert [c.split(";")[0] for c in _morning(_answer(auth))] == ["uct_morning_first=0"], "off, said out loud"
    monkeypatch.delenv(ENV)
    assert _morning(_answer(auth)) == []


def test_M4_me_sets_it_beside_its_payload(auth, monkeypatch):
    """The setter that writes the kills on every auth payload's response writes this too: one call site list for all."""
    src = open(os.path.join(REPO, "api", "routers", "auth.py"), encoding="utf-8").read()
    body = src[src.index("def _set_chart_speed_cookie("):src.index("# ── MORNING FIRST (2026-12-29)")]
    assert "_set_morning_first_cookie(response)" in body, "the kills' setter no longer writes the morning-first cookie"


def test_M5_the_setter_never_raises(auth, monkeypatch):
    class Broken(Response):
        def set_cookie(self, *a, **k):
            raise RuntimeError("no cookies today")

    monkeypatch.setenv(ENV, "1")
    auth._set_morning_first_cookie(Broken())                      # a response that cannot take a cookie
    monkeypatch.setattr(auth, "_morning_first_value", lambda: 1 / 0)
    r = Response()
    auth._set_morning_first_cookie(r)                             # a variable that cannot be read
    auth._set_chart_speed_cookie(r)                               # ...and it never costs the kills their cookies
    assert r.headers.getlist("set-cookie") == _the_three(auth)


def test_M6_the_cookie_name_and_its_values_are_the_same_on_both_sides(auth):
    js = open(MORNING_JS, encoding="utf-8").read()
    m = re.search(r"export const MORNING_FIRST_COOKIE = '([^']+)'", js)
    assert m, "morningFirst.js no longer declares MORNING_FIRST_COOKIE"
    assert m.group(1) == auth.MORNING_FIRST_COOKIE == "uct_morning_first"
    # the page turns exactly the server's two ON values on: `1` (both parts) and `order`
    assert "v === '1' ? 'start' : v === 'order' ? 'order' : null" in js
    assert auth.MORNING_FIRST_VALUES == ("0", "order", "1")


def test_M7_the_ledger_names_the_switch_dark_with_its_way_back():
    entry = json.load(open(LEDGER, encoding="utf-8"))["flags"][ENV]
    assert entry["status"] == "dark" and entry["where"] == [] and entry["values"] == ["0", "order", "1"]
    assert "ROLLBACK" in entry["note"] and "uct_morning_first" in entry["note"]
