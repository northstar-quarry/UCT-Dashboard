"""A day's scanner reference map is kept on the volume, so a deploy reloads it instead of rebuilding it.

2026-12-01 boot-window profile: `ipo-scan-ref` ran at 87-96% of a core and `gainers-ref-30d/60d/90d` ~16% of the
leader over the first 420 s of every boot, rebuilding the SAME day's maps after each of ~65 daily deploys."""
from __future__ import annotations

import json
import os
import threading

import pytest

from api.services import daily_ref_store as store


def test_a_map_answers_only_its_own_day():
    assert store.save("gainers-ref-30d", "2026-12-01", {"map": {"AAPL": 190.5}, "liquid": 1200})
    got = store.load("gainers-ref-30d", "2026-12-01")
    assert got["payload"] == {"map": {"AAPL": 190.5}, "liquid": 1200} and got["built_at"] > 0
    assert store.load("gainers-ref-30d", "2026-12-02") is None          # tomorrow rebuilds
    assert store.load("gainers-ref-60d", "2026-12-01") is None          # another map is another file


def test_missing_unreadable_or_malformed_is_none_and_never_raises():
    assert store.load("ipo-scan-ref", "2026-12-01") is None
    os.makedirs(store._dir(), exist_ok=True)
    with open(store._path("ipo-scan-ref"), "w") as fh:
        fh.write("{not json")
    assert store.load("ipo-scan-ref", "2026-12-01") is None
    with open(store._path("ipo-scan-ref"), "w") as fh:
        json.dump({"date": "2026-12-01", "payload": ["not", "a", "dict"]}, fh)
    assert store.load("ipo-scan-ref", "2026-12-01") is None


def test_names_are_plain_file_names():
    for bad in ("../x", "a/b", "", "X" * 60, None):
        assert store.save(bad, "2026-12-01", {"map": {}}) is False
        assert store.load(bad, "2026-12-01") is None


def _no_build(*a, **k):
    raise AssertionError("rebuilt a map that was kept for today")


def test_gainers_reload_todays_map_instead_of_rebuilding(monkeypatch):
    from api.services import scan_gainers as sg
    monkeypatch.setattr(sg, "_session_date", lambda: "2026-12-01")
    monkeypatch.setattr(sg, "_ref_states", {})
    started = []
    monkeypatch.setattr(sg, "_build_reference", lambda n: {"map": {"NVDA": 120.0}, "liquid": 900})
    real_thread = threading.Thread

    class Now(real_thread):
        def start(self):
            started.append(self.name)
            self.run()
    monkeypatch.setattr(sg.threading, "Thread", Now)
    assert sg._ensure_reference("30d", 21) is None                       # first process: builds (in the background)
    assert sg._ensure_reference("30d", 21) == {"NVDA": 120.0}
    assert started == ["gainers-ref-30d"]
    monkeypatch.setattr(sg, "_ref_states", {})                          # a new process (a deploy)
    monkeypatch.setattr(sg, "_build_reference", _no_build)
    assert sg._ensure_reference("30d", 21) == {"NVDA": 120.0}           # reloaded, at once
    assert sg._state("30d")["universe"] == 900
    monkeypatch.setattr(sg, "_session_date", lambda: "2026-12-02")       # the next ET day rebuilds
    assert sg._ensure_reference("30d", 21) is None


def test_an_empty_build_is_not_kept(monkeypatch):
    from api.services import scan_gainers as sg
    monkeypatch.setattr(sg, "_session_date", lambda: "2026-12-01")
    monkeypatch.setattr(sg, "_ref_states", {})
    monkeypatch.setattr(sg, "_build_reference", lambda n: {"map": {}, "liquid": 0})

    class Now(threading.Thread):
        def start(self):
            self.run()
    monkeypatch.setattr(sg.threading, "Thread", Now)
    sg._ensure_reference("60d", 42)
    assert store.load("gainers-ref-60d", "2026-12-01") is None


def test_the_ipo_set_reloads_todays_set_with_its_sources(monkeypatch):
    from api.services import scan_ipo as si
    monkeypatch.setattr(si, "_session_date", lambda: "2026-12-01")
    monkeypatch.setattr(si, "_state", {"date": None, "map": None, "building": False, "built_at": 0.0,
                                       "sources": None, "live": None})

    def build(src):
        src.update({"NEWCO": "reference"})
        return {"NEWCO": 20260915}
    monkeypatch.setattr(si, "_build_ipo_set", build)

    class Now(threading.Thread):
        def start(self):
            self.run()
    monkeypatch.setattr(si.threading, "Thread", Now)
    assert si._ensure_ipo_set() is None
    assert si._ensure_ipo_set() == {"NEWCO": 20260915}
    monkeypatch.setattr(si, "_state", {"date": None, "map": None, "building": False, "built_at": 0.0,
                                       "sources": None, "live": None})
    monkeypatch.setattr(si, "_build_ipo_set", _no_build)
    assert si._ensure_ipo_set() == {"NEWCO": 20260915}
    assert si._state["sources"] == {"NEWCO": "reference"}


# ── review of #3551 ──────────────────────────────────────────────────────────

from datetime import datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")


def test_N3_the_post_open_cutoff():
    assert store.post_open_cutoff(datetime(2026, 12, 1, 9, 59, tzinfo=ET)) is None          # before 10:00
    assert store.post_open_cutoff(datetime(2026, 12, 5, 12, 0, tzinfo=ET)) is None          # a Saturday
    cut = store.post_open_cutoff(datetime(2026, 12, 1, 10, 0, tzinfo=ET))
    assert cut == datetime(2026, 12, 1, 9, 30, tzinfo=ET).timestamp()


def test_N3_a_map_kept_before_the_open_is_rebuilt_once_after_ten(monkeypatch):
    from api.services import scan_ipo as si
    pre_open = datetime(2026, 12, 1, 8, 0, tzinfo=ET).timestamp()
    store.save("ipo-scan-ref", "2026-12-01", {"map": {"OLDIPO": 20260901}, "sources": {}}, built_at=pre_open)
    monkeypatch.setattr(si, "_session_date", lambda: "2026-12-01")
    monkeypatch.setattr(si, "_state", {"date": None, "map": None, "building": False, "built_at": 0.0,
                                       "sources": None, "live": None})
    monkeypatch.setattr(si, "_now_et", lambda: datetime(2026, 12, 1, 9, 45, tzinfo=ET))
    assert si._ensure_ipo_set() == {"OLDIPO": 20260901}                 # before 10:00 the pre-open map stands
    monkeypatch.setattr(si, "_state", {"date": None, "map": None, "building": False, "built_at": 0.0,
                                       "sources": None, "live": None})
    monkeypatch.setattr(si, "_now_et", lambda: datetime(2026, 12, 1, 10, 30, tzinfo=ET))
    import time as _t
    monkeypatch.setattr(_t, "time", lambda: datetime(2026, 12, 1, 10, 30, tzinfo=ET).timestamp())   # the clock agrees
    built = []

    def build(src):
        built.append(1)
        return {"OLDIPO": 20260901, "TODAYIPO": 20261201}
    monkeypatch.setattr(si, "_build_ipo_set", build)

    class Now(threading.Thread):
        def start(self):
            self.run()
    monkeypatch.setattr(si.threading, "Thread", Now)
    assert si._ensure_ipo_set() is None                                  # stale after 10:00: rebuilt
    assert si._ensure_ipo_set()["TODAYIPO"] == 20261201
    assert built == [1]
    monkeypatch.setattr(si, "_state", {"date": None, "map": None, "building": False, "built_at": 0.0,
                                       "sources": None, "live": None})
    monkeypatch.setattr(si, "_build_ipo_set", _no_build)
    assert "TODAYIPO" in si._ensure_ipo_set()                            # the post-open copy reloads for the day


def test_N2_each_process_writes_its_own_temp_file(monkeypatch):
    seen = []
    real_open = open

    def spy(path, *a, **k):
        seen.append(str(path))
        return real_open(path, *a, **k)
    monkeypatch.setattr("builtins.open", spy)
    store.save("gainers-ref-90d", "2026-12-01", {"map": {}})
    assert any(p.endswith(f".tmp-{os.getpid()}") for p in seen)


def test_a_value_json_does_not_take_is_kept_anyway():
    assert store.save("gainers-ref-30d", "2026-12-01", {"map": {"AAPL": Decimal("190.5")}, "liquid": Decimal("12")})
    got = store.load("gainers-ref-30d", "2026-12-01")["payload"]
    assert got == {"map": {"AAPL": 190.5}, "liquid": 12}


def test_a_failed_save_is_said_once_per_map_per_day(monkeypatch, caplog):
    import logging
    monkeypatch.setattr(store, "_warned", set())
    monkeypatch.setattr(store.os, "replace", lambda a, b: (_ for _ in ()).throw(OSError("disk full")))
    with caplog.at_level(logging.WARNING, logger=store.__name__):
        for _ in range(3):
            assert store.save("ipo-scan-ref", "2026-12-01", {"map": {}}) is False
    assert caplog.text.count("could not keep ipo-scan-ref") == 1
