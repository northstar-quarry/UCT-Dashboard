"""The nightly Wisdom chain finishes, and says so when it does not (found 2026-12-23).

It had not finished since 2026-12-04. Four things together, each with its own test below:
1. one count read all of wisdom_sources once per document: 1 h 42 min for 83,000 documents;
2. a site update ended the run before that, and its claim said 'running' for 6 h, longer than the 4 h in which a slot is
   retried: no interrupted night could ever be finished;
3. the watchdog paged once, on 12-08, and never again;
4. the X listener counted 6 h from process start, so with frequent site updates it never ran, and it read only the
   oldest 500 stored tweets.
"""
from __future__ import annotations

import inspect
import random
import sqlite3
from datetime import datetime, timedelta

import pytest

from api.services.wisdom import registry
from api.services.wisdom.core import heartbeat, store, timeutil
from api.services.wisdom.publish import retrieval
from api.services.wisdom.publish.adapters import clips, voice, voicefmt
from api.services.wisdom.sources import twitter as tw

ET = timeutil.ET


@pytest.fixture
def wisdom_db(tmp_path, monkeypatch):
    monkeypatch.setenv("WISDOM_DB_PATH", str(tmp_path / "wisdom.db"))
    monkeypatch.setenv("WISDOM_INGEST_ENABLED", "1")
    store.init_db()


@pytest.fixture
def pages(monkeypatch):
    sent: list = []
    monkeypatch.setattr(registry, "_page", lambda key, message, metadata: sent.append(key))
    return sent


# ── 1. the count ─────────────────────────────────────────────────────────────

def _corpus(n: int, seed: int) -> sqlite3.Connection:
    rng = random.Random(seed)
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.executescript("""
        CREATE TABLE wisdom_sources (source_id TEXT PRIMARY KEY, stream TEXT, title TEXT, published_at_et TEXT,
                                     recording_started_at_et TEXT, supersedes_source_id TEXT, host_author_id TEXT);
        CREATE TABLE wisdom_segments (segment_id TEXT PRIMARY KEY, source_id TEXT, ordinal INTEGER, author_id TEXT, text TEXT);
    """)
    texts = ["NVDA over 150", "two\nlines", "", " \n\t ", "\u2003\u00a0\n", None, " x "]
    for i in range(n):
        conn.execute("INSERT INTO wisdom_sources VALUES (?,?,?,?,?,?,?)", (
            f"s{i}", rng.choice(["discord", "x", "sunday_scans", "zoom_live"]), None, f"2026-0{rng.randint(1, 9)}-11T10:00:00",
            None, f"s{rng.randrange(i)}" if i and rng.random() < 0.2 else None, "tsdr"))
        for k in range(rng.randint(0, 3)):
            conn.execute("INSERT INTO wisdom_segments VALUES (?,?,?,?,?)",
                         (f"g{i}.{k}", f"s{i}", k, rng.choice(["tsdr", "bracco"]), rng.choice(texts)))
    return conn


@pytest.mark.parametrize("seed", range(6))
def test_the_new_form_keeps_exactly_the_documents_the_old_one_kept(seed, monkeypatch):
    conn = _corpus(250, seed)
    for spoken in (False, True):
        for since in (None, "2026-05-01"):
            new = voicefmt.corpus_documents(conn, include_spoken=spoken, since=since)
            count = voicefmt.count_documents(conn, include_spoken=spoken, since=since)
            with monkeypatch.context() as m:
                m.setattr(voicefmt, "CURRENT_VERSION_SQL", "NOT EXISTS (SELECT 1 FROM wisdom_sources newer "
                                                           "WHERE newer.supersedes_source_id = src.source_id)")
                old = voicefmt.corpus_documents(conn, include_spoken=spoken, since=since)
            assert new == old and count == len(old) > 0


def test_no_query_reads_the_whole_table_once_per_document():
    conn = _corpus(5, 1)
    seen: list = []

    class Spy:
        def execute(self, sql, params=()):
            seen.append([r[3] for r in conn.execute("EXPLAIN QUERY PLAN " + sql, params)])
            return conn.execute(sql, params)

    voicefmt.corpus_documents(Spy())
    voicefmt.count_documents(Spy())
    voice.owner_titles(Spy())
    assert len(seen) == 3 and not [step for plan in seen for step in plan if "CORRELATED" in step], seen
    for module in (voicefmt, voice, clips, retrieval):
        assert "newer.supersedes_source_id" not in inspect.getsource(module), module.__name__


# ── 2. an interrupted night is finished ──────────────────────────────────────

def _nightly(monkeypatch, calls):
    spec = registry.JobSpec(
        job_id="wisdom_test_nightly", fn=lambda ctx: calls.append(ctx.due_key) or {}, enabled=lambda: True,
        trigger={"kind": "cron", "hour": 18, "minute": 47}, expected_every_s=86400, catch_up_grace_s=4 * 3600,
        due_key=lambda now: now.date().isoformat())
    monkeypatch.setattr(registry, "job_specs", lambda: [spec])


@pytest.mark.parametrize("claimed_ago_min, up_min, runs", [
    (60, 20, True),     # a site update ended it an hour ago, and this process has been up long enough
    (60, 5, False),     # the process that holds it may still be stopping
    (10, 20, False),    # claimed by this process: it is working on it
])
def test_a_night_ended_by_a_site_update_is_run_again(wisdom_db, monkeypatch, claimed_ago_min, up_min, runs):
    calls: list = []
    _nightly(monkeypatch, calls)
    real = timeutil.now_et()
    monkeypatch.setattr(registry, "_BOOT_WALL", (real - timedelta(minutes=up_min)).timestamp())
    with store.write() as conn:
        conn.execute("INSERT INTO wisdom_job_claims(job_id, due_key, claimed_at, status) VALUES (?, ?, ?, 'running')",
                     ("wisdom_test_nightly", "2026-12-22", timeutil.iso_et(real - timedelta(minutes=claimed_ago_min))))
    registry.catch_up(datetime(2026, 12, 22, 19, 50, tzinfo=ET))
    assert calls == (["2026-12-22"] if runs else [])
    registry.catch_up(datetime(2026, 12, 22, 19, 55, tzinfo=ET))
    assert len(calls) == int(runs), "a finished night is not run twice"


# ── 3. the reminder ──────────────────────────────────────────────────────────

def test_a_job_that_stays_down_is_paged_every_day(wisdom_db, monkeypatch, pages):
    _nightly(monkeypatch, [])
    ok = datetime(2026, 12, 4, 20, 33, tzinfo=ET)
    with store.write() as conn:
        heartbeat.beat(conn, "wisdom_test_nightly", "ok", now_iso=timeutil.iso_et(ok))
    for hours in range(0, 6 * 24, 1):
        registry.watchdog(ok + timedelta(days=4, hours=hours))
    assert pages == ["wisdom_job_missed:wisdom_test_nightly"] * 6
    with store.write() as conn:
        heartbeat.beat(conn, "wisdom_test_nightly", "ok", now_iso=timeutil.iso_et(ok + timedelta(days=10)))
    assert registry.watchdog(ok + timedelta(days=10, hours=1))["overdue"] == []


# ── 4. the X listener ────────────────────────────────────────────────────────

def test_no_wisdom_job_waits_hours_from_process_start():
    """An interval counts from boot, so one of hours never fires on a site that is updated more often than that."""
    slow = [s.job_id for s in registry.job_specs() if s.trigger["kind"] == "interval"
            and timedelta(**{k: v for k, v in s.trigger.items() if k != "kind"}) > timedelta(minutes=15)]
    assert slow == []
    spec = registry.find_spec("wisdom_sources_twitter_listener")
    trigger, _ = registry._build_trigger(spec)
    fires, at = [], datetime(2026, 12, 23, 0, 0, tzinfo=ET)
    while len(fires) < 5:
        at = trigger.get_next_fire_time(None, at + timedelta(seconds=1))
        fires.append(spec.due_key(at))
    assert fires == ["2026-12-23T00", "2026-12-23T06", "2026-12-23T12", "2026-12-23T18", "2026-12-24T00"]


def test_the_newest_tweets_are_copied_when_more_are_stored_than_one_run_takes(wisdom_db, monkeypatch):
    stored = [{"id": str(1000 + i), "author_handle": "TSDR_Trading", "author_name": "TSDR", "author_id": "tsdr",
               "text": f"synthetic note {i}", "created_at": 1758160000 + i, "url": "https://x.com/synthetic"} for i in range(25)]
    monkeypatch.setattr(tw, "official_tweets", lambda limit=None: stored[:limit] if limit else list(stored))
    assert [tw.ingest_all(limit=10)["written"] for _ in range(4)] == [10, 10, 5, 0]
    with store.read() as conn:
        assert conn.execute("SELECT COUNT(*) FROM wisdom_sources WHERE stream = 'x'").fetchone()[0] == 25
