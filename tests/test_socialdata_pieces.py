"""Each tweet feature reads SocialData only when its own piece is switched on, and a post is only
treated as deleted on proof (2026-12-21: TwitterAPI.io shut down)."""
import os
from unittest.mock import patch

import pytest

from api.services import breadth_naaim, socialdata, twitterapi_io as tio
from api.services.wisdom.capture import x_backfill


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setenv("SOCIALDATA_API_KEY", "sd-key")
    monkeypatch.delenv("SOCIALDATA_OFF", raising=False)
    monkeypatch.delenv("SOCIALDATA_PIECES", raising=False)
    monkeypatch.setenv("TWITTERAPI_IO_API_KEY", "old-key")
    monkeypatch.setattr(socialdata, "BUDGET", socialdata.Budget(1.0))


@pytest.fixture
def sd_calls(monkeypatch):
    calls = []

    def get(path, params=None, *, timeout=None, background=False):
        calls.append({"path": path, "params": params, "background": background, "timeout": timeout})
        return socialdata.Response(200, {"tweets": [], "status": "success", "data": {}})
    monkeypatch.setattr(socialdata, "get", get)
    monkeypatch.setattr("requests.get", lambda *a, **k: pytest.fail("reached the dead vendor"))
    return calls


CALLS = {
    "tape": lambda: tio.search_roster_since(["DeItaone"], since_id="5"),
    "search": lambda: tio.search_tweets("$NVDA"),
    "capture": lambda: tio.get_tweets_by_ids(["1"]),
    "cleanup": lambda: tio._request_tweets_by_ids(["1"], "cleanup"),
    "profile": lambda: tio.get_user_profile_image("TSDR_Trading"),
    "naaim": lambda: breadth_naaim.fetch_week("2026-12-16", pages=1),
    "wisdom": lambda: x_backfill.fetch_page("from:TSDR_Trading since_time:1 until_time:2"),
}


def test_every_piece_has_a_call_site():
    assert set(CALLS) == set(tio.PIECES)


@pytest.mark.parametrize("piece", tio.PIECES)
def test_a_piece_switched_on_reads_socialdata(monkeypatch, sd_calls, piece):
    monkeypatch.setattr(x_backfill, "require_gate", lambda: None)
    monkeypatch.setenv("SOCIALDATA_PIECES", piece)
    CALLS[piece]()
    assert sd_calls and all(c["background"] is (piece not in ("tape", "capture")) for c in sd_calls)
    assert [p for p in tio.PIECES if tio.piece_live(p)] == [piece]


def test_the_switch_reads_the_environment_then_the_code(monkeypatch):
    monkeypatch.setattr(tio, "LIVE_PIECES", frozenset({"tape"}))
    assert tio.piece_live("tape") and not tio.piece_live("search")
    monkeypatch.setenv("SOCIALDATA_PIECES", "none")
    assert not tio.piece_live("tape")
    monkeypatch.setenv("SOCIALDATA_PIECES", "all")
    assert all(tio.piece_live(p) for p in tio.PIECES)
    monkeypatch.setenv("SOCIALDATA_OFF", "1")
    assert not any(tio.piece_live(p) for p in tio.PIECES)
    with pytest.raises(ValueError):
        tio.piece_live("typo")


def test_a_network_failure_is_the_callers_usual_error(monkeypatch):
    monkeypatch.setenv("SOCIALDATA_PIECES", "all")
    monkeypatch.setattr(socialdata, "_call", lambda *a: (_ for _ in ()).throw(ConnectionError("socialdata: timeout")))
    for call in (CALLS["tape"], CALLS["search"], CALLS["capture"], CALLS["profile"]):
        with pytest.raises(tio.TwitterApiTransientError):
            call()


@pytest.mark.parametrize("asked", ["timeline", "shadow", "search", "typo", None])
def test_on_socialdata_the_tape_never_rebuys_whole_timelines(monkeypatch, asked):
    from api.services import tweet_poller
    monkeypatch.delenv("TWEET_POLL_MODE", raising=False)
    if asked:
        monkeypatch.setenv("TWEET_POLL_MODE", asked)
    monkeypatch.setenv("SOCIALDATA_PIECES", "none")
    assert tweet_poller.poll_mode() == (asked if asked in ("shadow", "search") else "timeline")
    monkeypatch.setenv("SOCIALDATA_PIECES", "tape")
    assert tweet_poller.poll_mode() == "search"


def test_the_one_minute_poll_runs_only_on_socialdata_and_never_twice_at_once(monkeypatch):
    from api.services import tweet_poller
    runs = []

    def search(accounts):
        runs.append(1)
        assert tweet_poller.poll_all_accounts() == []          # a second job arriving mid-search buys nothing
        return ["done"]
    monkeypatch.setattr(tweet_poller.tweet_store, "list_accounts", lambda enabled_only: [{"handle": "a"}])
    monkeypatch.setattr(tweet_poller, "poll_all_via_search", search)
    monkeypatch.setenv("SOCIALDATA_PIECES", "none")
    assert tweet_poller.poll_each_minute() == [] and not runs
    monkeypatch.setenv("SOCIALDATA_PIECES", "tape")
    assert tweet_poller.poll_each_minute() == ["done"] and len(runs) == 1
    monkeypatch.setattr(tweet_poller, "poll_all_via_search", lambda a: 1 / 0)
    with pytest.raises(ZeroDivisionError):
        tweet_poller.poll_each_minute()
    monkeypatch.setattr(tweet_poller, "poll_all_via_search", lambda a: ["again"])
    assert tweet_poller.poll_each_minute() == ["again"]        # a crash does not leave the tape locked


def test_a_tweet_listed_late_is_still_asked_for_and_the_cursor_never_goes_back(monkeypatch):
    import time

    from api.services import tweet_poller
    newest = (int((time.time() - 20) * 1000) - 1288834974657) << 22
    asked = []
    monkeypatch.setattr(tweet_poller.tweet_store, "get_search_state", lambda k: {"since_id": str(newest)})
    monkeypatch.setattr(tio, "search_roster_since", lambda h, since_id, since_unix, max_pages:
                        asked.append(int(since_id)) or ([{"id": str(newest - (60_000 << 22))}], True))
    monkeypatch.setenv("SOCIALDATA_PIECES", "tape")
    assert tweet_poller._roster_search("k", ["a"])[1] == str(newest)
    assert 150_000 < (newest - asked[0]) >> 22 < 170_000            # about 160 s before the newest one read
    monkeypatch.setenv("SOCIALDATA_PIECES", "none")
    tweet_poller._roster_search("k", ["a"])
    assert asked[1] == newest


def _snow(ago_s):
    import time
    return (int((time.time() - ago_s) * 1000) - 1288834974657) << 22


@pytest.mark.parametrize("ago, pages, reach", [(60, 10, 180), (3 * 86400, 100, 3 * 86400), (30 * 86400, 100, 7 * 86400)])
def test_after_an_outage_the_tape_reads_all_it_missed_but_nothing_already_expired(monkeypatch, ago, pages, reach):
    from api.services import tweet_poller
    asked = []
    monkeypatch.setattr(tweet_poller.tweet_store, "get_search_state", lambda k: {"since_id": str(_snow(ago))})
    monkeypatch.setattr(tio, "search_roster_since", lambda h, since_id, since_unix, max_pages:
                        asked.append((int(since_id), max_pages)) or ([], True))
    monkeypatch.setenv("SOCIALDATA_PIECES", "tape")
    tweet_poller._roster_search("k", ["a"])
    assert asked[0][1] == pages and abs(asked[0][0] - _snow(reach)) >> 22 < 5000
    monkeypatch.setenv("SOCIALDATA_PIECES", "none")
    tweet_poller._roster_search("k", ["a"])
    assert asked[1][1] == 10


def test_the_dashboard_says_once_when_its_tweets_stop_and_once_when_they_return(monkeypatch):
    from api.services import tweet_poller as tp
    said = []
    monkeypatch.setattr(tp, "_alert", lambda title, text: said.append((title, text)))
    monkeypatch.setattr(tp, "_down", {"since": None, "told": False})
    monkeypatch.setenv("SOCIALDATA_PIECES", "tape")
    tp._note_health("error", "HTTP 500", 1000)
    tp._note_health("ok", now=1060)
    tp._note_health("error", "HTTP 500", 1100)
    tp._note_health("rate_limited", "429", 1600)
    assert not said                                                 # a blip, or under ten minutes: silence
    tp._note_health("error", "HTTP 500", 1700)
    tp._note_health("error", "HTTP 500", 1760)
    tp._note_health("ok", now=1800)
    tp._note_health("ok", now=1860)
    assert [t for t, _ in said] == ["Dashboard tweets are down", "Dashboard tweets are back"]
    tp._note_health("out_of_credits", "daily_cap: our own limit", 1900)       # lasting: at once, with its reason
    assert "daily_cap" in said[2][1]
    monkeypatch.setenv("SOCIALDATA_PIECES", "none")
    tp._note_health("ok", now=2000)
    assert len(said) == 3


def test_the_tape_alert_goes_to_the_operations_channel(monkeypatch):
    from api.services import alert_destination, discord_notify, tweet_poller as tp
    sent = []
    monkeypatch.setattr(alert_destination, "ops_webhook", lambda: "https://ops.example")
    monkeypatch.setattr(discord_notify, "_send_webhook", lambda embed, url=None: sent.append(url))
    monkeypatch.setattr(tp, "_down", {"since": None, "told": False})
    monkeypatch.setattr(tp.tweet_store, "get_search_state", lambda k: None)
    monkeypatch.setattr(tp.tweet_store, "update_search_state", lambda *a, **k: None)
    monkeypatch.setattr(tp.tweet_store, "update_poll_state", lambda *a, **k: None)
    monkeypatch.setattr(tio, "search_roster_since", lambda *a, **k: (_ for _ in ()).throw(tio.TwitterApiAuthError("no key")))
    monkeypatch.setenv("SOCIALDATA_PIECES", "tape")
    tp.poll_all_via_search([{"handle": "a"}])
    assert sent == ["https://ops.example"]


# ---- deletion: a member-visible post goes only on proof

def _lookup(returned):
    return lambda batch, piece: [{"id": i} for i in batch if i in returned]


def test_a_missing_post_is_deleted_only_when_its_own_page_is_404(monkeypatch):
    monkeypatch.setenv("SOCIALDATA_PIECES", "cleanup")
    monkeypatch.setattr(tio, "_request_tweets_by_ids", _lookup({"1"}))
    answers = {"2": True, "3": False, "4": None}
    monkeypatch.setattr(socialdata, "is_gone", lambda i: answers[i])
    assert tio.find_deleted_tweet_ids(["1", "2", "3", "4"]) == {"2"}


def test_when_nothing_loads_nothing_is_deleted(monkeypatch):
    monkeypatch.setenv("SOCIALDATA_PIECES", "cleanup")
    monkeypatch.setattr(tio, "_request_tweets_by_ids", _lookup(set()))
    monkeypatch.setattr(socialdata, "is_gone", lambda i: True)
    with pytest.raises(tio.TwitterApiTransientError):
        tio.find_deleted_tweet_ids(["1", "2"])


def test_the_spend_file_lives_on_the_volume_only():
    assert tio.WEB_DAILY_USD <= 1.0
    path = socialdata.Budget(1.0, None).path
    assert path is None or os.path.isdir(os.path.dirname(path))
