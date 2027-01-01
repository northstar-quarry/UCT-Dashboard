"""Posts from X (Twitter) never reach Compass when it is asked from the iPhone, iPad or Android app.

The rule is `x_posts_allowed(request)` (api/services/x_posts.py, held by tests/test_x_posts_server.py). This file holds
its use in Compass, which reads posts in exactly four tools of the one tool registry (api/services/voice_tools.py):

  * `tweets_for_ticker` and `tweet_tape`: the whole answer is posts. Asked from a phone app they are not offered to
    the model and not run.
  * `get_social_sentiment`: the trader feed on X and Reddit. Asked from a phone app the feed on X is not read:
    no count, verdict or score from it; Reddit is read as before.
  * `deep_research`: posts are one part of the bundle a model reads. Asked from a phone app they are not fetched,
    and its cache keeps the two answers apart.

For each: the phone app gets no post (asserted on what the model is offered and on what a tool hands back: not the
text, not the author or handle, not the link, not a count), and a browser gets what it got before (the control).
Nothing else in Compass is changed. No network and no model: the posts store is a real SQLite file in a temp folder.
"""
from __future__ import annotations

import ast
import json
import re
import time
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services import voice_tools, x_posts
from api.services import voice_tool_impls  # noqa: F401  (registers the tools)

REPO = Path(__file__).resolve().parents[1]

CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
SAFARI = ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) "
          "Mobile/15E148")
IOS_APP = SAFARI + " UCTApp/ios/1.0.0"
IPAD_APP = ("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"
            " UCTApp/ios/1.0.0")
ANDROID_APP = "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36 UCTApp/android/1.0.0"
DESKTOP_APP = "Mozilla/5.0 (Windows NT 10.0) UCTApp/desktop/0.1.22 Chrome/134.0.0.0 Electron/35.1.0"
PHONE_AGENTS = (IOS_APP, IPAD_APP, ANDROID_APP)
OTHER_AGENTS = (CHROME, SAFARI, DESKTOP_APP)

SYM = "MU"
POST_WORDS = "MICRON SAID TO WIN HUGE HBM ORDER"
POST_MARKS = (POST_WORDS, "DeItaone", "Walter Bloomberg", "x.com/", "twitter.com/")
ONLY = voice_tools.X_POSTS_ONLY_TOOLS
AMONG = voice_tools.X_POSTS_AMONG_TOOLS


def _marks_in(value) -> list[str]:
    text = value if isinstance(value, str) else json.dumps(value, default=str)
    return [m for m in POST_MARKS if m.lower() in text.lower()]


@pytest.fixture
def posts(tmp_path, monkeypatch):
    """The posts store with two MU posts from the last half hour."""
    from api.services import tweet_store
    monkeypatch.setattr(tweet_store, "_DB_PATH", str(tmp_path / "tweets.db"))
    tweet_store._init_db()
    now = int(time.time())
    for i, (text, age) in enumerate(((f"{POST_WORDS} - SOURCES $MU long buy breakout", 600),
                                     ("MICRON $MU SHARES JUMP 6% PREMARKET squeeze", 1800))):
        tweet_store.upsert_tweet({
            "id": f"190000000000000000{i + 1}", "author_handle": "DeItaone", "author_name": "Walter Bloomberg",
            "text": text, "created_at": now - age, "url": f"https://x.com/DeItaone/status/190000000000000000{i + 1}",
            "raw_json": "{}"}, [SYM])
    assert len(tweet_store.tweets_for_ticker(SYM, hours=24)) == 2
    return tweet_store


# ═══ 1. the two lists are the tools that read posts, held against the code ═══════════════════════════════════════════

_READS_POSTS = re.compile(r"\btweet_store\b|\bsentiment_aggregator\b|\bvoice_deep_research\b|\bsocialdata\b"
                          r"|\btwitterapi_io\b|\bnews_catalysts\b|\bapi\.services\.news\b|\bsocial_polarity\b")


def tools_that_read_posts(source: str) -> dict[str, str]:
    """{tool name: its function's name} for every tool registered in `source` whose function reads a store or a
    service that holds posts from X. Read from the syntax tree: `_vt.voice_tool(name="x", ...)(fn)`."""
    tree = ast.parse(source)
    bodies = {n.name: ast.get_source_segment(source, n) or "" for n in ast.walk(tree)
              if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}
    out = {}
    for node in ast.walk(tree):
        if not (isinstance(node, ast.Call) and isinstance(node.func, ast.Call)
                and getattr(node.func.func, "attr", getattr(node.func.func, "id", "")) == "voice_tool"
                and node.args and isinstance(node.args[0], ast.Name)):
            continue
        name = next((k.value.value for k in node.func.keywords
                     if k.arg == "name" and isinstance(k.value, ast.Constant)), None)
        fn = node.args[0].id
        if name and _READS_POSTS.search(bodies.get(fn, "")):
            out[name] = fn
    return out


def test_the_two_lists_are_exactly_the_tools_whose_code_reads_posts():
    source = (REPO / "api" / "services" / "voice_tool_impls.py").read_text(encoding="utf-8")
    readers = tools_that_read_posts(source)
    assert set(readers) == set(ONLY) | set(AMONG), readers
    assert ONLY == {"tweets_for_ticker", "tweet_tape"} and AMONG == {"get_social_sentiment", "deep_research"}
    assert not ONLY & AMONG
    # the probe sees a registration of that shape, and a tool that reads no post is not named
    planted = ('def _a():\n    from api.services import tweet_store\n    return tweet_store.feed()\n'
               'def _b():\n    return {}\n'
               '_vt.voice_tool(name="new_posts_tool", description="d", parameters={}, contexts=["global"])(_a)\n'
               '_vt.voice_tool(name="plain_tool", description="d", parameters={}, contexts=["global"])(_b)\n')
    assert tools_that_read_posts(planted) == {"new_posts_tool": "_a"}


def test_no_other_compass_module_reads_posts():
    """By file: under api/services only these Compass modules read the posts store (or the two services built on
    it). A new voice_* / coach chat module that does fails here by name and has to be told the rule."""
    files = {}
    for p in sorted((REPO / "api" / "services").glob("voice_*.py")) + [
            REPO / "api" / "services" / "sentiment_aggregator.py", REPO / "api" / "services" / "ai_search_agent.py",
            REPO / "api" / "services" / "journal_two" / "coach_chat_tools.py",
            REPO / "api" / "services" / "journal_two" / "coach_chat.py"]:
        if p.exists():
            files[p.relative_to(REPO).as_posix()] = p.read_text(encoding="utf-8", errors="replace")
    assert len(files) > 40, sorted(files)
    readers = sorted(path for path, text in files.items() if re.search(r"\btweet_store\b", text))
    assert readers == ["api/services/sentiment_aggregator.py", "api/services/voice_deep_research.py",
                       "api/services/voice_tool_impls.py"], readers


def test_every_caller_of_the_registry_passes_the_rule_or_cannot_reach_a_posts_tool():
    """Who can run a Compass tool. The two wrappers the routes call pass the rule down; the two other callers pick
    from their own lists, and neither list names a tool that reads posts."""
    callers = {}
    for p in (REPO / "api").rglob("*.py"):
        if p.name.startswith("test_") or p.name == "voice_tools.py":
            continue
        text = p.read_text(encoding="utf-8", errors="replace")
        if re.search(r"voice_tools\.dispatch\(|from api\.services\.voice_tools import [^\n]*\bdispatch\b", text):
            callers[p.relative_to(REPO).as_posix()] = text
    assert sorted(callers) == [
        "api/services/ai_search_agent.py", "api/services/journal_two/coach_chat_tools.py",
        "api/services/voice_dispatch.py", "api/services/voice_intent.py"], sorted(callers)
    assert "**posts_kw(x_posts)" in callers["api/services/voice_dispatch.py"]
    assert callers["api/services/voice_intent.py"].count("**posts_kw(x_posts)") == 2      # the list AND the call
    from api.services import ai_search_agent
    assert not set(ai_search_agent._AGENT_ALLOWED) & (ONLY | AMONG)
    chat = callers["api/services/journal_two/coach_chat_tools.py"]
    for name in ONLY | AMONG:
        assert f'"{name}"' not in chat and f"'{name}'" not in chat, name


def test_every_compass_route_that_lists_or_runs_a_tool_asks_the_rule_with_its_request():
    text = (REPO / "api" / "routers" / "voice.py").read_text(encoding="utf-8")
    tree = ast.parse(text)
    found = {}
    for fn in ast.walk(tree):
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for call in ast.walk(fn):
            if isinstance(call, ast.Call) and getattr(call.func, "id", "") in (
                    "get_schema_for_context", "run_tool", "run_oneshot"):
                told = any(k.arg is None and ast.unparse(k.value) == "posts_kw(x_posts_allowed(request))"
                           for k in call.keywords)
                found.setdefault(fn.name, []).append(told)
                assert "request" in [a.arg for a in fn.args.args], fn.name
    assert found == {"tools_get": [True], "oneshot": [True], "session_token": [True], "exec_tool": [True]}, found


# ═══ 2. what the model is offered ════════════════════════════════════════════════════════════════════════════════════

def _names(schema) -> set[str]:
    return {t["name"] for t in schema}


@pytest.mark.parametrize("context", ["compass", "global", "analyst", "scout"])
def test_the_phone_app_is_not_offered_the_tools_that_are_only_posts(context):
    before = voice_tools.get_schema_for_context(context)
    assert voice_tools.get_schema_for_context(context, x_posts=True) == before          # a browser: the same list
    app = voice_tools.get_schema_for_context(context, x_posts=False)
    assert not _names(app) & ONLY
    assert [t for t in before if t["name"] not in ONLY] == app                          # and nothing else is touched


@pytest.fixture
def wide_compass(monkeypatch):
    """Compass with its WHOLE tool union, as the server setting COMPASS_LEAN_TOOLS=0 gives it. (By default the live
    Compass session holds a short core list, which has `deep_research` and none of the other three.) With the
    union, every one of the four tools is on Compass's list, so the lists below have something to lose."""
    from api.services import voice_agents
    union = voice_agents._compass_tool_union()
    assert (ONLY | AMONG) <= union
    monkeypatch.setitem(voice_agents.AGENTS["compass"], "tool_allowlist", union)
    return union


def test_the_browser_list_still_has_them(wide_compass):
    """THE CONTROL: the list the phone app loses something from really had it."""
    assert ONLY <= _names(voice_tools.get_schema_for_context("global"))
    assert ONLY <= _names(voice_tools.get_schema_for_context("compass"))
    assert AMONG <= _names(voice_tools.get_schema_for_context("compass", x_posts=False))   # these stay, without posts


def test_the_setting_that_widens_compass_cannot_give_the_app_a_posts_tool(wide_compass):
    """COMPASS_LEAN_TOOLS=0 is a server setting that puts the two posts tools on Compass's list. It must not be a
    way to give them to the phone app after review (App Store 2.3.1): with it on, the app's list still has neither."""
    app = voice_tools.get_schema_for_context("compass", x_posts=False)
    assert not _names(app) & ONLY and len(app) == len(voice_tools.get_schema_for_context("compass")) - len(ONLY)


def test_the_live_compass_list_by_default_holds_deep_research_and_it_is_told(posts, monkeypatch):
    """The default (short) Compass list: of the four tools it has `deep_research`, the one a phone app's live
    session can really call. It stays on the app's list and runs there without the posts (section 3)."""
    from api.services import voice_agents
    core = voice_agents._compass_tool_union() & voice_agents._COMPASS_CORE_TOOLS
    assert (ONLY | AMONG) & core == {"deep_research"}
    monkeypatch.setitem(voice_agents.AGENTS["compass"], "tool_allowlist", core)
    assert "deep_research" in _names(voice_tools.get_schema_for_context("compass", x_posts=False))


# ═══ 3. what a tool hands back ═══════════════════════════════════════════════════════════════════════════════════════

def test_a_browser_gets_the_posts_from_both_post_tools_as_before(posts):
    one = voice_tools.dispatch("tweets_for_ticker", {"symbol": SYM}, user={"id": "u"})
    assert one["count"] == 2 and POST_WORDS in one["tweets"] and "@DeItaone" in one["tweets"]
    tape = voice_tools.dispatch("tweet_tape", {}, user={"id": "u"})
    assert tape["count"] == 1 and "MU (2 mentions" in tape["tape"] and POST_WORDS in tape["tape"]
    assert voice_tools.dispatch("tweets_for_ticker", {"symbol": SYM}, user={"id": "u"}, x_posts=True) == one


@pytest.mark.parametrize("name,args", [("tweets_for_ticker", {"symbol": SYM}), ("tweet_tape", {})])
def test_the_phone_app_cannot_run_a_tool_that_is_only_posts(posts, monkeypatch, name, args):
    opened = []
    monkeypatch.setattr(posts, "tweets_for_ticker", lambda *a, **k: opened.append(a) or [])
    monkeypatch.setattr(posts, "tape", lambda *a, **k: opened.append(a) or [])
    with pytest.raises(KeyError) as refused:
        voice_tools.dispatch(name, args, user={"id": "u"}, x_posts=False)
    assert "not available" in str(refused.value) and opened == []          # refused before the store is opened


def _sentiment_sources(monkeypatch):
    from api.services import reddit_sentiment
    monkeypatch.setattr(reddit_sentiment, "sentiment_for_ticker",
                        lambda sym, hours=24, limit=40: {"verdict": "bearish", "mentions": 12})


def test_social_sentiment_for_a_browser_reads_the_feed_and_reddit_as_before(posts, monkeypatch):
    _sentiment_sources(monkeypatch)
    out = voice_tools.dispatch("get_social_sentiment", {"ticker": SYM}, user={"id": "u"})
    assert out["twitter"]["count"] == 2 and out["twitter"]["verdict"] == "bullish"
    assert out["sources_consulted"] == ["twitter", "reddit"] and out["agreement"] == "mixed_across_sources"
    assert "note" not in out
    # and a browser's answer does not depend on an argument the model makes up
    assert voice_tools.dispatch("get_social_sentiment", {"ticker": SYM, "x_posts": False}, user={"id": "u"}) == out


def test_social_sentiment_for_the_phone_app_never_reads_or_counts_the_feed(posts, monkeypatch):
    _sentiment_sources(monkeypatch)
    opened = []
    real = posts.tweets_for_ticker
    monkeypatch.setattr(posts, "tweets_for_ticker", lambda *a, **k: opened.append(a) or real(*a, **k))
    out = voice_tools.dispatch("get_social_sentiment", {"ticker": SYM}, user={"id": "u"}, x_posts=False)
    assert opened == []                                                     # the posts store is not opened
    assert "twitter" not in out and "twitter" not in json.dumps(out)        # no count, no verdict, no empty slot
    assert out["sources_consulted"] == ["reddit"] and out["sources_failed"] == []
    assert out["verdict"] == "bearish" and out["reddit"] == {"verdict": "bearish", "mentions": 12}   # Reddit as before
    assert _marks_in(out) == []
    # the model cannot put the posts back with an argument of its own
    again = voice_tools.dispatch("get_social_sentiment", {"ticker": SYM, "x_posts": True}, user={"id": "u"}, x_posts=False)
    assert opened == [] and "twitter" not in again


def test_social_sentiment_with_only_the_feed_to_go_on_says_no_data_to_the_phone_app(posts, monkeypatch):
    from api.services import reddit_sentiment
    monkeypatch.setattr(reddit_sentiment, "sentiment_for_ticker", lambda sym, hours=24, limit=40: {"error": "not configured"})
    web = voice_tools.dispatch("get_social_sentiment", {"ticker": SYM}, user={"id": "u"})
    assert web["verdict"] == "bullish" and web["sources_consulted"] == ["twitter"]            # the control
    app = voice_tools.dispatch("get_social_sentiment", {"ticker": SYM}, user={"id": "u"}, x_posts=False)
    assert app["verdict"] == "no_data" and set(app["sources"]) == {"reddit"} and _marks_in(app) == []


@pytest.fixture
def research(posts, monkeypatch):
    """Compass deep research with its model and every other source stubbed: what is asserted is the bundle the
    model would read, and which answer the cache hands back."""
    from api.services import engine, fundamentals, massive, perplexity_search, voice_deep_research as vdr, voice_kb_service
    monkeypatch.setattr(voice_kb_service, "lookup", lambda q, k=3: [])
    monkeypatch.setattr(perplexity_search, "web_search", lambda *a, **k: {"answer": "Micron is up on demand.", "citations": []})
    monkeypatch.setattr(massive, "get_ticker_snapshot", lambda t: None)
    monkeypatch.setattr(fundamentals, "get_fundamentals", lambda t: None)
    # no argument, as the real engine.get_news is written (tests/test_voice_deep_research_news.py)
    monkeypatch.setattr(engine, "get_news",
                        lambda: [{"headline": "Micron raises its forecast", "source": "Reuters", "tickers": [SYM]}])
    bundles = []

    def claude(bundle_text):
        bundles.append(bundle_text)
        return {"answer": "WITH POSTS" if POST_WORDS in bundle_text else "NO POSTS", "model": "stub", "elapsed_ms": 1}
    monkeypatch.setattr(vdr, "_call_claude", claude)
    monkeypatch.setattr(vdr, "_CACHE", type(vdr._CACHE)())
    return bundles


def test_deep_research_for_a_browser_reads_the_posts_as_before(research):
    out = voice_tools.dispatch("deep_research", {"question": "why is Micron up?", "ticker": SYM}, user={"id": "u"})
    assert out["answer"] == "WITH POSTS" and "tweets" in out["sources_consulted"]
    assert "=== TRADER TWITTER CHATTER ===" in research[0] and "@DeItaone: " + POST_WORDS in research[0]


def test_deep_research_for_the_phone_app_gives_the_model_no_post(research, posts, monkeypatch):
    opened = []
    real = posts.tweets_for_ticker
    monkeypatch.setattr(posts, "tweets_for_ticker", lambda *a, **k: opened.append(a) or real(*a, **k))
    ask = {"question": "why is Micron up today?", "ticker": SYM}
    out = voice_tools.dispatch("deep_research", ask, user={"id": "u"}, x_posts=False)
    assert opened == [] and out["answer"] == "NO POSTS" and "tweets" not in out["sources_consulted"]
    assert _marks_in(research[-1]) == [] and "TWITTER" not in research[-1]
    assert "=== RECENT NEWS ===" in research[-1] and "Micron raises its forecast" in research[-1]   # the rest is there
    # the model cannot put the posts back with an argument of its own
    again = voice_tools.dispatch("deep_research", {**ask, "question": "and why is Micron up now?", "x_posts": True},
                                 user={"id": "u"}, x_posts=False)
    assert opened == [] and again["answer"] == "NO POSTS"


def test_the_deep_research_cache_never_hands_a_browsers_answer_to_the_phone_app(research):
    ask = {"question": "what is the read on Micron?", "ticker": SYM}
    web = voice_tools.dispatch("deep_research", ask, user={"id": "u"})
    assert web["answer"] == "WITH POSTS" and web.get("cached") is not True
    app = voice_tools.dispatch("deep_research", ask, user={"id": "u"}, x_posts=False)
    assert app["answer"] == "NO POSTS" and len(research) == 2                # built again, not served from the cache
    # and each side still has its own cache
    assert voice_tools.dispatch("deep_research", ask, user={"id": "u"})["answer"] == "WITH POSTS"
    assert voice_tools.dispatch("deep_research", ask, user={"id": "u"}, x_posts=False)["answer"] == "NO POSTS"
    assert len(research) == 2


# ═══ 4. the two wrappers a route calls ═══════════════════════════════════════════════════════════════════════════════

@pytest.fixture
def quiet_dispatch(monkeypatch):
    from api.services import voice_dispatch
    monkeypatch.setattr(voice_dispatch, "_audit", lambda *a, **k: None)
    monkeypatch.setattr(voice_dispatch, "append_transcript", lambda *a, **k: None)
    return voice_dispatch


def test_run_tool_for_the_phone_app_has_no_post_and_a_browsers_has(posts, quiet_dispatch):
    web = quiet_dispatch.run_tool(session_id=None, user_id="u", tool_name="tweets_for_ticker", args={"symbol": SYM})
    assert web["ok"] is True and POST_WORDS in web["result"]["tweets"]                         # the control
    app = quiet_dispatch.run_tool(session_id=None, user_id="u", tool_name="tweets_for_ticker", args={"symbol": SYM},
                                  x_posts=False)
    assert app["ok"] is False and "not found" in app["error"] and _marks_in(app) == []


def test_the_one_shot_for_the_phone_app_offers_and_runs_no_posts_tool(posts, monkeypatch):
    from api.services import voice_intent
    offered = []

    def classify(transcript, tools_schema):
        offered.append({t["name"] for t in tools_schema})
        return {"tool": "tweet_tape", "args": {}, "narration_template": "On the tape: {tape}"}
    monkeypatch.setattr(voice_intent, "classify_intent", classify)
    web = voice_intent.run_oneshot(transcript="what's on the tape", context="global", user={"id": "u"})
    assert ONLY <= offered[-1] and POST_WORDS in web["narration"]                              # the control
    app = voice_intent.run_oneshot(transcript="what's on the tape", context="global", user={"id": "u"}, x_posts=False)
    assert not offered[-1] & ONLY
    assert app["raw_result"] is None and _marks_in(app) == []      # a model that names the tool anyway gets nothing


# ═══ 5. the routes, as the app's WebView calls them ══════════════════════════════════════════════════════════════════

@pytest.fixture
def voice_app(monkeypatch, quiet_dispatch):
    from api.limiter import limiter
    from api.middleware import auth_middleware as authmw
    from api.routers import voice
    monkeypatch.setattr(limiter, "enabled", False)
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(voice.router)
    who = {"id": "u-voice", "role": "member", "plan": "pro", "email": "u@example.com"}
    app.dependency_overrides[authmw.requires_voice_access] = lambda: dict(who)
    monkeypatch.setattr(voice, "session_belongs_to_user", lambda sid, uid: True)
    return TestClient(app), voice


@pytest.mark.parametrize("context", ["global", "compass"])
def test_the_tools_route_lists_no_posts_tool_for_the_phone_app(voice_app, wide_compass, context):
    client, _voice = voice_app
    for ua in PHONE_AGENTS:
        r = client.get(f"/api/voice/tools?context={context}", headers={"user-agent": ua})
        assert r.status_code == 200, r.text
        assert not _names(r.json()["tools"]) & ONLY, ua
    for ua in OTHER_AGENTS:
        r = client.get(f"/api/voice/tools?context={context}", headers={"user-agent": ua})
        assert r.status_code == 200 and ONLY <= _names(r.json()["tools"]), ua             # the control


def test_the_exec_route_runs_no_posts_tool_for_the_phone_app(voice_app, posts):
    client, _voice = voice_app
    call = {"session_id": 1, "tool": "tweets_for_ticker", "args": {"symbol": SYM}}
    for ua in PHONE_AGENTS:
        r = client.post("/api/voice/exec", json=call, headers={"user-agent": ua})
        assert r.status_code == 200, r.text
        assert r.json()["ok"] is False and _marks_in(r.text) == [], ua
    for ua in OTHER_AGENTS:
        r = client.post("/api/voice/exec", json=call, headers={"user-agent": ua})
        assert r.status_code == 200 and r.json()["ok"] is True and POST_WORDS in r.text, ua   # the control


def test_the_exec_route_leaves_the_posts_out_of_social_sentiment_for_the_phone_app(voice_app, posts, monkeypatch):
    _sentiment_sources(monkeypatch)
    client, _voice = voice_app
    call = {"session_id": 1, "tool": "get_social_sentiment", "args": {"ticker": SYM, "x_posts": True}}
    app = client.post("/api/voice/exec", json=call, headers={"user-agent": ANDROID_APP}).json()
    assert app["ok"] is True and "twitter" not in app["result"] and app["result"]["sources_consulted"] == ["reddit"]
    web = client.post("/api/voice/exec", json={**call, "args": {"ticker": SYM}}, headers={"user-agent": CHROME}).json()
    assert web["result"]["twitter"]["count"] == 2                                          # the control


def test_a_session_opened_from_the_phone_app_is_minted_without_the_posts_tools(voice_app, wide_compass, monkeypatch):
    """The live voice session: the tools the model holds for the whole talk are fixed when the session is opened.
    Run with Compass's whole tool union (see `wide_compass`), the case where the posts tools are on its list."""
    client, voice = voice_app
    minted = []

    def mint(*, voice, tools, instructions):
        minted.append({t["name"] for t in tools})
        return {"session_id": "sess_1", "client_secret": "secret", "expires_at": 0, "model": "stub"}
    monkeypatch.setattr(voice, "mint_realtime_session", mint)
    monkeypatch.setattr(voice, "get_voice_settings", lambda uid: {"enabled": True, "voice": "alloy", "speed": 1.0})
    monkeypatch.setattr(voice, "is_within_mode_c_cap", lambda uid, is_admin=False: True)
    monkeypatch.setattr(voice, "_create_voice_session", lambda **k: 1)
    monkeypatch.setattr(voice, "build_memory_context", lambda uid: "")
    # everything else the route adds to the model's instructions is beside the point here: keep it quiet and offline
    import importlib
    for module, name, quiet in (
            ("api.services.trader_memory", "build_unified_memory_context", lambda uid: ""),
            ("api.services.voice_regime_classifier", "build_regime_prompt_line", lambda: ""),
            ("api.services.voice_temporal_awareness", "build_temporal_prompt_line", lambda uid: ""),
            ("api.services.voice_proactive_service", "list_pending_insights", lambda uid, limit=5: []),
            ("api.services.voice_confidence_calibration", "build_confidence_block", lambda uid: ""),
            ("api.services.voice_active_learning", "build_gap_prompt_line", lambda uid: ""),
            ("api.services.voice_session_context", "build_session_context_block", lambda uid: ""),
            ("api.services.voice_reward_model", "record_variant", lambda *a, **k: None)):
        monkeypatch.setattr(importlib.import_module(module), name, quiet)
    for ua, has_them in ((IOS_APP, False), (CHROME, True), (ANDROID_APP, False), (DESKTOP_APP, True)):
        r = client.post("/api/voice/session_token", json={"context": "global"}, headers={"user-agent": ua})
        assert r.status_code == 200, r.text
        assert (ONLY <= minted[-1]) is has_them and (not minted[-1] & ONLY) is (not has_them), ua
        assert (ONLY <= _names(r.json()["tools"])) is has_them, ua
    assert x_posts.x_posts_allowed(IOS_APP) is False
