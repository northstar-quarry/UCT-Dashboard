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
    monkeypatch.setattr(ss, "_FILE", None)
    monkeypatch.setattr(ss, "_engine_may_pay", lambda: True)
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


@pytest.fixture
def popular(asked, store, monkeypatch):
    monkeypatch.setattr(ss, "_member_asks", ["", 0])
    monkeypatch.delenv("X_POPULAR_POSTS_ENABLED", raising=False)
    return asked


def test_a_member_sees_only_posts_with_an_audience_and_agreement(popular):
    popular[1]["why"] = [_t(1, "$HTZ squeeze"), _t(2, "$HTZ is my best idea", followers=4999), _t(3, "$HTZ meh post here", likes=14),
                         _t(4, "5-hour limited-time share!!! $HTZ", likes=900)]
    got = ss.popular("htz")
    assert got["state"] == "ok" and [p["id"] for p in got["posts"]] == ["1"]
    assert set(got["posts"][0]) <= {"id", "author_handle", "author_name", "author_followers", "text", "url", "created_at",
                                    "like_count", "retweet_count"}


def test_the_engine_and_every_member_share_one_paid_search(popular):
    ss.posts_about("HTZ")
    ss.popular("HTZ"); ss.popular("HTZ")
    assert len(popular[0]) == 1 and ss._member_asks[1] == 0


def test_the_daily_limit_stops_new_stocks_not_ones_already_read(popular, monkeypatch):
    monkeypatch.setattr(ss, "MEMBER_ASKS_A_DAY", 1)
    assert [ss.popular(s)["state"] for s in ("HTZ", "NVDA", "HTZ")] == ["ok", "limit", "ok"]
    monkeypatch.setattr(ss.time, "time", lambda t=ss.time.time(): t + 86400)
    assert ss.popular("NVDA")["state"] == "ok"


def test_a_failure_or_a_switch_is_never_no_posts(popular, monkeypatch):
    monkeypatch.setattr(tio, "search_tweets", lambda **k: (_ for _ in ()).throw(tio.TwitterApiTransientError("x")))
    assert ss.popular("HTZ") == {"state": "failed", "posts": []}
    monkeypatch.setenv("X_POPULAR_POSTS_ENABLED", "0")
    assert ss.popular("HTZ") == {"state": "off", "posts": []}


def test_a_dual_class_stock_is_asked_the_way_x_writes_it(popular):
    ss.popular("BRK-B")
    assert popular[0][0][0].startswith("$BRK.B ")


def test_small_accounts_are_not_suggested(store):
    for i, sym in enumerate(["AAA", "BBB", "CCC"]):
        store.record_found_authors([_found(i, "Tiny", followers=900)], sym)
    assert store.suggested_accounts() == []


def _release(monkeypatch):
    """What a new release starts with: empty memory, the same volume."""
    monkeypatch.setattr(ss, "_cache", {})
    monkeypatch.setattr(ss, "_member_asks", ["", 0])
    monkeypatch.setattr(ss, "_file_read", False)


def test_a_release_does_not_buy_the_same_searches_again(popular, monkeypatch, tmp_path):
    calls, answers = popular
    answers["why"] = [{**_t(1, "$HTZ squeeze"), "raw_json": "x" * 8000}]
    monkeypatch.setattr(ss, "_FILE", str(tmp_path / "answers.json"))
    _release(monkeypatch)
    ss.popular("HTZ")
    _release(monkeypatch)
    assert ss.popular("HTZ")["posts"][0]["id"] == "1" and ss.posts_about("HTZ")[0]["id"] == "1"
    assert len(calls) == 1 and ss._member_asks[1] == 1                    # the day's count survives as well
    assert (tmp_path / "answers.json").stat().st_size < 1000
    _release(monkeypatch)
    monkeypatch.setattr(ss.time, "time", lambda t=ss.time.time(): t + ss.CACHE_S + 5)
    ss.popular("HTZ")
    assert len(calls) == 2                                                  # an old answer is not today's


def test_a_damaged_file_costs_a_search_not_the_answer(popular, monkeypatch, tmp_path):
    (tmp_path / "answers.json").write_text("{not json", encoding="utf-8")
    monkeypatch.setattr(ss, "_FILE", str(tmp_path / "answers.json"))
    _release(monkeypatch)
    assert ss.popular("HTZ")["state"] == "ok" and len(popular[0]) == 1


def test_the_engine_stops_paying_before_a_member_does(popular, monkeypatch):
    popular[1].update(deal=[_t(1, "$HTZ in talks to be acquired", 9)], why=[_t(2, "$HTZ squeeze")])
    monkeypatch.setattr(ss, "_engine_may_pay", lambda: False)
    with pytest.raises(tio.TwitterApiPaymentRequired):
        ss.posts_about("HTZ")
    assert [t["id"] for t in ss.posts_about("HTZ", 9.0)] == ["1"]        # a jumping stock is still asked about deals
    assert ss.popular("HTZ")["state"] == "ok"
    assert [t["id"] for t in ss.posts_about("HTZ")] == ["2"]              # and the engine reads what the member paid for


@pytest.mark.parametrize("spent, pays", [(0.49, True), (0.5, False), (0.71, False)])
def test_the_engines_part_is_half_of_the_days_limit(monkeypatch, spent, pays):
    from api.services import socialdata
    monkeypatch.undo()

    class Budget:
        limit = 1.0

        def spent(self):
            return spent
    monkeypatch.setattr(socialdata, "BUDGET", Budget())
    assert ss._engine_may_pay() is pays
    assert ss.ENGINE_SHARE < socialdata.BACKGROUND_SHARE


def test_our_own_limit_is_told_as_a_limit(popular, monkeypatch):
    monkeypatch.setattr(tio, "search_tweets", lambda **k: (_ for _ in ()).throw(
        tio.TwitterApiPaymentRequired("out of credits: daily_cap: our own limit of $1.00 a day is reached")))
    assert ss.popular("HTZ") == {"state": "limit", "posts": []}


def test_a_share_class_is_matched_by_its_whole_symbol():
    """The shared cashtag grammar reads $BRK.B as BRK, so the class letter is checked on the text itself."""
    posts = [_t(1, "$BRK.B buys more", 9), _t(2, "$brk.b adds to its stake", 8, author="A2"), _t(3, "$BRK.A splits", 7, author="A3")]
    assert ss.keep(posts, "BRK.B") == posts[:2]
    assert ss.keep([_t(4, "$BRK.B buys more")], "BRK.A") == []
