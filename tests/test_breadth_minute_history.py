"""⭐ BREADTH INTRADAY HISTORY, SERVED (owner 2026-12-07). `api/services/breadth_minute_history.py` publishes the path
grind's minute paths as (universe, year) shards and serves them; `breadth_minute_bars.bars` merges them with the live
minute record and honours the chart's `to=` scroll-back window. Pinned here:

  * a session's minute candles fold to exactly its daily candle (open = first, high/low with the close, close = close)
  * a path that did not roll up ('rejected:…', 'rollup-mismatch') serves nothing for that session
  * the record format is path_capture's (the grind's encoder, decoded here)
  * publish → R2 → web read round-trips; a shard whose bytes do not match the manifest is refused
  * only sessions the grind's daily pass checkpointed 'done' are published
  * a session the history holds beats the live record; other sessions keep the live record; `to` ends the answer
"""
import hashlib
import io
import json
import os
import sqlite3
import sys
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

ROOT = os.path.normpath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "tools", "breadth_exch"))

import path_capture as pc  # noqa: E402
from api.services import breadth_minute_bars as bmb  # noqa: E402
from api.services import breadth_minute_history as bmh  # noqa: E402

ET = ZoneInfo("America/New_York")


def _ts(d, h, m):
    y, mo, dd = (int(x) for x in d.split("-"))
    return int(datetime(y, mo, dd, h, m, tzinfo=ET).timestamp())


def _record(d, vals, close, quality="ok"):
    t = [_ts(d, 9, 30) + 60 * i for i in range(len(vals))]
    return {"date": d, "t": t, "series": {"adv_decline": vals}, "close": {"adv_decline": close},
            "quality": {"adv_decline": quality}}


class FakeR2:
    def __init__(self):
        self.o = {}

    def put_object(self, Bucket, Key, Body, ContentType=None):
        self.o[Key] = bytes(Body)

    def get_object(self, Bucket, Key):
        if Key not in self.o:
            raise KeyError(Key)
        return {"Body": io.BytesIO(self.o[Key])}


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "web"))
    r2 = FakeR2()
    monkeypatch.setattr(bmh, "_r2", lambda: (r2, "bk"))
    bmh.reset()
    yield tmp_path, r2
    bmh.reset()


def _grind_files(tmp, recs, done):
    paths, daily = str(tmp / "paths.db"), str(tmp / "daily.db")
    p = sqlite3.connect(paths)
    p.execute("CREATE TABLE session_path (universe TEXT, date TEXT, blob BLOB, buckets INT, metrics INT, ok INT, "
              "mismatch INT, rejected INT, written_at TEXT, PRIMARY KEY (universe, date))")
    for u, r in recs:
        p.execute("INSERT INTO session_path VALUES(?,?,?,0,0,0,0,0,'')", (u, r["date"], pc.encode(r)))
    p.commit()
    p.close()
    d = sqlite3.connect(daily)
    d.execute("CREATE TABLE pass_checkpoint (date TEXT PRIMARY KEY, status TEXT)")
    d.executemany("INSERT INTO pass_checkpoint VALUES(?, 'done')", [(x,) for x in done])
    d.commit()
    d.close()
    return paths, daily


def test_a_sessions_minute_candles_fold_to_its_daily_candle():
    rec = _record("2015-08-24", [-300.0, -650.0, None, -120.0, 40.0], close=-210.0)
    c = bmh.session_candles(rec, "adv_decline")
    assert len(c) == 5
    o, h, l, cl = c[0][1][0], max(b[1] for _, b in c), min(b[2] for _, b in c), c[-1][1][3]
    assert (o, h, l, cl) == pc.rollup(rec["series"]["adv_decline"], -210.0)
    assert c[2][1] == [-650.0, -650.0, -650.0, -650.0]          # a missing minute carries the last value
    assert c[1][1] == [-300.0, -300.0, -650.0, -650.0]          # opens at the previous minute's value


def test_a_path_that_did_not_roll_up_serves_nothing():
    for q in ("rejected:path_quality", "rollup-mismatch", None):
        assert bmh.session_candles(_record("2015-08-24", [1.0, 2.0], 2.0, quality=q), "adv_decline") == []


def test_the_record_format_is_the_grinds():
    rec = _record("2012-03-01", [5.0, -2.5], 1.0)
    assert bmh.decode(pc.encode(rec)) == pc.decode(pc.encode(rec)) == rec


def test_publish_then_read_round_trips_only_done_sessions(env):
    tmp, r2 = env
    recs = [("nyse", _record("2012-03-01", [10.0, -5.0, 7.0], 3.0)),
            ("nyse", _record("2012-03-02", [1.0, 2.0], 2.0)),
            ("nyse", _record("2013-01-02", [4.0], 4.0)),
            ("us", _record("2012-03-01", [100.0], 90.0))]
    paths, daily = _grind_files(tmp, recs, done=["2012-03-01", "2013-01-02"])
    res = bmh.publish(paths, daily, str(tmp / "work"), source="test")
    assert res == {"shards": 3, "sent": 3, "sessions": 3}
    assert bmh.publish(paths, daily, str(tmp / "work"), source="test")["sent"] == 0   # unchanged: nothing re-sent
    got = bmh.minute_series("nyse", "adv_decline", "2012-01-01", "2013-12-31")
    assert sorted({r[1] for r in got}) == ["2012-03-01", "2013-01-02"]                # 03-02 was not 'done'
    assert bmh.coverage("nyse") == ("2012-03-01", "2013-01-02")


def test_a_shard_that_does_not_match_the_manifest_is_refused(env):
    tmp, r2 = env
    paths, daily = _grind_files(tmp, [("nyse", _record("2012-03-01", [1.0], 1.0))], done=["2012-03-01"])
    bmh.publish(paths, daily, str(tmp / "work"), source="test")
    man = json.loads(r2.o[bmh.MANIFEST_KEY])
    key = man["shards"]["nyse/2012"]["key"]
    r2.o[key] = r2.o[key] + b"tampered"
    bmh.reset()
    assert bmh.minute_series("nyse", "adv_decline", "2012-01-01", "2012-12-31") == []
    assert bmh.health()["refused"] >= 1


def test_history_beats_the_live_record_for_its_sessions_and_to_ends_the_answer(env, monkeypatch):
    tmp, r2 = env
    d_old, d_new = "2026-11-02", "2026-11-03"
    paths, daily = _grind_files(tmp, [("nyse", _record(d_old, [-10.0, -20.0], -15.0))], done=[d_old])
    bmh.publish(paths, daily, str(tmp / "work"), source="test")
    live_rows = [(_ts(d_old, 9, 30), d_old, [999.0, 999.0, 999.0, 999.0], 1.0),
                 (_ts(d_new, 9, 30), d_new, [5.0, 6.0, 4.0, 5.5], 2.0)]
    monkeypatch.setattr(bmb, "minute_series", lambda u, m, since_minute=0: [r for r in live_rows if r[0] >= since_minute])
    now = _ts("2026-11-04", 12, 0)
    got = bmb.bars("nyse", "adv_decline", 1, limit=100, now=now)
    assert [b["c"] for b in got["bars"]] == [-10.0, -15.0, 5.5]           # history's session, then the live one
    win = bmb.bars("nyse", "adv_decline", 1, limit=100, now=now, to=d_old)
    assert [b["c"] for b in win["bars"]] == [-10.0, -15.0] and win["live"] == "closed" and not win["provisional"]


def test_no_history_published_is_the_live_record_unchanged(env, monkeypatch):
    rows = [(_ts("2026-11-03", 9, 30), "2026-11-03", [5.0, 6.0, 4.0, 5.5], 2.0)]
    monkeypatch.setattr(bmb, "minute_series", lambda u, m, since_minute=0: rows)
    got = bmb.bars("us", "adv_decline", 1, limit=100, now=_ts("2026-11-04", 12, 0))
    assert [b["c"] for b in got["bars"]] == [5.5] and got["provisional"] is True and got["as_of"] == 2
