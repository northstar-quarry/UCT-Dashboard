"""POST /api/screener/days -- what a screen found on each past session (screener/match_days.py).

  D1 a day's count and names are the past-day scan's own answer for it
  D2 a session the archive lacks is a gap; a day off the exchange calendar is not there at all
  D3 nothing is new or gone across a change of the archive's size, and the day says how many stocks there were
  D4 a day is counted once, and again when the archive publishes that session or the one before it anew
  D5 a rule with no history is refused by name and counts nothing
  D6 the counting is done by another process, newest day first, screens taking turns, only while somebody asks
  D7 a failure is said once, then tried again, and never stops the next screen
  D8 the route: paid, a sentence for a wrong number of days
"""
import json
import os
import re
import time
from pathlib import Path

import pytest

from api.services.screener import asof_archive, asof_scan, match_days

STRONG = {"filters": [{"key": "rs_rank", "op": "gte", "min": 90}], "sort": {"key": "rs_rank", "dir": "desc"}}
# Dec 7 to 11 and 14 to 18 2026: two whole weeks
WEEK1, WEEK2 = [20261207, 20261208, 20261209, 20261210, 20261211], [20261214, 20261215, 20261216, 20261217, 20261218]


def rows(strong, others=8):
    return {**{t: {"rs_rank": 95.0, "price": 10.0} for t in strong},
            **{f"X{i}": {"rs_rank": 10.0, "price": 5.0} for i in range(others)}}


@pytest.fixture
def archive(tmp_path, monkeypatch):
    """`put(session, strong stocks, others)` writes one session as the archive holds it.

    ⛔ A machine that runs the real jobs holds the real storage's settings: they are taken away here, for this process
    and for the child it starts, or a test would read the real archive."""
    for k in [k for k in os.environ if k.startswith("DATA_SYNC_")]:
        monkeypatch.delenv(k)
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "none.db"))
    d = tmp_path / "screener_history"
    d.mkdir()
    monkeypatch.setenv("SCREENER_HISTORY_DIR", str(d))
    monkeypatch.setattr(asof_archive, "_AVAIL", {"at": 0.0, "sessions": []})
    asof_archive._LOADED.clear()
    for state in (match_days._KEPT, match_days._JOBS, match_days._FAILED, match_days._SETS, match_days._STATICS):
        state.clear()
    monkeypatch.setattr(asof_scan, "_today_statics", lambda: {})
    monkeypatch.setattr(asof_scan, "latest_session", lambda: 20991231)  # no test reads this machine's prices

    def put(session, strong, others=8, at=None):
        (d / f"{session}.bin").write_bytes(asof_archive.encode_session(session, rows(strong, others), "nightly"))
        asof_archive._LOADED.pop(session, None)
        asof_archive._AVAIL["at"] = 0.0
        asof_archive.available_sessions()
        if at:
            asof_archive._AVAIL["at_map"][session] = at
    yield put
    asof_archive._LOADED.clear()


@pytest.fixture
def here(monkeypatch):
    """Counted on the spot instead of by the thread and its process: `run()` does everything that is waiting."""
    asked = []

    class Near:
        def count(self, ask, sessions):
            asked.append(list(sessions))
            return match_days.count(ask, sessions)

        def stop(self):
            pass

    monkeypatch.setattr(match_days, "_start", lambda: "nobody")
    monkeypatch.setattr(match_days, "IDLE_S", 0.0)
    match_days._THREAD[0] = None

    def run(child=None):
        match_days._THREAD[0] = None
        match_days._run(child or Near())
    run.asked = asked
    yield run
    match_days._THREAD[0] = None


def look(spec=STRONG, days=21):
    got = match_days.answer(spec, days)
    return got, {d["d"]: d for d in got["days"]}


def test_d1_a_day_is_what_the_past_day_scan_finds(archive, here):
    archive(20261217, ["AAA", "BBB", "CCC"])
    archive(20261218, ["BBB", "CCC", "DDD", "EEE"])
    first, by = look()
    assert first["left"] == 2 and by["2026-12-18"] == {"d": "2026-12-18", "n": None, "wait": True}
    here()
    got, by = look()
    assert got["left"] == 0 and len(got["days"]) == 21
    day = by["2026-12-18"]
    assert (day["n"], day["of"], day["new"], day["gone"], day["since"]) == (4, 12, 2, 1, "2026-12-17")
    assert sorted(day["news"]) == ["DDD", "EEE"] and day["gones"] == ["AAA"]
    for d in (20261217, 20261218):
        assert by[asof_scan.ymd_text(d)]["n"] == len(asof_scan.passing_on(STRONG, d, {}, [20261217, 20261218]))
    # the first day the archive holds has nothing before it to be compared with
    assert "new" not in by["2026-12-17"] and "wait" not in by["2026-12-17"]


def test_d1a_a_company_with_two_tickers_counts_once(archive, here, monkeypatch):
    """As the past day's own list has it (`asof_scan.stocks`), or the picture says 5 and the list opened from it shows 4."""
    from api.services.screener import asof_traded
    monkeypatch.setattr(asof_traded, "former", lambda: {"CCC": [["BBB", 20060103, 20261230]]})
    monkeypatch.setattr(asof_scan, "_closes", lambda tickers, sessions: {})
    asof_scan._renamed.cache_clear()
    try:
        archive(20261217, ["AAA", "CCC"])
        archive(20261218, ["AAA", "BBB", "CCC"])
        look(), here()
        day = look()[1]["2026-12-18"]
        assert (day["n"], day["of"], day["new"], day["gone"]) == (2, 10, 0, 0)
    finally:
        asof_scan._renamed.cache_clear()


def test_d1b_the_day_todays_list_still_shows_is_named(archive, here, monkeypatch):
    archive(20261217, ["A"])
    archive(20261218, ["A"])
    assert "live" not in match_days.answer(STRONG, 21), "a newer session has begun: Dec 18 is a past day"
    monkeypatch.setattr(asof_scan, "latest_session", lambda: 20261218)
    assert match_days.answer(STRONG, 21)["live"] == "2026-12-18"

    def broken():
        raise RuntimeError("no such table")
    monkeypatch.setattr(asof_scan, "latest_session", broken)
    assert match_days.answer(STRONG, 21)["live"] == "2026-12-18", "prices that cannot be read never cost the counts"


def test_d2_a_missing_session_is_a_gap_and_a_weekend_is_nothing(archive, here):
    archive(20261211, ["AAA"])
    archive(20261215, ["AAA", "BBB"])
    look(), here()
    got, by = look()
    assert got["days"][-1]["d"] == "2026-12-15" and [d["d"] for d in got["days"][-3:]] == ["2026-12-11", "2026-12-14", "2026-12-15"]
    assert by["2026-12-14"] == {"d": "2026-12-14", "n": None}
    assert by["2026-12-15"]["since"] == "2026-12-11" and by["2026-12-15"]["news"] == ["BBB"]
    assert "2026-11-26" not in by                # Thanksgiving


def test_d3_the_archives_change_of_size_is_never_a_change_of_the_market(archive, here):
    archive(20261215, ["AAA", "BBB"], others=8)
    archive(20261216, ["BBB"], others=40)
    archive(20261217, ["BBB", "CCC"], others=38)   # near enough the same
    look(), here()
    _, by = look()
    assert by["2026-12-16"]["cut"] == 10 and by["2026-12-16"]["of"] == 41
    assert not {"new", "gone", "news", "gones"} & set(by["2026-12-16"])
    assert "cut" not in by["2026-12-17"] and by["2026-12-17"]["news"] == ["CCC"]


def test_d4_counted_once_and_again_when_the_archive_changes(archive, here):
    for d in WEEK2:
        archive(d, ["AAA"])
    look(), here()
    assert sorted(sum(here.asked, [])) == WEEK2
    here.asked.clear()
    match_days._KEPT.clear()                        # a restart: it is on the disk
    got, _ = look()
    here()
    assert got["left"] == 0 and here.asked == []
    # the same screen in another order, with other columns, is the same screen
    assert match_days.answer({**STRONG, "sort": None, "columns": ["price"], "page": 4}, 21)["left"] == 0
    archive(20261216, ["AAA", "ZZZ"], at=5.0)
    got, _ = look()
    assert got["left"] == 2                          # that day, and the next one's new and gone
    here()
    _, by = look()
    assert by["2026-12-16"]["news"] == ["ZZZ"] and by["2026-12-17"]["gones"] == ["ZZZ"]


def test_d5_a_rule_without_history_is_refused_by_name(archive, here):
    archive(20261218, ["AAA"])
    got = match_days.answer({"filters": [{"key": "uct_composite", "op": "gte", "min": 90}]}, 63)
    assert got["days"] == [] and got["left"] == 0 and [r["key"] for r in got["refused"]] == ["uct_composite"]
    assert match_days._JOBS == {}


def test_d5b_a_day_that_cannot_answer_has_no_number(archive, here, monkeypatch):
    archive(20261217, ["AAA"])
    archive(20261218, ["AAA"])
    real = asof_scan.passing_on
    monkeypatch.setattr(asof_scan, "passing_on", lambda spec, s, *a: None if s == 20261217 else real(spec, s, *a))
    look(), here()
    got, by = look()
    assert got["left"] == 0 and by["2026-12-17"] == {"d": "2026-12-17", "n": None}
    assert by["2026-12-18"]["n"] == 1 and "new" not in by["2026-12-18"]


def test_d5c_a_copy_that_could_not_be_read_is_asked_for_again(archive, here, monkeypatch):
    archive(20261217, ["AAA"])
    archive(20261218, ["AAA", "BBB"])
    real, down = asof_archive.load, {20261217}
    monkeypatch.setattr(asof_archive, "load", lambda s: None if s in down else real(s))
    look(), here()
    got, by = look()
    # no number for that day, and nothing said to be new on the next one; neither is asked for again at every look
    assert got["left"] == 0 and by["2026-12-17"] == {"d": "2026-12-17", "n": None}
    assert by["2026-12-18"] == {"d": "2026-12-18", "n": 2, "of": 10}
    down.clear()
    assert look()[0]["left"] == 0
    now = time.time()
    monkeypatch.setattr(match_days.time, "time", lambda: now + match_days.AGAIN_S + 1)
    assert look()[0]["left"] == 2
    here()
    _, by = look()
    assert by["2026-12-17"]["n"] == 1 and by["2026-12-18"]["news"] == ["BBB"]


def test_d5d_an_older_copy_answers_only_until_the_newer_one_can_be_read(archive, here, monkeypatch):
    archive(20261217, ["AAA"], at=1.0)
    archive(20261218, ["AAA"], at=9e9)               # published after the copy on this disk, and nothing to fetch it from
    look(), here()
    assert look()[1]["2026-12-18"]["n"] == 1
    kept = match_days._records(match_days.key_of(match_days.asked(STRONG)))
    assert "again" in kept["20261218"] and "again" not in kept["20261217"]


def test_d6_newest_first_and_screens_take_turns(archive, here, monkeypatch):
    monkeypatch.setattr(match_days, "CHUNK", 2)
    for d in WEEK1 + WEEK2:
        archive(d, ["AAA"])
    other = {"filters": [{"key": "price", "op": "gte", "min": 9}]}
    look(), look(other)
    here()
    assert here.asked[:4] == [[20261218, 20261217], [20261218, 20261217], [20261216, 20261215], [20261216, 20261215]]


def test_d6b_nobody_asking_ends_it(archive, here, monkeypatch):
    for d in WEEK2:
        archive(d, ["AAA"])
    look()
    monkeypatch.setattr(match_days, "WANTED_S", -1.0)
    here()
    assert here.asked == [] and match_days._JOBS == {}


def test_d6c_too_many_screens_drop_the_one_asked_for_longest_ago(archive, here, monkeypatch):
    monkeypatch.setattr(match_days, "MAX_JOBS", 2)
    archive(20261218, ["AAA"])
    for n in (1, 2, 3):
        look({"filters": [{"key": "price", "op": "gte", "min": n}]})
        time.sleep(0.02)
    assert [j["ask"]["filters"][0]["min"] for j in match_days._JOBS.values()] == [2, 3]


def test_d6d_a_process_of_its_own_counts(archive):
    """The real child: its answers are this process's own, and it is not this process."""
    for d in WEEK2:
        archive(d, ["AAA", f"N{d}"])
    assert not asof_archive._r2_configured()
    child = match_days.Child()
    try:
        got = child.count(match_days.asked(STRONG), WEEK2[1:])
        assert child.proc.pid != os.getpid() and child.proc.poll() is None
        assert got == json.loads(json.dumps(match_days.count(match_days.asked(STRONG), WEEK2[1:])))
        first = child.proc
        assert child.count(match_days.asked(STRONG), WEEK2[:1])["20261214"]["n"] == 2 and child.proc is first
        with pytest.raises(RuntimeError):            # said, and the process is still there for the next one
            child.count({"filters": [{"key": "price", "op": "no such", "min": 1}]}, WEEK2[:1])
        assert child.proc.poll() is None
        first.kill(), first.wait()
        assert child.count(match_days.asked(STRONG), WEEK2[:1])["20261214"]["n"] == 2 and child.proc is not first
        # it goes by what this process knows of the archive: a session published again is read again
        archive(20261214, ["AAA", "NEW1", "NEW2"], at=time.time() - 1)
        assert child.count(match_days.asked(STRONG), WEEK2[:1])["20261214"]["n"] == 3
    finally:
        child.stop()
    assert child.proc is None


def test_d6e_the_whole_way_with_the_thread(archive, monkeypatch):
    for d in WEEK2:
        archive(d, ["AAA"])
    monkeypatch.setattr(match_days, "IDLE_S", 0.2)
    until = time.monotonic() + 60
    while (got := match_days.answer(STRONG, 21))["left"] and time.monotonic() < until:
        time.sleep(0.05)
    assert got["left"] == 0 and got["days"][-1]["n"] == 1
    thread = match_days._THREAD[0]
    if thread is not None:
        thread.join(20)
    assert match_days._THREAD[0] is None             # nothing left to do: the thread and its process are gone


def test_d7_a_failure_is_said_then_tried_again(archive, here):
    archive(20261218, ["AAA"])
    other = {"filters": [{"key": "price", "op": "gte", "min": 9}]}

    tries = []

    class Broken:
        def count(self, ask, sessions):
            if ask == match_days.asked(STRONG):
                tries.append(1)
                assert len(tries) < 3
                raise RuntimeError("no")
            return match_days.count(ask, sessions)

        def stop(self):
            pass
    look(), look(other)
    here(Broken())
    assert len(tries) == 1                           # not over and over while the page waits
    got, _ = look()
    assert got["failed"] is True and got["left"] == 1
    assert "failed" not in look(other)[0] and look(other)[0]["left"] == 0
    match_days._FAILED[match_days.key_of(match_days.asked(STRONG))] -= match_days.FAILED_S
    assert "failed" not in look()[0]
    here()
    assert look()[0]["left"] == 0


def test_d8_the_route(archive, here):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.routers import screener as router
    app = FastAPI()
    app.include_router(router.router)
    app.dependency_overrides[router.require_paid] = lambda: {"id": "u1"}
    c = TestClient(app)
    assert c.post("/api/screener/days", json={"spec": STRONG}).status_code == 400       # no archive yet
    archive(20261218, ["AAA"])
    r = c.post("/api/screener/days", json={"spec": STRONG, "days": 21})
    assert r.status_code == 200 and r.json()["left"] == 1 and len(r.json()["days"]) == 21
    r = c.post("/api/screener/days", json={"spec": STRONG, "days": 22})
    assert r.status_code == 400 and "21, 63, 126, 252" in r.json()["detail"]


def test_the_disk_keeps_the_screens_opened_last(archive, here, monkeypatch):
    monkeypatch.setattr(match_days, "KEEP_ON_DISK", 2)
    d = match_days._dir()
    for i, name in enumerate(("old", "mid", "new")):
        p = os.path.join(d, f"{name}.json")
        with open(p, "w", encoding="utf-8") as f:
            f.write("{}")
        os.utime(p, (1000 + i, 1000 + i))
    match_days._prune()
    assert sorted(os.listdir(d)) == ["mid.json", "new.json"]


def test_the_page_offers_the_lengths_the_server_counts():
    page = (Path(__file__).resolve().parents[1] / "app/src/pages/screener/workspace/analysis/asks.js").read_text(encoding="utf-8")
    offered = re.search(r"LOOKS = Object\.freeze\(\[(.+)\]\)", page).group(1)
    assert tuple(int(n) for n in re.findall(r"\[(\d+),", offered)) == match_days.LOOKS
