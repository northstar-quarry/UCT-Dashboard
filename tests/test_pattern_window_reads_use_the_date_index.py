"""Every whole-market read of the last week's active patterns walks idx_pd_detected.

2026-12-22: the store held 4.7M detections (29 GB) and `status IN ('forming','ready','triggered')`
matched most of them. With no ANALYZE stats SQLite served the screener build's read from
idx_pd_status, so each build sat in it (one for 46 minutes), saved no row, and members screened on
the previous session all day. The rails below plan the SQL each reader REALLY sends, on the real
schema, and compare the rows with the plain filter, so a rewrite cannot trade answers for speed.
"""
import sqlite3
import time

import pytest

NOW = int(time.time())
DAY = 86400


@pytest.fixture
def store(monkeypatch, tmp_path):
    monkeypatch.setenv("PATTERN_DB_PATH", str(tmp_path / "patterns.db"))
    from api.services.pattern_engine import memory, pattern_db
    n = 0
    for sym, pid, cat, status, age in (
            ("NEW", "vcp", "classical", "ready", 1),
            ("FLAG", "bull_flag", "classical", "triggered", 2),
            ("OLD", "vcp", "classical", "ready", 30),        # active for ever, outside the week
            ("DONE", "vcp", "classical", "completed", 1)):
        n += 1
        memory.store_detection({
            "id": f"d{n}", "sym": sym, "tf": "D", "pattern_id": pid, "category": cat,
            "direction": "bullish", "start_t": 1700000000 + n, "end_t": 1700100000 + n,
            "geometry": {"shape": "x", "anchors": [], "extras": {}},
            "levels": {"entry": 100.0, "stop": 95.0, "target_primary": 110.0},
            "context": {}, "confidence": 90.0, "quality_components": {}, "narrative": {"headline": "t"},
            "status": status, "detected_at": NOW - age * DAY, "last_seen_at": NOW - age * DAY})
    sent: list = []
    real = pattern_db.get_connection

    def recording():
        conn = real()
        conn.set_trace_callback(sent.append)      # the statement with its values filled in
        return conn
    monkeypatch.setattr(pattern_db, "get_connection", recording)
    return tmp_path / "patterns.db", sent


def _plans(path, sent):
    reads = [s for s in sent if "FROM pattern_detections" in s and "detected_at >=" in s]
    assert reads, "the reader sent no windowed read: this rail is watching nothing"
    with sqlite3.connect(path) as conn:
        return [" ".join(str(r[3]) for r in conn.execute("EXPLAIN QUERY PLAN " + s)) for s in reads]


def _screener():
    from api.services.screener import pattern_join
    return set(pattern_join.read_pattern_fields(["NEW", "FLAG", "OLD", "DONE"]))


def _voice(**kw):
    from api.services import voice_tool_impls
    return {d["sym"]
            for d in voice_tool_impls._scan_active_patterns(**kw)["detections"]}


def _coach(**args):
    from api.services.journal_two import coach_chat_tools
    got = coach_chat_tools._exec_scan_active_patterns(user_id="u", account_id="a", args=args)
    return {d["sym"] for d in got["detections"]}


READERS = {
    "screener build": (_screener, {"NEW", "FLAG"}),
    "voice": (_voice, {"NEW", "FLAG"}),
    "coach": (_coach, {"NEW", "FLAG"}),
    "coach, one type and category": (lambda: _coach(types="vcp", category="classical"), {"NEW"}),
}


@pytest.mark.parametrize("name", READERS)
def test_the_weekly_read_walks_the_date_index_and_answers_the_same(store, name):
    path, sent = store
    read, want = READERS[name]
    assert read() == want
    for plan in _plans(path, sent):
        assert "idx_pd_detected" in plan, plan


def test_control_the_plain_filter_does_not_use_the_date_index(store):
    """If SQLite ever plans the plain form well, the rail above stops proving anything."""
    path, _ = store
    with sqlite3.connect(path) as conn:
        plan = " ".join(str(r[3]) for r in conn.execute(
            "EXPLAIN QUERY PLAN SELECT sym FROM pattern_detections WHERE tf = 'D' "
            "AND status IN ('forming','ready','triggered') AND detected_at >= 1"))
    assert "idx_pd_status" in plan, plan
