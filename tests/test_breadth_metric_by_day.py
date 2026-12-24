"""breadth_monitor.metric_by_day: the number a day holds, as json.loads would give it, without decoding the day."""
from __future__ import annotations

import json
import sqlite3

import pytest

from api.services import breadth_monitor as bm

ROWS = [("2026-12-01", json.dumps({"cnn_fear_greed": 41, "aaii_bulls": 38.5, "aaii_survey_date": "2026-11-25", "deep": {"x": 1}})),
        ("2026-12-02", json.dumps({"cnn_fear_greed": "47.5", "big": [1] * 50})),
        ("2026-12-03", '{"cnn_fear_greed": 12, "other": NaN}'),                    # Python wrote it, SQLite refuses it
        ("2026-12-04", '{"cnn_fear_greed": Infinity}'),
        ("2026-12-07", None), ("2026-12-08", ""), ("2026-12-09", "[1, 2]"), ("2026-12-10", "{broken"),
        ("2026-12-11", json.dumps({"cnn_fear_greed": None})), ("2026-12-14", json.dumps({"cnn_fear_greed": True})),
        ("2026-12-15", json.dumps({"aaii_bulls": 40.25, "aaii_survey_date": "2026-12-09T00:00:00"})),
        ("2026-12-16", json.dumps({"aaii_bulls": 41.0, "aaii_survey_date": "2026-12-09"})),
        ("2026-12-17", json.dumps({"aaii_bulls": 55.0}))]


@pytest.fixture
def db(tmp_path, monkeypatch):
    path = str(tmp_path / "bm.db")
    with sqlite3.connect(path) as c:
        c.execute("CREATE TABLE breadth_snapshots (date TEXT PRIMARY KEY, metrics TEXT)")
        c.executemany("INSERT INTO breadth_snapshots VALUES (?, ?)", list(reversed(ROWS)))
    monkeypatch.setenv("BREADTH_MONITOR_DB", path)
    return path


def _by_json(key):
    out = []
    for d, raw in ROWS:
        try:
            m = json.loads(raw) if raw else None
        except ValueError:
            m = None
        out.append((d, m.get(key) if isinstance(m, dict) else None))
    return out


def test_every_day_answers_what_decoding_it_would_have(db):
    with sqlite3.connect(db) as c:
        for key in ("cnn_fear_greed", "aaii_bulls", "aaii_survey_date", "absent"):
            assert list(bm.metric_by_day(c, key)) == _by_json(key), key
        two = list(bm.metric_by_day(c, "aaii_bulls", "aaii_survey_date"))
    assert two[0] == ("2026-12-01", 38.5, "2026-11-25") and [r[0] for r in two] == [d for d, _ in ROWS]


def test_a_record_sqlite_can_read_is_never_decoded_in_python(db, monkeypatch):
    seen = []
    real = json.loads
    monkeypatch.setattr(bm.json, "loads", lambda raw: seen.append(raw) or real(raw))
    with sqlite3.connect(db) as c:
        list(bm.metric_by_day(c, "cnn_fear_greed"))
    assert sorted(seen) == sorted(['{"cnn_fear_greed": 12, "other": NaN}', '{"cnn_fear_greed": Infinity}', "{broken"])


def test_a_metric_name_cannot_leave_its_quotes(db):
    with sqlite3.connect(db) as c:
        for bad in ((), ('a"."b',)):
            with pytest.raises(ValueError):
                list(bm.metric_by_day(c, *bad))


def test_the_two_readers_of_the_positioning_tab(db, monkeypatch):
    from api.services import positioning_service as pos
    from api.services.market_indicators import aaii_store
    assert pos._snapshot_series("cnn_fear_greed") == {"2026-12-01": 41.0, "2026-12-02": 47.5, "2026-12-03": 12.0, "2026-12-14": 1.0}
    # dated by the survey, the latest snapshot of a survey wins, one with no survey date is left out
    assert aaii_store._from_snapshots("aaii_bulls") == {"2026-11-25": 38.5, "2026-12-09": 41.0}
