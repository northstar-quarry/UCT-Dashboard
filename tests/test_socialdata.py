"""socialdata.py: SocialData answering in TwitterAPI.io's shape. No network: `_call` is stubbed."""
import json
import urllib.error

import pytest

try:
    from api.services import socialdata as sd          # uct-dashboard
except ImportError:
    import socialdata as sd

VERSION = "2026-12-23.1"                               # the same file ships in four repos: edit all four together


def raw(tid="1734810168053956719", text="$NVDA beats", user="DeItaone", **more):
    return {"id_str": tid, "text": None, "full_text": text, "tweet_created_at": "2026-12-21T14:30:05.000000Z",
            "user": {"id_str": "7", "screen_name": user, "name": "Walter",
                     "profile_image_url_https": "https://pbs.twimg.com/profile_images/1/a_normal.jpg"},
            "favorite_count": 5, "reply_count": 2, "retweet_count": 3, "in_reply_to_status_id_str": None,
            "retweeted_status": None, "quoted_status": None, **more}


@pytest.fixture
def calls(monkeypatch):
    monkeypatch.setenv(sd.KEY_ENV, "secret-key")
    monkeypatch.delenv(sd.OFF_ENV, raising=False)
    monkeypatch.setattr(sd, "BUDGET", sd.Budget(1.0))
    log, answers = [], []

    def call(method, path, params, body, timeout):
        log.append((method, path, params, body))
        return answers.pop(0) if answers else sd.Response(200, {"tweets": [], "next_cursor": None})

    monkeypatch.setattr(sd, "_call", call)
    return log, answers


def test_version():
    assert sd.VERSION == VERSION


def test_a_search_keeps_the_query_and_returns_the_old_shape(calls):
    log, answers = calls
    answers.append(sd.Response(200, {"tweets": [raw()], "next_cursor": "c2"}))
    q = "(from:DeItaone OR from:Benzinga) -filter:replies include:nativeretweets since_id:12"
    body = sd.get("/twitter/tweet/advanced_search", {"query": q, "queryType": "Latest", "cursor": "c1"}).json()
    assert log == [("GET", "/twitter/search", {"query": q, "type": "Latest", "cursor": "c1"}, None)]
    t = body["tweets"][0]
    assert (t["id"], t["text"], t["createdAt"]) == ("1734810168053956719", "$NVDA beats", "Mon Dec 21 14:30:05 +0000 2026")
    assert t["author"]["userName"] == "DeItaone" and t["author"]["profilePicture"].endswith("a_normal.jpg")
    assert t["url"] == "https://x.com/DeItaone/status/1734810168053956719"
    assert (t["likeCount"], t["replyCount"], t["retweetCount"]) == (5, 2, 3)
    assert body["has_next_page"] is True and body["next_cursor"] == "c2"


def test_an_empty_page_never_asks_for_another(calls):
    _, answers = calls
    answers.append(sd.Response(200, {"tweets": [], "next_cursor": "more"}))
    assert sd.get("/twitter/tweet/advanced_search", {"query": "x"}).json()["has_next_page"] is False


def test_a_200_without_a_tweets_list_is_a_failure_not_nothing_new(calls):
    _, answers = calls
    answers.append(sd.Response(200, {"message": "try later"}))
    assert sd.get("/twitter/tweet/advanced_search", {"query": "x"}).status_code == 502
    answers.append(sd.Response(200, {"message": "try later"}))
    assert sd.get("/twitter/tweets", {"tweet_ids": "1"}).status_code == 502


def test_last_tweets_is_a_search_that_honours_since_id(calls):
    log, _ = calls
    sd.get("/twitter/user/last_tweets", {"userName": "@DeItaone", "since_id": "99"})
    assert log[0][2]["query"] == "from:DeItaone -filter:replies include:nativeretweets since_id:99"


def test_lookup_by_ids_posts_numbers_and_refuses_junk(calls):
    log, answers = calls
    answers.append(sd.Response(200, [raw("10")]))
    body = sd.get("/twitter/tweets", {"tweet_ids": "10,20"}).json()
    assert log[0] == ("POST", "/twitter/tweets-by-ids", None, {"ids": [10, 20]})
    assert [t["id"] for t in body["tweets"]] == ["10"] and body["status"] == "success"
    assert sd.get("/twitter/tweets", {"tweet_ids": "10,abc"}).status_code == 422
    assert sd.get("/twitter/tweets", {"tweet_ids": ",".join(map(str, range(101)))}).status_code == 422
    assert len(log) == 1


def test_profile(calls):
    log, answers = calls
    answers.append(sd.Response(200, raw()["user"]))
    assert sd.get("/twitter/user/info", {"userName": "DeItaone"}).json()["data"]["profilePicture"].endswith("a_normal.jpg")
    assert log[0][1] == "/twitter/user/DeItaone"


def test_a_retweet_carries_the_whole_original(calls):
    original = raw("5", "the whole long original text", "CNBC")
    t = sd.tweet(raw("6", "RT @CNBC: the whole lo…", retweeted_status=original))
    assert t["text"] == "RT @CNBC: the whole long original text" and t["isRetweet"] is True
    assert t["retweeted_tweet"]["id"] == "5"
    assert sd.tweet(raw())["retweeted_tweet"] is None and sd.tweet(raw())["isRetweet"] is False


def test_images_survive_an_8000_character_cut():
    media = [{"media_url_https": "https://pbs.twimg.com/media/ABC.jpg", "type": "photo"}]
    t = sd.tweet(raw(extended_entities={"media": media}, quoted_status=raw("9", "q" * 9000)))
    assert "https://pbs.twimg.com/media/ABC.jpg" in json.dumps(t)[:8000]


def test_no_key_and_the_off_switch(monkeypatch, calls):
    log, _ = calls
    assert sd.enabled()
    monkeypatch.setenv(sd.OFF_ENV, "1")
    assert not sd.enabled()
    monkeypatch.delenv(sd.OFF_ENV)
    monkeypatch.setenv(sd.KEY_ENV, " ")
    assert not sd.enabled() and sd.get("/twitter/tweets", {"tweet_ids": "1"}).status_code == 401 and log == []


def test_the_budget_counts_tweets_and_only_the_fourth_empty_answer_in_a_minute():
    b, t0 = sd.Budget(1.0), 1_797_900_000.0
    assert b.note(20, t0) == pytest.approx(0.004)
    assert [b.note(0, t0 + i) for i in range(4)] == [0, 0, 0, sd.USD_PER_ITEM]
    assert b.note(0, t0 + 120) == 0


def test_background_work_stops_before_headlines_and_the_day_resets():
    b, t0 = sd.Budget(1.0), 1_797_900_000.0
    b.note(3600, t0)                                   # $0.72
    assert not b.allows(True, t0) and b.allows(False, t0)
    b.note(1500, t0)                                   # $1.02
    assert not b.allows(False, t0)
    assert b.allows(True, t0 + 86_400)


def test_a_restart_keeps_the_days_spend(tmp_path):
    p, t0 = str(tmp_path / "spend.json"), 1_797_900_000.0
    sd.Budget(1.0, p).note(1000, t0)
    assert sd.Budget(1.0, p).spent(t0) == pytest.approx(0.2)
    assert sd.Budget(1.0, p).spent(t0 + 86_400) == 0


def test_at_the_cap_no_call_is_made_and_the_reason_is_ours(monkeypatch, calls):
    log, _ = calls
    monkeypatch.setattr(sd, "BUDGET", sd.Budget(0.0))
    r = sd.get("/twitter/tweet/advanced_search", {"query": "x"})
    assert r.status_code == 402 and log == [] and "our own" in sd.describe(r)
    assert "top it up" in sd.describe(sd.Response(402, None, "Insufficient balance"))


def test_the_balance_reads_dollars_or_nothing(calls):
    log, answers = calls
    answers += [sd.Response(200, {"balance_usd": "9.87"}), sd.Response(500, None, ""), sd.Response(200, {"message": "?"})]
    assert [sd.balance() for _ in range(3)] == [9.87, None, None] and log[0][1] == "/user/balance"


def test_a_pc_job_finds_the_key_in_an_env_file(monkeypatch, tmp_path):
    monkeypatch.setenv(sd.KEY_ENV, "")
    monkeypatch.delenv(sd.OFF_ENV, raising=False)
    (tmp_path / "a").write_text("OTHER=1\nSOCIALDATA_API_KEY=\n")
    (tmp_path / "b").write_text('SOCIALDATA_API_KEY = "k1"\n')
    assert not sd.load_env_key(str(tmp_path / "missing"), str(tmp_path / "a"))
    assert sd.load_env_key(str(tmp_path / "a"), str(tmp_path / "b")) and sd.key() == "k1"


@pytest.mark.parametrize("answer, want", [
    (sd.Response(404, None, "not found"), True), (sd.Response(200, raw("5")), False),
    (sd.Response(500, None, ""), None), (sd.Response(402, None, ""), None), (sd.Response(200, {"message": "?"}), None),
])
def test_only_a_404_for_the_tweet_itself_proves_it_is_gone(calls, answer, want):
    calls[1].append(answer)
    assert sd.is_gone("5") is want


def test_a_network_failure_is_an_oserror_and_never_shows_the_key(monkeypatch):
    monkeypatch.setenv(sd.KEY_ENV, "secret-key")
    monkeypatch.setattr(sd, "BUDGET", sd.Budget(1.0))

    def boom(req, timeout):
        assert req.get_header("Authorization") == "Bearer secret-key" and "secret-key" not in req.full_url
        raise urllib.error.URLError("refused secret-key")
    monkeypatch.setattr(sd.urllib.request, "urlopen", boom)
    with pytest.raises(OSError) as e:
        sd.get("/twitter/tweet/advanced_search", {"query": "x"})
    assert "secret-key" not in str(e.value)
    assert sd.is_gone("5") is None


def test_an_accounts_own_page_is_read_by_id_and_paid_for(calls, monkeypatch):
    log, answers = calls
    spent = []
    monkeypatch.setattr(sd.BUDGET, "note", spent.append)
    answers += [sd.Response(200, {"tweets": [raw(), raw()]}), sd.Response(200, {"message": "try later"}), sd.Response(500, None, "x")]
    assert len(sd.get("/twitter/user/timeline", {"userId": "77"}).json()["tweets"]) == 2 and spent == [2]
    assert log == [("GET", "/twitter/user/77/tweets", None, None)]
    assert [sd.get("/twitter/user/timeline", {"userId": "77"}).status_code for _ in range(2)] == [502, 500]
    assert sd.get("/twitter/user/timeline", {"userId": "../x"}).status_code == 422 and len(log) == 3
