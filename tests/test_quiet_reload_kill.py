"""QUIET_RELOAD_ENABLED -- the server half of the quiet reload's kill switch (app/src/lib/quietReload.js).

An open page that has confirmed a newer frontend build reloads by itself at a quiet moment only while GET /api/health
answers `quiet_reload: true`; it reads the field fresh right before each reload and treats anything else (false, an error,
a missing field) as OFF. This rail pins the server half:
  * KILL polarity: unset (the default) answers true; only 0/false/no/off (any case, padded) answer false; any other value
    is on, like every other kill switch here (CHART_SPEED_ENABLED, DEVICE_STORE_ENABLED);
  * read PER REQUEST: a flip reaches the running process's next answer (no restart of the module state needed);
  * it rides the real route, as a JSON boolean (the page compares with `=== true`);
  * the client reads the same field name (app/src/lib/quietReload.js `quiet_reload === true`).
THE RUNTIME SWITCH (review of #4443): `<DATA_DIR>/runtime_flags/quiet_reload.json`, written by
`PUT /api/admin/quiet-reload`, read on every answer: instant, no deploy. No file = on; a file that does not say
`"enabled": true` (false, a string, not JSON, unreadable) = OFF (fail closed); both layers must say yes.
THE BUILD TIME: `built_at` on /build.json and /api/health, from the build's own stamp (app/vite.config.js
`uctBuiltAt` -> `.vite/uct-built-at.json`): the page applies a build by itself only toward a LATER one.
"""
import os

import pytest
from httpx import ASGITransport, AsyncClient

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
QUIET_JS = os.path.join(REPO, "app", "src", "lib", "quietReload.js")
ENV = "QUIET_RELOAD_ENABLED"
SECRET = "test-push-secret-not-real"


@pytest.fixture(autouse=True)
def _data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("PUSH_SECRET", SECRET)
    return tmp_path


def _flag(tmp_path):
    return tmp_path / "runtime_flags" / "quiet_reload.json"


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


# ── the runtime switch ─────────────────────────────────────────────────────────

@pytest.mark.parametrize("content,on", [
    (None, True), ('{"enabled": true}', True), ('{"enabled": false}', False), ('{"enabled": "true"}', False),
    ('{"enabled": 1}', False), ("{}", False), ("[true]", False), ("not json", False), ("", False),
])
def test_runtime_switch_fails_closed(_data_dir, monkeypatch, content, on):
    import api.main as main
    monkeypatch.delenv(ENV, raising=False)
    if content is not None:
        _flag(_data_dir).parent.mkdir(parents=True, exist_ok=True)
        _flag(_data_dir).write_text(content, encoding="utf-8")
    assert main._quiet_reload_enabled() is on


def test_both_layers_must_say_yes(_data_dir, monkeypatch):
    import api.main as main
    _flag(_data_dir).parent.mkdir(parents=True, exist_ok=True)
    _flag(_data_dir).write_text('{"enabled": true}', encoding="utf-8")
    monkeypatch.setenv(ENV, "0")
    assert main._quiet_reload_enabled() is False


async def _admin(main, method, body=None, auth=True):
    headers = {"Authorization": f"Bearer {SECRET}"} if auth else {}
    async with AsyncClient(transport=ASGITransport(app=main.app), base_url="http://test") as ac:
        return await ac.request(method, "/api/admin/quiet-reload", json=body, headers=headers)


async def test_the_admin_route_flips_it_instantly(_data_dir, monkeypatch):
    import api.main as main
    monkeypatch.delenv(ENV, raising=False)
    assert (await _health(main))["quiet_reload"] is True
    r = await _admin(main, "PUT", {"enabled": False})
    assert r.status_code == 200 and r.json()["enabled"] is False
    assert (await _health(main))["quiet_reload"] is False          # the very next answer, no restart
    assert (await _admin(main, "GET")).json()["runtime"] is False
    r = await _admin(main, "PUT", {"enabled": True})
    assert r.status_code == 200
    assert (await _health(main))["quiet_reload"] is True


async def test_the_admin_route_refuses_strangers_and_bad_bodies(_data_dir, monkeypatch):
    import api.main as main
    assert (await _admin(main, "PUT", {"enabled": False}, auth=False)).status_code == 401
    assert not _flag(_data_dir).exists()
    for bad in ({"enabled": "false"}, {"enabled": 0}, {}):
        assert (await _admin(main, "PUT", bad)).status_code == 422
    assert not _flag(_data_dir).exists()


# ── the build time ─────────────────────────────────────────────────────────────

def test_built_at_reads_only_a_well_formed_stamp(tmp_path):
    from api.services import build_manifest
    d = tmp_path / ".vite"
    d.mkdir()
    f = d / "uct-built-at.json"
    assert build_manifest.built_at(str(tmp_path)) == ""
    f.write_text('{"built_at": "2026-12-09T22:04:05.123Z"}', encoding="utf-8")
    assert build_manifest.built_at(str(tmp_path)) == "2026-12-09T22:04:05.123Z"
    assert build_manifest.build_info(str(tmp_path), "c")["built_at"] == "2026-12-09T22:04:05.123Z"
    for bad in ('{"built_at": "yesterday"}', '{"built_at": 5}', "nope", '{"built_at": "2026-12-09 22:04:05"}'):
        f.write_text(bad, encoding="utf-8")
        assert build_manifest.built_at(str(tmp_path)) == "", bad


async def test_build_json_and_health_carry_it(tmp_path, monkeypatch):
    import api.main as main
    (tmp_path / ".vite").mkdir()
    (tmp_path / ".vite" / "uct-built-at.json").write_text('{"built_at": "2026-12-09T22:04:05.123Z"}', encoding="utf-8")
    monkeypatch.setattr(main, "DIST", str(tmp_path))
    monkeypatch.setattr(main, "_BUILT_AT_CACHE", None, raising=False)
    try:
        async with AsyncClient(transport=ASGITransport(app=main.app), base_url="http://test") as ac:
            b = (await ac.get("/build.json")).json()
            h = (await ac.get("/api/health")).json()
        assert b["built_at"] == h["built_at"] == "2026-12-09T22:04:05.123Z"
    finally:
        main._BUILT_AT_CACHE = None


def test_the_build_writes_the_stamp_the_server_reads_and_the_page_compares():
    from api.services import build_manifest
    vite = open(os.path.join(REPO, "app", "vite.config.js"), encoding="utf-8").read()
    assert "fileName: '.vite/uct-built-at.json'" in vite
    assert build_manifest.BUILT_AT_FILE.replace(os.sep, "/") == ".vite/uct-built-at.json"
    assert "define: { __UCT_BUILT_AT__: JSON.stringify(at) }" in vite
    assert "uctBuiltAt(), " in vite.split("export default defineConfig(")[1][:300]   # mounted in the plugins
    watch = open(os.path.join(REPO, "app", "src", "lib", "buildWatch.js"), encoding="utf-8").read()
    assert "typeof __UCT_BUILT_AT__ === 'string' ? __UCT_BUILT_AT__ : ''" in watch


def test_a_switch_that_raises_is_off(monkeypatch):
    """The health field fails closed even when the switch module itself breaks."""
    import api.main as main
    from api import quiet_reload_switch

    def boom():
        raise RuntimeError("disk gone")

    monkeypatch.setattr(quiet_reload_switch, "enabled", boom)
    assert main._quiet_reload_enabled() is False


def test_the_flag_file_is_one_switch_only_while_web_is_one_replica():
    """The runtime switch is a FILE on web's volume: every web process on the ONE replica reads the same file. A second
    replica would have its own volume, and a PUT would reach only the replica that answered it, so the switch would be
    half off. If web's `numReplicas` pin (railway.web.json, owner decision 2026-11-09) ever changes, move the switch
    to the database (api/quiet_reload_switch.py) before this rail is relaxed."""
    import json

    with open(os.path.join(REPO, "railway.web.json"), encoding="utf-8") as f:
        deploy = json.load(f)["deploy"]
    regions = deploy.get("multiRegionConfig") or {}
    replicas = sum(int((r or {}).get("numReplicas", 1)) for r in regions.values()) if regions else deploy.get("numReplicas", 1)
    assert replicas == 1, "web runs more than one replica: the quiet reload's flag file is no longer one switch"
    src = open(os.path.join(REPO, "api", "quiet_reload_switch.py"), encoding="utf-8").read()
    assert "numReplicas" in src and "railway.web.json" in src
