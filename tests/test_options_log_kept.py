"""The options log's lists, kept on the volume (`options_log_kept`, 2026-12-28).

Why: the first member to open the Screener's Options lists after a restart of web waited 32 to 51 s while the main process
fetched the day's file and ranked months of days. A keeper has it all in place before anyone asks, for every web process.

Railed here: a restart fetches and ranks nothing, a request never does; what is kept answers exactly what the log itself
does, on a follower too; the last answer stays until the next one is whole; and with nothing kept all is as it was.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import os
import random
import shutil
import sqlite3
import threading
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from tests.test_options_screener import NOW, S, Seed, _tape_day, c, srow, trading_days, universe
from api import flow_backup
from api.middleware.auth_middleware import get_current_user_with_plan
from api.routers import options_screener as routes
from api.services import jobs_split, web_follower_proxy as wfp, web_roles
from api.services.options_analytics import oi_change, oi_market, sizzle
from api.services.research import iv_history, options_log_kept as kept, options_screener as svc

URLS = ("/api/options-screener/screen", "/api/options-screener/unusual-volume", "/api/options-screener/iv-percentile")
DAYS = trading_days("2026-08-31", 24)                       # the last of them is S
INTEREST = "/api/options-screener/oi-change"                 # of every stock; with /AAA after it, of one
CLOCK = {"now": NOW}


class Bucket:
    """The log's bucket: the files under a folder. It counts what it is asked."""

    def __init__(self, root):
        self.root, self.listed, self.got = str(root), 0, []

    def get_paginator(self, _):
        return self

    def paginate(self, Bucket, Prefix):
        self.listed += 1
        found = []
        for folder, _, files in os.walk(os.path.join(self.root, *Prefix.strip("/").split("/"))):
            for name in files:
                path = os.path.join(folder, name)
                with open(path, "rb") as fh:
                    etag = f'"{hashlib.md5(fh.read()).hexdigest()}"'
                found.append({"Key": os.path.relpath(path, self.root).replace(os.sep, "/"), "ETag": etag})
        return [{"Contents": found[:3]}, {"Contents": found[3:]}, {}]

    def download_file(self, _bucket, key, path):
        self.got.append(key)
        shutil.copy(os.path.join(self.root, *key.split("/")), path)


def a_day(log, session, rows=None, volume=100):
    log.day(session, [{**r, "volume": volume} for r in rows or universe()])
    log.summary(session, [srow(u, 0.2 + int(session[-2:]) / 100) for u in ("AAA", "BBB", "CCC")])


@pytest.fixture(scope="module")
def the_log(tmp_path_factory):
    """24 logged days, built once."""
    log = Seed(tmp_path_factory.mktemp("log"))
    for i, d in enumerate(DAYS):
        a_day(log, d, volume=100 + i)
    return log.root


@pytest.fixture
def pod(tmp_path, monkeypatch, the_log):
    """One bucket and one volume. `restart(role)` is a new web process: it remembers nothing."""
    shutil.copytree(the_log, tmp_path / "r2")
    bucket, log = Bucket(tmp_path / "r2"), Seed(tmp_path / "r2")
    monkeypatch.setenv("OPTIONS_SCREENER_ENABLED", "1")
    monkeypatch.setenv("OPTIONS_SIZZLE_ENABLED", "1")
    monkeypatch.setenv("OPTIONS_LOG_KEPT_DIR", str(tmp_path / "kept"))
    monkeypatch.setattr(oi_change, "cache_dir", lambda: str(tmp_path / "interest"))
    monkeypatch.setenv("OI_MARKET_PERSIST_DIR", str(tmp_path / "interest_lists"))
    monkeypatch.setattr(kept, "BREATH_S", 0)
    monkeypatch.setattr(flow_backup, "_r2_client", lambda: bucket)
    monkeypatch.setattr(flow_backup, "_bucket", lambda: "b")
    monkeypatch.setitem(CLOCK, "now", NOW)
    monkeypatch.setattr(iv_history, "_now_et", lambda now=None: now or CLOCK["now"])
    monkeypatch.setattr(svc, "_store_override", None)

    class Pod:
        started = 0
        root = tmp_path / "kept"

        def restart(self, role="leader"):
            self.started += 1
            monkeypatch.setattr(web_roles, "_role", role)
            monkeypatch.setenv("OPTIONS_SCREENER_CACHE_DIR", str(tmp_path / f"process{self.started}"))
            monkeypatch.setattr(svc, "_default_store", None)
            monkeypatch.setattr(kept, "_held", {"id": None, "store": None})
            for memory in (svc._RANK_CACHE, svc._SCREEN_CACHE, svc._LACKING):
                memory.clear()
            oi_change.reset()
            oi_market.reset()
            bucket.listed, bucket.got = 0, []

        def look(self):
            """A look of the keeper's, in its own process: what this one remembers stays as it was."""
            mine = svc._default_store
            svc._default_store = None
            try:
                return kept.look()
            finally:
                svc._default_store = mine

        def files(self):
            return sorted(p.name for p in self.root.iterdir())
    it = Pod()
    it.bucket, it.log = bucket, log
    it.restart()
    yield it
    for memory in (svc._RANK_CACHE, svc._SCREEN_CACHE, svc._LACKING):
        memory.clear()
    oi_change.reset()
    oi_market.reset()


def ask(url):
    app = FastAPI()
    app.include_router(routes.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": "u1", "role": "member", "plan": "pro"}
    return TestClient(app).get(url)


def handed(r):
    return r.headers.get(wfp.HAND_OFF_HEADER.decode()) == "1"


def answers():
    """What a member's lists ask, and the ranking the Terminal reads."""
    said = {url: ask(url).json() for url in (*URLS, f"{URLS[0]}?preset=tight_spread_liquid", f"{URLS[0]}?underlyings=AAA&iv_min=80",
                                             f"{URLS[1]}?min_volume=300&sort=call_share", f"{URLS[2]}?symbols=BBB")}
    return {**said, "sizzle": json.loads(json.dumps(sizzle.get()))}


# ── what is kept is what the log says ─────────────────────────────────────────────────────────────────────────────────

def test_what_is_kept_answers_what_the_log_itself_does(pod):
    by_itself = answers()
    assert by_itself[URLS[0]]["matched"] > 3 and len(by_itself[URLS[1]]["ranked"]) == 3      # not a comparison of nothings
    assert len(by_itself[URLS[2]]["ranked"]) == 3 and by_itself["sizzle"]["ranked"]
    assert pod.look() == f"{DAYS[-2]}, {DAYS[-1]} and 3 rankings kept"
    pod.restart()
    assert answers() == by_itself


def test_after_a_restart_nobody_waits_for_a_download_or_a_ranking(pod, monkeypatch):
    pod.look()
    said, count = answers(), svc.lacking
    pod.restart()
    for slow in ("unusual_volume", "iv_percentile"):
        monkeypatch.setattr(svc, slow, lambda *a, **k: pytest.fail("ranked on a request"))
    monkeypatch.setattr(svc, "lacking", lambda con, *some: count(con, *some) if some else pytest.fail("all counted on a request"))
    assert answers() == said
    assert (pod.bucket.listed, pod.bucket.got) == (0, [])
    monkeypatch.setattr(kept, "_read", lambda path: pytest.fail("read again, and nothing had changed"))
    svc._SCREEN_CACHE.clear()
    assert answers() == said


def test_a_follower_answers_what_the_leader_does_and_never_asks_the_bucket(pod):
    pod.look()
    pod.restart()
    lead = {url: ask(url).json() for url in URLS}
    pod.restart("follower")
    for url in URLS:
        r = ask(url)
        assert r.status_code == 200 and not handed(r) and r.json() == lead[url], url
    assert (pod.bucket.listed, pod.bucket.got) == (0, [])


def test_every_list_that_is_kept_is_a_followers_to_answer():
    assert set(URLS) <= set(wfp.FOLLOWER_ROUTES)


def test_a_question_it_cannot_read_is_refused_by_a_follower_too(pod):
    pod.look()
    pod.restart("follower")
    assert [ask(f"{url}?nonsense=1").status_code for url in URLS] == [422, 422, 422]


def test_after_a_restart_the_first_look_at_the_open_interest_change_has_its_rows(pod):
    pod.look()
    pod.restart()
    pair = oi_change.prepare()
    assert os.path.exists(pair["path"]) and os.path.exists(pair["prior_path"]) and pair["path"] != pair["prior_path"]
    oi_market._save(oi_market.build(pair))                  # the jobs process's part, as each evening
    for url in (f"{INTEREST}/AAA", INTEREST):
        pod.restart()
        said = ask(url).json()
        assert (said["status"], said["prior_session"], said["session"]) == ("ok", DAYS[-2], DAYS[-1]) and "rows" in said, url
        assert (pod.bucket.listed, pod.bucket.got) == (0, []) and oi_market.builds_started == 0


def test_the_first_look_after_a_new_session_is_that_sessions_open_interest(pod, monkeypatch):
    pod.look()
    assert ask(f"{INTEREST}/AAA").json()["session"] == S
    a_day(pod.log, "2026-10-05", volume=900)
    pod.look()
    assert ask(f"{INTEREST}/AAA").json()["session"] == S    # what is held, until it is time to look again
    monkeypatch.setattr(oi_change, "RECHECK_S", 0.0)
    said = ask(f"{INTEREST}/AAA").json()
    assert (said["status"], said["prior_session"], said["session"]) == ("ok", S, "2026-10-05")


def _unreadable(store=None):
    raise OSError("not readable")


def test_files_that_cannot_be_read_leave_the_open_interest_there_is(pod, monkeypatch):
    pod.look()
    said = ask(f"{INTEREST}/AAA").json()
    monkeypatch.setattr(oi_change, "RECHECK_S", 0.0)
    monkeypatch.setattr(oi_change, "prepare", _unreadable)
    assert [ask(f"{INTEREST}/AAA").json() for _ in range(2)] == [said, said]      # as it fails, and while that is held
    pod.restart()
    assert ask(f"{INTEREST}/AAA").status_code == 503                              # nothing to show: said in words


def test_only_files_that_are_there_are_waited_for(pod, monkeypatch):
    """A download is behind the request, as it always was: with nothing kept, and in a store of its own."""
    waits = []

    class Told(threading.Event):
        def wait(self, timeout=None):
            waits.append(timeout)
            return super().wait(timeout)
    monkeypatch.setattr(oi_change, "threading", SimpleNamespace(Event=Told, Thread=threading.Thread))
    own = svc.LocalStore(pod.log.root)
    ask(f"{INTEREST}/AAA")
    assert waits.pop() == 0 and oi_change.oi_change("AAA", wait_s=60)["status"] == "ok"
    pod.look()
    pod.restart()
    waits.clear()
    oi_change.oi_change("AAA", store=own)
    assert waits.pop() == 0 and oi_change.oi_change("AAA", store=own, wait_s=60)["status"] == "ok"
    pod.restart()
    waits.clear()
    assert ask(f"{INTEREST}/AAA").json()["status"] == "ok" and waits == [oi_change.KEPT_WAIT_S]


# ── with nothing kept, all is as it was ───────────────────────────────────────────────────────────────────────────────

def test_with_nothing_kept_the_leader_reads_the_log_itself(pod):
    assert ask(URLS[0]).json()["session"] == S
    assert pod.bucket.listed == 1 and f"options_log/2026/{S}.screen.sqlite.gz" in pod.bucket.got


def test_with_nothing_kept_a_follower_hands_over_and_fetches_nothing(pod):
    pod.restart("follower")
    assert all(handed(ask(url)) for url in URLS)
    assert (pod.bucket.listed, pod.bucket.got) == (0, [])


def test_no_test_and_no_suite_reads_the_shared_volume(monkeypatch):
    monkeypatch.delenv("OPTIONS_LOG_KEPT_DIR", raising=False)
    assert kept._dir() is None and kept.store() is None and kept.look() == "off"


def test_the_screeners_switch_off_the_keeper_does_nothing(pod, monkeypatch):
    monkeypatch.setenv("OPTIONS_SCREENER_ENABLED", "0")
    assert pod.look() == "off" and pod.bucket.listed == 0 and not pod.root.exists()


# ── the keeper ────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_look_at_an_unchanged_log_is_one_listing(pod):
    pod.look()
    assert pod.bucket.listed == 1 and len(pod.bucket.got) == len(set(pod.bucket.got)) > 2 * len(DAYS)
    before = {f: (pod.root / f).stat().st_mtime_ns for f in pod.files()}
    pod.restart()                                                                           # a new jobs process, too
    assert pod.look() == "unchanged"
    assert (pod.bucket.listed, pod.bucket.got) == (1, [])
    assert {f: (pod.root / f).stat().st_mtime_ns for f in pod.files()} == before


def test_a_new_session_answers_only_once_it_is_whole(pod, monkeypatch):
    pod.look()
    pod.restart()
    assert ask(URLS[0]).json()["session"] == S
    held, day, made = kept.store(), "2026-10-05", svc.RANKINGS["iv_percentile:whole"]
    CLOCK["now"] = dt.datetime(2026, 10, 5, 18, 0, tzinfo=NOW.tzinfo)
    a_day(pod.log, day, volume=900)
    seen, asking, real = [], [], svc.lacking

    def meanwhile(does):
        def asked(*a, **k):
            if not asking:                                  # a member's own question never comes back here
                asking.append(True)
                seen.append([ask(url).json()["session"] for url in URLS])
                asking.clear()
            return does(*a, **k)
        return asked
    monkeypatch.setattr(svc, "lacking", meanwhile(real))                                    # the new file is open ...
    monkeypatch.setitem(svc.RANKINGS, "iv_percentile:whole", meanwhile(made))               # ... and it is being ranked
    assert pod.look() == f"{S}, {day} and 3 rankings kept"
    assert seen == [[S, S, S]] * 2                          # the one new file: the other one was there, and counted
    assert [ask(url).json()["session"] for url in URLS] == [day, day, day]
    # a request that had begun on the old one still finds every file of it ...
    assert all(os.path.exists(held.screen_db(d)) for d in held.screen_sessions()) and held.ranking("iv_percentile:whole")
    a_day(pod.log, "2026-10-06", volume=900)
    pod.look()
    assert held.screen_db(DAYS[-2]) and not os.path.exists(held.screen_db(DAYS[-2]))        # ... until the one after


def test_a_file_that_is_replaced_is_brought_again_beside_the_old_one(pod):
    pod.look()
    pod.restart()
    before, was = ask(URLS[0]).json(), kept.store().screen_db(S)
    a_day(pod.log, S, [r for r in universe() if r["underlying"] != "AAA"])
    assert pod.look() != "unchanged"
    after = ask(URLS[0]).json()
    assert after["matched"] < before["matched"] and "AAA" not in {r["underlying"] for r in after["rows"]}
    assert kept.store().screen_db(S) != was and os.path.exists(was)


def test_a_day_whose_log_is_due_and_missing_is_named_the_same_evening(pod):
    pod.look()
    assert ask(URLS[2]).json()["missing_sessions"] == []
    CLOCK["now"] = dt.datetime(2026, 10, 5, 17, 0, tzinfo=NOW.tzinfo)
    assert pod.look() == "unchanged"                        # not due yet
    CLOCK["now"] = dt.datetime(2026, 10, 5, 17, 30, tzinfo=NOW.tzinfo)
    assert pod.look() != "unchanged"
    assert ask(URLS[2]).json()["missing_sessions"] == ["2026-10-05"]


def test_a_look_that_is_cut_short_leaves_the_last_one_standing(pod, monkeypatch):
    pod.look()
    pod.restart()
    said, put = answers(), os.replace
    a_day(pod.log, "2026-10-05", volume=900)

    def cut(src, dst):
        if str(dst).endswith(kept.SAID):
            raise OSError("the process was stopped")
        put(src, dst)
    with monkeypatch.context() as m:
        m.setattr(kept.os, "replace", cut)
        with pytest.raises(OSError):
            pod.look()
    svc._SCREEN_CACHE.clear()
    assert answers() == said
    assert pod.look() == f"{S}, 2026-10-05 and 3 rankings kept"


def test_a_ranking_switched_on_later_is_made_at_the_next_look(pod, monkeypatch):
    monkeypatch.setenv("OPTIONS_SIZZLE_ENABLED", "0")
    assert pod.look() == f"{DAYS[-2]}, {DAYS[-1]} and 2 rankings kept"
    monkeypatch.setenv("OPTIONS_SIZZLE_ENABLED", "1")
    assert pod.look() == f"{DAYS[-2]}, {DAYS[-1]} and 3 rankings kept"


def test_only_what_is_named_is_left_on_the_volume(pod):
    pod.look()
    (pod.root / "2026-09-30-abc.sqlite.gz.part").write_bytes(b"cut short by a restart")
    for i, day in enumerate(("2026-10-05", "2026-10-06", "2026-10-07")):
        a_day(pod.log, day, volume=500 + i)
        was = set(kept._read(str(pod.root / kept.SAID))["rankings"].values())
        pod.look()
    said = kept._read(str(pod.root / kept.SAID))
    assert list(said["screens"]) == ["2026-10-06", "2026-10-07"] and len(said["rankings"]) == 3
    assert [f[:10] for f in pod.files() if f.endswith(".sqlite")] == ["2026-10-05", "2026-10-06", "2026-10-07"]
    assert {f for f in pod.files() if f.endswith(".json")} == {kept.SAID} | set(said["rankings"].values()) | was
    assert not [f for f in pod.files() if f.endswith(".part")]


# ── other code, broken files, a ranking that fails ────────────────────────────────────────────────────────────────────

def test_a_ranking_of_other_code_is_never_served_and_is_made_again(pod, monkeypatch):
    pod.look()
    pod.restart()
    said = answers()
    monkeypatch.setattr(kept, "code", lambda: "another build")
    pod.restart("follower")
    assert not handed(ask(URLS[0])) and handed(ask(URLS[1])) and handed(ask(URLS[2]))       # the lists are not rankings
    assert kept.store().lacking(S) is None                  # counted again: another build may ask for other numbers
    pod.restart()
    assert answers() == said and pod.bucket.listed == 1     # the leader made them itself, as it did before
    pod.restart()
    assert pod.look() == f"{DAYS[-2]}, {DAYS[-1]} and 3 rankings kept"
    assert not [k for k in pod.bucket.got if k.endswith("screen.sqlite.gz")]                # the files are the log's
    pod.restart("follower")
    assert not any(handed(ask(url)) for url in URLS)
    monkeypatch.setattr(kept, "code", lambda: "a third build")
    monkeypatch.setitem(svc.RANKINGS, "iv_percentile:whole", lambda store=None: 1 / 0)
    pod.restart()
    assert pod.look() == f"{DAYS[-2]}, {DAYS[-1]} and 2 rankings kept, to be tried again"
    pod.restart("follower")
    assert handed(ask(URLS[2]))                             # the second build's, though it is still on the volume


def test_the_mark_of_the_code_is_the_code_that_ranks(monkeypatch, tmp_path):
    marks = {kept.code.__wrapped__()}
    for mod in (svc, iv_history, sizzle):
        other = tmp_path / "other.py"
        with open(mod.__file__, "rb") as fh:
            other.write_bytes(fh.read() + b"\n# changed\n")
        with monkeypatch.context() as m:
            m.setattr(mod, "__file__", str(other))
            marks.add(kept.code.__wrapped__())
    assert len(marks) == 4


@pytest.mark.parametrize("harm", ["no list", "torn list", "another shape", "a file gone", "a file cut short", "a ranking gone"])
def test_what_is_broken_is_not_there_and_the_next_look_mends_it(pod, harm):
    pod.look()
    said = answers()
    listed = kept._read(str(pod.root / kept.SAID))
    newest = pod.root / listed["screens"][S]["file"]
    if harm == "no list":
        (pod.root / kept.SAID).unlink()
    elif harm == "torn list":
        (pod.root / kept.SAID).write_text(json.dumps(listed)[:-30])
    elif harm == "another shape":
        (pod.root / kept.SAID).write_text('{"screens": []}')
    elif harm == "a file gone":
        newest.unlink()
    elif harm == "a file cut short":
        newest.write_bytes(newest.read_bytes()[:-4096])
    else:
        (pod.root / listed["rankings"]["iv_percentile:whole"]).unlink()
    pod.restart("follower")
    assert kept.store() is None and all(handed(ask(url)) for url in URLS)
    pod.restart()
    assert answers() == said                                # the log itself
    pod.restart()
    assert pod.look() != "unchanged"
    pod.restart("follower")
    assert not any(handed(ask(url)) for url in URLS)


def test_a_ranking_that_cannot_be_read_is_made_from_the_log(pod):
    pod.look()
    said = answers()
    pod.restart()
    assert kept.store()
    for name in kept._read(str(pod.root / kept.SAID))["rankings"].values():
        (pod.root / name).write_text("{")
    assert answers() == said
    pod.restart("follower")
    assert not handed(ask(URLS[0])) and handed(ask(URLS[1])) and handed(ask(URLS[2]))


def test_one_ranking_that_fails_holds_up_nothing_else(pod, monkeypatch, capsys):
    def broken(store=None):
        raise ValueError("a day's file it cannot read")
    with monkeypatch.context() as m:
        m.setitem(svc.RANKINGS, "iv_percentile:whole", broken)
        assert pod.look() == f"{DAYS[-2]}, {DAYS[-1]} and 2 rankings kept, to be tried again"
        assert "iv_percentile:whole was not ranked: ValueError: a day's file it cannot read" in capsys.readouterr().out
        pod.restart("follower")
        assert not handed(ask(URLS[0])) and not handed(ask(URLS[1])) and handed(ask(URLS[2]))
    pod.restart()
    assert pod.look() == f"{DAYS[-2]}, {DAYS[-1]} and 3 rankings kept"                      # nothing new in the log
    first = ask(URLS[2]).json()
    a_day(pod.log, "2026-10-05", volume=900)
    with monkeypatch.context() as m:
        m.setitem(svc.RANKINGS, "iv_percentile:whole", broken)
        pod.look()
    assert ask(URLS[0]).json()["session"] == "2026-10-05"
    assert ask(URLS[2]).json() == first                     # the last one that was made, and it names its session


def test_every_look_has_the_newest_file_read_through_before_anything_else(pod, monkeypatch):
    read, really = [], kept._at_hand
    pod.log.day(S, a_market(random.Random(1)))              # larger than the day before it
    monkeypatch.setattr(kept, "_at_hand", lambda root, said: read.append((sorted(said["screens"]), really(root, said), pod.bucket.listed)))
    pod.look()
    assert read == [([], 0, 0)]                             # nothing is kept yet
    monkeypatch.setattr(kept, "CHUNK", 5000)
    pod.restart()
    assert pod.look() == "unchanged"
    older, newest = (os.path.getsize(kept.store().screen_db(d)) for d in (DAYS[-2], S))
    assert newest > older > 2 * kept.CHUNK and read[1:] == [([DAYS[-2], S], newest, 0)]


def test_the_bucket_out_of_reach_leaves_what_is_kept_where_it_is(pod, monkeypatch):
    pod.look()
    pod.restart()
    said = answers()

    def out(self):
        raise RuntimeError("no answer")
    monkeypatch.setattr(svc.R2Store, "_client", out)
    pod.restart()
    with pytest.raises(RuntimeError):
        pod.look()
    assert answers() == said


# ── the task ──────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_jobs_process_takes_the_task_and_starts_it_once(monkeypatch, capsys):
    assert kept.JOB in jobs_split.MOVED_BY_DEFAULT and jobs_split.starter(kept.JOB) is kept.start
    began = []

    class Thread:
        def __init__(self, target, name):
            self.target = target

        def start(self):
            began.append(self.target)
    from api.services import bars_cpu_pin
    monkeypatch.setattr(bars_cpu_pin, "background_thread", Thread)
    monkeypatch.setattr(kept, "_started", False)
    kept.start()
    kept.start()
    assert len(began) == 1

    class Enough(BaseException):
        pass
    did, waits = iter(["unchanged", RuntimeError("no answer"), "two sessions kept", None]), []

    def look():
        one = next(did)
        if one is None:
            raise Enough
        if isinstance(one, Exception):
            raise one
        return one
    monkeypatch.setattr(kept, "look", look)
    monkeypatch.setattr(kept.time, "sleep", waits.append)
    with pytest.raises(Enough):
        began[0]()
    assert waits == [kept.FIRST_LOOK_S] + [kept.LOOK_S] * 3                                 # a failed look is not the last
    said = capsys.readouterr().out.splitlines()             # printed: the jobs process drops an INFO line
    assert said[0] == "[options-kept] the look failed: RuntimeError: no answer"
    assert len(said) == 2 and said[1].startswith("[options-kept] two sessions kept in 0.")


def test_the_main_process_starts_it_only_where_the_task_is_its_own():
    with open(os.path.join(os.path.dirname(routes.__file__), "..", "main.py"), encoding="utf-8") as fh:
        main = fh.read()
    given_back = main.index("_js_olk.on_handback(_options_log_kept.JOB, _options_log_kept.start)")
    assert "        if _js_olk.leader_runs(_options_log_kept.JOB):\n            _options_log_kept.start()\n" in main
    assert main.count("_options_log_kept.start()") == 1 and given_back < main.index("_js.start_handback_watch()")


# ── the questions themselves: one scan where there were four ──────────────────────────────────────────────────────────

def a_market(rng, n=700):
    """Contracts of twelve stocks, one of them with adjusted contracts, with numbers missing here and there."""
    rows = []
    for i in range(n):
        und = f"S{chr(65 + i % 12)}"
        maybe = lambda v, p=0.12: None if rng.random() < p else v                           # noqa: E731
        bid = round(rng.uniform(0, 5), 2)
        one = c(und, rng.choice(("call", "put")), 50 + i, rng.choice(("2026-10-09", "2026-11-20", "2027-01-15")),
                px=maybe(100.0, 0.05), iv=maybe(rng.uniform(0.1, 2)), delta=maybe(rng.uniform(-1, 1)), bid=maybe(bid),
                ask=maybe(round(bid + rng.uniform(0, 1), 2)), oi=maybe(rng.randrange(0, 5000)), vol=maybe(rng.randrange(1, 900)))
        if i % 17 == 0:
            one["contract"] = one["contract"].replace(f"O:{und}", f"O:{und}1")
        rows.append(one)
    return rows


def a_question(rng):
    top = {"dte": 120, "otm": 60, "delta": 1, "spread": 80, "oi": 5000, "volume": 900, "iv": 200, "bid": 5, "ask": 6}
    asked = {k: round(rng.uniform(0, top[k.rsplit("_", 1)[0]]), 2) for k in svc._RANGE if rng.random() < 0.2}
    for k, some in (("type", ("call", "put", "any")), ("sort", tuple(svc._SORTS)), ("order", ("asc", "desc")),
                    ("limit", (1, 7, 500)), ("underlyings", ("SA", "SB,SC", "SD,NONE"))):
        if rng.random() < 0.4:
            asked[k] = rng.choice(some)
    return asked


def by_hand(contracts, asked):
    """What a screen must say, worked out one contract at a time."""
    q = svc.normalize_query(asked)
    pool = [r for r in contracts if not any(ch.isdigit() for ch in r["contract"][2:-15])
            and (not q.get("underlyings") or r["underlying"] in q["underlyings"])]
    asks = [(col, op, int(round(q[k] * scale))) for k, (col, op, scale) in svc._RANGE.items() if k in q]
    reads = list(dict.fromkeys(col for col, _, _ in asks if col in svc._CAUSE))

    def passes(r):
        if q.get("type") and r["cp"] != q["type"][0].upper():
            return False
        for col, op, bound in asks:
            if r[col] is None:
                return False
            have = abs(r[col]) if col == "delta_m" else r[col]
            if have < bound if op == ">=" else have > bound:
                return False
        return True
    hits = sorted((r for r in pool if passes(r)), key=lambda r: r["contract"])
    by = svc._SORTS[q.get("sort", "open_interest")]
    value = (lambda r: None if r["delta_m"] is None else abs(r["delta_m"])) if "delta_m" in by else (lambda r: r[by])
    some = sorted((r for r in hits if value(r) is not None), key=value, reverse=q.get("order", "desc") == "desc")
    lacks = {r["contract"]: svc._CAUSE[next(col for col in reads if r[col] is None)]
             for r in pool if any(r[col] is None for col in reads)}
    return {"evaluated": len(pool), "matched": len(hits), "lacks": lacks,
            "rows": [r["contract"] for r in some + [r for r in hits if value(r) is None]][:q.get("limit", svc.MAX_ROWS)]}


def test_every_question_gets_the_answer_worked_out_by_hand(pod):
    rng = random.Random(20261228)
    pod.log.day(S, a_market(rng))
    own = svc.R2Store(str(pod.root.parent / "own"))
    pod.look()
    store = kept.store()
    con = sqlite3.connect(store.screen_db(S))
    con.row_factory = sqlite3.Row
    contracts = [dict(r) for r in con.execute("SELECT * FROM contracts")]
    con.close()
    assert len(contracts) > 600
    seen = {"some": 0, "none": 0, "lacking": 0}
    for _ in range(400):
        asked = a_question(rng)
        want = by_hand(contracts, asked)
        for said in (svc.screen(asked, store=store), svc.screen(asked, store=own)):
            cover = said["coverage"]
            assert (cover["evaluated"], cover["not_computable"], said["matched"]) == (
                want["evaluated"], len(want["lacks"]), want["matched"]), asked
            assert [r["contract"] for r in said["rows"]] == want["rows"], asked
            assert len(cover["dropped_symbols"]) == min(len(want["lacks"]), svc.NOT_COMPUTABLE_LISTED), asked
            assert all(want["lacks"][d["ticker"]] == d["detail"] for d in cover["dropped_symbols"]), asked
        seen["some" if want["matched"] else "none"] += 1
        seen["lacking"] += bool(want["lacks"])
    assert min(seen.values()) > 40, seen                    # not a comparison of nothings


def test_what_the_whole_file_lacks_is_counted_once_however_many_questions(pod, monkeypatch):
    counted, real = [], svc.lacking
    monkeypatch.setattr(svc, "lacking", lambda con, *a: counted.append(a) or real(con, *a))
    for asked in ({}, {"oi_min": 1}, {"iv_min": 10}, {"preset": "tight_spread_liquid"}):
        svc.screen(asked)
    assert counted == [()]
    svc.screen({"underlyings": "AAA"})                      # its own few contracts, by the index
    assert len(counted) == 2 and counted[1][1] == ["AAA"]


def test_a_ranking_is_made_from_the_days_themselves(pod):
    pod.look()
    pod.restart()
    assert svc.unusual_volume()["ranked"] and svc.iv_percentile()["ranked"] and pod.bucket.listed == 1


def test_a_file_replaced_in_its_place_is_counted_again(pod):
    log = svc.LocalStore(pod.log.root)
    assert svc.screen({}, store=log)["coverage"]["evaluated"] == len(universe())
    pod.log.day(S, universe()[:4])
    later = os.path.getmtime(log.screen_db(S)) + 5
    os.utime(log.screen_db(S) + ".gz", (later, later))
    assert svc.screen({"oi_min": 0}, store=log)["coverage"]["evaluated"] == 4


def test_the_tape_is_ranked_and_kept_when_the_log_has_no_volume(pod):
    for i, d in enumerate(DAYS):
        pod.log.day(d, [{**r, "volume": None} for r in universe()])
        _tape_day(pod.log, d, [("AAA", 10 + i), ("BBB", 5)])
    pod.look()
    pod.restart("follower")
    said = ask(URLS[1]).json()
    assert said["volume_source"] == "flow_tape" and [r["underlying"] for r in said["ranked"]] == ["AAA", "BBB"]
