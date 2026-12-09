"""QUIET_RELOAD_ENABLED -- the server half of the quiet reload's kill switch (app/src/lib/quietReload.js).

An open page that has confirmed a newer frontend build reloads by itself at a quiet moment only while GET /api/health
answers `quiet_reload: true`; it reads the field fresh right before each reload and treats anything else (false, an error,
a missing field) as OFF. This rail pins the server half:
  * KILL polarity: unset (the default) answers true; only 0/false/no/off (any case, padded) answer false; any other value
    is on, like every other kill switch here (CHART_SPEED_ENABLED, DEVICE_STORE_ENABLED);
  * read PER REQUEST: a flip reaches the running process's next answer (no restart of the module state needed);
  * it rides the real route, as a JSON boolean (the page compares with `=== true`);
  * the client reads the same field name (app/src/lib/quietReload.js `quiet_reload === true`).
"""
import os

import pytest
from httpx import ASGITransport, AsyncClient

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
QUIET_JS = os.path.join(REPO, "app", "src", "lib", "quietReload.js")
ENV = "QUIET_RELOAD_ENABLED"


async def _health(main):
    async with AsyncClient(transport=ASGITransport(app=main.app), base_url="http://test") as ac:
        r = await ac.get("/api/health")
    assert r.status_code == 200
    return r.json()


@pytest.mark.parametrize("value,on", [
    (None, True), ("1", True), ("true", True), ("on", True), ("", True), ("yes please", True),
    ("0", False), ("false", False), ("no", False), ("off", False), (" OFF ", False), ("False", False),
])
def test_kill_polarity(monkeypatch, value, on):
    import api.main as main
    if value is None:
        monkeypatch.delenv(ENV, raising=False)
    else:
        monkeypatch.setenv(ENV, value)
    assert main._quiet_reload_enabled() is on


async def test_the_route_answers_it_per_request(monkeypatch):
    import api.main as main
    monkeypatch.delenv(ENV, raising=False)
    assert (await _health(main))["quiet_reload"] is True
    monkeypatch.setenv(ENV, "0")
    assert (await _health(main))["quiet_reload"] is False
    monkeypatch.setenv(ENV, "1")
    assert (await _health(main))["quiet_reload"] is True


def test_the_page_reads_the_same_field_and_fails_closed():
    src = open(QUIET_JS, encoding="utf-8").read()
    assert "b?.quiet_reload === true" in src
