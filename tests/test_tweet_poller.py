import contextlib
import os
import tempfile
import time
from unittest.mock import patch

import pytest

from api.services import tweet_store, tweet_poller, twitterapi_io


@pytest.fixture
def store(monkeypatch):
    with tempfile.TemporaryDirectory() as d:
        monkeypatch.setattr(tweet_store, "_DB_PATH", os.path.join(d, "tweets.db"))
        tweet_store._init_db()
        tweet_store.add_account("DeItaone")
        yield tweet_store


def _tw(id_, text, handle="DeItaone"):
    return {
        "id": id_, "author_handle": handle, "author_name": handle,
        "text": text, "created_at": int(time.time()),
        "url": f"https://x.com/{handle}/status/{id_}",
        "reply_count": 0, "like_count": 0, "retweet_count": 0,
        "is_retweet": 0, "raw_json": "{}",
    }


def test_poll_account_stores_tweets_and_tickers(store):
    with patch.object(twitterapi_io, "get_user_last_tweets",
                      return_value=[_tw("1", "$AAPL big move"), _tw("2", "$MSFT $NVDA")]):
        tweet_poller.poll_account("DeItaone")
    assert store.count_tweets() == 2
    with contextlib.closing(store._connect()) as c:
        tickers = {r["ticker"] for r in c.execute("SELECT ticker FROM tweet_tickers")}
    assert tickers == {"AAPL", "MSFT", "NVDA"}


def test_poll_account_advances_since_id(store):
    with patch.object(twitterapi_io, "get_user_last_tweets",
                      return_value=[_tw("100", "$AAPL"), _tw("99", "$AAPL")]):
        tweet_poller.poll_account("DeItaone")
    state = store.get_poll_state("DeItaone")
    assert state["last_seen_tweet_id"] == "100"  # max id (newest)
    assert state["last_poll_status"] == "ok"


def test_poll_account_passes_since_id_on_next_poll(store):
    with patch.object(twitterapi_io, "get_user_last_tweets") as mock_get:
        mock_get.return_value = [_tw("50", "$AAPL")]
        tweet_poller.poll_account("DeItaone")
        mock_get.return_value = []
        tweet_poller.poll_account("DeItaone")
    # Second call should have passed since_id="50"
    _, kwargs = mock_get.call_args_list[1]
    assert kwargs.get("since_id") == "50"


def test_poll_account_records_auth_error(store):
    with patch.object(twitterapi_io, "get_user_last_tweets",
                      side_effect=twitterapi_io.TwitterApiAuthError("bad key")):
        tweet_poller.poll_account("DeItaone")
    state = store.get_poll_state("DeItaone")
    assert state["last_poll_status"] == "auth_error"
    assert "bad key" in state["last_error"]


def test_poll_account_records_payment_required(store):
    with patch.object(twitterapi_io, "get_user_last_tweets",
                      side_effect=twitterapi_io.TwitterApiPaymentRequired("no credits")):
        tweet_poller.poll_account("DeItaone")
    state = store.get_poll_state("DeItaone")
    assert state["last_poll_status"] == "out_of_credits"


def test_poll_account_records_rate_limited(store):
    with patch.object(twitterapi_io, "get_user_last_tweets",
                      side_effect=twitterapi_io.TwitterApiRateLimited("slow down")):
        tweet_poller.poll_account("DeItaone")
    state = store.get_poll_state("DeItaone")
    assert state["last_poll_status"] == "rate_limited"


def test_poll_account_records_unexpected_error(store):
    with patch.object(twitterapi_io, "get_user_last_tweets",
                      side_effect=RuntimeError("boom")):
        # Should not raise — error is captured
        tweet_poller.poll_account("DeItaone")
    state = store.get_poll_state("DeItaone")
    assert state["last_poll_status"] == "error"
    assert "boom" in state["last_error"]


def test_poll_all_accounts_skips_disabled(store):
    store.add_account("Benzinga")
    store.set_account_enabled("Benzinga", False)
    with patch.object(twitterapi_io, "get_user_last_tweets",
                      return_value=[]) as mock_get:
        tweet_poller.poll_all_accounts()
    # Only DeItaone (enabled) was polled
    handles = [c.args[0] for c in mock_get.call_args_list]
    assert handles == ["DeItaone"]


@pytest.fixture
def own(store, monkeypatch):
    """One of our own accounts beside a followed one; the pages and what the vendor was asked for."""
    store.add_account("1ChartMaster")
    store.set_account_official("1ChartMaster", True)
    monkeypatch.setattr(twitterapi_io, "piece_live", lambda p: True)
    monkeypatch.setattr(twitterapi_io, "_user_ids", {})
    asked, page = [], []

    class R:
        status_code, text = 200, ""

        def __init__(self, body):
            self.body = body

        def json(self):
            return self.body

    def get(path, params, piece):
        asked.append((path, dict(params)))
        return R({"data": {"id": "77"}} if path.endswith("/info") else {"tweets": page})
    monkeypatch.setattr(twitterapi_io, "vendor_get", get)
    return store, asked, page


def _raw(id_, text, handle="1ChartMaster", **k):
    return {"id": id_, "text": text, "author": {"userName": handle}, "url": "u",
            "createdAt": time.strftime("%a %b %d %H:%M:%S +0000 %Y", time.gmtime(time.time() - k.pop("ago", 600))), **k}


def test_a_post_of_ours_the_search_never_listed_is_stored_once(own):
    store, asked, page = own
    store.upsert_tweet(_tw("1", "$AAPL seen", "1ChartMaster"), ["AAPL"])
    page[:] = [_raw("1", "$AAPL seen"), _raw("2", "$META clear uptrend"), _raw("3", "@x thanks", isReply=True),
               _raw("4", "quoted", handle="other"), _raw("5", "$TSLA old", ago=9 * 86400)]
    assert tweet_poller.backfill_own_posts() == 1
    assert store.get_tweet("2") and not any(store.get_tweet(i) for i in "345")
    assert tweet_poller.backfill_own_posts() == 0
    assert [p for p, _ in asked] == ["/twitter/user/info", "/twitter/user/timeline", "/twitter/user/timeline"]
    assert {q.get("userName") for _, q in asked} <= {"1ChartMaster", None}          # never the followed account


def test_the_own_pages_job_never_moves_the_search_cursor_or_raises(own, monkeypatch):
    store, _, page = own
    store.update_poll_state("1ChartMaster", last_seen_tweet_id="999", status="ok")
    page[:] = [_raw("2", "$META clear uptrend")]
    tweet_poller.backfill_own_posts()
    assert store.get_poll_state("1ChartMaster")["last_seen_tweet_id"] == "999"
    monkeypatch.setattr(twitterapi_io, "vendor_get", lambda *a: 1 / 0)
    assert tweet_poller.backfill_own_posts() == 0


def test_the_own_pages_job_runs_in_the_jobs_process_and_the_leader_steps_aside(monkeypatch):
    from api.services import jobs_split as js
    runs = []
    monkeypatch.setattr(tweet_poller, "backfill_own_posts", lambda: runs.append(1) or 0)
    monkeypatch.delenv(js.ENV_MOVED, raising=False)
    monkeypatch.delenv(js.ENV_KEEP, raising=False)
    monkeypatch.delenv(js.ENV_ON, raising=False)
    monkeypatch.setattr(js, "handed_back", lambda: False)
    tweet_poller.own_pages_on_leader()
    assert runs == [1]                                             # no jobs process: the leader's job does it
    monkeypatch.setenv(js.ENV_ON, "1")
    tweet_poller.own_pages_on_leader()
    assert runs == [1] and js.jobs_runs(tweet_poller.OWN_PAGES_JOB)
    monkeypatch.setattr(js, "handed_back", lambda: True)
    tweet_poller.own_pages_on_leader()
    assert runs == [1, 1]                                          # handed back: the leader's again
    monkeypatch.setattr(twitterapi_io, "polling_enabled", lambda: False)
    assert js.starter(tweet_poller.OWN_PAGES_JOB)() is False       # the poller's own switch stops it here too


def test_the_own_pages_slots_are_the_leaders_and_a_failed_run_does_not_end_them(monkeypatch):
    from datetime import datetime, timedelta
    from pathlib import Path
    et = tweet_poller._ET
    clock = [datetime(2026, 12, 23, 18, 20, tzinfo=et)]
    ran = []

    def sleep(s):
        clock[0] += timedelta(seconds=s)

    def body():
        ran.append(clock[0].strftime("%d %H:%M"))
        raise RuntimeError("vendor down")
    monkeypatch.setattr(tweet_poller, "backfill_own_posts", body)
    tweet_poller._own_pages_loop(now=lambda: clock[0], sleep=sleep, runs=3)
    assert ran == ["23 21:20", "24 06:20", "24 09:20"]             # strictly after 18:20, and over midnight
    src = Path("api/main.py").read_text(encoding="utf-8")
    assert 'add_job(_tw_own, trigger=CronTrigger(hour="6-21/3", minute="20", timezone=_ET)' in src
    assert tweet_poller.OWN_PAGES_HOURS_ET == (6, 9, 12, 15, 18, 21) and tweet_poller.OWN_PAGES_MINUTE == 20


def test_without_socialdata_the_own_pages_job_asks_nothing(own, monkeypatch):
    monkeypatch.setattr(twitterapi_io, "piece_live", lambda p: False)
    assert tweet_poller.backfill_own_posts() == 0 and own[1] == []
