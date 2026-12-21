"""Lane Y4 (2026-12-20, from Lane Y1): a catalyst, news or filing alert opens the TICKER HUB over the member's page.

The hub (`TickerHubSheet`: price, chart, news, filings) is the "show me this stock" view, and `?hub=SYM` opens it over
any page (X7, `TickerHubUrlDoor.jsx`). These alerts sent the member to ``/research/SYM`` instead, away from what they
were doing. Now:

* the server's link is ``/today?hub=SYM`` (`view_urls.hub_url`): a push or an email has no "current page", so it names
  Today, the phone app's home;
* the bell, Today and the browser notification re-aim it at the page the member is on (`hubLinkHere`, vitest:
  `TickerHubUrlDoor.test.jsx`);
* price and indicator alerts keep the chart (D3), every other source keeps ``/research/SYM``.
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest

from api.services import alerts as alerts_svc
from api.services import view_urls
from api.services import watchlist_alert_service as wls
from api.services.cache import cache

ROOT = Path(__file__).resolve().parents[1]
DOOR = ROOT / "app" / "src" / "lib" / "hubLink.js"


@pytest.fixture(autouse=True)
def clean_alert_store(monkeypatch):
    monkeypatch.setenv("DISCORD_ALERT_WEBHOOK", "")

    def _purge():
        cache.invalidate("alerts")
        cache.delete_prefix("alerts:")
    _purge()
    yield
    _purge()


def _js_const(name: str) -> str:
    m = re.search(rf"export const {name} = '([^']+)'", DOOR.read_text(encoding="utf-8"))
    assert m, f"{name} is no longer an exported string constant in lib/hubLink.js"
    return m.group(1)


def test_server_and_client_spell_the_hub_link_the_same():
    assert view_urls.HUB_PARAM == _js_const("HUB_PARAM")
    assert view_urls.HUB_HOME == _js_const("HUB_HOME")


def test_hub_url_spells_the_contract():
    assert view_urls.hub_url("nvda") == "/today?hub=NVDA"
    assert view_urls.hub_url("BRK.B") == "/today?hub=BRK.B"
    assert view_urls.absolute(view_urls.hub_url("NVDA")) == "https://uctintelligence.com/today?hub=NVDA"


@pytest.mark.parametrize("sym", ["", None, "MARKET", "a b", "../x", "N" * 30])
def test_hub_url_refuses_anything_but_a_ticker(sym):
    assert view_urls.hub_url(sym) is None


@pytest.mark.parametrize("source", sorted(view_urls.HUB_SOURCES))
def test_every_news_kind_of_alert_opens_the_hub(source):
    wls.deliver_alert_payload(user_id="u1", sym="nvda", title="t", message="m", source=source)
    assert alerts_svc.get_alerts(user_id="u1")[0]["data"]["research_url"] == "/today?hub=NVDA"


@pytest.mark.parametrize("source", ["calendar_alert", "awareness_engine", "screen_alert", "alert_reminder"])
def test_other_sources_keep_the_research_page(source):
    wls.deliver_alert_payload(user_id="u1", sym="NVDA", title="t", message="m", source=source)
    assert alerts_svc.get_alerts(user_id="u1")[0]["data"]["research_url"] == "/research/NVDA"


def test_the_digest_market_fallback_still_has_no_link():
    wls.deliver_alert_payload(user_id="u1", sym="MARKET", title="t", message="m", source="catalyst_digest")
    assert "research_url" not in alerts_svc.get_alerts(user_id="u1")[0]["data"]


def test_a_producer_supplied_link_still_wins():
    wls.deliver_alert_payload(user_id="u1", sym="NVDA", title="t", message="m", source="news_match",
                              extra_data={"research_url": "/research/NVDA"})
    assert alerts_svc.get_alerts(user_id="u1")[0]["data"]["research_url"] == "/research/NVDA"


def test_the_durable_bell_shapes_open_the_hub():
    from api.services.alert_taxonomy import document_arrival, news_match
    doc = document_arrival.alert_shape_for_fire({"id": 7, "detail": {"ticker": "AAPL", "form": "8-K"}, "fired_at": 0})
    assert doc["data"]["research_url"] == "/today?hub=AAPL"
    news = news_match.alert_shape_for_fire({"id": 8, "detail": {"matched_tickers": ["MSFT"]}, "fired_at": 0,
                                            "fire_key": "k"})
    assert news["data"]["research_url"] == "/today?hub=MSFT"
