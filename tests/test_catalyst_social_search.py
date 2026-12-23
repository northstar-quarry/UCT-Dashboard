"""What the catalyst engine reads off X about a moving stock (2026-12-22): the story, not the spam."""
import time

import pytest

from api.services import twitterapi_io as tio
from api.services.catalyst import engine, social_search as ss


def _t(id_, text, likes=20, author=None, followers=5000, rts=0):
    return {"id": str(id_), "text": text, "like_count": likes, "retweet_count": rts, "author_handle": author or f"a{id_}",
            "author_followers": followers, "is_retweet": 0, "url": f"https://x.com/i/{id_}", "created_at": 1}


@pytest.fixture(autouse=True)
def _fresh(monkeypatch):
    monkeypatch.setattr(ss, "_cache", {})
    monkeypatch.setenv("SOCIALDATA_API_KEY", "k")
    monkeypatch.setenv("SOCIALDATA_PIECES", "search")
    monkeypatch.setenv("CATALYST_TWITTER_SEARCH_ENABLED", "1")


@pytest.fixture
def asked(monkeypatch):
    calls, answers = [], {}

    def search(query, since_unix=None, query_type="Latest", max_results=20):
        calls.append((query, query_type))
        return answers.get("deal" if "buyout" in query else "why", [])
    monkeypatch.setattr(tio, "search_tweets", search)
    calls_answers = (calls, answers)
    return calls_answers


@pytest.mark.parametrize("post", [
    _t(1, "5-hour limited-time share!!! strategic partnership $IONQ"),
    _t(2, "$NBIS $LUNR $WULF $IONQ all up"),
    _t(3, "Quantum is hot today"),
    _t(4, "$IONQ to the moon", likes=1),
    _t(5, "$IONQ files resale", followers=20),
    _t(6, "$IONQ alerts, join my telegram"),
])
def test_spam_lists_and_unread_posts_are_dropped(post):
    assert ss.keep([post], "IONQ") == []


def test_the_most_reacted_to_post_leads_and_no_author_or_wording_repeats():
    got = ss.keep([_t(1, "$IONQ filing https://t.co/a", 10), _t(2, "$IONQ filing https://t.co/b", 9),
                   _t(3, "$IonQ registers 3.45M shares", 5, rts=40), _t(4, "$IONQ again", 6, author="A3")], "IONQ")
    assert [t["id"] for t in got] == ["3", "1"]
    assert len(ss.keep([_t(i, f"$IONQ post {i}") for i in range(30)], "IONQ")) == ss.KEEP


def test_only_a_jumping_stock_is_asked_about_deals_and_those_lead(asked):
    calls, answers = asked
    answers.update(deal=[_t(1, "$HTZ in talks to be acquired", 2)], why=[_t(2, "$HTZ squeeze", 90), _t(1, "$HTZ in talks to be acquired", 9)])
    assert [t["id"] for t in ss.posts_about("HTZ", 8.0)] == ["1", "2"]
    assert len(calls) == 2 and all(kind == "Top" for _, kind in calls)
    for gap in (None, 7.9, -30.0):
        ss._cache.clear(); calls.clear()
        ss.posts_about("HTZ", gap)
        assert len(calls) == 1 and "buyout" not in calls[0][0]


def test_a_stock_is_bought_once_per_window_and_a_failure_is_not_remembered(asked, monkeypatch):
    calls, answers = asked
    ss.posts_about("HTZ"); ss.posts_about("HTZ")
    assert len(calls) == 1
    monkeypatch.setattr(ss.time, "time", lambda t=ss.time.time(): t + ss.CACHE_S + 5)
    ss.posts_about("HTZ")
    assert len(calls) == 2
    ss._cache.clear()
    monkeypatch.setattr(tio, "search_tweets", lambda **k: (_ for _ in ()).throw(tio.TwitterApiTransientError("x")))
    with pytest.raises(tio.TwitterApiTransientError):
        ss.posts_about("HTZ")
    assert not ss._cache


def test_the_engine_reads_it_and_one_failing_stock_does_not_stop_the_next(monkeypatch):
    def posts(ticker, gap_pct=None):
        if ticker == "BAD":
            raise tio.TwitterApiPaymentRequired("cap")
        return [_t(7, f"${ticker} buyout talks")]
    monkeypatch.setattr(ss, "posts_about", posts)
    rows = [{"ticker": "BAD", "gap_pct": 12.0}, {"ticker": "HTZ", "gap_pct": 12.0}]
    engine._enrich_with_twitter_search(rows)
    assert "tweets" not in rows[0] and rows[1]["tweets"][0]["via"] == "search" and rows[1]["tweet_mention_count"] == 1


def _found(i, handle, followers=5000, at=None):
    return {"id": str(i), "author_handle": handle, "author_followers": followers, "like_count": 4, "retweet_count": 3,
            "created_at": int(time.time()) if at is None else at, "text": "never stored"}


@pytest.fixture
def store(monkeypatch, tmp_path):
    from api.services import tweet_store
    monkeypatch.setattr(tweet_store, "_DB_PATH", str(tmp_path / "t.db"))
    tweet_store._init_db()
    return tweet_store


def test_an_account_is_suggested_once_it_explained_three_stocks(store):
    store.add_account("Followed")
    for i, (h, sym) in enumerate([("Scout", "AAA"), ("scout", "BBB"), ("Scout", "CCC"), ("Scout", "CCC"),
                                  ("Fan", "AAA"), ("Fan", "AAA"), ("Fan", "BBB"),
                                  ("followed", "AAA"), ("followed", "BBB"), ("followed", "CCC")]):
        store.record_found_authors([_found(i, h)], sym)
    store.record_found_authors([_found(0, "Scout")], "ZZZ")              # the same post again, for another stock
    got = store.suggested_accounts()
    assert [(a["handle"].lower(), a["stocks"], a["posts"], a["avg_reactions"]) for a in got] == [("scout", 3, 4, 10)]
    assert set(got[0]["tickers"]) == {"AAA", "BBB", "CCC"}


def test_old_finds_stop_counting_and_are_deleted(store):
    old = int(time.time()) - 31 * 86400
    for i, sym in enumerate(["AAA", "BBB", "CCC"]):
        store.record_found_authors([_found(i, "Scout", at=old)], sym)
    assert store.suggested_accounts() == [] and store.delete_found_authors_older_than(30) == 3


def test_a_search_records_its_useful_authors_and_a_store_fault_does_not_cost_the_answer(asked, store, monkeypatch):
    asked[1]["why"] = [_t(1, "$HTZ squeeze"), _t(2, "$HTZ to the moon", likes=1)]       # the second is not kept
    ss.posts_about("HTZ")
    import contextlib
    with contextlib.closing(store._connect()) as c:
        n = c.execute("SELECT COUNT(*) FROM tweet_found_authors WHERE ticker = 'HTZ'").fetchone()[0]
    ss._cache.clear()
    monkeypatch.setattr(store, "record_found_authors", lambda *a: 1 / 0)
    assert len(ss.posts_about("HTZ")) == n == 1
