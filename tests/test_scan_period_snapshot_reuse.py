"""One preset pass reads the whole market ONCE, not fourteen times, and paces itself (lane Q, 2026-12-21).

`massive.get_full_market_snapshot()` holds nothing; `_build_period_change` read it twice per range (a "prewarm" that
cached nothing, then `_assemble`), and the preset loop builds seven ranges a pass every PERIOD_PRESET_WARM_S. Now
`scan_period._snapshot` keeps one for PERIOD_SNAPSHOT_REUSE_S.

Mutation proof (restore from a saved copy, never `git checkout`):
    1. `_assemble` calls the client directly again         -> test_one_preset_pass_reads_the_whole_market_once RED
    2. the prewarm submits the client's method again        -> test_one_preset_pass_reads_the_whole_market_once RED
    3. `_snap_reuse_s` ignores the variable (default always) -> test_the_knob_at_zero_reads_on_every_call RED
    4. `_snapshot` keeps an EMPTY snapshot                  -> test_an_empty_snapshot_is_never_kept RED
    5. `_snapshot` ignores its age                          -> test_a_snapshot_older_than_the_window_is_read_again RED
    6. `_preset_turn` never takes a lane turn               -> test_each_preset_build_is_one_lane_item RED
    7. `_preset_turn` ignores PERIOD_PRESETS_IN_LANE        -> test_the_knob_off_builds_outside_the_lane RED
    8. the range is registered in flight BEFORE the turn    -> test_a_member_is_never_held_behind_the_loop_waiting_for_the_lane RED

The preset loop's builds also run on the background lane (PERIOD_PRESETS_IN_LANE): its passes are boot-relative, so a
deploy's third pass landed inside the post-deploy slow-round window (+711-852 s in both runs measured 2026-12-21).
"""
from __future__ import annotations

import threading
from datetime import date

import pytest

from api.services import scan_period as sp
from api.services.cache import cache


def _reset():
    cache.delete_prefix("scan_period_")
    for d in (sp._period_done, sp._period_old, sp._period_last, sp._period_inflight, sp._preset_warm_last,
              sp._preset_saved_at, sp._preset_restored):
        d.clear()
    sp._snap_held.update(client=None, at=0.0, snap=None)


@pytest.fixture(autouse=True)
def _clean(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv(sp._SNAP_REUSE_ENV, raising=False)
    _reset()
    yield
    _reset()


class _Client:
    """ONE client object, as production's `_get_client()` returns; counts whole-market reads."""

    def __init__(self, snap=None):
        self.reads = 0
        self.lock = threading.Lock()
        self.snap = snap if snap is not None else {"AAA": {"last_price": 20.0, "today_vol": 1},
                                                   "BBB": {"last_price": 22.0, "today_vol": 2}}

    def get_full_market_snapshot(self):
        with self.lock:
            self.reads += 1
        return dict(self.snap)


def _market(monkeypatch, client):
    def grouped(day_iso, adjusted=True):
        return {"AAA": 10.0, "BBB": 20.0} if day_iso < "2026-12-21" else {"AAA": 20.0, "BBB": 22.0}

    monkeypatch.setattr(sp.massive, "get_grouped_daily_closes", grouped)
    monkeypatch.setattr(sp.massive, "_get_client", lambda: client)
    monkeypatch.setattr(sp, "_common_stock_symbols", lambda: {"AAA", "BBB"})
    monkeypatch.setattr(sp, "_etf_symbols", lambda: set())
    monkeypatch.setattr(sp, "_sector_industry_map", lambda: {})
    monkeypatch.setattr(sp, "_kick_period_daily_warm", lambda *a, **k: None)
    monkeypatch.setattr(sp, "_save_preset", lambda *a, **k: "skipped")


def test_one_preset_pass_reads_the_whole_market_once(monkeypatch):
    client = _Client()
    _market(monkeypatch, client)
    said = sp.warm_presets(date(2026, 12, 21))
    assert set(said.values()) == {"ok"}, said
    held = sp._period_answer(f"scan_period_{int(sp.preset_ranges(date(2026, 12, 21))['m1'].strftime('%Y%m%d'))}_20261221")
    assert held["results"] and held["results"][0]["price"] in (20.0, 22.0)   # the columns still come from it
    assert client.reads == 1, f"seven ranges read the whole market {client.reads} times"


def test_the_knob_at_zero_reads_on_every_call(monkeypatch):
    monkeypatch.setenv(sp._SNAP_REUSE_ENV, "0")
    client = _Client()
    _market(monkeypatch, client)
    sp.warm_presets(date(2026, 12, 21))
    assert client.reads == 14                      # two per range, as before the change


def test_an_empty_snapshot_is_never_kept(monkeypatch):
    client = _Client(snap={})
    monkeypatch.setattr(sp.massive, "_get_client", lambda: client)
    assert sp._snapshot() == {} and sp._snapshot() == {}
    assert client.reads == 2


def test_a_snapshot_older_than_the_window_is_read_again(monkeypatch):
    client = _Client()
    monkeypatch.setattr(sp.massive, "_get_client", lambda: client)
    now = [1000.0]
    monkeypatch.setattr(sp._time, "monotonic", lambda: now[0])
    sp._snapshot()
    now[0] += sp._SNAP_REUSE_DEFAULT_S - 1
    sp._snapshot()
    assert client.reads == 1
    now[0] += 2
    sp._snapshot()
    assert client.reads == 2


def test_a_different_client_never_reads_anothers_snapshot(monkeypatch):
    a, b = _Client(), _Client(snap={"ZZZ": {"last_price": 1.0, "today_vol": 1}})
    monkeypatch.setattr(sp.massive, "_get_client", lambda: a)
    sp._snapshot()
    monkeypatch.setattr(sp.massive, "_get_client", lambda: b)
    assert "ZZZ" in sp._snapshot()
    assert (a.reads, b.reads) == (1, 1)


# ── the preset builds run on the background lane (PERIOD_PRESETS_IN_LANE) ──────────────────

@pytest.fixture
def lane(monkeypatch):
    from api.services import bg_lane
    monkeypatch.setenv(bg_lane.ENV_SETTLE, "0")
    monkeypatch.setenv(bg_lane.ENV_DUTY, "1.0")          # no pause after an item: the test measures turns, not time
    bg_lane._reset_for_tests(active=True)
    try:
        yield bg_lane
    finally:
        bg_lane._reset_for_tests(active=False)


def test_each_preset_build_is_one_lane_item(monkeypatch, lane):
    monkeypatch.delenv(sp._PRESETS_LANE_ENV, raising=False)
    _market(monkeypatch, _Client())
    said = sp.warm_presets(date(2026, 12, 21))
    assert set(said.values()) == {"ok"}, said
    assert lane.stats()["sweeps"][sp._PRESETS_LANE_NAME]["items"] == 7


@pytest.mark.parametrize("off", ["0", "off", "false"])
def test_the_knob_off_builds_outside_the_lane(monkeypatch, lane, off):
    monkeypatch.setenv(sp._PRESETS_LANE_ENV, off)
    _market(monkeypatch, _Client())
    said = sp.warm_presets(date(2026, 12, 21))
    assert set(said.values()) == {"ok"}, said
    assert sp._PRESETS_LANE_NAME not in lane.stats()["sweeps"]


def test_a_member_is_never_held_behind_the_loop_waiting_for_the_lane(monkeypatch, lane):
    """The loop waits for the lane (another sweep holds it). A member asks for one of today's ranges with nothing
    held: their own build answers. Registering the range before the turn would leave them reading "computing"."""
    monkeypatch.delenv(sp._PRESETS_LANE_ENV, raising=False)
    monkeypatch.setattr(sp, "_PERIOD_WAIT_S", 5.0, raising=False)
    _market(monkeypatch, _Client())
    today = date(2026, 12, 21)
    start = int(sp.preset_ranges(today)["mtd"].strftime("%Y%m%d"))
    lane._lock.acquire()                                  # another lane item is running
    loop = threading.Thread(target=sp.warm_presets, args=(today,), daemon=True)
    try:
        loop.start()
        loop.join(0.3)
        assert loop.is_alive(), "the loop did not wait for the lane"
        got = sp.get_period_change(start, 20261221)
        assert got["status"] == "ok" and got["results"], got
    finally:
        lane._lock.release()
        loop.join(10)
    assert not loop.is_alive()
