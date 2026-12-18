"""The keep-wicks rule's kept bars reach the device packs and the history lake (2026-12-18).

bars-api refuses a later vendor read that only lengthens a finished bar's wick (`bars_sqlite._without_late_wicks`: the
vendor adds late prints after our evening read). The vendor's minute files keep the print (SPY 5m 2026-12-14 11:10: a
48-share condition-32 trade at 710.125 reported at 11:12; bars-api 708.71), so the lake painted it and a chart redrew
when bars-api answered. The rule now records each kept bar's key, and `spike_share` publishes those keys' rows in the
day's object, which the worker and the lake already apply. A real bars.db; the clock is pinned.
"""
import gzip
import json
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_sqlite as bs, spike_repair, spike_share
from tools.history_lake import spike_repairs as SR

ET = ZoneInfo("America/New_York")
D0, D1 = (2026, 12, 7), (2026, 12, 8)
YMD = 20261207
NOW = datetime(*D1, 8, 30, tzinfo=ET)


def ts(h, m, d=D0):
    return int(datetime(*d, h, m, tzinfo=ET).timestamp())


T = ts(11, 15)
SPY = {"t": T, "o": 721.47, "h": 721.99, "l": 720.31, "c": 720.3299, "v": 861969}


class _Clock(datetime):
    @classmethod
    def now(cls, tz=None):
        return NOW.astimezone(tz) if tz else NOW.replace(tzinfo=None)


@pytest.fixture
def sq(tmp_path, monkeypatch):
    monkeypatch.setattr(bs, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    for k in ("BARS_KEEP_WICKS", "BARS_KEEP_WICKS_RECORD", "SPIKE_SHARE"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(bs, "datetime", _Clock)
    bs.bump_db_epoch()
    bs.init_db()
    bs.put_bars("SPY", "15", [SPY, {**SPY, "t": ts(15, 45)}])          # (the newest bar is another)
    yield bs
    bs.bump_db_epoch()


def late_print():
    """A vendor re-read of the finished bar that only lengthens its high (the late print)."""
    with bs.provider_check(NOW.timestamp()):
        return bs.put_bars("SPY", "15", [{**SPY, "h": 724.02, "v": 862872}])


def kept_keys():
    try:
        return bs._conn().execute("SELECT ticker, tf, ts, ymd FROM wick_kept_keys ORDER BY ts").fetchall()
    except Exception:  # noqa: BLE001 - no table
        return []


def stored():
    return next(tuple(r[1:6]) for r in bs.get_bars_since("SPY", "15", T - 1) if int(r[0]) == T)


def test_a_kept_wick_is_recorded_in_the_write_s_own_committed_transaction(sq):
    late_print()
    assert stored() == (721.47, 721.99, 720.31, 720.3299, 861969)          # the rule kept the bar
    assert kept_keys() == [("SPY", "15", T, YMD)]
    assert not bs._conn().in_transaction                                  # nothing else was written, yet it committed
    late_print()                                                         # the same refusal again: one key
    assert kept_keys() == [("SPY", "15", T, YMD)]


def test_the_record_can_be_switched_off_and_the_rule_still_keeps(sq, monkeypatch):
    monkeypatch.setenv("BARS_KEEP_WICKS_RECORD", "0")
    late_print()
    assert stored()[1] == 721.99 and kept_keys() == []


def test_the_day_s_object_carries_the_kept_bar_as_bars_api_stores_it_and_the_lake_reads_it(sq):
    late_print()
    sent = {}
    st = spike_share.publish_day(datetime(*D0).date(), put=lambda k, b, ct: sent.update({k: b}) or True,
                                 get=lambda k: None)
    assert st and st["tickers"] == 1
    obj = json.loads(gzip.decompress(sent[f"spike-repaired/{YMD}.json.gz"]))
    assert obj["tickers"]["SPY"]["keys"] == {"15": [T]}
    assert obj["tickers"]["SPY"]["rows"]["15"] == [[T, 721.47, 721.99, 720.31, 720.3299, 861969]]
    assert SR.digest(obj) == obj["digest"]
    # the lake's own reader (tools/history_lake/spike_repairs.py) takes that row for the bar
    assert SR.day_map(obj)["SPY"]["15"][T][2] == 721.99


def test_a_day_the_repair_never_marked_is_published_once_a_wick_is_kept_there(sq):
    assert YMD not in spike_repair.done_days()
    late_print()
    sent = {}
    got = spike_share.republish_step(NOW.replace(tzinfo=None), put=lambda k, b, ct: sent.update({k: b}) or True,
                                     get=lambda k: None, force=True)
    assert got == [YMD] and f"spike-repaired/{YMD}.json.gz" in sent
    assert spike_share.fingerprints(YMD)[YMD][0] == 1


def test_unkeep_takes_the_key_out_and_the_next_object_releases_it_with_the_stored_row(sq):
    late_print()
    first = spike_share.day_object(YMD)
    assert spike_share.unkeep("SPY") == 1 and kept_keys() == []
    nxt = spike_share.day_object(YMD, first)
    assert nxt["tickers"] == {} and nxt["released"]["SPY"]["keys"] == {"15": [T]}
    assert nxt["released"]["SPY"]["rows"]["15"] == [[T, 721.47, 721.99, 720.31, 720.3299, 861969]]
    assert nxt["digest"] != first["digest"]                              # the change goes out again
