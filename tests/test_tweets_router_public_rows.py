"""The tweet read routes send every column a screen reads and never the provider's stored payload;
and stored posts expire whether or not the poller is on.

1. `api/routers/tweets.py`: `/ticker/{sym}`, `/tape` (its `sample_tweet`) and `/feed` returned whole
   store rows, payload included. No screen reads that column. The store still keeps it for the
   server's own use (the image links in `media` are read out of it), so it is dropped at the route.
2. `api/main.py`: the daily expiry job and the two Notebook post checks were registered inside the
   poller's `if`, so switching the poller off also switched off the expiry.
3. The store keeps X's HTML-escaped body, and the routes sent it as stored, so the tape read
   "AT&amp;T". `_public` now unescapes `text` once; the `/popular/{sym}` posts go through it too.
"""
import ast
from pathlib import Path

import pytest

from api.routers import tweets as tw

ROW = {"id": "1", "author_handle": "h", "author_name": "n", "text": "t", "created_at": 1, "url": "u",
       "reply_count": 0, "like_count": 2, "retweet_count": 3, "is_retweet": 0,
       "raw_json": '{"big": "payload"}', "ingested_at": 5, "tickers": ["NVDA"], "media": ["https://x/img.jpg"]}
SEEN_BY_SCREENS = set(ROW) - {"raw_json"}


def test_public_drops_only_the_stored_payload():
    out = tw._public(ROW)
    assert set(out) == SEEN_BY_SCREENS
    assert out["media"] == ROW["media"] and out["tickers"] == ["NVDA"]
    assert ROW["raw_json"]                      # the caller's row is not mutated
    assert tw._public(None) is None             # a ticker with no sample post


def test_the_ticker_route_sends_no_payload(monkeypatch):
    monkeypatch.setattr(tw.tweet_store, "tweets_for_ticker", lambda sym, hours=24: [dict(ROW), dict(ROW, id="2")])
    out = tw.tweets_for_ticker(sym="NVDA", hours=24, user={"id": "u"})
    assert [r["id"] for r in out] == ["1", "2"]
    assert all("raw_json" not in r for r in out)


def test_the_tape_route_sends_no_payload_in_its_sample(monkeypatch):
    rows = [{"ticker": "NVDA", "latest_at": 9, "n_tweets": 2, "sample_tweet": dict(ROW)},
            {"ticker": "ZZZ", "latest_at": 8, "n_tweets": 1, "sample_tweet": None}]
    monkeypatch.setattr(tw.tweet_store, "tape", lambda hours=12, limit=15: rows)
    monkeypatch.setattr(tw, "_current_mover_symbols", lambda: set())
    out = tw.tape(hours=12, limit=15, user={"id": "u"})
    assert [r["ticker"] for r in out] == ["NVDA", "ZZZ"]
    assert "raw_json" not in out[0]["sample_tweet"] and out[0]["sample_tweet"]["text"] == "t"
    assert out[1]["sample_tweet"] is None
    assert rows[0]["sample_tweet"]["raw_json"]  # the store's own row is untouched


@pytest.mark.parametrize("official", [False, True])
def test_the_feed_route_sends_no_payload(monkeypatch, official):
    asked = {}

    def feed(hours=12, limit=50, official_only=False):
        asked["official_only"] = official_only
        return [dict(ROW)]

    monkeypatch.setattr(tw.tweet_store, "feed", feed)
    out = tw.feed(hours=12, limit=50, official=official, user={"id": "u"})
    assert asked["official_only"] is official
    assert set(out[0]) == SEEN_BY_SCREENS


@pytest.mark.parametrize("stored, sent", [
    ("AT&amp;T beats &amp; raises", "AT&T beats & raises"),                 # what the tape showed as "AT&amp;T"
    ("margin &lt; 40% &gt; guide", "margin < 40% > guide"),
    ("&quot;raised&quot; isn&#39;t cut", "\"raised\" isn't cut"),
    ("S&P 500, AT&T, P&L", "S&P 500, AT&T, P&L"),                           # already plain: stays as it is
    ("&amp;amp; is how HTML writes &amp;", "&amp; is how HTML writes &"),   # the author typed "&amp;": one pass only
    ("&amp;lt;script&gt;alert(1)&amp;lt;/script&gt;", "&lt;script>alert(1)&lt;/script>"),   # one pass: never a tag
])
def test_public_sends_the_words_as_the_author_typed_them(stored, sent):
    row = dict(ROW, text=stored)
    out = tw._public(row)
    assert out["text"] == sent
    assert "<script" not in out["text"]
    assert row["text"] == stored                # the store's own row is untouched
    assert set(out) == SEEN_BY_SCREENS          # and nothing else about the row changed


def test_public_leaves_a_missing_text_alone():
    assert tw._public(dict(ROW, text=None))["text"] is None
    assert "text" not in tw._public({"id": "1"})


def test_every_route_that_sends_a_post_sends_its_words_plain(monkeypatch):
    from api.services.catalyst import social_search
    row = dict(ROW, text="AT&amp;T &gt; guide")
    plain = "AT&T > guide"
    monkeypatch.setattr(tw.tweet_store, "tweets_for_ticker", lambda sym, hours=24: [dict(row)])
    monkeypatch.setattr(tw.tweet_store, "feed", lambda hours=12, limit=50, official_only=False: [dict(row)])
    monkeypatch.setattr(tw.tweet_store, "tape", lambda hours=12, limit=15: [
        {"ticker": "T", "latest_at": 9, "n_tweets": 1, "sample_tweet": dict(row)}])
    monkeypatch.setattr(tw, "_current_mover_symbols", lambda: set())
    answers = {"T": {"state": "ok", "posts": [{"id": "9", "author_handle": "h", "text": row["text"]}]},
               "ZZZ": {"state": "limit", "posts": []}}
    monkeypatch.setattr(social_search, "popular", lambda ticker: answers[ticker])

    assert tw.tweets_for_ticker(sym="T", hours=24, user={"id": "u"})[0]["text"] == plain
    assert tw.feed(hours=12, limit=50, official=False, user={"id": "u"})[0]["text"] == plain
    assert tw.tape(hours=12, limit=15, user={"id": "u"})[0]["sample_tweet"]["text"] == plain
    assert tw.popular_posts(sym="T", user={"id": "u"}) == {
        "state": "ok", "posts": [{"id": "9", "author_handle": "h", "text": plain}]}
    assert tw.popular_posts(sym="ZZZ", user={"id": "u"}) == {"state": "limit", "posts": []}   # its `state` is kept
    assert answers["T"]["posts"][0]["text"] == row["text"]      # the search's cached answer is untouched


def _main_src():
    return (Path(__file__).resolve().parents[1] / "api" / "main.py").read_text(encoding="utf-8")


def _if_block_lines(src):
    """(first line, last line) of the poller's `if` statement, by AST."""
    for node in ast.walk(ast.parse(src)):
        if isinstance(node, ast.If) and "_tw_io.polling_enabled()" in ast.unparse(node.test):
            return node.lineno, node.end_lineno
    raise AssertionError("the poller's `if` was not found")


@pytest.mark.parametrize("job_id", ["tweet_cleanup_daily", "notebook_tweet_capture_sweep", "notebook_tweet_capture_confirm"])
def test_the_expiry_jobs_are_registered_outside_the_pollers_if(job_id):
    src = _main_src()
    first, last = _if_block_lines(src)
    lines = [i for i, line in enumerate(src.splitlines(), 1) if f'id="{job_id}"' in line]
    assert len(lines) == 1, job_id
    assert not (first <= lines[0] <= last), f"{job_id} is registered only while the poller is on"


def test_the_poll_jobs_are_still_registered_only_with_the_poller():
    src = _main_src()
    first, last = _if_block_lines(src)
    polls = [i for i, line in enumerate(src.splitlines(), 1) if 'id="tweet_poll_' in line]
    assert len(polls) == 3          # the one-minute tape job, the hourly one, our own accounts' pages (2026-12-23)
    assert all(first <= i <= last for i in polls)
