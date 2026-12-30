"""Posts from X (Twitter) never reach an answer written for the iPhone, iPad or Android app: the SERVER's half.

The page's half is `showXPosts()` (app/src/lib/xPosts.js, held by tests/test_x_posts_surfaces.py). This file holds
`x_posts_allowed(request)` (api/services/x_posts.py) and every read that uses it:

  * UCT Agent, "why is X moving" for a stock that is not on the catalyst board: the gateway's `news.company`
    read behind /api/agent/data (api/services/uct_agent/marketdata/news_company.py)
  * UCT Agent research: `research.company`, which composes that same stored news (research/rs1.py)
  * the catalyst board's count of posts beside each stock (marketdata/catalysts_board.py)
  * AI Search: the two "tape" posts in the model's context (api/routers/ai_search.py `_ctx_tape`), on the ask,
    the stream, the personal branch and the deep report; and the answer kept for a provider outage

For each: a request from the phone app gets NO post (asserted on what is handed to the model or sent back: not the
text, not the author or handle, not the link, not a count), and a browser gets what it got before (the control).

⛔ THE RULE IS NOT A SWITCH, AND A TEST HERE HOLDS IT TO THAT. Apple forbids an app from enabling after review what
was hidden from review (guideline 2.3.1), and a server deploy reaches the app with no review. So the rule may read
only which app the request came from: no environment variable, no feature flag, no server setting, no account option.

No network, no model, no production store: the news store and the posts store are real SQLite files in a temp
folder, filled through the product's own ingest.
"""
from __future__ import annotations

import ast
import json
import os
import re
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services import client_platform, x_posts

REPO = Path(__file__).resolve().parents[1]
RULE = REPO / "api" / "services" / "x_posts.py"

SAFARI = ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) "
          "Mobile/15E148")
IPAD = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"
CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
IOS_APP = SAFARI + " UCTApp/ios/1.0.0"
IPAD_APP = IPAD + " UCTApp/ios/1.0.0"
ANDROID_APP = "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36 UCTApp/android/1.0.0"
DESKTOP_APP = "Mozilla/5.0 (Windows NT 10.0) UCTApp/desktop/0.1.22 Chrome/134.0.0.0 Electron/35.1.0"
PHONE_AGENTS = (IOS_APP, IPAD_APP, ANDROID_APP)
OTHER_AGENTS = (CHROME, SAFARI, DESKTOP_APP, "")

#: what a post would leave behind in an answer: its words, its author, its handle, its link
POST_WORDS = "MICRON SAID TO WIN HUGE HBM ORDER"
POST_MARKS = (POST_WORDS, "DeItaone", "Walter Bloomberg", "x.com/", "twitter.com/")


def _req(user_agent=None):
    """What a route is handed: anything with `.headers` (a Starlette request reads the same way)."""
    return SimpleNamespace(headers={} if user_agent is None else {"user-agent": user_agent})


def _marks_in(value) -> list[str]:
    text = value if isinstance(value, str) else json.dumps(value, default=str)
    return [m for m in POST_MARKS if m.lower() in text.lower()]


# ═══ 1. the rule ═════════════════════════════════════════════════════════════════════════════════════════════════════

def test_the_phone_apps_are_refused_and_every_other_client_is_not():
    for ua in PHONE_AGENTS:
        assert x_posts.x_posts_allowed(_req(ua)) is False, ua
        assert x_posts.x_posts_allowed(ua) is False, ua                      # a raw user agent reads the same
    for ua in OTHER_AGENTS:
        assert x_posts.x_posts_allowed(_req(ua)) is True, ua
        assert x_posts.x_posts_allowed(ua) is True, ua
    assert [x_posts.x_posts_allowed(p) for p in ("ios", "android", "desktop", "browser")] == [False, False, True, True]


def test_a_request_the_server_cannot_read_is_a_browser_and_nothing_raises():
    """The rule never takes anything from a browser: with no request, no header or a header that is not the app's
    marker, the answer is the one a browser has always had."""
    class Boom:
        @property
        def headers(self):
            raise RuntimeError("no headers here")
    for unreadable in (None, object(), Boom(), _req(None), _req("UCTApp/ios"), _req("UCTApp/ios/1.0"),
                       _req("XUCTApp/ios/1.0.0"), 0, [], {}):
        assert x_posts.x_posts_allowed(unreadable) is True, unreadable


def test_the_server_reads_the_same_marker_as_the_one_platform_reader():
    """One reader of the user agent (client_platform): the rule agrees with it for every platform it names."""
    assert set(x_posts.PHONE_APPS) == set(client_platform.PLATFORMS) - {"desktop"}
    for platform in client_platform.PLATFORMS:
        ua = f"Mozilla/5.0 UCTApp/{platform}/2.3.4"
        assert client_platform.platform_of(_req(ua)) == platform
        assert x_posts.x_posts_allowed(_req(ua)) is (platform not in x_posts.PHONE_APPS)
        assert x_posts.x_posts_allowed(_req(ua)) is (not client_platform.is_mobile_app(_req(ua)))


def test_the_classes_without_posts_are_the_feed_classes_minus_the_posts_and_equal_the_pages():
    from api.services.news import sources as news_sources
    assert x_posts.NEWS_CLASS_OF_POSTS == news_sources.CLASS_SOCIAL
    assert set(x_posts.NEWS_CLASSES_NO_POSTS) == set(news_sources.DISPLAYABLE) - {news_sources.CLASS_SOCIAL}
    assert news_sources.classify("@DeItaone", provider="x")[0] == x_posts.NEWS_CLASS_OF_POSTS
    # the page's twin (the UCT Agent's news answer, #6873): one list, two languages
    page = (REPO / "app" / "src" / "agent" / "capabilities" / "news.js").read_text(encoding="utf-8")
    found = re.search(r"export const NEWS_CLASSES_NO_POSTS = '([^']+)'", page)
    assert found and tuple(found.group(1).split(",")) == x_posts.NEWS_CLASSES_NO_POSTS


# --- the rule is a plain rule in code, never a switch (App Store 2.3.1) ---

_RULE_BODY = '''
if isinstance(request_or_platform, str):
    platform = (request_or_platform if request_or_platform in _PLATFORM_NAMES
                else client_platform.platform_of_user_agent(request_or_platform))
else:
    platform = client_platform.platform_of(request_or_platform)
return platform not in PHONE_APPS
'''
_RULE_CONSTANTS = {
    "PHONE_APPS": '("ios", "android")',
    "NEWS_CLASS_OF_POSTS": '"social"',
    "NEWS_CLASSES_NO_POSTS": '("primary", "wire", "journalism")',
    "_PLATFORM_NAMES": 'client_platform.PLATFORMS + ("browser",)',
}
_RULE_IMPORTS = {("__future__", "annotations"), ("typing", "Any"), ("api.services", "client_platform")}


def _dump(code: str) -> str:
    return ast.dump(ast.parse(code.strip()), include_attributes=False)


def server_rule_errors(text: str) -> list[str]:
    """Why api/services/x_posts.py is no longer the plain rule (empty: it is). Read from the syntax tree, so a
    comment or the module's own text cannot satisfy or trip it."""
    tree = ast.parse(text)
    errors = []
    imports = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imports |= {(a.name, "") for a in node.names}
        elif isinstance(node, ast.ImportFrom):
            imports |= {(node.module or "", a.name) for a in node.names}
    if imports != _RULE_IMPORTS:
        errors.append(f"the rule module may import only the platform reader: a switch needs something else "
                      f"(found {sorted(imports - _RULE_IMPORTS)}, missing {sorted(_RULE_IMPORTS - imports)})")
    top = [n for n in tree.body if not (isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant))
           and not isinstance(n, (ast.Import, ast.ImportFrom))]
    functions = [n for n in top if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]
    assigns = [n for n in top if isinstance(n, ast.Assign)]
    if len(functions) + len(assigns) != len(top) or [f.name for f in functions] != ["x_posts_allowed"]:
        errors.append("the rule module holds its constants and the one function x_posts_allowed, nothing else")
    constants = {}
    for a in assigns:
        for t in a.targets:
            constants[getattr(t, "id", "?")] = ast.dump(a.value, include_attributes=False)
    wanted = {k: ast.dump(ast.parse(v, mode="eval").body, include_attributes=False) for k, v in _RULE_CONSTANTS.items()}
    if constants != wanted:
        errors.append("the rule's constants changed: a switch or a new platform list needs the owner and app review")
    for fn in functions:
        if fn.name != "x_posts_allowed":
            continue
        a = fn.args
        plain = (len(a.args) == 1 and a.args[0].arg == "request_or_platform" and not a.posonlyargs and not a.kwonlyargs
                 and not a.defaults and not a.kw_defaults and a.vararg is None and a.kwarg is None
                 and not fn.decorator_list)
        body = [n for n in fn.body if not (isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant))]
        same = ast.dump(ast.Module(body=body, type_ignores=[]), include_attributes=False) == _dump(_RULE_BODY)
        if not (plain and same):
            errors.append(
                "x_posts_allowed must take the request alone and read only which app it came from. An environment "
                "variable, a flag, a setting or any other switch could give posts to the app with no review "
                "(App Store 2.3.1)")
    return errors


def test_the_server_rule_reads_nothing_but_which_app_the_request_came_from():
    assert server_rule_errors(RULE.read_text(encoding="utf-8")) == []


def test_the_server_rule_rail_refuses_a_switch():
    text = RULE.read_text(encoding="utf-8")
    plain = "    return platform not in PHONE_APPS\n"
    assert text.count(plain) == 1
    for switched in (
        "    return platform not in PHONE_APPS or os.environ.get('X_POSTS_IN_APP') == '1'\n",
        "    import os\n    return platform not in PHONE_APPS or bool(os.getenv('X_POSTS_IN_APP'))\n",
        "    from api.services import feature_flags\n    return platform not in PHONE_APPS or feature_flags.on('x_posts_in_app')\n",
        "    return platform not in PHONE_APPS or getattr(request_or_platform, 'state', None) is not None\n",
        "    return platform not in PHONE_APPS or _FORCE\n",
        "    return True\n",
    ):
        assert any("switch" in e for e in server_rule_errors(text.replace(plain, switched))), switched
    # a second argument, a default, an account option, a decorator, a second function, a new import, a changed list
    for old, new in (
        ("def x_posts_allowed(request_or_platform: Any) -> bool:", "def x_posts_allowed(request_or_platform: Any, force=False) -> bool:"),
        ("def x_posts_allowed(request_or_platform: Any) -> bool:", "def x_posts_allowed(request_or_platform: Any = 'browser') -> bool:"),
        ("def x_posts_allowed(request_or_platform: Any) -> bool:", "def x_posts_allowed(request_or_platform: Any, *, user=None) -> bool:"),
        ("def x_posts_allowed(request_or_platform: Any) -> bool:", "@switchable\ndef x_posts_allowed(request_or_platform: Any) -> bool:"),
        ("from typing import Any\n", "from typing import Any\nimport os\n"),
        ('PHONE_APPS = ("ios", "android")', 'PHONE_APPS = ("android",)'),
        ('PHONE_APPS = ("ios", "android")', 'PHONE_APPS = tuple(p for p in ("ios", "android") if p not in _ON)'),
    ):
        assert old in text, old
        assert server_rule_errors(text.replace(old, new)), new
    assert server_rule_errors(text + "\n\ndef x_posts_forced():\n    return True\n")
    assert server_rule_errors(text + "\nX_POSTS_ON = False\n")
    assert server_rule_errors(text) == []


def test_no_environment_variable_can_turn_the_posts_on_for_the_app(monkeypatch):
    """Belt and braces on the running function: every name a switch might take is set, and the app still gets none."""
    for name in ("X_POSTS_IN_APP", "X_POSTS_ENABLED", "SHOW_X_POSTS", "X_POSTS", "UCT_X_POSTS", "APP_X_POSTS_IOS",
                 "APP_X_POSTS_ANDROID", "TWEETS_IN_APP", "SOCIALDATA_IN_APP"):
        monkeypatch.setenv(name, "1")
    for ua in PHONE_AGENTS:
        assert x_posts.x_posts_allowed(_req(ua)) is False


# --- every request path that reads the gateway states the rule ---

#: a caller of gateway.read() with no request behind it, and why it has none. Keep each reason true.
_NO_REQUEST_READERS = {
    "api/services/uct_agent/scan/sat/seed.py":
        "an offline measuring tool run by hand: there is no request and no app; it reads no news kind",
}


def gateway_read_calls_without_the_rule(files: dict[str, str]) -> list[str]:
    """Each `gateway.read(...)` call under api/ that does not say `x_posts=`, as `path:line`."""
    out = []
    for path, text in files.items():
        for node in ast.walk(ast.parse(text)):
            if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "read"
                    and isinstance(node.func.value, ast.Name) and node.func.value.id == "gateway"
                    and not any(k.arg == "x_posts" for k in node.keywords)):
                out.append(f"{path}:{node.lineno}")
    return sorted(out)


def _api_files() -> dict[str, str]:
    out = {}
    for p in (REPO / "api").rglob("*.py"):
        text = p.read_text(encoding="utf-8", errors="replace")
        if "gateway.read(" in text:
            out[p.relative_to(REPO).as_posix()] = text
    return out


def test_every_gateway_read_on_a_request_path_passes_the_rule_down():
    files = _api_files()
    assert {"api/routers/uct_agent.py", "api/services/uct_agent/research/rs1.py"} <= set(files), sorted(files)
    missing = [c for c in gateway_read_calls_without_the_rule(files) if c.rsplit(":", 1)[0] not in _NO_REQUEST_READERS]
    assert missing == [], f"gateway.read() without x_posts=: {missing}"
    for path in _NO_REQUEST_READERS:                              # the list does not rot
        assert path in files and gateway_read_calls_without_the_rule({path: files[path]}), path
    # the probe sees a call of that shape, and tells the two apart
    assert gateway_read_calls_without_the_rule({"a.py": "gateway.read(k, p, user_id=1, turn_id='t')"}) == ["a.py:1"]
    assert gateway_read_calls_without_the_rule({"a.py": "gateway.read(k, p, user_id=1, turn_id='t', x_posts=ok)"}) == []


# ═══ 2. the stores: real files in a temp folder, filled through the product's own ingest ═════════════════════════════

UTC = timezone.utc
SYM = "MU"


def _ago(hours: float) -> datetime:
    return datetime.now(UTC) - timedelta(hours=hours)


@pytest.fixture
def news(tmp_path):
    """The company news store with four MU stories: two posts from X (the newest two) and two from news outlets."""
    from api.services.news import ingest, store, subject as subj
    store.set_db_path(str(tmp_path / "news.db"))
    subj.set_company_name(SYM, "Micron Technology, Inc.")
    ids = {}
    ids["post1"] = ingest.process({
        "provider": "x", "lane": "x", "provider_id": "1900000000000000001", "publisher": "@DeItaone",
        "url": "https://x.com/DeItaone/status/1900000000000000001", "title": f"{POST_WORDS} - SOURCES $MU",
        "body": "", "image": "", "published_at": _ago(0.2), "tags": [SYM], "author": "Walter Bloomberg"})
    ids["post2"] = ingest.process({
        "provider": "x", "lane": "x", "provider_id": "1900000000000000002", "publisher": "@DeItaone",
        "url": "https://x.com/DeItaone/status/1900000000000000002", "title": "MICRON $MU SHARES JUMP 6% PREMARKET",
        "body": "", "image": "", "published_at": _ago(0.5), "tags": [SYM], "author": "Walter Bloomberg"})
    ids["wire"] = ingest.process({
        "provider": "fmp", "lane": "press", "provider_id": "press:mu1", "publisher": "GlobeNewswire",
        "url": "https://www.globenewswire.com/news-release/mu-1",
        "title": "Micron Technology to Report Fiscal Fourth Quarter Results", "body": "Micron will report results.",
        "image": "", "published_at": _ago(2), "tags": [SYM]})
    ids["paper"] = ingest.process({
        "provider": "fmp", "lane": "stock", "provider_id": "stock:mu2", "publisher": "Reuters",
        "url": "https://www.reuters.com/technology/micron-2", "title": "Micron raises its forecast on AI memory demand",
        "body": "Micron Technology raised its outlook.", "image": "", "published_at": _ago(5), "tags": [SYM]})
    store.record_health("fmp", ok=True)
    assert all(ids.values()), ids
    stored = store.feed(SYM, limit=10)["items"]
    assert [r["source_class"] for r in stored] == ["social", "social", "wire", "journalism"], \
        "the fixture is not the store this test is about"
    yield store
    store.set_db_path(os.path.join(tempfile.gettempdir(), "unused_news.db"))


@pytest.fixture
def posts(tmp_path, monkeypatch):
    """The posts store with two MU posts inside the tape's eight hours."""
    from api.services import tweet_store
    monkeypatch.setattr(tweet_store, "_DB_PATH", str(tmp_path / "tweets.db"))
    tweet_store._init_db()
    now = int(time.time())
    for i, (text, age) in enumerate(((f"{POST_WORDS} - SOURCES $MU", 600), ("MICRON $MU SHARES JUMP 6% PREMARKET", 1800))):
        tweet_store.upsert_tweet({
            "id": f"190000000000000000{i + 1}", "author_handle": "DeItaone", "author_name": "Walter Bloomberg",
            "text": text, "created_at": now - age, "url": f"https://x.com/DeItaone/status/190000000000000000{i + 1}",
            "raw_json": "{}"}, [SYM])
    assert len(tweet_store.tweets_for_ticker(SYM, hours=8)) == 2
    return tweet_store


# ═══ 3. UCT Agent: the gateway's stored news (/api/agent/data) ═══════════════════════════════════════════════════════

@pytest.fixture
def gateway(monkeypatch):
    from api.services.uct_agent.marketdata import gateway as gw
    from api.services.uct_agent.research import rs1
    for name in (gw.DATA_ENV, gw.SCAN_ENV, gw.ISOLATED_ENV, gw.ISOLATED_KINDS_ENV, gw.KINDS_ENV):
        monkeypatch.delenv(name, raising=False)
    gw._reset_for_test(None)
    rs1._reset_for_test()
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, "news.company")
    yield gw
    gw._reset_for_test(None)
    rs1._reset_for_test()


def _classes(envelope) -> list[str]:
    return [i["source_class"] for i in envelope["data"]["items"]]


def test_agent_news_read_for_a_browser_is_what_it_was(news, gateway):
    """THE CONTROL. No `x_posts` said (a caller with no phone app behind it) and `x_posts=True` are the same read as
    before the rule: the two posts lead the list."""
    for kw in ({}, {"x_posts": True}):
        out = gateway.read("news.company", {"symbol": SYM, "limit": 3}, user_id=7, turn_id=f"t-{len(kw)}", **kw)
        assert out["status"] == "ok", out
        assert _classes(out) == ["social", "social", "wire"]
        assert out["data"]["items"][0]["headline"].startswith(POST_WORDS)
        assert out["data"]["items"][0]["source"] == "@DeItaone"
        assert _marks_in(out) != []


def test_agent_news_read_for_the_phone_app_has_no_post_and_keeps_the_rest(news, gateway):
    out = gateway.read("news.company", {"symbol": SYM, "limit": 3}, user_id=7, turn_id="t-app", x_posts=False)
    assert out["status"] == "ok", out
    # a full page of what is left, not a page of three with two holes: the catalysts answer asks for three
    assert _classes(out) == ["wire", "journalism"]
    assert [i["source"] for i in out["data"]["items"]] == ["GlobeNewswire", "Reuters"]
    assert _marks_in(out) == [], _marks_in(out)
    assert out["as_of"] == out["data"]["items"][0]["as_of"]          # the newest item is a news story now
    # a stock whose only stored stories are posts: an honest empty list, never a post
    from api.services.news import ingest
    ingest.process({"provider": "x", "lane": "x", "provider_id": "1900000000000000009", "publisher": "@DeItaone",
                    "url": "https://x.com/DeItaone/status/1900000000000000009", "title": "$QQQQ HALTED", "body": "",
                    "image": "", "published_at": _ago(0.1), "tags": ["QQQQ"], "author": "Walter Bloomberg"})
    only_posts = gateway.read("news.company", {"symbol": "QQQQ"}, user_id=7, turn_id="t-app2", x_posts=False)
    assert only_posts["status"] == "ok" and only_posts["data"]["items"] == [] and only_posts["as_of"] is None
    assert _marks_in(only_posts) == []


def test_agent_news_read_drops_a_post_the_store_sent_anyway(gateway, monkeypatch):
    """Second lock: a store that ignores the class filter (or a post filed under another class) still gives none."""
    from api.services.news import store
    seen = {}

    def feed(sym, limit=25, **kw):
        seen.update(kw)
        pub = _ago(1).isoformat()
        return {"has_more": False, "items": [
            {"headline": POST_WORDS, "url": "https://x.com/DeItaone/status/1", "source_display": "@DeItaone",
             "source_class": "social", "provider": "x", "category": "social", "published_at": pub},
            {"headline": POST_WORDS + " AGAIN", "url": "https://x.com/DeItaone/status/2", "source_display": "@DeItaone",
             "source_class": "wire", "provider": "x", "category": "social", "published_at": pub},
            {"headline": "A real story", "url": "https://www.reuters.com/a", "source_display": "Reuters",
             "source_class": "journalism", "provider": "fmp", "category": "other", "published_at": pub}]}
    monkeypatch.setattr(store, "feed", feed)
    monkeypatch.setattr(store, "health_snapshot", lambda days=3: {"sources": [{"source": "fmp", "last_ok": _ago(0.1).isoformat()}]})
    app = gateway.read("news.company", {"symbol": SYM}, user_id=7, turn_id="t-a", x_posts=False)
    assert seen == {"source_classes": x_posts.NEWS_CLASSES_NO_POSTS}
    assert [i["headline"] for i in app["data"]["items"]] == ["A real story"] and _marks_in(app) == []
    seen.clear()
    browser = gateway.read("news.company", {"symbol": SYM}, user_id=7, turn_id="t-b")
    assert seen == {} and len(browser["data"]["items"]) == 3         # the same call as before the rule


def test_only_the_kinds_that_can_hold_a_post_are_told(gateway, monkeypatch):
    from api.services.uct_agent.marketdata import envelope as env
    gw = gateway
    seen = {}
    registry = gw.Registry()
    for name in (*gw.X_POSTS_CTX_KINDS, "quote"):
        registry.register(gw.Kind(name=name, freshness="live", fn=lambda p, ctx, _n=name: (
            seen.__setitem__(_n, dict(ctx)), env.make_envelope(_n, p, status="ok", freshness="live",
                                                               as_of="2026-11-27T20:00:00Z", source="fixture"))[1]))
    gw._reset_for_test(registry)
    monkeypatch.setenv(gw.KINDS_ENV, ",".join((*gw.X_POSTS_CTX_KINDS, "quote")))
    for name in (*gw.X_POSTS_CTX_KINDS, "quote"):
        gw.read(name, {}, user_id=7, turn_id="t", x_posts=False)
    assert set(gw.X_POSTS_CTX_KINDS) == {"news.company", "research.company", "catalysts.board"}
    assert all(seen[k]["x_posts"] is False for k in gw.X_POSTS_CTX_KINDS)
    assert set(seen["quote"]) == {"user_id", "turn_id", "purpose"}   # every other kind's ctx is unchanged
    for name in gw.X_POSTS_CTX_KINDS:
        gw.read(name, {}, user_id=7, turn_id="t2")
    assert all(seen[k]["x_posts"] is True for k in gw.X_POSTS_CTX_KINDS)


def test_no_other_agent_module_reads_a_store_that_holds_posts():
    """The list of kinds that are told (gateway.X_POSTS_CTX_KINDS) is held against the code: under
    api/services/uct_agent only the news kind reads a store with posts in it, only the catalyst board reads a stored
    list of posts, and both use the rule's answer. A new reader that is not told fails here by file name."""
    root = REPO / "api" / "services" / "uct_agent"
    stores = re.compile(r"\bapi\.services\.news\b|\btweet_store\b|\bnews_catalysts\b|\bsocialdata\b|\btwitterapi_io\b"
                        r"|\bsocial_polarity\b|\bsentiment_aggregator\b")
    files = {p.relative_to(REPO).as_posix(): p.read_text(encoding="utf-8", errors="replace") for p in root.rglob("*.py")}
    assert len(files) > 100, "the scan did not walk the Agent's server code"
    readers = sorted(path for path, text in files.items() if stores.search(text))
    assert readers == ["api/services/uct_agent/marketdata/news_company.py"], readers
    assert "source_classes=x_posts.NEWS_CLASSES_NO_POSTS" in files[readers[0]]
    counted = sorted(path for path, text in files.items() if re.search(r"""\.get\(["']tweets["']\)""", text))
    assert counted == ["api/services/uct_agent/marketdata/catalysts_board.py"], counted
    assert '(ctx or {}).get("x_posts", True) is False' in files[counted[0]]
    assert "x_posts=ctx.get(\"x_posts\", True) is not False" in files["api/services/uct_agent/research/rs1.py"]


def _agent_app():
    from api.routers import uct_agent as ua
    app = FastAPI()
    app.include_router(ua.router)
    app.dependency_overrides[ua.require_admin_dark] = lambda: {"id": 7, "role": "admin"}
    return TestClient(app)


@pytest.mark.parametrize("ua", PHONE_AGENTS)
def test_the_agent_data_route_sends_the_phone_app_no_post(news, gateway, ua):
    """The whole door, as the app's WebView calls it: the marker is in the User-Agent header and nothing else says
    which app it is."""
    r = _agent_app().post("/api/agent/data", headers={"user-agent": ua},
                          json={"kind": "news.company", "params": {"symbol": SYM, "limit": 3}, "turn_id": "t-route"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "ok" and _classes(body) == ["wire", "journalism"]
    assert _marks_in(r.text) == [], _marks_in(r.text)


@pytest.mark.parametrize("ua", OTHER_AGENTS)
def test_the_agent_data_route_answers_a_browser_and_the_desktop_app_as_before(news, gateway, ua):
    r = _agent_app().post("/api/agent/data", headers={"user-agent": ua},
                          json={"kind": "news.company", "params": {"symbol": SYM, "limit": 3}, "turn_id": "t-route"})
    assert r.status_code == 200, r.text
    assert _classes(r.json()) == ["social", "social", "wire"] and POST_WORDS in r.text


def test_the_agent_data_route_called_with_no_request_is_a_browser(news, gateway):
    """Other tests call the route as a plain function (no request): that stays the browser's answer."""
    from api.routers import uct_agent as ua
    body = ua.DataReadIn(kind="news.company", params={"symbol": SYM, "limit": 3}, turn_id="t-fn")
    assert _classes(ua.agent_data(body, user={"id": 7, "role": "admin"})) == ["social", "social", "wire"]
    assert _classes(ua.agent_data(body, request=_req(IOS_APP), user={"id": 7, "role": "admin"})) == ["wire", "journalism"]


# ═══ 4. UCT Agent research: the same stored news, handed to the model ════════════════════════════════════════════════

@pytest.fixture
def research(news, gateway, monkeypatch):
    """The REAL research kind over the REAL news kind and store; the other inputs are fixtures and the web is off."""
    from api.services.uct_agent.marketdata import envelope as env
    from api.services.uct_agent.marketdata import news_company
    from api.services.uct_agent.research import rs1
    gw = gateway
    registry = gw.Registry()

    def fixed(name):
        return lambda p, ctx: env.unavailable(name, p, "fixture", "not part of this test")
    registry.register(gw.Kind(name="news.company", fn=news_company.read_news_company, validate=news_company.validate,
                              freshness="periodic", owner="agent-md"))
    for name in ("quote", "earnings", "fundamentals", "themes"):
        registry.register(gw.Kind(name=name, fn=fixed(name), freshness="live" if name == "quote" else "periodic",
                                  owner="fixture"))
    registry.register(gw.Kind(name=rs1.KIND, fn=rs1.read_research_company, validate=rs1.validate, freshness="live",
                              owner="agent-rs"))
    gw._reset_for_test(registry)
    monkeypatch.setenv(gw.KINDS_ENV, "quote,news.company,earnings,fundamentals,themes,research.company")
    monkeypatch.setattr(rs1, "_web_lookup", lambda ctx, query, recency: {"error": "off", "citations": []})
    return gw


def _research(gw, turn, **kw):
    from api.services.uct_agent.research import rs1
    out = gw.read(rs1.KIND, {"symbol": SYM, "topic": "move"}, user_id=7, turn_id=turn, purpose="research", **kw)
    assert out["status"] in ("ok", "partial"), out
    return out


def test_research_for_a_browser_quotes_the_newest_stored_story_as_before(research):
    out = _research(research, "t-web")
    facts = " ".join(f["text"] for f in out["data"]["facts"])
    assert POST_WORDS in facts                                       # the newest stored story IS a post, as before
    assert any("x.com/" in s["url"] for s in out["data"]["sources"])
    assert len(out["data"]["sources"]) == 4


def test_research_for_the_phone_app_is_built_without_any_post(research):
    """What goes back here is what the app's Agent gives the model: no post's words, author, handle or link in the
    facts, the sources or anywhere else in the envelope, and the news stories are still there."""
    out = _research(research, "t-app", x_posts=False)
    assert _marks_in(out) == [], _marks_in(out)
    facts = " ".join(f["text"] for f in out["data"]["facts"])
    assert "Micron Technology to Report Fiscal Fourth Quarter Results" in facts
    assert [s["url"] for s in out["data"]["sources"]] == [
        "https://www.globenewswire.com/news-release/mu-1", "https://www.reuters.com/technology/micron-2"]


def test_the_research_route_sends_the_phone_app_no_post(research):
    c = _agent_app()
    ask = {"kind": "research.company", "params": {"symbol": SYM, "topic": "move"}, "purpose": "research"}
    app = c.post("/api/agent/data", headers={"user-agent": ANDROID_APP}, json={**ask, "turn_id": "t-r-app"})
    assert app.status_code == 200 and app.json()["status"] in ("ok", "partial"), app.text
    assert _marks_in(app.text) == [], _marks_in(app.text)
    web = c.post("/api/agent/data", headers={"user-agent": CHROME}, json={**ask, "turn_id": "t-r-web"})
    assert web.status_code == 200 and POST_WORDS in web.text         # the control


# ═══ 5. the catalyst board: not even a count of posts ════════════════════════════════════════════════════════════════

def test_the_catalyst_board_does_not_count_posts_for_the_phone_app(monkeypatch):
    from api.services.uct_agent.marketdata import catalysts_board as cb
    row = {"ticker": "MU", "market_date": "2026-11-13", "rank": 1, "catalyst_type": "Contract", "tag": "AI", "grade": "A",
           "gap_pct": 6.1, "sector": "Technology", "is_new": 1, "pre_move": 0, "catalyst_at": None,
           "refreshed_at": "2026-11-13T13:00:00+00:00", "thesis_text": "Micron won an order.", "thesis_at": None,
           "thesis_status": "ok", "thesis_sources": "[]",
           "raw_signals": json.dumps({"tweets": [{"text": POST_WORDS, "author_handle": "DeItaone"}, {"text": "again"}],
                                      "rss": [{"title": "Micron wins order", "source": "Reuters"}]})}
    assert cb.shape_row(row)["social_posts"] == 2                    # what a browser's row carries, as before
    monkeypatch.setattr(cb, "_ro_query", lambda path, fn: (["2026-11-13"], {"2026-11-13": [row]}))
    for ctx, counted in (({}, True), ({"x_posts": True}, True), ({"x_posts": False}, False)):
        out = cb.read_catalysts_board({"date": "2026-11-13"}, ctx)
        rows = out["data"]["rows"]
        assert out["status"] == "ok" and len(rows) == 1 and rows[0]["symbol"] == "MU"
        assert ("social_posts" in rows[0]) is counted, ctx
        assert rows[0]["headlines"][0]["title"] == "Micron wins order"          # the rest of the row is untouched
        assert _marks_in(out) == []                                   # a post is counted for a browser, never quoted


# ═══ 6. AI Search ════════════════════════════════════════════════════════════════════════════════════════════════════

QUESTION = "why is MU moving today?"


@pytest.fixture
def ai(monkeypatch, tmp_path):
    """AI Search with every store pointed at a temp folder, its counters reset and every desk feed but the tape
    quiet, so what is in the model's context is the tape or nothing."""
    monkeypatch.setenv("AI_SEARCH_LOG_DB_PATH", str(tmp_path / "ai_search_log.db"))
    import api.routers.ai_search as ai_search
    ai_search._usage_day = ""
    ai_search._usage_by_user = {}
    ai_search._usage_global = 0
    ai_search._usage_seeded_day = None
    ai_search._stats = ai_search._fresh_stats()
    monkeypatch.setattr(ai_search, "_persist_usage", lambda *a, **k: None)
    monkeypatch.setattr(ai_search, "_log_answer", lambda **k: None)
    monkeypatch.setattr(ai_search, "_personal_enabled", lambda: False)
    monkeypatch.setattr(ai_search, "_extract_tickers", lambda q: [SYM])
    monkeypatch.setattr(ai_search, "_regime_provider", lambda: {})
    monkeypatch.setattr(ai_search, "_quote_provider", lambda s: {})
    monkeypatch.setattr(ai_search, "_ctx_catalyst", lambda s: "")
    monkeypatch.setattr(ai_search, "_ctx_ticker_news", lambda s: f"{s} news (UCT feed): Micron raises its forecast")
    monkeypatch.setattr(ai_search, "_ctx_list_verdict", lambda q, syms: "")
    monkeypatch.setattr(ai_search, "_brain_context", lambda *a, **k: "")
    monkeypatch.setattr(ai_search, "_wisdom_context", lambda q, meta: ("", []))
    monkeypatch.setattr(ai_search, "_archive_context", lambda *a, **k: ("", []))
    monkeypatch.setattr(ai_search, "_archive_setup_context", lambda q, meta: ("", []))
    monkeypatch.setattr(ai_search, "_start_scan_object", lambda q, uid: None)
    monkeypatch.setattr(ai_search, "_ask_proposal", lambda q, syms: None)
    from api.services import ai_search_dossier, ai_search_memory
    monkeypatch.setattr(ai_search_memory, "retrieve_context", lambda *a, **k: "")
    monkeypatch.setattr(ai_search_dossier, "maybe_run", lambda *a, **k: None)
    return ai_search


def _ai_client(ai_search):
    from api.middleware.auth_middleware import get_current_user, get_current_user_with_plan
    app = FastAPI()
    app.include_router(ai_search.router)
    who = {"id": 7, "role": "user", "plan": "pro"}
    app.dependency_overrides[get_current_user] = lambda: dict(who)
    app.dependency_overrides[get_current_user_with_plan] = lambda: dict(who)
    return TestClient(app)


def test_the_tape_is_in_a_browsers_context_and_not_in_the_phone_apps(ai, posts):
    """What the model is handed. The REAL tape read over the REAL posts store."""
    web_ctx, _salt, web_meta = ai._uct_context(QUESTION)
    assert "MU tape (UCT curated wires, last 8h):" in web_ctx and POST_WORDS in web_ctx
    assert "tape" in web_meta["grounding_sources"] and "news_ticker" not in web_meta["grounding_sources"]
    assert ai._uct_context(QUESTION, x_posts=True)[0] == web_ctx

    app_ctx, _salt, app_meta = ai._uct_context(QUESTION, x_posts=False)
    assert _marks_in(app_ctx) == [] and "tape" not in app_ctx
    assert "tape" not in app_meta["grounding_sources"]
    # the app is not left with nothing: the news feed answers "why is it moving" in the tape's place
    assert "MU news (UCT feed): Micron raises its forecast" in app_ctx
    assert "news_ticker" in app_meta["grounding_sources"]

    web_system = ai._grounded_system(QUESTION)[0]
    app_system = ai._grounded_system(QUESTION, x_posts=False)[0]
    assert POST_WORDS in web_system and _marks_in(app_system) == []


def test_the_posts_store_is_not_even_opened_for_the_phone_app(ai, monkeypatch):
    from api.services import tweet_store
    asked = []
    monkeypatch.setattr(tweet_store, "tweets_for_ticker", lambda sym, hours=24: asked.append(sym) or [])
    ai._uct_context(QUESTION, x_posts=False)
    assert asked == []
    ai._uct_context(QUESTION)
    assert asked == [SYM]                                              # the control: a browser's ask reads it


def _fake_fast_lane(seen):
    def fast(query, system, salt, **kw):
        seen.append({"system": system, "kw": kw})
        return {"answer": "MU is up.", "citations": [], "related_questions": [], "model": "sonar-pro", "cached": False}
    return fast


@pytest.mark.parametrize("ua", PHONE_AGENTS)
def test_the_ask_from_the_phone_app_gives_the_model_no_post(ai, posts, monkeypatch, ua):
    seen = []
    monkeypatch.setattr(ai, "fast_lane_answer", _fake_fast_lane(seen))
    r = _ai_client(ai).post("/api/ai-search", json={"query": QUESTION}, headers={"user-agent": ua})
    assert r.status_code == 200, r.text
    assert len(seen) == 1 and _marks_in(seen[0]["system"]) == []
    assert "MU news (UCT feed)" in seen[0]["system"]
    assert seen[0]["kw"].get("allow_stale") is False                  # and never the answer kept for an outage
    assert "tape" not in r.json()["grounding"]["sources"]


@pytest.mark.parametrize("ua", OTHER_AGENTS)
def test_the_ask_from_a_browser_or_the_desktop_app_is_what_it_was(ai, posts, monkeypatch, ua):
    seen = []
    monkeypatch.setattr(ai, "fast_lane_answer", _fake_fast_lane(seen))
    r = _ai_client(ai).post("/api/ai-search", json={"query": QUESTION}, headers={"user-agent": ua})
    assert r.status_code == 200, r.text
    assert len(seen) == 1 and POST_WORDS in seen[0]["system"]
    assert seen[0]["kw"] == {"mode": seen[0]["kw"]["mode"], "history": []}   # the very call it was: nothing added
    assert "tape" in r.json()["grounding"]["sources"]


def _sse(text: str) -> list[dict]:
    return [json.loads(line[6:]) for line in text.splitlines() if line.startswith("data: ")]


def _stream(ai_search, monkeypatch, ua):
    seen = []

    async def fake_stream(query, **kw):
        seen.append(kw)
        yield {"type": "delta", "text": "MU is up."}
        yield {"type": "final", "answer": "MU is up.", "citations": [], "related_questions": [], "model": "sonar-pro",
               "cached": False}
    monkeypatch.setattr(ai_search.perplexity_search, "stream_search", fake_stream)
    monkeypatch.setattr(ai_search, "_wants_agent", lambda q, m: False)
    r = _ai_client(ai_search).post("/api/ai-search/stream", json={"query": QUESTION}, headers={"user-agent": ua})
    assert r.status_code == 200, r.text
    events = _sse(r.text)
    assert [e["type"] for e in events][-1] == "final" and len(seen) == 1
    return seen[0]["system"], next(e for e in events if e["type"] == "meta")


def test_the_stream_from_the_phone_app_gives_the_model_no_post(ai, posts, monkeypatch):
    for ua in PHONE_AGENTS:
        system, meta = _stream(ai, monkeypatch, ua)
        assert _marks_in(system) == [] and "MU news (UCT feed)" in system, ua
        assert "tape" not in meta["grounding"]["sources"]


def test_the_stream_from_a_browser_is_what_it_was(ai, posts, monkeypatch):
    for ua in OTHER_AGENTS:
        system, meta = _stream(ai, monkeypatch, ua)
        assert POST_WORDS in system and "tape" in meta["grounding"]["sources"], ua


def test_the_stream_fallbacks_never_hand_the_phone_app_the_answer_kept_for_an_outage(ai, posts, monkeypatch):
    """When the stream dies before a token, the ask falls back to the single-shot lane. In a provider outage that
    lane may serve the last finished answer to the same QUESTION, whoever it was written for: not to the app."""
    for ua, stale_kw in ((IOS_APP, {"allow_stale": False}), (CHROME, {})):
        seen = []

        async def dead_stream(query, **kw):
            yield {"type": "error", "error": "upstream"}
        monkeypatch.setattr(ai.perplexity_search, "stream_search", dead_stream)
        monkeypatch.setattr(ai, "_wants_agent", lambda q, m: False)
        monkeypatch.setattr(ai, "fast_lane_answer", _fake_fast_lane(seen))
        r = _ai_client(ai).post("/api/ai-search/stream", json={"query": QUESTION}, headers={"user-agent": ua})
        assert r.status_code == 200, r.text
        assert len(seen) == 1 and seen[0]["kw"] == {"history": [], **stale_kw}, ua


def test_the_answer_kept_for_an_outage_is_refused_by_the_real_lane(ai, monkeypatch):
    """`allow_stale=False` reaches the provider wrapper, which is what keeps the kept answer back."""
    seen = {}
    monkeypatch.setattr(ai.perplexity_search, "web_search", lambda q, **kw: seen.update(kw) or {"answer": "a"})
    monkeypatch.setattr(ai, "_claude_synth_enabled", lambda: False)
    ai.fast_lane_answer(QUESTION, "SYS", "salt", **ai._stale_kw(False))
    assert seen["allow_stale"] is False
    ai.fast_lane_answer(QUESTION, "SYS", "salt", **ai._stale_kw(True))
    assert seen["allow_stale"] is True                                 # a browser: served as before
    assert ai._posts_kw(True) == {} and ai._posts_kw(False) == {"x_posts": False}


def test_the_normal_answer_cache_cannot_hand_a_browsers_answer_to_the_phone_app(ai, posts):
    """The answer cache is keyed on the whole system text. A browser's text has the tape in it and the app's has
    not, so the two never share an entry while there is a post to leak; with no post they are the same text."""
    from api.services import perplexity_search as pplx
    web_system, web_salt, _ = ai._grounded_system(QUESTION)
    app_system, app_salt, _ = ai._grounded_system(QUESTION, x_posts=False)
    key = lambda system, salt: pplx._cache_key("sonar-pro", "day", "finance", 1800, True, system, QUESTION, salt)  # noqa: E731
    assert web_system != app_system and key(web_system, web_salt) != key(app_system, app_salt)


def test_the_agent_lane_from_the_phone_app_is_grounded_without_the_tape(ai, posts, monkeypatch):
    from api.services import ai_search_agent
    seen = []
    monkeypatch.setattr(ai_search_agent, "available", lambda: True)
    monkeypatch.setattr(ai_search_agent, "run_agent", lambda query, system, history, user, **kw: (
        seen.append(system), {"answer": "MU is up.", "citations": [], "tools_used": []})[1])
    for ua, leaked in ((ANDROID_APP, False), (CHROME, True)):
        r = _ai_client(ai).post("/api/ai-search/stream", json={"query": QUESTION, "mode": "agent"},
                                headers={"user-agent": ua})
        assert r.status_code == 200, r.text
        assert (POST_WORDS in seen[-1]) is leaked, ua
    # and the lane's own tools hold no reader of the posts store (the Compass tools that do are not on its list)
    assert not set(ai_search_agent._AGENT_ALLOWED) & {"tweets_for_ticker", "tweet_tape", "get_social_sentiment",
                                                      "deep_research"}


def test_a_deep_report_asked_for_from_the_phone_app_is_built_without_the_tape(ai, posts, monkeypatch):
    from api.services import ai_search_deep as deep
    submitted = []
    monkeypatch.setattr(deep, "submit", lambda uid, q, **kw: (submitted.append(kw), {"ok": True, "job_id": "j1"})[1])
    c = _ai_client(ai)
    ask = {"query": "full picture on MU after the print"}
    assert c.post("/api/ai-search/deep", json=ask, headers={"user-agent": IPAD_APP}).status_code == 200
    assert c.post("/api/ai-search/deep", json=ask, headers={"user-agent": CHROME}).status_code == 200
    assert submitted == [{"x_posts": False}, {}]                       # a browser: the very call it was
    # the worker hands it on, and the desk data it builds has no post
    assert POST_WORDS in deep._desk_block(QUESTION)
    assert _marks_in(deep._desk_block(QUESTION, x_posts=False)) == []
    assert deep._posts_kw(True) == {} and deep._posts_kw(False) == {"x_posts": False}


def test_the_deep_report_worker_is_told_by_the_one_who_queued_it(ai, monkeypatch, tmp_path):
    """submit() -> the pool -> _run_job() -> _desk_block(): the answer travels as a plain argument, never a global."""
    from api.services import ai_search_deep as deep
    monkeypatch.setenv("AI_SEARCH_DEEP_DB_PATH", str(tmp_path / "deep.db"))
    ran, built = [], []

    class Pool:
        def submit(self, fn, *a, **kw):
            ran.append((a, kw))
    monkeypatch.setattr(deep, "_DEEP_POOL", Pool())
    monkeypatch.setattr(deep, "_ensure_init", lambda: None)
    monkeypatch.setattr(deep, "reclaim_stale", lambda: 0)

    class Conn:
        def execute(self, *a):
            return self

        def fetchone(self):
            return None

        def commit(self):
            pass

        def close(self):
            pass
    monkeypatch.setattr(deep, "_connect", lambda: Conn())
    monkeypatch.setattr(deep, "_jobs_today", lambda conn, uid: 0)
    assert deep.submit("u1", "full picture on MU after the print", x_posts=False)["ok"]
    assert deep.submit("u1", "full picture on MU after the print")["ok"]
    assert [kw for _a, kw in ran] == [{"x_posts": False}, {}]

    row = {"status": "queued", "query": QUESTION, "user_id": "u1", "source": "interactive"}

    class RowConn(Conn):
        row_factory = None

        def fetchone(self):
            return row
    monkeypatch.setattr(deep, "_connect", lambda: RowConn())
    monkeypatch.setattr(deep, "_anthropic_available", lambda: True)
    monkeypatch.setattr(deep, "_plan", lambda q: [])
    monkeypatch.setattr(deep, "_desk_block", lambda q, **kw: built.append(kw) or "")
    monkeypatch.setattr(deep, "_synthesize", lambda q, desk, findings: ("", []))
    monkeypatch.setattr(deep, "_set_progress", lambda *a, **k: None)
    monkeypatch.setattr(deep, "_set_error", lambda *a, **k: True)
    monkeypatch.setattr(deep, "_refund_units", lambda *a, **k: None)
    deep._run_job("j1", x_posts=False)
    deep._run_job("j1")
    assert built == [{"x_posts": False}, {}]


def test_the_personal_branch_is_told_too(ai, posts, monkeypatch):
    seen = []
    real = ai._grounded_system
    monkeypatch.setattr(ai, "_grounded_system", lambda q, **kw: (seen.append(kw), real(q, **kw))[1])
    monkeypatch.setattr(ai.ai_search_personal, "resolve_account", lambda uid, tickers: "acct-1")
    _acct, system, _salt, _meta = ai._resolve_personal("u1", QUESTION, x_posts=False)
    assert seen == [{"x_posts": False}] and _marks_in(system) == []
    _acct, system, _salt, _meta = ai._resolve_personal("u1", QUESTION)
    assert seen[-1] == {} and POST_WORDS in system


def test_the_two_ask_routes_and_the_deep_route_all_hold_the_request():
    """By name, on the source: a route that loses its request would answer every app as a browser, silently."""
    text = (REPO / "api" / "routers" / "ai_search.py").read_text(encoding="utf-8")
    tree = ast.parse(text)
    for name in ("ai_search", "ai_search_stream", "ai_search_deep_submit"):
        fn = next(n for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name == name)
        assert "request" in [a.arg for a in fn.args.args], name
        calls = [n for n in ast.walk(fn) if isinstance(n, ast.Call) and getattr(n.func, "id", "") == "x_posts_allowed"]
        assert len(calls) == 1 and getattr(calls[0].args[0], "id", "") == "request", name
