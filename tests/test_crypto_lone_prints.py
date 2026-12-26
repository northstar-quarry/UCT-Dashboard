"""(2026-12-23) One impossible print does not flatten a coin's chart; a real crash stays."""
import datetime as dt

import pytest

from api import crypto_bars as cb

DAY = 86400


def T(iso):
    return cb._utc_midnight(dt.date.fromisoformat(iso))


def run(mid, h=None, l=None, n=5):
    """`n` flat days (0.9 to 1.1) with the middle one, dated `mid`, given another high or low."""
    out = []
    for i in range(n):
        b = {"t": T(mid) + (i - n // 2) * DAY, "o": 1.0, "h": 1.1, "l": 0.9, "c": 1.02, "v": 5.0}
        if i == n // 2:
            b.update({k: v for k, v in (("h", h), ("l", l)) if v is not None})
        out.append(b)
    return out


@pytest.fixture(autouse=True)
def clean(monkeypatch, tmp_path):
    cb._reset_for_tests()
    monkeypatch.setattr(cb, "_DISK_DIR", str(tmp_path / "c"))
    yield
    cb._reset_for_tests()


def test_a_lone_impossible_wick_is_cut_to_its_neighbours_and_the_body_is_kept():
    s = run("2026-11-18", h=55.0)
    out = cb._trim_lone_prints(s)
    assert out[2] == {**s[2], "h": 1.1}
    assert s[2]["h"] == 55.0                       # the list given is not written into
    assert cb._trim_lone_prints(run("2026-02-10", l=0.017))[2]["l"] == 0.9
    assert cb._trim_lone_prints(out) is out        # nothing left to cut


@pytest.mark.parametrize("h,l", [(4.6, None), (9.9, None), (None, 0.12)])
def test_a_big_real_move_stays(h, l):
    s = run("2023-08-16", h=h, l=l)                # SEI's listing day reached 4.6 times its body, on Coinbase too
    assert cb._trim_lone_prints(s) is s


@pytest.mark.parametrize("day", ["2017-06-21", "2025-10-10"])
def test_a_known_crash_stays(day):
    s = run(day, l=0.04)
    assert cb._trim_lone_prints(s) is s


def test_a_move_the_next_day_confirms_stays():
    s = run("2026-11-18", h=55.0)
    s[3] = {**s[3], "o": 45.0, "h": 50.0, "c": 48.0}                    # it TRADED there: the body is up too
    assert cb._trim_lone_prints(s) is s


def test_a_run_of_impossible_wicks_does_not_vouch_for_itself():
    s = run("2026-12-08", n=7)                      # JUPUSD, 2026-12-08: four hours in a row at a 1,500th of the price
    for i in (2, 3, 4):
        s[i] = {**s[i], "l": 0.0007}
    assert [b["l"] for b in cb._trim_lone_prints(s)] == [0.9, 0.9, 0.9, 1.0, 0.9, 0.9, 0.9]


def test_the_newest_bar_is_never_cut():
    s = run("2026-11-18", h=55.0)[:3]
    assert cb._trim_lone_prints(s) is s


def test_every_door_into_memory_is_guarded(monkeypatch):
    bad = {"saved_at": 1.0, "full_at": 1.0, "series": run("2026-11-18", h=55.0)}
    cb._save_disk_key("ONEUSD", bad)               # a copy saved before the guard existed
    assert max(b["h"] for b in cb._entry("ONEUSD")["series"]) == 1.1
    cb._reset_for_tests()
    monkeypatch.setattr(cb, "_build", lambda *a: dict(bad))
    assert cb._refresh("ONEUSD") and max(b["h"] for b in cb._held["ONEUSD"]["series"]) == 1.1
    cb._istore(cb._ikey("ONEUSD", "5"), dict(bad))
    assert max(b["h"] for b in cb._held[cb._ikey("ONEUSD", "5")]["series"]) == 1.1


def test_the_preloader_is_guarded(monkeypatch):
    series = run("2026-11-18", h=55.0)
    for key in ("ONEUSD", cb._ikey("ONEUSD", "5")):
        cb._held[key] = {"saved_at": 1.0, "deep_at": 1.0, "full_at": 1.0, "series": series[:1]}
    monkeypatch.setattr(cb, "_build", lambda *a: {"saved_at": 1.0, "full_at": 1.0, "series": series})
    monkeypatch.setattr(cb, "_tail_window", lambda *a: (None, None))
    monkeypatch.setattr(cb, "_read_intraday", lambda *a: {b["t"]: b for b in series})
    assert cb.preload_daily("ONEUSD") == "done" and cb.preload_intraday("ONEUSD", "5") == "done"
    for key in ("ONEUSD", cb._ikey("ONEUSD", "5")):
        assert max(b["h"] for b in cb._held[key]["series"]) == 1.1
