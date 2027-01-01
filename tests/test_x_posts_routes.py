"""Posts from X (Twitter) never reach the iPhone, iPad or Android app: the routes that carry the posts themselves.

tests/test_x_posts_server.py holds the rule (`x_posts_allowed`, api/services/x_posts.py) and the answers a model
writes. The page never asks for posts inside the app (`showXPosts()`, tests/test_x_posts_surfaces.py), but until this
file the server still answered whoever did. Held here, each route both ways:

  * /api/tweets/ticker/{sym} · /popular/{sym} · /tape · /feed · /has-tweets-batch      api/routers/tweets.py
  * /api/company-news/{symbol} · .../related/{news_id} · .../summary                   api/routers/company_news.py
  * /api/news-catalysts/{sym} · .../debug                                              api/routers/news_catalysts.py

A request with the phone app's marker gets the route's NORMAL SHAPE, EMPTY of posts: a 200 and never an error, no
post's words, author, handle or link, not a count of them, and the ordinary news untouched. A browser and the desktop
app get what they got before. Those are THE CONTROLS, and they pass on the code from before this change too.

The stores are real SQLite files in a temp folder, filled through the product's own ingest (the fixtures of
tests/test_x_posts_server.py). No network, no model.
"""
from __future__ import annotations

import ast
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services import x_posts
from tests.test_x_posts_server import (  # noqa: F401 - fixtures and helpers used by name
    ANDROID_APP, CHROME, DESKTOP_APP, IOS_APP, IPAD_APP, OTHER_AGENTS, PHONE_AGENTS, POST_WORDS, SYM, _ago, _marks_in,
    news, posts,
)

REPO = Path(__file__).resolve().parents[1]
MEMBER = {"id": "u1", "role": "user", "plan": "pro"}


def _ua(agent: str) -> dict:
    return {"user-agent": agent}


# ═══ 1. /api/tweets/* ════════════════════════════════════════════════════════════════════════════════════════════════

@pytest.fixture
def tweets(posts, monkeypatch):  # noqa: F811
    """The posts router over the REAL posts store (two MU posts), with every read of the store and of the paid
    search counted: `reads` names each one that ran."""
    from api.middleware.auth_middleware import get_current_user
    from api.routers import tweets as tw
    from api.services.catalyst import social_search
    reads: list[str] = []

    def counted(module, name):
        real = getattr(module, name)
        monkeypatch.setattr(module, name, lambda *a, **k: (reads.append(name), real(*a, **k))[1])
    for name in ("tweets_for_ticker", "tape", "feed", "batch_counts"):
        counted(posts, name)
    monkeypatch.setattr(social_search, "popular", lambda ticker: (reads.append("popular"), {
        "state": "ok", "posts": [{"id": "9", "author_handle": "DeItaone", "author_name": "Walter Bloomberg",
                                  "text": f"{POST_WORDS} - SOURCES ${ticker}", "url": "https://x.com/DeItaone/status/9"}]})[1])
    monkeypatch.setattr(tw, "_current_mover_symbols", lambda: set())
    app = FastAPI()
    app.include_router(tw.router)
    app.dependency_overrides[get_current_user] = lambda: dict(MEMBER)
    client = TestClient(app)
    client.reads = reads
    return client


#: route -> (what a phone app is sent, the store read a browser's ask makes)
TWEET_ROUTES = {
    f"/api/tweets/ticker/{SYM}": ([], "tweets_for_ticker"),
    f"/api/tweets/popular/{SYM}": ({"state": "off", "posts": []}, "popular"),
    "/api/tweets/tape": ([], "tape"),
    "/api/tweets/feed": ([], "feed"),
    "/api/tweets/feed?official=1": ([], "feed"),
    f"/api/tweets/has-tweets-batch?tickers={SYM},NVDA": ({SYM: 0, "NVDA": 0}, "batch_counts"),
}


@pytest.mark.parametrize("ua", PHONE_AGENTS)
@pytest.mark.parametrize("path", sorted(TWEET_ROUTES))
def test_a_phone_app_gets_the_posts_routes_empty_in_their_own_shape(tweets, path, ua):
    empty, _read = TWEET_ROUTES[path]
    r = tweets.get(path, headers=_ua(ua))
    assert r.status_code == 200, r.text                       # empty, never an error
    assert r.json() == empty
    assert _marks_in(r.text) == [], _marks_in(r.text)
    assert tweets.reads == [], "the posts store (or the paid search) was read for a phone app"


@pytest.mark.parametrize("ua", OTHER_AGENTS)
def test_CONTROL_a_browser_and_the_desktop_app_get_the_posts_routes_as_before(tweets, ua):
    by_ticker = tweets.get(f"/api/tweets/ticker/{SYM}", headers=_ua(ua)).json()
    assert len(by_ticker) == 2 and by_ticker[0]["text"].startswith(POST_WORDS)
    assert by_ticker[0]["author_handle"] == "DeItaone" and by_ticker[0]["url"].startswith("https://x.com/")

    popular = tweets.get(f"/api/tweets/popular/{SYM}", headers=_ua(ua)).json()
    assert popular["state"] == "ok" and popular["posts"][0]["text"].startswith(POST_WORDS)

    tape = tweets.get("/api/tweets/tape", headers=_ua(ua)).json()
    assert [(row["ticker"], row["n_tweets"]) for row in tape] == [(SYM, 2)]
    assert tape[0]["sample_tweet"]["text"].startswith(POST_WORDS)

    feed = tweets.get("/api/tweets/feed", headers=_ua(ua)).json()
    assert len(feed) == 2 and feed[0]["text"].startswith(POST_WORDS) and feed[0]["tickers"] == [SYM]
    assert tweets.get("/api/tweets/feed?official=1", headers=_ua(ua)).json() == []     # no official account is stored

    assert tweets.get(f"/api/tweets/has-tweets-batch?tickers={SYM},NVDA", headers=_ua(ua)).json() == {SYM: 2, "NVDA": 0}
    # each ask read its store (or the search): the very reads a browser's ask has always made
    assert tweets.reads == ["tweets_for_ticker", "popular", "tape", "feed", "feed", "batch_counts"]


def test_the_batch_route_keeps_its_own_refusals_for_every_client(tweets):
    """Empty for the app is not a licence to skip the route's input rules: they answer the same for everyone."""
    many = ",".join(f"T{i}" for i in range(201))
    for ua in (IOS_APP, CHROME):
        assert tweets.get(f"/api/tweets/has-tweets-batch?tickers={many}", headers=_ua(ua)).status_code == 400
        assert tweets.get("/api/tweets/has-tweets-batch?tickers=,", headers=_ua(ua)).json() == {}
    assert tweets.reads == []


def test_the_posts_routes_called_with_no_request_are_a_browsers(posts, monkeypatch):  # noqa: F811
    """Other code and other tests call these routes as plain functions (no request): that stays a browser's answer."""
    from api.routers import tweets as tw
    monkeypatch.setattr(tw, "_current_mover_symbols", lambda: set())
    assert len(tw.tweets_for_ticker(sym=SYM, hours=24, user=MEMBER)) == 2
    assert len(tw.feed(hours=12, limit=50, official=False, user=MEMBER)) == 2
    assert [r["ticker"] for r in tw.tape(hours=12, limit=15, user=MEMBER)] == [SYM]
    assert tw.has_tweets_batch(tickers=SYM, hours=24, user=MEMBER) == {SYM: 2}


# ═══ 2. /api/company-news/* ══════════════════════════════════════════════════════════════════════════════════════════

@pytest.fixture
def company(news, monkeypatch):  # noqa: F811
    """The company news router over the REAL news store (two posts, a wire story, a newspaper story), with every
    read of the feed recorded: `feeds` holds the arguments of each."""
    from api.routers import company_news as cn
    feeds: list[dict] = []
    real = news.feed
    monkeypatch.setattr(news, "feed", lambda sym, **kw: (feeds.append(kw), real(sym, **kw))[1])
    app = FastAPI()
    app.include_router(cn.router)
    app.dependency_overrides[cn.require_member] = lambda: dict(MEMBER)
    client = TestClient(app)
    client.feeds = feeds
    return client


def _classes(body) -> list[str]:
    return [i["source_class"] for i in body["items"]]


@pytest.mark.parametrize("ua", PHONE_AGENTS)
def test_a_phone_apps_company_feed_has_the_news_and_no_post(company, ua):
    r = company.get(f"/api/company-news/{SYM}?limit=3", headers=_ua(ua))
    assert r.status_code == 200, r.text
    body = r.json()
    # a full page of what is left, not a page of three with two holes
    assert _classes(body) == ["wire", "journalism"] and body["count"] == 2
    assert [i["source"] for i in body["items"]] == ["GlobeNewswire", "Reuters"]
    assert (body["symbol"], body["has_more"], body["next_cursor"]) == (SYM, False, None)
    assert _marks_in(r.text) == [], _marks_in(r.text)
    # the store was asked for every class but the posts'
    assert [f["source_classes"] for f in company.feeds] == [list(x_posts.NEWS_CLASSES_NO_POSTS)]


@pytest.mark.parametrize("ua", OTHER_AGENTS)
def test_CONTROL_a_browsers_company_feed_is_what_it_was(company, ua):
    r = company.get(f"/api/company-news/{SYM}?limit=3", headers=_ua(ua))
    body = r.json()
    assert _classes(body) == ["social", "social", "wire"] and body["count"] == 3
    assert body["items"][0]["headline"].startswith(POST_WORDS) and body["items"][0]["source"] == "@DeItaone"
    assert body["has_more"] is True and body["next_cursor"]
    # the very read it was: no class named, nothing added
    assert company.feeds == [{"limit": 3, "cursor": None, "sentiment": "", "categories": [], "source_classes": [],
                              "query": ""}]


def test_a_phone_app_that_asks_for_the_posts_alone_gets_an_empty_page_and_the_store_is_not_read(company):
    r = company.get(f"/api/company-news/{SYM}?source_class=social", headers=_ua(IOS_APP))
    assert r.status_code == 200
    assert r.json() == {"symbol": SYM, "items": [], "next_cursor": None, "has_more": False, "query": "",
                        "sentiment": "all", "count": 0}
    assert company.feeds == []
    # asked for the posts and the wires: the wires
    mixed = company.get(f"/api/company-news/{SYM}?source_class=social,wire", headers=_ua(ANDROID_APP)).json()
    assert _classes(mixed) == ["wire"] and company.feeds[-1]["source_classes"] == ["wire"]
    # THE CONTROL: a browser that asks for the posts gets them
    web = company.get(f"/api/company-news/{SYM}?source_class=social", headers=_ua(CHROME)).json()
    assert _classes(web) == ["social", "social"] and company.feeds[-1]["source_classes"] == ["social"]


def test_a_post_the_store_sent_anyway_is_dropped_for_a_phone_app(company, news, monkeypatch):  # noqa: F811
    """Second lock: a store that ignores the class list, or a post filed under another class, still sends none."""
    pub = _ago(1).isoformat()
    rows = [
        {"id": 1, "headline": POST_WORDS, "url": "https://x.com/DeItaone/status/1", "source_display": "@DeItaone",
         "source_class": "social", "provider": "x", "published_at": pub, "author": "Walter Bloomberg"},
        {"id": 2, "headline": POST_WORDS + " AGAIN", "url": "https://x.com/DeItaone/status/2",
         "source_display": "@DeItaone", "source_class": "wire", "provider": "x", "published_at": pub},
        {"id": 3, "headline": "A real story", "url": "https://www.reuters.com/a", "source_display": "Reuters",
         "source_class": "journalism", "provider": "fmp", "published_at": pub}]
    monkeypatch.setattr(news, "feed", lambda sym, **kw: {"items": [dict(r) for r in rows], "next_cursor": None,
                                                         "has_more": False})
    app_r = company.get(f"/api/company-news/{SYM}", headers=_ua(IPAD_APP))
    assert [i["headline"] for i in app_r.json()["items"]] == ["A real story"] and app_r.json()["count"] == 1
    assert _marks_in(app_r.text) == []
    assert len(company.get(f"/api/company-news/{SYM}", headers=_ua(CHROME)).json()["items"]) == 3      # the control


def test_related_coverage_names_the_other_outlets_and_never_a_post_for_a_phone_app(company, news, monkeypatch):  # noqa: F811
    related = [
        {"source_display": "@DeItaone", "source_class": "social", "url": "https://x.com/DeItaone/status/1",
         "headline": POST_WORDS, "published_at": _ago(2).isoformat()},
        {"source_display": "Reuters", "source_class": "journalism", "url": "https://www.reuters.com/a",
         "headline": "Micron wins a large order", "published_at": _ago(1).isoformat()}]
    monkeypatch.setattr(news, "feed", lambda sym, **kw: {"items": [{"id": 7, "event_key": "ev-1"}],
                                                         "next_cursor": None, "has_more": False})
    monkeypatch.setattr(news, "related_for_event", lambda key, exclude_id: [dict(r) for r in related])
    for ua in PHONE_AGENTS:
        r = company.get(f"/api/company-news/{SYM}/related/7", headers=_ua(ua))
        assert r.status_code == 200 and [i["source_display"] for i in r.json()["items"]] == ["Reuters"], ua
        assert _marks_in(r.text) == []
    for ua in OTHER_AGENTS:                                                                          # the control
        assert company.get(f"/api/company-news/{SYM}/related/7", headers=_ua(ua)).json() == {"items": related}, ua


def test_the_summary_counts_the_news_alone_for_a_phone_app(company, news):  # noqa: F811
    """Not even a count of posts: the app's total, its bullish and bearish counts and its newest time are the
    news's own. A browser's are the store's, posts included, as before."""
    stored = news.feed(SYM, limit=10)["items"]
    plain = [r for r in stored if r["source_class"] != x_posts.NEWS_CLASS_OF_POSTS]
    assert len(stored) == 4 and len(plain) == 2
    for ua in OTHER_AGENTS:                                                                          # the control
        web = company.get(f"/api/company-news/{SYM}/summary", headers=_ua(ua)).json()
        assert web == {"symbol": SYM, **news.counts_for(SYM), "newest": news.newest_published(SYM)}, ua
        assert web["total"] == 4 and web["newest"] == max(r["published_at"] for r in stored)         # a post is newest
    for ua in PHONE_AGENTS:
        r = company.get(f"/api/company-news/{SYM}/summary", headers=_ua(ua))
        assert r.status_code == 200, r.text
        assert r.json() == {
            "symbol": SYM, "total": 2,
            "bullish": sum(r_["sentiment"] == "bullish" for r_ in plain),
            "bearish": sum(r_["sentiment"] == "bearish" for r_ in plain),
            "newest": max(r_["published_at"] for r_ in plain)}, ua
    # a stock with nothing stored: the same empty answer for both
    empty = {"symbol": "ZZZZ", "total": 0, "bullish": 0, "bearish": 0, "newest": ""}
    assert company.get("/api/company-news/ZZZZ/summary", headers=_ua(IOS_APP)).json() == empty
    assert company.get("/api/company-news/ZZZZ/summary", headers=_ua(CHROME)).json() == empty


def test_the_company_routes_called_with_no_request_are_a_browsers(news):  # noqa: F811
    from api.routers import company_news as cn
    body = cn.company_news(SYM, limit=3, cursor=None, sentiment="", q="", category="", source_class="", _user=MEMBER)
    assert _classes(body) == ["social", "social", "wire"]
    assert cn.summary(SYM, _user=MEMBER)["total"] == 4


# ═══ 3. /api/news-catalysts/{sym} ════════════════════════════════════════════════════════════════════════════════════

CATALYST = {"date": "2026-11-13", "type": "catalyst", "direction": "up", "title": "Micron raises its forecast",
            "description": "AI memory demand.", "move_pct": 6.1, "source": "reuters.com",
            "url": "https://www.reuters.com/technology/micron-2", "ts": 1_794_500_000}
EARNINGS = {"date": "2026-09-24", "type": "earnings", "direction": "up", "title": "Q4 beat", "description": "",
            "move_pct": 3.0, "source": "earnings", "url": None, "ts": 1_790_000_000}


@pytest.fixture
def catalysts(posts, monkeypatch):  # noqa: F811
    """The news and catalysts route over the REAL breaking layer (the posts store, through the service's own wire,
    relevance and duplicate filters); the catalysts and the earnings are two fixed rows and nothing is generated.
    `reads` counts the reads of the posts store."""
    from api.routers import news_catalysts as route
    from api.services.news_catalysts import service as nc
    for name in ("NEWS_BREAKING_ENABLED", "NEWS_WIRE_ACCOUNTS"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(nc, "needs_catalysts", lambda sym: False)
    monkeypatch.setattr(nc, "_combined_has_rows", lambda sym: True)
    monkeypatch.setattr(nc, "_hist_and_earnings", lambda sym: [dict(CATALYST), dict(EARNINGS)])
    monkeypatch.setattr(nc, "_recent_layer", lambda sym, refresh=True: [])
    reads: list[str] = []
    real = posts.tweets_for_ticker
    monkeypatch.setattr(posts, "tweets_for_ticker", lambda sym, hours=24: (reads.append(sym), real(sym, hours=hours))[1])
    nc.cache.invalidate(f"news_live_{SYM}")
    app = FastAPI()
    app.include_router(route.router)
    app.dependency_overrides[route.require_paid] = lambda: dict(MEMBER)
    from api.middleware.auth_middleware import require_admin
    app.dependency_overrides[require_admin] = lambda: {"id": "a1", "role": "admin"}
    client = TestClient(app)
    client.reads = reads
    yield client
    nc.cache.invalidate(f"news_live_{SYM}")


def _kinds(body) -> list[str]:
    return [e["type"] for e in body["events"]]


@pytest.mark.parametrize("peek", ["", "?generate=0"])
def test_a_phone_apps_catalyst_feed_keeps_the_catalysts_and_has_no_post(catalysts, peek):
    path = f"/api/news-catalysts/{SYM}{peek}"
    for ua in PHONE_AGENTS:
        r = catalysts.get(path, headers=_ua(ua))
        assert r.status_code == 200, r.text
        body = r.json()
        assert _kinds(body) == ["catalyst", "earnings"], ua           # the ordinary rows, in their order
        assert body["events"] == [CATALYST, EARNINGS] and (body["symbol"], body["status"]) == (SYM, "ready")
        assert _marks_in(r.text) == [], _marks_in(r.text)
    assert catalysts.reads == [], "the posts store was read for a phone app"
    # THE CONTROL, and then the app again: a browser's ask fills the shared two-minute cache of posts, and the
    # app is still sent none of it
    web = catalysts.get(path, headers=_ua(CHROME))
    assert _kinds(web.json()) == ["breaking", "breaking", "catalyst", "earnings"]
    assert catalysts.reads == [SYM]
    again = catalysts.get(path, headers=_ua(IOS_APP))
    assert again.json()["events"] == [CATALYST, EARNINGS] and _marks_in(again.text) == []


@pytest.mark.parametrize("ua", OTHER_AGENTS)
def test_CONTROL_a_browsers_catalyst_feed_is_what_it_was(catalysts, ua):
    body = catalysts.get(f"/api/news-catalysts/{SYM}", headers=_ua(ua)).json()
    assert _kinds(body) == ["breaking", "breaking", "catalyst", "earnings"]
    first = body["events"][0]
    assert first["title"].startswith(POST_WORDS) and first["source"] == "@DeItaone"
    assert first["url"].startswith("https://x.com/DeItaone/status/")
    assert body["events"][2:] == [CATALYST, EARNINGS]


def test_the_service_is_told_only_for_a_phone_app(catalysts, monkeypatch):
    """A browser's read is the very call it was (other callers and fakes take `sym, generate` and nothing more)."""
    from api.services.news_catalysts import service as nc
    seen = []
    monkeypatch.setattr(nc, "feed", lambda sym, **kw: seen.append(kw) or {"symbol": sym, "status": "ready",
                                                                          "events": [], "generated_at": 1})
    catalysts.get(f"/api/news-catalysts/{SYM}", headers=_ua(CHROME))
    catalysts.get(f"/api/news-catalysts/{SYM}?generate=0", headers=_ua(DESKTOP_APP))
    catalysts.get(f"/api/news-catalysts/{SYM}", headers=_ua(IOS_APP))
    catalysts.get(f"/api/news-catalysts/{SYM}?generate=0", headers=_ua(ANDROID_APP))
    assert seen == [{"generate": True}, {"generate": False}, {"generate": True, "x_posts": False},
                    {"generate": False, "x_posts": False}]


def test_the_combined_feed_is_not_told_for_a_browser(catalysts, monkeypatch):
    from api.services.news_catalysts import service as nc
    seen = []
    monkeypatch.setattr(nc, "_combined", lambda sym, **kw: seen.append(kw) or [])
    nc.feed(SYM)
    nc.feed(SYM, generate=False)
    nc.feed(SYM, x_posts=False)
    nc.feed(SYM, generate=False, x_posts=False)
    assert seen == [{}, {"refresh": False}, {"x_posts": False}, {"refresh": False, "x_posts": False}]


def test_the_admin_look_sends_a_phone_app_no_post(catalysts, monkeypatch):
    from api.services.news_catalysts import service as nc
    post = {"date": "2026-12-30", "type": "breaking", "title": POST_WORDS, "source": "@DeItaone",
            "url": "https://x.com/DeItaone/status/1", "ts": 1}
    monkeypatch.setattr(nc, "debug_web", lambda sym: {"symbol": sym, "web_items": [dict(CATALYST)],
                                                      "breaking_items": [dict(post)]})
    app_r = catalysts.get(f"/api/news-catalysts/{SYM}/debug", headers=_ua(IOS_APP))
    assert app_r.json() == {"symbol": SYM, "web_items": [CATALYST], "breaking_items": []}
    assert _marks_in(app_r.text) == []
    assert catalysts.get(f"/api/news-catalysts/{SYM}/debug", headers=_ua(CHROME)).json()["breaking_items"] == [post]


# ═══ 4. by name, on the source: a route that loses the rule answers every app as a browser, silently ═══════════════

#: router file -> the router object's name whose routes are member reads of posts
ROUTERS = {"api/routers/tweets.py": "router", "api/routers/company_news.py": "router",
           "api/routers/news_catalysts.py": "router"}
#: a route in those files that is sent no story, and why. Keep each reason true.
NO_POSTS_ROUTES: dict[str, str] = {}


def routes_without_the_rule(path: str, text: str, router_name: str) -> list[str]:
    """Each function in `text` registered on `router_name` (`@router.get(...)`, any method) that does not hold the
    request and ask `x_posts_allowed(request)` exactly once, as `path::function`."""
    out = []
    for fn in ast.walk(ast.parse(text)):
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        on_router = any(isinstance(d, ast.Call) and isinstance(d.func, ast.Attribute)
                        and isinstance(d.func.value, ast.Name) and d.func.value.id == router_name
                        for d in fn.decorator_list)
        if not on_router:
            continue
        args = [a.arg for a in fn.args.args + fn.args.kwonlyargs]
        asks = [n for n in ast.walk(fn) if isinstance(n, ast.Call)
                and (getattr(n.func, "id", "") == "x_posts_allowed" or getattr(n.func, "attr", "") == "x_posts_allowed")]
        good = ("request" in args and len(asks) == 1 and len(asks[0].args) == 1
                and getattr(asks[0].args[0], "id", "") == "request" and not asks[0].keywords)
        if not good:
            out.append(f"{path}::{fn.name}")
    return sorted(out)


def test_every_route_that_carries_posts_holds_the_request_and_asks_the_rule_once():
    found = []
    for path, router_name in ROUTERS.items():
        text = (REPO / path).read_text(encoding="utf-8")
        found += [r for r in routes_without_the_rule(path, text, router_name) if r not in NO_POSTS_ROUTES]
    assert found == [], f"routes that send posts without asking x_posts_allowed(request): {found}"
    # the probe sees a route of that shape, and tells the two apart
    asked = ("@router.get('/a')\ndef a(request: Request = None, user=Depends(u)):\n"
             "    if not x_posts_allowed(request):\n        return []\n    return store.read()\n")
    assert routes_without_the_rule("a.py", asked, "router") == []
    for broken in (asked.replace("    if not x_posts_allowed(request):\n        return []\n", ""),
                   asked.replace("request: Request = None, ", ""),
                   asked.replace("x_posts_allowed(request)", "x_posts_allowed('browser')"),
                   asked.replace("return store.read()", "return store.read() if x_posts_allowed(request) else []")):
        assert routes_without_the_rule("a.py", broken, "router") == ["a.py::a"], broken
    # the count is not vacuous: the three files hold the ten routes this file is about
    names = []
    for path, router_name in ROUTERS.items():
        tree = ast.parse((REPO / path).read_text(encoding="utf-8"))
        names += [f.name for f in ast.walk(tree) if isinstance(f, ast.FunctionDef) and any(
            isinstance(d, ast.Call) and isinstance(d.func, ast.Attribute) and getattr(d.func.value, "id", "") == router_name
            for d in f.decorator_list)]
    assert sorted(names) == ["company_news", "feed", "has_tweets_batch", "news_catalysts_debug",
                             "news_catalysts_endpoint", "popular_posts", "related_coverage", "summary", "tape",
                             "tweets_for_ticker"]
