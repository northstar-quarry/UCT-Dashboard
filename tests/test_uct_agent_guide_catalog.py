"""2026-12-07 walkthrough catalog (app/src/agent/guide/registry.js walkthroughCatalog): UCT_AGENT_GUIDE_CATALOG is OFF by
default, and while off the config body is master's (the `guide_catalog` key is ABSENT), so the browser's guide context entry
is master's too (app/src/agent/agentGuideCatalog.test.js)."""
from api.routers import uct_agent as router


def test_off_by_default_and_absent_from_the_config(monkeypatch):
    monkeypatch.delenv(router.GUIDE_CATALOG_ENV, raising=False)
    assert router.guide_catalog_enabled() is False
    assert "guide_catalog" not in router.agent_config(user={"id": 1})
    for off in ("", "0", "false", "off", "no", "maybe"):
        monkeypatch.setenv(router.GUIDE_CATALOG_ENV, off)
        assert "guide_catalog" not in router.agent_config(user={"id": 1})


def test_on_says_so_in_the_config(monkeypatch):
    for on in ("1", "true", "on", "yes", " TRUE "):
        monkeypatch.setenv(router.GUIDE_CATALOG_ENV, on)
        assert router.agent_config(user={"id": 1})["guide_catalog"] is True
