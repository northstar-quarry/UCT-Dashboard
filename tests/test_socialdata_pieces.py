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
    done = [{"handle": "a", "stored": 1, "status": "ok"}]
    monkeypatch.setattr(tweet_poller.tweet_store, "get_search_state", lambda k: None)

    def search(accounts, overlap_s):
        assert overlap_s == tweet_poller._OVERLAP_S
        runs.append(1)
        assert tweet_poller.poll_all_accounts() == []          # a second job arriving mid-search buys nothing
        return done
    monkeypatch.setattr(tweet_poller.tweet_store, "list_accounts", lambda enabled_only: [{"handle": "a"}])
    monkeypatch.setattr(tweet_poller, "poll_all_via_search", search)
    monkeypatch.setenv("SOCIALDATA_PIECES", "none")
    assert tweet_poller.poll_each_minute() == [] and not runs
    monkeypatch.setenv("SOCIALDATA_PIECES", "tape")
    assert tweet_poller.poll_each_minute() == done and len(runs) == 1
    monkeypatch.setattr(tweet_poller, "poll_all_via_search", lambda *a: 1 / 0)
    with pytest.raises(ZeroDivisionError):
        tweet_poller.poll_each_minute()
    monkeypatch.setattr(tweet_poller, "poll_all_via_search", lambda *a: done)
    assert tweet_poller.poll_each_minute() == done        # a crash does not leave the tape locked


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


def test_the_hourly_job_looks_back_over_an_hour_for_posts_listed_very_late(monkeypatch, store):
    from api.services import tweet_poller as tp
    asked = []
    monkeypatch.setattr(tio, "search_roster_since", lambda h, since_id, since_unix, max_pages, until_unix=None:
                        asked.append((int(since_id), until_unix)) or ([], True))
    monkeypatch.setenv("SOCIALDATA_PIECES", "tape")
    store.update_search_state(tp._SEARCH_KEY, status="ok", since_id=str(_snow(30)))
    tp.poll_each_minute()
    tp.poll_all_accounts()
    assert [u for _, u in asked] == [None, None]                     # neither is mistaken for an outage
    assert [abs(a - _snow(s)) >> 22 < 5000 for (a, _), s in zip(asked, (180, 4500))] == [True, True]


def _snow(ago_s):
    import time
    return (int((time.time() - ago_s) * 1000) - 1288834974657) << 22


@pytest.fixture
def store(monkeypatch, tmp_path):
    from api.services import tweet_store
    monkeypatch.setattr(tweet_store, "_DB_PATH", str(tmp_path / "tweets.db"))
    tweet_store._init_db()
    tweet_store.add_account("a")
    return tweet_store


@pytest.mark.parametrize("days, back_to, stretches", [(3, 3, 24), (30, 7, 56)])
def test_after_an_outage_the_tape_reads_all_it_missed_in_stretches_but_nothing_expired(monkeypatch, store, days, back_to, stretches):
    import time

    from api.services import tweet_poller as tp
    asked = []

    def search(h, since_id, since_unix, max_pages, until_unix=None):
        asked.append((((int(since_id) >> 22) + 1288834974657) / 1000, until_unix))
        return [], True
    monkeypatch.setattr(tio, "search_roster_since", search)
    monkeypatch.setenv("SOCIALDATA_PIECES", "tape")
    store.update_search_state(tp._SEARCH_KEY, status="ok", since_id=str(_snow(days * 86400)))
    assert [s["status"] for s in tp.poll_all_accounts()] == ["ok"]
    now = time.time()
    assert abs(asked[0][0] - (now - back_to * 86400)) < 5
    read = [a for a in asked if a[1]]
    assert abs(len(read) - stretches) <= 1
    assert all(b[0] <= a[1] for a, b in zip(asked, asked[1:]))       # each stretch starts where the last one ended
    assert now - read[-1][1] < 3600 + 200                            # and it stops only when nothing is left behind
    n = len(asked)
    tp.poll_all_accounts()
    assert len(asked) == n + 1 and asked[-1][1] is None              # up to date: one ordinary search


@pytest.mark.parametrize("error, bad, tries, status", [
    (tio.TwitterApiTransientError, 2, 3, "ok"),                     # a spell of failures passes: the rest is read
    (tio.TwitterApiTransientError, 99, 6, "error"),                 # it does not: given up until the next run
    (tio.TwitterApiPaymentRequired, 99, 1, "out_of_credits")])      # a refusal is never hammered
def test_a_failed_stretch_is_asked_for_again_and_the_ones_before_it_are_kept(monkeypatch, store, error, bad, tries, status):
    from api.services import tweet_poller as tp
    calls, pauses = [], []
    monkeypatch.setattr(tp.time, "sleep", pauses.append)

    def search(h, since_id, since_unix, max_pages, until_unix=None):
        calls.append(until_unix)
        if 3 <= len(calls) < 3 + bad:
            raise error("no")
        return [], True
    monkeypatch.setattr(tio, "search_roster_since", search)
    monkeypatch.setattr(tp, "_down", {"since": None, "told": False})
    monkeypatch.setenv("SOCIALDATA_PIECES", "tape")
    store.update_search_state(tp._SEARCH_KEY, status="ok", since_id=str(_snow(3 * 86400)))
    assert tp.poll_all_accounts()[0]["status"] == status
    assert calls[2:2 + tries] == [calls[2]] * tries and pauses == [tp._STRETCH_PAUSE_S] * min(bad, tries - 1)
    if status != "ok":
        assert len(calls) == 2 + tries
        kept = int(store.get_search_state(tp._SEARCH_KEY)["since_id"])
        assert abs(((kept >> 22) + 1288834974657) / 1000 - calls[1]) < 2


def test_a_long_outage_survives_more_failures_in_all_than_it_allows_in_a_row(monkeypatch, store):
    from api.services import tweet_poller as tp
    calls = []

    def search(h, since_id, since_unix, max_pages, until_unix=None):
        calls.append(until_unix)
        if until_unix and len(calls) % 2:
            raise tio.TwitterApiTransientError("HTTP 500")
        return [], True
    monkeypatch.setattr(tio, "search_roster_since", search)
    monkeypatch.setattr(tp.time, "sleep", lambda s: None)
    monkeypatch.setenv("SOCIALDATA_PIECES", "tape")
    store.update_search_state(tp._SEARCH_KEY, status="ok", since_id=str(_snow(6.9 * 86400)))
    assert tp.poll_all_accounts()[0]["status"] == "ok"
    assert len(calls) > 2 * 50 and tp._stretch_end(store.get_search_state(tp._SEARCH_KEY)["since_id"]) is None


def test_a_temporary_page_error_is_tried_again_but_a_refusal_is_not(monkeypatch):
    answers, waits = [], []
    monkeypatch.setattr(tio.time, "sleep", waits.append)
    monkeypatch.setattr(socialdata, "get", lambda *a, **k: answers.pop(0))
    monkeypatch.setenv("SOCIALDATA_PIECES", "tape")
    ok, bad = socialdata.Response(200, {"tweets": []}), socialdata.Response(500, None, "Retry")
    answers[:] = [bad, bad, ok]
    assert tio.search_roster_since(["a"], since_id="5") == ([], True) and waits == [2, 5]
    answers[:] = [bad, bad, bad, ok]
    with pytest.raises(tio.TwitterApiTransientError):
        tio.search_roster_since(["a"], since_id="5")
    answers[:] = [socialdata.Response(402, None, "daily_cap"), ok]
    with pytest.raises(tio.TwitterApiPaymentRequired):
        tio.search_roster_since(["a"], since_id="5")
    assert answers == [ok]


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


NOON = 1_797_872_400.0


def _two(kind, tmp_path):
    p = str(tmp_path / f"{kind.__name__}.json")
    return kind(1.0, p), kind(1.0, p)


def test_two_processes_count_one_days_spend(tmp_path):
    """web's leader and its jobs process both buy tweets. The plain Budget loses the other's spend; this one adds it."""
    for kind, total in ((socialdata.Budget, 0.5), (tio.SharedBudget, 0.7)):      # really spent: 0.7
        leader, jobs = _two(kind, tmp_path)
        leader.note(1000, NOON), jobs.note(500, NOON), leader.note(1000, NOON), jobs.note(1000, NOON)
        assert kind(1.0, leader.path).spent(NOON) == pytest.approx(total), kind
    assert leader.spent(NOON) == jobs.spent(NOON) == pytest.approx(0.7)
    assert not leader.allows(True, NOON) and leader.allows(False, NOON)      # background stops at 70% of the SHARED day
    assert leader.spent(NOON + 86400) == 0.0


def test_a_spend_file_that_cannot_be_read_never_lowers_the_day(tmp_path):
    b = tio.SharedBudget(1.0, str(tmp_path / "spend.json"))
    b.note(1000, NOON)
    (tmp_path / "spend.json").write_text("{half a fi", encoding="utf-8")
    assert b.spent(NOON) == pytest.approx(0.2)
    b.note(1000, NOON)
    assert tio.SharedBudget(1.0, b.path).spent(NOON) == pytest.approx(0.4)


def test_additions_at_the_same_moment_are_all_counted(tmp_path):
    pytest.importorskip("fcntl")                                             # the lock the pod has; not on Windows
    import threading
    both = _two(tio.SharedBudget, tmp_path)
    ts = [threading.Thread(target=lambda b=b: [b.note(1, NOON) for _ in range(100)]) for b in both for _ in range(3)]
    [t.start() for t in ts], [t.join() for t in ts]
    assert both[0].spent(NOON) == pytest.approx(600 * socialdata.USD_PER_ITEM)


def test_web_shares_its_spend_count():
    import subprocess
    import sys
    out = subprocess.run([sys.executable, "-c", "from api.services import socialdata as s, twitterapi_io as t; "
                          "print(type(s.BUDGET) is t.SharedBudget, s.BUDGET.limit)"], capture_output=True, text=True,
                         env={k: v for k, v in os.environ.items() if k != "SOCIALDATA_DAILY_USD"})
    assert out.stdout.split() == ["True", "1.0"], out.stderr


@pytest.mark.parametrize("flag, key, on", [("1", "", True), ("0", "k", False), ("", "k", True), (None, "k", True), (None, "", False)])
def test_removing_the_old_vendors_switch_does_not_stop_the_poller(monkeypatch, flag, key, on):
    monkeypatch.setenv("SOCIALDATA_API_KEY", key)
    monkeypatch.delenv("SOCIALDATA_PIECES", raising=False)
    monkeypatch.delenv("TWITTERAPI_IO_ENABLED", raising=False) if flag is None else monkeypatch.setenv("TWITTERAPI_IO_ENABLED", flag)
    assert tio.polling_enabled() is on
