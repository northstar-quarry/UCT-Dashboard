"""A split-adjusted close is restated by a later split, so its durable copy is read again.

2026-12-23: the Custom-Period Sort said BLNK was up 1,616% over a month in which it fell 41%. The start
date's adjusted closes had been written before a reverse split and were kept for ever."""
import datetime as dt
import json
import os
from zoneinfo import ZoneInfo

import pytest

from api.services import massive, scan_period
from api.services.cache import cache

NY = ZoneInfo("America/New_York")
DAY = "2026-11-23"
BEFORE, AFTER = 0.3334, 9.669          # BLNK's 2026-11-23 region close, before and after the restatement


class _Client:
    _api_key = "k"

    def __init__(self, world):
        self.world = world

    def _get(self, url):
        self.world["calls"].append(url)
        if self.world["down"]:
            raise RuntimeError("vendor down")
        return {"results": [{"T": "BLNK", "o": 1.0, "h": 1.0, "l": 1.0, "c": self.world["close"], "v": 5}]}


def _closes(adjusted=True):
    return massive.get_grouped_daily_closes(DAY, adjusted=adjusted).get("BLNK")


def _ohlcv(adjusted=True):
    return (massive.get_grouped_daily_ohlcv(DAY, adjusted=adjusted).get("BLNK") or {}).get("c")


READERS = {"closes": (_closes, "c"), "ohlcv": (_ohlcv, "o")}


@pytest.fixture(params=sorted(READERS))
def world(request, tmp_path, monkeypatch):
    read, sub = READERS[request.param]
    w = {"calls": [], "down": False, "close": BEFORE, "read": read, "dir": tmp_path / sub}
    monkeypatch.setattr(massive, "_get_client", lambda: _Client(w))
    monkeypatch.setattr(massive, "_GROUPED_DIR", str(tmp_path / "c"))
    monkeypatch.setattr(massive, "_GROUPED_OHLCV_DIR", str(tmp_path / "o"))
    monkeypatch.setattr(massive, "_grouped_settled_cutoff", lambda: "2026-12-01")
    _forget()
    yield w
    _forget()


def _forget():
    """A restart: memory is gone, the disk stays."""
    with cache._lock:
        cache._store.clear()


def _age(w, adjusted=True, days=5):
    p = w["dir"] / f"{DAY}_{1 if adjusted else 0}.json"
    t = p.stat().st_mtime - days * 86400
    os.utime(p, (t, t))
    return p


def test_a_copy_written_before_the_split_is_read_again(world):
    assert world["read"]() == BEFORE
    _age(world)
    _forget()
    world["close"] = AFTER                         # the vendor restated the day
    assert world["read"]() == AFTER
    _forget()
    assert world["read"]() == AFTER                # and the restated copy is what the disk holds now
    assert len(world["calls"]) == 2                # written this window: not asked for a third time


def test_an_old_day_carried_across_a_deploy_is_not_read(world, tmp_path):
    """The memory snapshot brings entries back with their old deadline: the older code's week-long day is not used."""
    from api.services import cache_snapshot
    assert world["read"]() == BEFORE
    _age(world)
    _forget()
    for kind, row in (("close", BEFORE), ("ohlcv", {"o": 1.0, "h": 1.0, "l": 1.0, "c": BEFORE, "v": 5})):
        cache.set(f"grouped_{kind}_{DAY}_1", {"BLNK": row}, ttl=604800)      # what the older code left in memory
    path = str(tmp_path / "snap.json")
    cache_snapshot.save(cache, path)
    _forget()
    cache_snapshot.restore(cache, path)
    assert cache.get(f"grouped_close_{DAY}_1") == {"BLNK": BEFORE}           # it really did come back
    world["close"] = AFTER
    assert world["read"]() == AFTER


def test_a_raw_copy_is_still_kept_for_ever(world):
    assert world["read"](adjusted=False) == BEFORE
    _age(world, adjusted=False, days=400)
    _forget()
    world["close"] = AFTER
    assert world["read"](adjusted=False) == BEFORE
    assert len(world["calls"]) == 1


def test_an_old_copy_beats_no_answer_and_is_asked_for_again_soon(world, monkeypatch):
    assert world["read"]() == BEFORE
    p = _age(world)
    _forget()
    world["down"] = True
    ttls = []
    real = cache.set
    monkeypatch.setattr(cache, "set", lambda k, v, ttl=None: (ttls.append(ttl), real(k, v, ttl=ttl))[1])
    assert world["read"]() == BEFORE
    assert ttls == [massive._STALE_ADJUSTED_TTL_S]
    assert p.stat().st_mtime < dt.datetime.now().timestamp() - 86400      # the old copy was not re-stamped as new


def test_no_copy_and_no_vendor_is_an_empty_answer(world):
    world["down"] = True
    assert world["read"]() is None


@pytest.mark.parametrize("now,last,nxt", [
    ((2026, 12, 23, 3, 0), (2026, 12, 22, 9, 35), (2026, 12, 23, 4, 5)),
    ((2026, 12, 23, 4, 5), (2026, 12, 23, 4, 5), (2026, 12, 23, 9, 35)),
    ((2026, 12, 23, 13, 20), (2026, 12, 23, 9, 35), (2026, 12, 24, 4, 5)),
    ((2026, 3, 8, 13, 0), (2026, 3, 8, 9, 35), (2026, 3, 9, 4, 5)),        # the clocks changed that morning
])
def test_the_window_edges(now, last, nxt):
    at = lambda t: dt.datetime(*t, tzinfo=NY)
    got_last, got_wait = massive._adjusted_window(at(now))
    assert got_last == at(last).timestamp()
    assert got_wait == at(nxt).timestamp() - at(now).timestamp()


def test_memory_never_holds_an_adjusted_day_past_the_next_reread():
    assert massive._day_copy_ttl(True) <= 19 * 3600
    assert massive._day_copy_ttl(False) == 604800


def test_a_ranking_saved_on_the_old_prices_is_not_put_back(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    d = tmp_path / scan_period._PRESET_DISK_DIR
    d.mkdir()
    day = dt.date(2026, 12, 23)
    ck = scan_period._preset_keys(day)[0]
    answer = {"status": "ok", "results": [{"sym": "BLNK", "period_change": 1615.66}]}
    (d / f"{ck}.json").write_text(json.dumps({"v": 1, "saved_at": 0, "answer": answer}))
    assert scan_period.restore_presets(today=day)[ck] == "copy unreadable"
