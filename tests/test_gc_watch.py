"""gc_watch: a full collection is timed, named in the log, and what survived a long one is set aside once."""
from __future__ import annotations

import gc

import pytest

from api.services import gc_watch as w


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    monkeypatch.setattr(w, "_stats", {"passes": [0, 0, 0], "ms": [0.0] * 3, "max_ms": [0.0] * 3, "freezes": 0})
    monkeypatch.setattr(w, "_freeze_due", False)
    monkeypatch.setattr(w, "_frozen_at", None)
    monkeypatch.setattr(w, "_LOG_MS", 200.0)
    monkeypatch.setattr(w, "_FREEZE_MS", 200.0)
    w._slow.clear()
    frozen = []
    monkeypatch.setattr(w.gc, "freeze", lambda: frozen.append(1))
    yield frozen
    w._slow.clear()


def passed(monkeypatch, gen: int, ms: float) -> None:
    clock = iter([10.0, 10.0 + ms / 1000.0])
    monkeypatch.setattr(w.time, "perf_counter", lambda: next(clock))
    w._note("start", {"generation": gen})
    w._note("stop", {"generation": gen, "collected": 0, "uncollectable": 0})


def test_a_long_full_pass_is_named_and_the_survivors_set_aside_once(clean, monkeypatch):
    passed(monkeypatch, 2, 1003)
    lines = w._tick(1000.0)
    assert "generation 2 held the process 1003 ms" in lines[0] and "MainThread" in lines[0]
    assert clean == [1] and w.stats()["freezes"] == 1
    assert w._tick(1002.0) == [] and clean == [1]                  # nothing new, nothing more
    assert w.stats()["max_ms"][2] == pytest.approx(1003, abs=0.2) and w.stats()["passes"] == [0, 0, 1]


def test_not_again_before_its_time_but_never_forgotten(clean, monkeypatch):
    passed(monkeypatch, 2, 900)
    w._tick(1000.0)
    passed(monkeypatch, 2, 900)
    w._tick(1300.0)
    assert clean == [1]
    w._tick(1601.0)                                                # due since 1300, allowed from 1600
    assert clean == [1, 1]


def test_a_short_pass_or_a_young_one_sets_nothing_aside(clean, monkeypatch):
    passed(monkeypatch, 2, 40)
    passed(monkeypatch, 1, 450)
    lines = w._tick(1000.0)
    assert clean == [] and len(lines) == 1 and "generation 1" in lines[0]


def test_the_switch_keeps_the_timing_and_drops_the_relief(clean, monkeypatch):
    monkeypatch.setenv("GC_RELIEF", "0")
    passed(monkeypatch, 2, 1003)
    assert len(w._tick(1000.0)) == 1 and clean == [] and w.stats()["relief"] is False


def test_the_callback_only_notes_numbers(monkeypatch):
    """It runs inside the collection, on a thread that may hold stdout's lock: no print, no thread, no lock there."""
    import inspect
    src = inspect.getsource(w._note)
    assert not any(x in src for x in ("print(", "logging", "_lock", "open(", "gc.freeze"))


def test_it_times_a_real_collection_and_real_objects_leave_the_walk(monkeypatch):
    monkeypatch.undo()
    w._slow.clear()
    before = w._stats["passes"][2]
    gc.callbacks.append(w._note)
    keep = [{"t": i, "v": [i]} for i in range(200_000)]
    try:
        gc.collect()
        assert w._stats["passes"][2] >= before + 1             # building the rows sets off some of its own
        n0 = gc.get_freeze_count()
        gc.freeze()
        assert gc.get_freeze_count() - n0 >= 400_000
        assert len(gc.get_objects(generation=2)) < 200_000         # the next full pass does not walk them
    finally:
        gc.unfreeze()
        gc.callbacks.remove(w._note)
        w._freeze_due = False
        w._slow.clear()
    assert len(keep) == 200_000


def test_the_website_starts_it_and_the_status_shows_it():
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    assert "gc_watch.start()" in (root / "api" / "main.py").read_text(encoding="utf-8")
    from api import event_loop_watchdog
    assert set(event_loop_watchdog.get_status()["gc"]) >= {"passes", "max_ms", "freezes", "relief"}
