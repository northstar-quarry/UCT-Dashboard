"""The Terminal's overnight refresh (api/services/terminal_refresh.py) and the disk copy the web processes share
(`held_build.HeldBuild._reread_if_changed`, `market_history._reread_if_changed`)."""
from __future__ import annotations

import importlib
import inspect
from datetime import datetime, timedelta

import pytest

from api.services import held_build, market_history
from api.services import terminal_refresh as T

ET = T.ET


def _night(day=datetime(2026, 12, 22, tzinfo=ET)):
    """Every tick the cron rule fires in one night, 20:00 to 06:50 New York time."""
    t = day.replace(hour=20)
    while t < day.replace(hour=20) + timedelta(hours=11):
        yield t
        t += timedelta(minutes=T.STEP_MIN)


def test_every_panel_names_a_real_function_that_takes_its_arguments():
    for code, module, name, kwargs in T.LIGHT + T.LONG:
        fn = getattr(importlib.import_module(module), name)
        inspect.signature(fn).bind(**kwargs)


def test_every_panel_gets_a_turn_in_one_night_and_long_ones_only_in_the_calm_hours():
    seen = {}
    for t in _night():
        entry = T.turn(t)
        if entry:
            seen.setdefault(entry[0], []).append(t)
    assert set(seen) == {e[0] for e in T.LIGHT + T.LONG}
    for code, *_ in T.LONG:
        assert len(seen[code]) >= 3
        assert {t.hour for t in seen[code]} <= set(T.LONG_HOURS_ET)


def test_the_turn_is_the_clocks_so_a_restart_changes_nothing():
    t = datetime(2026, 12, 22, 21, 10, tzinfo=ET)
    assert T.turn(t) == T.turn(t + timedelta(minutes=9)) != T.turn(t + timedelta(minutes=10))


def test_a_setup_study_a_restart_stopped_takes_the_light_turns_of_the_long_hours(monkeypatch):
    from api.services import setup_history as S
    monkeypatch.setattr(S, "unfinished", lambda now=None: 0.4)
    for t in _night():
        entry = T.turn(t)
        if entry:
            want = "SETH" if entry in T.LIGHT and t.hour in T.LONG_HOURS_ET else entry[0]
            assert T.carry_on(entry, t)[0] == want
    monkeypatch.setattr(S, "unfinished", lambda now=None: None)
    assert all(T.carry_on(e, t) == e for t in _night() if (e := T.turn(t)))


def test_nothing_is_asked_in_the_trading_day(monkeypatch):
    monkeypatch.setattr(T.importlib, "import_module", lambda _m: pytest.fail("asked in the trading day"))
    for hm in ((7, 0), (9, 30), (15, 59), (20, 0)):
        assert T.tick(datetime(2026, 12, 22, *hm, tzinfo=ET)) is None


def test_one_panels_fault_never_raises(monkeypatch):
    monkeypatch.setattr(T, "LIGHT", (("X", "api.services.terminal_refresh", "no_such_function", {}),))
    assert T.tick(datetime(2026, 12, 22, 21, 0, tzinfo=ET)) == "X: failed (AttributeError)"


def test_main_registers_the_job():
    src = open("api/main.py", encoding="utf-8").read()
    assert 'id="terminal_refresh_night"' in src and "_term_refresh.tick" in src


# ── several web processes, one disk ──────────────────────────────────────────

def _pair(tmp_path, monkeypatch, due=lambda a, c: False):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    n = {"v": 0}

    def build(_prev):
        n["v"] += 1
        return {"status": "ok", "n": n["v"]}, "built"
    mk = lambda: held_build.HeldBuild("t", build, due, disk=("t", "a.json"))  # noqa: E731
    return mk(), mk(), n


def test_a_build_in_one_process_reaches_the_others(tmp_path, monkeypatch):
    a, b, _n = _pair(tmp_path, monkeypatch)
    assert a.get(wait_s=5)["n"] == 1
    a.drain()
    assert b.get()["n"] == 1                       # loaded from disk once, as before
    a._start().wait(5)
    a.drain()
    assert a.get()["n"] == 2
    assert b.get()["n"] == 2                       # was 1 for as long as the process lived


def test_an_older_or_torn_disk_copy_never_replaces_the_held_answer(tmp_path, monkeypatch):
    a, b, _n = _pair(tmp_path, monkeypatch)
    a.get(wait_s=5)
    a.drain()
    b.get()
    a._save({"status": "ok", "n": 99}, 1.0)        # an older look
    assert b.get()["n"] == 1
    (tmp_path / "t" / "a.json").write_text("{torn", encoding="utf-8")
    assert b.get()["n"] == 1


def test_an_unchanged_disk_copy_is_not_read_again(tmp_path, monkeypatch):
    a, b, _n = _pair(tmp_path, monkeypatch)
    a.get(wait_s=5)
    a.drain()
    b.get()
    monkeypatch.setattr(b, "_load", lambda: pytest.fail("read an unchanged file"))
    assert b.get()["n"] == 1


def test_market_history_takes_a_newer_answer_another_process_wrote(tmp_path, monkeypatch):
    M = market_history
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(M, "refresh_due", lambda *a, **k: False)

    def write(built_at, tag):
        ans = {"status": "ok", "indexes": {}, "leaders": {"state": "ok"}, "tag": tag}
        with M._lock:
            M._state.update({"answer": ans, "built_for": "2026-12-22", "built_at": built_at})
        M._save_disk()
    M.reset_for_tests()
    try:
        write(100.0, "old")
        M.reset_for_tests()
        assert M.get_market_history()["tag"] == "old"
        held = dict(M._state)
        write(200.0, "new")                        # "another process": this one's memory is put back as it was
        with M._lock:
            M._state.clear()
            M._state.update(held)
        assert M.get_market_history()["tag"] == "new"
    finally:
        M.reset_for_tests()
