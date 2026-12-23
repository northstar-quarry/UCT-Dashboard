"""Which followed accounts are first, beat Trade Exchange, or are noise (2026-12-22)."""
import sqlite3
import time

import pytest

from api.services import tweet_scorecard as sc

NIKE = "NIKE TERMINATES ITS PARTNERSHIP WITH NBA STAR KEVIN DURANT, EFFECTIVE IMMEDIATELY - ESPN"


def _p(handle, text, at, reactions=0, tickers=0):
    return {"handle": handle, "text": text, "at": at, "reactions": reactions, "tickers": tickers}


@pytest.mark.parametrize("a, b, same", [
    (NIKE, "Nike $NKE has terminated its 19-year partnership with Kevin Durant, effective immediately", True),
    ("TRUMP IMPOSES 100% TARIFF ON U.S. ANTHRACITE COAL IMPORTS",
     "WHITE HOUSE SAYS TRUMP WILL IMPOSE A 100% TARIFF ON ANTHRACITE COAL IMPORTS, EFFECTIVE JAN 1", True),
    ("White House Undecided On Chip Legislation - Semafor",
     "WHITE HOUSE OFFICIAL SAYS TRUMP AND EISENKOT WILL DISCUSS IRAN AND GAZA TOMORROW.", False),
    ("Trump says the U.S. Treasury has set up over 70 million Trump Accounts for eligible American children.",
     "SPACEX SAYS IT DISTRIBUTED ONE CLASS A SHARE TO EACH OF THE 9.2 MILLION TRUMP ACCOUNTS FOR AMERICAN CHILDREN", False),
    ("BREAKING", "BREAKING", False),
])
def test_the_same_story_in_other_words(a, b, same):
    assert sc.same_story(sc.words(a), sc.words(b)) is same


def test_first_beat_and_alone():
    got = sc.score([_p("fast", NIKE, 1000, 10, 1), _p("slow", NIKE, 1060), _p("slow", "My lunch was a very good sandwich", 2000)],
                   [{"text": NIKE, "at": 1030}])
    fast, slow = ({r["handle"]: r for r in got["accounts"]}[h] for h in ("fast", "slow"))
    assert (fast["first"], fast["shared"], fast["beat_tx"], fast["on_tx"], fast["median_lead_s"]) == (1, 1, 1, 1, 30)
    assert (slow["first"], slow["shared"], slow["beat_tx"], slow["on_tx"], slow["alone"]) == (0, 1, 0, 1, 1)
    assert got["accounts"][0]["handle"] == "fast" and (got["posts"], got["headlines"]) == (3, 1)


def test_a_lead_shorter_than_our_own_reading_delay_is_not_a_beat_and_old_stories_do_not_match():
    head = [{"text": NIKE, "at": 1000 + sc.FAIR_LEAD_S - 1}]
    assert sc.score([_p("a", NIKE, 1000)], head)["accounts"][0]["beat_tx"] == 0
    assert sc.score([_p("a", NIKE, 1000)], [{"text": NIKE, "at": 1000 + sc.WINDOW_S + 1}])["accounts"][0]["on_tx"] == 0
    tie = sc.score([_p("a", NIKE, 1000), _p("b", NIKE, 1000)], [])["accounts"]
    assert [r["first"] for r in tie] == [0, 0]


def test_it_reads_both_stores_and_survives_a_missing_headline_store(monkeypatch, tmp_path):
    from api.services import tweet_store
    from api.services.trade_exchange_news import config
    monkeypatch.setattr(tweet_store, "_DB_PATH", str(tmp_path / "t.db"))
    tweet_store._init_db()
    now = int(time.time())
    for i, (h, rt, at) in enumerate([("a", 0, now - 60), ("a", 1, now - 50), ("a", 0, now - 9 * 86400)]):
        tweet_store.upsert_tweet({"id": str(i), "author_handle": h, "text": NIKE, "created_at": at, "url": "u", "is_retweet": rt,
                                  "like_count": 3, "retweet_count": 2}, ["NKE"])
    path = tmp_path / "x.db"
    monkeypatch.setattr(config, "db_path", lambda: str(path))
    row = sc.scorecard(7)["accounts"][0]
    assert (row["posts"], row["with_ticker"], row["median_reactions"], row["on_tx"]) == (1, 1, 7, 0)
    c = sqlite3.connect(path)
    c.execute("CREATE TABLE headlines (content TEXT, received_at_ms INTEGER)")
    c.execute("INSERT INTO headlines VALUES (?, ?)", (NIKE, now * 1000))
    c.commit()
    c.close()
    assert sc.scorecard(7)["accounts"][0]["beat_tx"] == 1
    assert [sc.scorecard(d)["accounts"][0]["posts"] for d in (7, 30, 999)] == [1, 2, 2]
    assert sc.scorecard(999)["days"] == 30
