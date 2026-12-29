"""tests/test_company_news_clock.py: a story's time is FMP's New York time (2026-12-28), and the older stories are moved once."""
import contextlib
import os
import tempfile
from datetime import datetime, timedelta, timezone

import pytest

from api.routers import chart_news
from api.services import news_aggregator, news_versions
from api.services.news import clock_repair, ingest, store
from api.services.news.adapters import fmp_news


@pytest.fixture
def db(tmp_path, monkeypatch):
    store.set_db_path(str(tmp_path / "news.db"))
    monkeypatch.setattr(clock_repair, "REST_S", 0)
    yield store
    store.set_db_path(os.path.join(tempfile.gettempdir(), "unused_news.db"))


def _row(at, **over):
    return {"symbol": "MU", "publishedDate": at, "publisher": "Reuters", "title": "Micron raises its outlook", "text": "Micron",
            "url": "https://example.com/mu", "image": "", **over}


def _old(pid, at, provider="fmp", lane="stock", ingested="2026-12-28T22:00:00+00:00"):
    """A story as it was stored before the fix: the New York time labelled UTC, and no `clock`."""
    return store.upsert({"provider": provider, "provider_id": pid, "headline": pid, "published_at": at, "raw_ref": lane,
                         "ingested_at": ingested}, [{"ticker": "MU", "relevance": "direct", "subject": "subject"}])


def _times():
    with contextlib.closing(store._connect()) as c:
        return {r["provider_id"]: (r["published_at"], r["clock"]) for r in c.execute("SELECT * FROM news_items")}


@pytest.mark.parametrize("lane", ["stock", "press", "coin"])
@pytest.mark.parametrize("sent, right", [("2026-12-28 16:30:00", "2026-12-28T21:30:00+00:00"),
                                         ("2026-07-28 16:30:00", "2026-07-28T20:30:00+00:00"),
                                         ("2026-12-28T21:30:00.000Z", "2026-12-28T21:30:00+00:00")])
def test_every_lane_reads_new_york_time(lane, sent, right):
    n = fmp_news.normalize(_row(sent), lane=lane)
    assert n["published_at"].isoformat() == right and n["clock"] == "et"


def test_a_story_that_just_came_out_is_not_hours_old(db):
    now = datetime.now(timezone.utc).replace(microsecond=0)
    ingest.process(fmp_news.normalize(_row(now.astimezone(fmp_news._ET).strftime("%Y-%m-%d %H:%M:%S")), lane="stock"))
    assert _times() == {"https://example.com/mu": (now.isoformat(), "et")}


def test_the_older_stories_move_once(db):
    _old("winter", "2026-12-28T16:30:00+00:00")
    _old("summer", "2026-07-28T16:30:00+00:00")
    _old("filing", "2026-12-28T16:30:00+00:00", provider="sec", lane="")
    _old("tweet", "2026-12-28T16:30:00+00:00", provider="x", lane="")
    _old("coin", "2026-12-28T16:30:00+00:00", lane="coin")
    _old("odd", "2026-12-28T21:50:00+00:00")                 # five hours on it would be later than its own arrival
    _old("unreadable", "?")
    ingest.process(fmp_news.normalize(_row("2026-12-28 16:30:00"), lane="stock"))
    same = "2026-12-28T16:30:00+00:00"
    want = {"winter": ("2026-12-28T21:30:00+00:00", "et"), "summer": ("2026-07-28T20:30:00+00:00", "et"),
            "filing": (same, ""), "tweet": (same, ""), "coin": (same, ""), "odd": ("2026-12-28T21:50:00+00:00", "kept"),
            "unreadable": ("?", "kept"), "https://example.com/mu": ("2026-12-28T21:30:00+00:00", "et")}
    assert clock_repair.step().startswith("done {'moved': 2, 'kept': 2}")
    assert _times() == want
    assert clock_repair.step() == "done"
    with contextlib.closing(store._connect()) as c:           # the note of how far it got is lost: still never twice
        c.execute("DELETE FROM news_backfill_state")
        c.commit()
    clock_repair.step()
    assert _times() == want


def test_it_goes_on_where_it_stopped(db, monkeypatch):
    for i in range(7):
        _old(f"s{i}", f"2026-12-2{i}T12:00:00+00:00")
    monkeypatch.setattr(clock_repair, "BATCH", 3)
    clock = iter([0.0, 1.0, 99.0] * 9)                       # time for one batch a poll
    monkeypatch.setattr(clock_repair.time, "monotonic", lambda: next(clock))
    seen = []
    for _ in range(4):
        clock_repair.step(budget_s=40)
        seen.append(sorted(k for k, v in _times().items() if v[1] == "et"))
    assert seen[0] == ["s4", "s5", "s6"] and seen[1] == ["s1", "s2", "s3", "s4", "s5", "s6"] and len(seen[2]) == 7
    assert {v[0][11:13] for v in _times().values()} == {"17"}
    assert store.get_backfill(clock_repair.JOB)["done"] == 1


def test_a_store_from_before_gets_the_column_and_keeps_its_stories(db):
    _old("winter", "2026-12-28T16:30:00+00:00")
    with contextlib.closing(store._connect()) as c:
        c.execute("ALTER TABLE news_items DROP COLUMN clock")
        c.commit()
    store.set_db_path(store.db_path())                       # a new process opens it
    clock_repair.step()
    assert _times() == {"winter": ("2026-12-28T21:30:00+00:00", "et")}


def test_the_earlier_texts_of_a_story_move_with_it(db, monkeypatch):
    monkeypatch.setenv(news_versions.ENABLED_ENV, "1")
    nid = _old("winter", "2026-12-28T16:30:00+00:00")
    store.upsert({"provider": "fmp", "provider_id": "winter", "headline": "Winter, corrected", "raw_ref": "stock",
                  "published_at": "2026-12-28T16:30:00+00:00"}, [])
    clock_repair.step()
    h = news_versions.history(nid)
    assert [v["published_at"] for v in h["prior_versions"]] == ["2026-12-28T21:30:00+00:00"] == [h["current"]["published_at"]]


def test_the_poll_moves_them_first_and_a_fault_there_costs_no_news(db, monkeypatch):
    did = []
    monkeypatch.setattr(clock_repair, "_batch", lambda *a: did.append("repair") or (None, 0, 0))
    monkeypatch.setattr(ingest, "run_fmp_cycle", lambda: did.append("poll") or {"mode": "x"})
    ingest.fmp_poll()
    assert did == ["repair", "poll"]
    store.set_backfill(clock_repair.JOB, "not json")
    assert ingest.fmp_poll().startswith("mode=x")


def test_a_poll_asks_back_two_hours(db, monkeypatch):
    asked = []
    monkeypatch.setattr(fmp_news, "probe_latest", lambda b: {"press": True, "stock": True})
    monkeypatch.setattr(fmp_news, "fetch_latest", lambda lane, **k: asked.append(k["since"]) or [])
    monkeypatch.setattr(ingest, "fetch_coins", lambda b, since: [])
    ingest.run_fmp_cycle()
    assert len(asked) == 2 and all(abs(datetime.now(timezone.utc) - timedelta(hours=2) - s) < timedelta(minutes=1) for s in asked)


@pytest.mark.parametrize("wall, utc", [("2026-07-28 16:30:00", "2026-07-28T20:30:00+00:00"),
                                       ("2026-12-28 16:30:00", "2026-12-28T21:30:00+00:00")])
def test_the_charts_news_marks_know_summer_time(wall, utc):
    at = datetime.fromisoformat(utc)
    assert chart_news._parse_et_string(wall) == int(at.timestamp())
    assert news_aggregator._display_time_from_dt(at) == "4:30 PM ET"
