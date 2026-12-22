"""What the catalyst engine reads off X about a moving stock (2026-12-22): the story, not the spam."""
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
