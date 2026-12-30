"""Trade Exchange News: the `news-match` S7 trigger type.

Synthetic headlines only; the shared delivery function is faked. Proves: rules
are validated, matching is ticker/keyword/mode exact, one alert per member per
headline, never twice, no stale alerts, dark does nothing, delivery goes
through the S7 path, the bell reconstructs it, every signed-in member manages
their own rules, and the headline's words never leave UCT.
"""
from __future__ import annotations

import time

import httpx
import pytest
from fastapi import FastAPI

from api.middleware import auth_middleware
from api.services.alert_taxonomy import db as at_db
from api.services.alert_taxonomy import delivery, predicates, receipts
from api.services.alert_taxonomy import news_match as nm
from api.services.alert_taxonomy.predicates import PredicateRegistrationError


@pytest.fixture(autouse=True)
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(at_db, "DB_PATH", str(tmp_path / "alert_taxonomy.db"))
    monkeypatch.setenv(nm.FLAG, "1")
    for f in ("ALERT_ROUTING_RULE_ENABLED", "ALERT_QUEUE_CAPS_ENABLED", "ALERT_WEBHOOKS_ENABLED"):
        monkeypatch.delenv(f, raising=False)
    nm.register()
    sent = []

    def fake(**kw):
        sent.append(kw)
        return {"claimed": True, "channels": {"in_app": "ok"}, "channels_ok": 1,
                "channels_failed": 0, "errors": {}}

    monkeypatch.setattr(delivery.watchlist_alert_service, "deliver_alert_payload", fake)
    return {"sent": sent}


def H(content, tickers=(), eid="01J0000000000000000000000A", age_ms=0):
    return {"type": "headline", "id": eid, "seq": 1, "source": "TXNews1", "content": content,
            "tickers": list(tickers), "received_at_ms": int(time.time() * 1000) - age_ms}


# ── rules ────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("kw", [
    dict(), dict(tickers=["not a ticker!"]), dict(keywords=["ai"]),
    dict(tickers=["NVDA"], mode="all"), dict(tickers=["NVDA"], mode="sometimes"),
    dict(tickers=[f"T{i}" for i in range(11)]),
])
def test_invalid_rules_are_refused(kw):
    with pytest.raises(PredicateRegistrationError):
        nm.register_predicate_for_user("u1", **kw)


def test_same_rule_is_one_predicate_and_the_cap_holds(monkeypatch):
    a = nm.register_predicate_for_user("u1", tickers=["nvda"], keywords=["Guidance"])
    b = nm.register_predicate_for_user("u1", tickers=["NVDA"], keywords=["guidance "])
    assert a == b
    monkeypatch.setattr(nm, "MAX_RULES_PER_USER", 2)
    nm.register_predicate_for_user("u1", keywords=["halted"])
    with pytest.raises(PredicateRegistrationError):
        nm.register_predicate_for_user("u1", keywords=["merger"])


@pytest.mark.parametrize("params,headline,hit", [
    ({"tickers": ["NVDA"], "keywords": [], "mode": "any"}, H("SYNTHETIC x", ["NVDA"]), True),
    ({"tickers": ["NVDA"], "keywords": [], "mode": "any"}, H("SYNTHETIC NVDA mentioned", []), False),
    ({"tickers": [], "keywords": ["halt"], "mode": "any"}, H("SYNTHETIC: trading HALTED"), True),
    ({"tickers": [], "keywords": ["halt"], "mode": "any"}, H("SYNTHETIC: asphalt prices"), False),
    ({"tickers": [], "keywords": ["price target"], "mode": "any"}, H("SYNTHETIC: raises price  targets"), True),
    ({"tickers": ["NVDA"], "keywords": ["guidance"], "mode": "all"}, H("SYNTHETIC guidance", ["AMD"]), False),
    ({"tickers": ["NVDA"], "keywords": ["guidance"], "mode": "all"}, H("SYNTHETIC guidance", ["NVDA"]), True),
])
def test_matching_rules(params, headline, hit):
    assert (nm.match(params, headline) is not None) is hit


# ── firing ───────────────────────────────────────────────────────────────────

def test_one_alert_per_member_per_headline_even_with_two_matching_rules(store):
    nm.register_predicate_for_user("u1", tickers=["NVDA"])
    nm.register_predicate_for_user("u1", keywords=["guidance"])
    nm.register_predicate_for_user("u2", keywords=["guidance"])
    out = nm.evaluate_headline(H("SYNTHETIC: Example raises guidance", ["NVDA"]))
    assert out["fired"] == 2
    (f,) = receipts.list_fires("u1", limit=10)
    assert f["trigger_type"] == "news-match" and f["fire_key"].startswith("news:")
    assert f["detail"]["matched_tickers"] == ["NVDA"] and f["detail"]["matched_keywords"] == ["guidance"]
    assert f["detail"]["tickers_provisional"] is True and len(f["detail"]["rules"]) == 2
    titles = sorted(s["title"] for s in store["sent"])
    assert titles == ['News: "guidance"', 'News: NVDA, "guidance"']
    assert {s["source"] for s in store["sent"]} == {"news_match"}


def test_the_same_headline_never_fires_twice(store):
    nm.register_predicate_for_user("u1", keywords=["halted"])
    h = H("SYNTHETIC: Example halted")
    assert nm.evaluate_headline(h)["fired"] == 1
    assert nm.evaluate_headline(h)["fired"] == 0
    assert len(store["sent"]) == 1


def test_a_headline_recovered_late_is_not_alerted(store):
    nm.register_predicate_for_user("u1", keywords=["halted"])
    out = nm.evaluate_headline(H("SYNTHETIC: Example halted", age_ms=nm.MAX_ALERT_DELAY_MS + 1))
    assert out["outcome"] == "stale" and store["sent"] == []


def test_dark_does_nothing(store, monkeypatch):
    nm.register_predicate_for_user("u1", keywords=["halted"])
    monkeypatch.setenv(nm.FLAG, "0")
    assert nm.evaluate_headline(H("SYNTHETIC halted"))["outcome"] == "disabled"
    nm.on_headline(H("SYNTHETIC halted"))
    assert store["sent"] == []


def test_suspended_rules_do_not_fire(store):
    pid = nm.register_predicate_for_user("u1", keywords=["halted"])
    assert predicates.suspend_predicate(pid, "u1")
    assert nm.evaluate_headline(H("SYNTHETIC halted"))["fired"] == 0


def test_the_bell_reconstructs_a_fire_from_its_frozen_detail(store):
    nm.register_predicate_for_user("u1", tickers=["NVDA"])
    nm.evaluate_headline(H("SYNTHETIC: words as sent", ["NVDA"]))
    (f,) = receipts.list_fires("u1", limit=10)
    shape = nm.alert_shape_for_fire(f)
    assert shape["type"] == "news_match" and shape["message"] == "SYNTHETIC: words as sent"
    assert shape["data"]["research_url"] == "/today?hub=NVDA" and shape["data"]["source"] == "news_match"
    from api.services import alerts as feed
    assert any(a["id"] == shape["id"] for a in feed._s7_durable_alerts("u1", 10))


def test_the_pipeline_hook_runs_off_the_writer_thread(store):
    import threading
    seen = []
    orig = nm.evaluate_headline

    def spy(h, now_ms=None):
        seen.append(threading.current_thread().name)
        return orig(h, now_ms)
    nm.register_predicate_for_user("u1", keywords=["halted"])
    nm.evaluate_headline = spy
    try:
        nm.on_headline(H("SYNTHETIC halted"))
        nm._POOL.submit(lambda: None).result(timeout=5)
    finally:
        nm.evaluate_headline = orig
    assert seen and seen[0].startswith("news-match")


def test_cooldown_is_published():
    from api.services.alert_taxonomy import cooldowns
    c = cooldowns.published_cooldown("news-match")
    assert c["rearm_grain"] == "headline" and c["check_every_minutes"] is None


# ── the route ────────────────────────────────────────────────────────────────

async def test_the_route_is_every_members_own_and_dark_aware(monkeypatch):
    from api.routers import alert_taxonomy as r
    app = FastAPI()
    app.include_router(r.router)

    async def call(user, method="post", json=None, path=""):
        app.dependency_overrides.clear()
        if user:
            app.dependency_overrides[auth_middleware.get_current_user] = lambda: user
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
            return await getattr(c, method)("/api/alerts/taxonomy/news-match" + path,
                                            **({"json": json} if json is not None else {}))
    body = {"keywords": ["halted"]}
    assert (await call(None, json=body)).status_code == 401
    m, other = {"id": "m", "role": "user"}, {"id": "o", "role": "user"}
    ok = await call(m, json=body)
    assert ok.status_code == 200 and ok.json()["predicate_id"]
    assert (await call(m, json={"keywords": ["x"]})).status_code == 400
    listed = (await call(m, method="get")).json()
    assert [p["params"]["keywords"] for p in listed["predicates"]] == [["halted"]]
    assert listed["limits"] == {"rules": nm.MAX_RULES_PER_USER, "tickers": nm.MAX_TICKERS,
                                "keywords": nm.MAX_KEYWORDS, "tweets": False, "per_hour": None}
    assert listed["cooldown"]["checking"] is True
    # another member neither sees it nor can remove it
    pid = "/" + ok.json()["predicate_id"]
    assert (await call(other, method="get")).json()["predicates"] == []
    assert (await call(other, method="delete", path=pid)).status_code == 404
    assert (await call(m, method="delete", path=pid)).json()["suspended"] is True
    assert (await call(m, method="get")).json()["predicates"] == []
    monkeypatch.setenv("ALERT_QUEUE_CAPS_ENABLED", "1")
    monkeypatch.setenv(nm.TWEETS_FLAG, "1")
    limits = (await call(m, method="get")).json()["limits"]
    assert limits["per_hour"] == 12 and limits["tweets"] is True
    assert (await call(m, json={**body, "tweets": False})).status_code == 200
    assert (await call(m, method="get")).json()["predicates"][0]["params"]["tweets"] is False
    monkeypatch.setenv(nm.FLAG, "0")
    assert (await call(m, json=body)).status_code == 404


# ── what leaves UCT ──────────────────────────────────────────────────────────

WORDS = "SYNTHETIC: Example raises guidance after a strong quarter"


def test_the_headlines_words_stay_in_the_bell(store):
    """The bell quotes the headline; the outside channels get UCT's own sentence."""
    nm.register_predicate_for_user("u1", tickers=["NVDA"], keywords=["guidance"])
    nm.evaluate_headline(H(WORDS, ["NVDA"]))
    (s,) = store["sent"]
    assert s["message"] == WORDS
    assert s["outside_message"].startswith('A new headline names NVDA and contains "guidance".')
    assert "SYNTHETIC" not in s["outside_message"] and "strong quarter" not in s["outside_message"]


def test_the_real_email_push_and_webhook_carry_our_words_only(monkeypatch, tmp_path):
    _feed_fixture(monkeypatch, tmp_path)
    from api.services.alert_taxonomy import outbound_webhooks as wh
    mails, pushes, hooks = [], [], []
    monkeypatch.setattr(_wls_mod, "_get_user_email", lambda uid: "member@example.com")
    monkeypatch.setattr(_wls_mod, "send_email", lambda to, subject, html, *a, **k: mails.append((subject, html)) or True)
    monkeypatch.setattr(_wls_mod, "_push_channel", lambda uid, title, message, url, **k: pushes.append((title, message)))
    monkeypatch.setattr(wh, "enqueue_fire", lambda uid, fire, **k: hooks.append(fire) or [])
    nm.register_predicate_for_user("u1", tickers=["AMD"])
    assert nm.evaluate_headline(H(WORDS, ["AMD"]))["fired"] == 1
    assert len(mails) == len(pushes) == len(hooks) == 1
    for text in (*mails[0], *pushes[0], hooks[0]["title"], hooks[0]["message"]):
        assert "strong quarter" not in text
    assert "A new headline names AMD." in mails[0][1] and "My news alerts" in mails[0][1]


def test_every_other_alert_keeps_its_message_everywhere(monkeypatch, tmp_path):
    _feed_fixture(monkeypatch, tmp_path)
    mails = []
    monkeypatch.setattr(_wls_mod, "_get_user_email", lambda uid: "member@example.com")
    monkeypatch.setattr(_wls_mod, "send_email", lambda to, subject, html, *a, **k: mails.append(html) or True)
    monkeypatch.setattr(_wls_mod, "_push_channel", lambda *a, **k: None)
    _wls_mod.deliver_alert_payload(user_id="u1", sym="AMD", title="T", message="the message itself", source="list_alert")
    assert "the message itself" in mails[0]


# ── the member's feed (filing-watch parity steps 2 and 3) ─────────────────────

from api.services import watchlist_alert_service as _wls_mod  # noqa: E402
_REAL_PAYLOAD = _wls_mod.deliver_alert_payload


def _feed_fixture(monkeypatch, tmp_path):
    """Real delivery into the real in-app feed (temp stores)."""
    from api.services import alert_durability, auth_db
    from api.services import alerts as alerts_svc
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setattr(alert_durability, "_DB_PATH", str(tmp_path / "auth.db"))
    auth_db.init_db()
    alert_durability.init_schema()
    monkeypatch.setattr(delivery.watchlist_alert_service, "deliver_alert_payload", _REAL_PAYLOAD)
    monkeypatch.setattr(_wls_mod, "_get_user_email", lambda uid: None)
    return alerts_svc


def _fire_one():
    nm.register_predicate_for_user("u1", tickers=["NVDA"])
    assert nm.evaluate_headline(H("SYNTHETIC: feed parity headline", ["NVDA"]))["fired"] == 1


def test_the_feed_carries_ONE_copy_while_both_stores_hold_the_fire(monkeypatch, tmp_path):
    alerts_svc = _feed_fixture(monkeypatch, tmp_path)
    _fire_one()
    feed = [a for a in alerts_svc.get_alerts(limit=50, user_id="u1") if "NVDA" in a.get("title", "")]
    assert len(feed) == 1, feed


def test_the_durable_reconstruction_takes_over_when_the_ephemeral_copy_is_gone(monkeypatch, tmp_path):
    alerts_svc = _feed_fixture(monkeypatch, tmp_path)
    _fire_one()
    alerts_svc.cache.set(alerts_svc._user_key("u1"), [], ttl=60)       # the ephemeral copy expires
    monkeypatch.setattr("api.services.alert_durability.list_durable_alerts", lambda *a, **k: [])
    feed = [a for a in alerts_svc.get_alerts(limit=50, user_id="u1")
            if str(a.get("id", "")).startswith(alerts_svc._S7_FIRE_PREFIX)]
    assert len(feed) == 1
    assert feed[0]["title"] == "News: NVDA" and feed[0]["data"]["source"] == "news_match"


# ── my watchlists, and tweets ────────────────────────────────────────────────

@pytest.fixture
def follows(monkeypatch):
    from api.services import member_interest
    lists = {"u1": {"NVDA", "BRK.B"}, "u2": {"AMD"}}
    monkeypatch.setattr(member_interest, "own_list_symbols_by_user",
                        lambda ids: {u: lists[u] for u in ids if u in lists})
    monkeypatch.setenv(nm.TWEETS_FLAG, "1")
    nm._SEEN.clear()
    return lists


def T(text="SYNTHETIC tweet", tid="1", age_s=5, **kw):
    return {"id": tid, "author_handle": "acct", "text": text, "created_at": int(time.time()) - age_s,
            "url": f"https://x.com/acct/status/{tid}", "is_retweet": 0, **kw}


def _tweet(store, *a, tickers=("NVDA",), primary=None, **kw):
    nm.on_tweet(T(*a, **kw), tickers, primary)
    nm._POOL.submit(lambda: None).result(timeout=10)
    return [s["user_id"] for s in store["sent"]]


def test_an_older_rule_keeps_its_identity():
    plain = nm.clean_params(["NVDA"], None)
    assert "watchlists" not in plain
    assert nm.rule_id(plain) != nm.rule_id(nm.clean_params(["NVDA"], None, watchlists=True))


def test_an_alert_can_be_headlines_only(store, follows):
    plain, only = nm.clean_params(["NVDA"], None), nm.clean_params(["NVDA"], None, tweets=False)
    assert "tweets" not in plain and only["tweets"] is False and nm.rule_id(plain) != nm.rule_id(only)
    nm.register_predicate_for_user("u1", tickers=["NVDA"], tweets=False)
    assert _tweet(store) == []
    nm.evaluate_headline(H("SYNTHETIC NVDA", ["NVDA"]))
    assert [s["user_id"] for s in store["sent"]] == ["u1"]


def test_a_tweets_email_and_push_say_what_it_is_and_the_phone_apps_get_nothing(monkeypatch, tmp_path, follows):
    """Posts from X are not shown in the phone apps (app/src/lib/xPosts.js): no notice and no icon count there."""
    _feed_fixture(monkeypatch, tmp_path)
    from api.services import app_push, push_fanout
    mails, sent = [], []
    monkeypatch.setattr(_wls_mod, "_get_user_email", lambda uid: "member@example.com")
    monkeypatch.setattr(_wls_mod, "send_email", lambda to, subject, html, *a, **k: mails.append(html) or True)
    monkeypatch.setattr(push_fanout, "dispatch", lambda uid, title, body, **k: sent.append((body, k.get("phones", True))))
    nm.register_predicate_for_user("u9", tickers=["AMD"])
    nm.on_tweet(T("SYNTHETIC tweet words", tid="77"), ("AMD",), None)
    nm._POOL.submit(lambda: None).result(timeout=10)
    assert "A new post on X names AMD." in mails[0] and "SYNTHETIC" not in mails[0] and "it is in your alert bell." in mails[0]
    assert len(sent) == 1 and sent[0][1] is False and "SYNTHETIC" not in sent[0][0]
    assert app_push.unread_alert_count("u9") == 0
    nm.evaluate_headline(H("SYNTHETIC AMD headline", ["AMD"]))
    assert sent[1][1] is True and app_push.unread_alert_count("u9") == 1


def test_a_watchlist_rule_fires_for_the_members_own_stocks_only(store, follows):
    for u in ("u1", "u2"):
        nm.register_predicate_for_user(u, watchlists=True)
    assert nm.evaluate_headline(H("SYNTHETIC x", ["NVDA"]))["fired"] == 1
    assert [s["user_id"] for s in store["sent"]] == ["u1"]
    follows["u2"].add("NVDA")                                 # added after the rule: counts at once
    assert nm.evaluate_headline(H("SYNTHETIC y", ["NVDA"], eid="b"))["fired"] == 2


def test_unreadable_watchlists_silence_only_the_rules_that_need_them(store, follows, monkeypatch):
    from api.services import member_interest
    nm.register_predicate_for_user("u1", watchlists=True)
    nm.register_predicate_for_user("u2", tickers=["NVDA"])
    monkeypatch.setattr(member_interest, "own_list_symbols_by_user", lambda ids: 1 / 0)
    assert nm.evaluate_headline(H("SYNTHETIC x", ["NVDA"]))["fired"] == 1
    assert [s["user_id"] for s in store["sent"]] == ["u2"]


def test_a_followed_stocks_tweet_alerts_once_and_names_its_author(store, follows):
    nm.register_predicate_for_user("u1", watchlists=True)
    assert _tweet(store, "SYNTHETIC deal") == ["u1"]
    assert _tweet(store, "SYNTHETIC deal") == ["u1"]           # the poller reads it again
    nm._SEEN.clear()
    assert _tweet(store, "SYNTHETIC deal") == ["u1"]           # and after a restart
    shape = nm.alert_shape_for_fire(receipts.list_fires("u1")[0])
    assert shape["title"] == "Tweet: NVDA" and shape["message"] == "@acct: SYNTHETIC deal"
    assert shape["data"]["tweet_url"] == "https://x.com/acct/status/1"


def test_class_shares_match_however_they_are_written(store, follows):
    nm.register_predicate_for_user("u1", watchlists=True)
    assert _tweet(store, tickers=("BRK.B",), primary={"BRK.B": True}) == ["u1"]


@pytest.mark.parametrize("kw", [
    dict(is_retweet=1), dict(age_s=nm.MAX_ALERT_DELAY_MS // 1000 + 60), dict(created_at=None),
    dict(tickers=("NVDA", "AMD", "TSLA", "META")), dict(primary={"NVDA": False, "AMD": True}, tickers=("NVDA", "AMD")),
])
def test_tweets_that_never_alert(store, follows, kw):
    nm.register_predicate_for_user("u1", watchlists=True)
    assert _tweet(store, **kw) == []


def test_one_story_is_one_alert_but_a_second_stock_still_alerts(store, follows):
    follows["u1"].add("AMD")
    nm.register_predicate_for_user("u1", watchlists=True)
    nm.evaluate_headline(H("SYNTHETIC deal", ["NVDA"]))
    assert _tweet(store, "SYNTHETIC same deal") == ["u1"]                              # the headline's alert only
    assert _tweet(store, "SYNTHETIC other", tid="2", tickers=("AMD",)) == ["u1", "u1"]


@pytest.mark.parametrize("flag", [nm.FLAG, nm.TWEETS_FLAG])
def test_tweets_need_both_switches(store, follows, monkeypatch, flag):
    nm.register_predicate_for_user("u1", watchlists=True)
    monkeypatch.delenv(flag)
    assert _tweet(store) == [] and not nm._SEEN


def test_the_poller_hands_over_each_stored_tweet_and_a_fault_never_costs_it(monkeypatch):
    from api.services import tweet_poller as tp
    seen, kept = [], []
    monkeypatch.setattr(tp.tweet_store, "upsert_tweet", lambda t, *a: kept.append(t["id"]))
    monkeypatch.setattr(nm, "on_tweet", lambda t, tick, prim: seen.append((t["id"], set(tick), prim)))
    tp._store_tweets("acct", [T("$NVDA SYNTHETIC")], None)
    assert seen == [("1", {"NVDA"}, {"NVDA": True})]
    monkeypatch.setattr(nm, "on_tweet", lambda *a: 1 / 0)
    assert tp._store_tweets("acct", [T("$NVDA SYNTHETIC", tid="2")], None)[0] == 1 and kept == ["1", "2"]
