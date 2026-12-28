"""The Screener's filter names are there at once, whatever the server is doing (2026-12-28).

A restart cut the nightly build short. Three minutes after its last row nobody had measured the rows as they stood, so the
next member's page measured them inside its own request, on a process busy with its own start: 69 s, and 29 s for the page
that waited behind it. Until then the Screener named its rules by their internal keys and offered no filters.

Now a request is served the last measured copy and the measure runs behind it (`distribution`); the copy holds everything the
list of filters reads off the rows, its choices included; and a web follower answers from the same copy.
"""
import json
import sqlite3
import threading
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user, get_current_user_with_plan
from api.routers import screener as screener_mod
from api.services import web_follower_proxy as wfp, web_roles
from api.services.screener import distribution, filters, query, shared_state, snapshot_db as db

PAID = {"id": "u1", "role": "member", "plan": "pro"}
REAL_SPAWN = distribution._spawn
WHOLE, LISTED = filters.choice_columns()
WORDS = ("Zinc", "alpha", "Énergie", "Beta")
TOKENS = (",hammer,doji,", ",doji,", ",flat_base,")


def _rows(price=1.0, built_at=1, n=140):
    """Every column a filter takes its choices from holds something, and blanks as well."""
    return [{"ticker": f"T{i:04d}", "price": price * (10 + i), "snapshot_date": "2026-12-24", "built_at": built_at,
             **{c: (None, "", *WORDS)[i % 6] for c in WHOLE}, **{c: (None, "", *TOKENS)[i % 5] for c in LISTED}}
            for i in range(n)]


@pytest.fixture(autouse=True)
def behind(tmp_path, monkeypatch):
    """One volume with a measured snapshot. What is started behind a request waits in the list until `run()`."""
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(shared_state, "_root", lambda: str(tmp_path / "shared"))
    monkeypatch.setattr(web_roles, "_role", "leader")
    started = []
    monkeypatch.setattr(distribution, "_spawn", started.append)
    db.init_db()
    distribution.invalidate()
    filters._SHARED_CACHE.clear()
    db.upsert_rows(_rows())

    def run():
        assert len(started) == 1, started
        started.pop()()
    run.started = started
    yield run
    for fn in started:                      # never leave the one refresh behind taken
        fn()
    distribution.invalidate()
    filters._SHARED_CACHE.clear()


def _fails(*_a, **_k):
    raise sqlite3.OperationalError("database is locked")


def _another_process():
    """The volume, and nothing of what this process remembers."""
    distribution._CACHE.clear()
    distribution._LAST.clear()
    distribution._SAVED.clear()
    filters._SHARED_CACHE.clear()


def _median():
    return distribution.distributions()["columns"]["price"]["p50"]


# ───────────────────────── a request never measures ─────────────────────────

def test_a_request_is_served_the_last_copy_and_the_rows_are_measured_behind_it(behind, monkeypatch):
    before = distribution.distributions()
    db.upsert_rows(_rows(price=2.0, built_at=2))
    with monkeypatch.context() as m:
        m.setattr(distribution, "compute", lambda conn: pytest.fail("a request measured the table"))
        for _ in range(3):
            assert distribution.distributions() == before
    behind()                                # `run` checks that three requests started one
    assert _median() == before["columns"]["price"]["p50"] * 2
    assert behind.started == []


def test_a_page_opened_during_the_measure_does_not_wait_for_it(monkeypatch):
    before = distribution.distributions()
    db.upsert_rows(_rows(price=2.0, built_at=2))
    monkeypatch.setattr(distribution, "_spawn", REAL_SPAWN)
    busy, go, real = threading.Event(), threading.Event(), distribution.compute

    def slow(conn):
        busy.set()
        assert go.wait(20)
        return real(conn)
    monkeypatch.setattr(distribution, "compute", slow)
    try:
        assert distribution.distributions() == before
        assert busy.wait(20), "nothing was measured behind the request"
        asked = time.monotonic()
        assert distribution.distributions() == before
        assert time.monotonic() - asked < 5
    finally:
        go.set()
    for _ in range(400):
        if not distribution._REFRESHING.locked():
            break
        time.sleep(0.05)
    assert _median() == before["columns"]["price"]["p50"] * 2


def test_a_measure_that_fails_leaves_the_last_copy_and_is_tried_again(behind, monkeypatch):
    before = distribution.distributions()
    db.upsert_rows(_rows(price=2.0, built_at=2))
    with monkeypatch.context() as m:
        m.setattr(distribution, "compute", _fails)
        assert distribution.distributions() == before
        behind()
        assert distribution.distributions() == before
    behind()
    assert _median() == before["columns"]["price"]["p50"] * 2


def test_a_table_that_cannot_be_read_is_answered_with_the_last_copy(monkeypatch):
    before = distribution.distributions()
    monkeypatch.setattr(db, "connect", _fails)
    assert distribution.distributions() == before
    distribution.invalidate()
    assert distribution.distributions() == {"basis": None, "columns": {}}


def test_the_boot_measures_what_a_cut_build_left_and_nothing_while_one_writes(monkeypatch):
    before = distribution.distributions()
    db.upsert_rows(_rows(price=2.0, built_at=int(time.time())))
    _another_process()
    distribution.refresh()                  # a build is writing: the last copy stands
    assert distribution.distributions() == before
    db.upsert_rows(_rows(price=2.0, built_at=int(time.time()) - distribution.BUILD_QUIET_S - 5))
    distribution.refresh()
    assert _median() == before["columns"]["price"]["p50"] * 2


# ───────────── the rating pass: other values, the same fingerprint ─────────────

def _rate(price):
    with db.connect() as conn:
        conn.execute("UPDATE screener_rows SET price = price * ?", (price,))
        conn.commit()


def test_the_rating_pass_is_measured_again_and_every_process_has_it(behind, monkeypatch):
    before = distribution.distributions()
    _rate(2)
    assert distribution.distributions() == before    # nothing moved that a fingerprint could see
    real = distribution.compute

    def meanwhile(conn):
        said = []                           # a thread of its own: a request that waits for this measure would never end
        page = threading.Thread(target=lambda: said.append(distribution.distributions()), daemon=True)
        page.start()
        page.join(10)
        assert said == [before]
        return real(conn)
    monkeypatch.setattr(distribution, "compute", meanwhile)
    distribution.remeasure()
    monkeypatch.setattr(distribution, "compute", real)
    assert _median() == before["columns"]["price"]["p50"] * 2
    _another_process()
    assert _median() == before["columns"]["price"]["p50"] * 2


def test_a_rating_pass_measure_that_fails_is_said_and_done_behind_the_next_request(behind, monkeypatch):
    before = distribution.distributions()
    _rate(2)
    with monkeypatch.context() as m:
        m.setattr(distribution, "compute", _fails)
        with pytest.raises(sqlite3.OperationalError):
            distribution.remeasure()
    assert distribution.distributions() == before
    behind()
    assert _median() == before["columns"]["price"]["p50"] * 2


def test_a_measure_begun_before_the_pass_is_not_taken_for_one_after_it(monkeypatch):
    distribution.distributions()
    real, said = distribution.compute, []
    monkeypatch.setattr(distribution, "compute", lambda conn: said.append(1) or real(conn))
    old = json.loads(json.dumps(distribution.distributions()))
    _rate(2)
    path = db.get_db_path()

    def late(p, key, out, write=distribution._write_disk):
        write(p, key, out)
        if key is None:                     # the one begun earlier ends between the mark and the new measure
            write(p, distribution._rows_now(p), old)
    monkeypatch.setattr(distribution, "_write_disk", late)
    distribution.remeasure()
    assert said == [1]
    assert distribution._saved(path)[1]["columns"]["price"]["p50"] == old["columns"]["price"]["p50"] * 2


# ───────────────────────── the choices, in the same copy ─────────────────────────

def _presets(meta):
    return {f["key"]: f["presets"] for f in meta["filters"]
            if filters.FILTERS.get(f["key"], {}).get("options_column") or filters.FILTERS.get(f["key"], {}).get("options_list_column")}


def test_the_saved_choices_are_the_ones_a_read_of_the_table_gives():
    held = distribution.distributions()["choices"]
    assert WHOLE and LISTED and set(held) == {*WHOLE, *LISTED}
    for col in WHOLE:
        assert filters._value_presets(held[col]) == filters._distinct_options(col)
        assert len(held[col]) == len(WORDS)
    for col in LISTED:
        assert filters._token_presets(held[col]) == filters._distinct_list_options(col)
        assert held[col] == ["doji", "flat_base", "hammer"]


def test_the_list_of_filters_reads_no_table(monkeypatch):
    dist = distribution.distributions()
    said, real = [], db.connect

    def traced(*a, **k):
        conn = real(*a, **k)
        conn.set_trace_callback(said.append)
        return conn
    monkeypatch.setattr(db, "connect", traced)
    built = filters._build_shared_filters(dist)
    assert [s for s in said if "screener_rows" in s] == []
    # the same list as when every choice is read off the rows, and that reading is seen here
    assert filters._build_shared_filters({k: v for k, v in dist.items() if k != "choices"}) == built
    assert len([s for s in said if "screener_rows" in s]) == len(_presets({"filters": built}))


def test_a_filter_newer_than_the_copy_is_read_off_the_table():
    dist = json.loads(json.dumps(distribution.distributions()))
    whole = filters._build_shared_filters(dist)
    dist["choices"].pop(WHOLE[0]), dist["choices"].pop(LISTED[0])
    assert filters._build_shared_filters(dist) == whole


def test_a_copy_from_before_the_choices_is_served_once_and_replaced(behind):
    path = db.get_db_path()
    now = distribution.distributions()
    old = {k: v for k, v in now.items() if k != "choices"}
    distribution._write_disk(path, distribution._rows_now(path).replace("v2|", "v1|"), old)
    _another_process()
    meta = filters.meta()
    assert all(len(p) > 1 for p in _presets(meta).values())
    behind()
    assert distribution.distributions() == now


def test_the_list_follows_the_copy_when_only_its_numbers_move():
    """The rating pass moves no date and no count: the list kept in memory must not outlive the copy it was built from."""
    def said():
        return next(f for f in filters.meta()["filters"] if f["key"] == "price")["distribution"]["p50"]
    before = said()
    _rate(2)
    assert said() == before
    distribution.remeasure()
    assert said() == before * 2


# ───────────────────────── a web follower answers too ─────────────────────────

def _get():
    app = FastAPI()
    app.include_router(screener_mod.router)
    app.dependency_overrides[get_current_user] = lambda: dict(PAID)
    app.dependency_overrides[get_current_user_with_plan] = lambda: dict(PAID)
    return TestClient(app).get("/api/screener/meta")


def _handed(r):
    return r.headers.get(wfp.HAND_OFF_HEADER.decode()) == "1"


def _be(monkeypatch, role):
    monkeypatch.setattr(web_roles, "_role", role)
    _another_process()


def test_the_followers_are_asked_for_it():
    app = FastAPI()
    app.include_router(screener_mod.router)
    assert wfp.follower_serves(app, "GET", "/api/screener/meta")
    assert not wfp.follower_serves(app, "GET", "/api/screener/no-such-route")


def test_a_follower_says_exactly_what_the_leader_says(monkeypatch):
    lead = _get()
    assert lead.status_code == 200 and not _handed(lead), lead.text
    assert len(lead.json()["filters"]) > 200 and all(len(p) > 1 for p in _presets(lead.json()).values())
    _be(monkeypatch, "follower")
    monkeypatch.setattr(distribution, "compute", lambda conn: pytest.fail("a follower measured the table"))
    follow = _get()
    assert follow.status_code == 200 and not _handed(follow)
    assert follow.json() == lead.json()


def test_a_follower_with_no_copy_hands_the_request_over(monkeypatch):
    _be(monkeypatch, "follower")
    monkeypatch.setattr(distribution, "compute", lambda conn: pytest.fail("a follower measured the table"))
    assert _handed(_get())


def test_a_follower_serves_the_last_copy_and_the_leader_measures_on_its_next_tick(behind, monkeypatch):
    lead = _get().json()
    db.upsert_rows(_rows(price=2.0, built_at=2))
    _be(monkeypatch, "follower")
    with monkeypatch.context() as m:
        m.setattr(distribution, "compute", lambda conn: pytest.fail("a follower measured the table"))
        assert _get().json() == lead
        assert behind.started == []
    _be(monkeypatch, "leader")
    query.refresh_what_was_asked_for()
    behind()
    query.refresh_what_was_asked_for()      # one note, one measure
    assert behind.started == []
    _be(monkeypatch, "follower")
    said = _get()
    assert not _handed(said)
    assert next(f for f in said.json()["filters"] if f["key"] == "price")["distribution"]["p50"] \
        == next(f for f in lead["filters"] if f["key"] == "price")["distribution"]["p50"] * 2
