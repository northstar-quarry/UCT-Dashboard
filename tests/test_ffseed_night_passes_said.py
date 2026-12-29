"""An armed night pass the clock turned away is SAID (2026-12-29, ffseed `_passes_not_run`).

The worker's night passes run only while `bars_vendor_check._must_stop` is false; on a trading day that begins at 20:30 ET
(the 20:00 close + BARS_LIVE_SETTLE_AFTER_MIN) and the build, which looks at each of them once, begins at 20:15. From 12-22 to
12-29 every one was turned away on each normal night and no line said so.

  N1 at 20:17 ET of a trading day the armed ones are named, with the hour and the hours they may run in (the REAL gate)
  N2 one that is off, or already ran for the night, is not named; nothing to name, no line
  N3 inside the hours a pass still owed is named too (it was refused or failed), and the line does not blame the clock
  N4 every pass `_nightly` looks at that asks that gate is in the list, and the line comes after the last of them, judged by
     the hour read before the first (a build that looks at 20:29 and says so at 20:31 still blames the clock)
"""
import importlib
import inspect
import logging
import re
from datetime import date, datetime

import pytest

from api.services import bars_live_store as bls, bars_night_fill, bars_regrain, bars_vendor_check as vc, ffseed
from api.services import split_auto
from api.services.rth_calendar import ET

MON = date(2026, 12, 28)
SWITCHES = [p[0].split()[0] for p in ffseed._NIGHT_PASSES]     # (the label's first word is the switch)


@pytest.fixture
def night(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    for k in SWITCHES:
        monkeypatch.setenv(k, "0")
    monkeypatch.setattr(bls, "SETTLE_AFTER_CLOSE_MIN", 30)
    monkeypatch.setattr(bls, "_settle_due", lambda now: False)       # (the worker runs no live settle)
    monkeypatch.setattr(bls, "_reheal_busy", lambda *a: None)
    monkeypatch.setattr(bars_night_fill, "_state", {"running": False})
    monkeypatch.setattr(split_auto, "_status", {})
    return monkeypatch


def at(h, m):
    return datetime(2026, 12, 28, h, m, tzinfo=ET)


def said(caplog):
    return [r.getMessage() for r in caplog.records if "did NOT run" in r.getMessage()]


def test_N1_the_clocks_refusals_are_named(night, caplog):
    night.setenv("BARS_REGRAIN", "dry")
    night.setenv("BARS_REGRAIN_HELD", "1")
    night.setenv("BARS_PRECISION_HEAL_INTRADAY", "1")
    assert vc._must_stop(at(20, 17)) and bars_regrain.before_build(MON, now=at(20, 17)) is None, "NON-VACUITY: the real gate"
    with caplog.at_level(logging.WARNING):
        got = ffseed._passes_not_run(MON, now=at(20, 17))
    assert got == ["BARS_REGRAIN=dry", "BARS_REGRAIN_HELD=on", "BARS_PRECISION_HEAL_INTRADAY=on"]
    line, = said(caplog)
    assert "as-of 2026-12-28: 3 armed" in line and "at 20:17 ET" in line and "20:30 to 04:00 ET" in line
    assert line.endswith(", ".join(got))


def test_N1_the_hours_are_the_settings(night, caplog):
    night.setenv("BARS_REGRAIN", "dry")
    night.setattr(bls, "SETTLE_AFTER_CLOSE_MIN", 10)
    assert not vc._must_stop(at(20, 17)), "the setting that opens them before the build"
    with caplog.at_level(logging.WARNING):
        ffseed._passes_not_run(MON, now=at(20, 5))
    assert "20:10 to 04:00 ET" in said(caplog)[0]


def test_N2_off_or_done_is_not_named(night, caplog):
    with caplog.at_level(logging.WARNING):
        assert ffseed._passes_not_run(MON, now=at(20, 17)) == [] and said(caplog) == []
        night.setenv("BARS_REGRAIN", "dry")
        bars_regrain._save_state({**bars_regrain._fresh_state("dry"), "last_night": 20261228})
        assert ffseed._passes_not_run(MON, now=at(20, 17)) == [] and said(caplog) == []
        assert ffseed._passes_not_run(date(2026, 12, 29), now=at(20, 17)) == ["BARS_REGRAIN=dry"], "another night: owed again"


def test_N3_inside_the_hours_the_clock_is_not_blamed(night, caplog):
    night.setenv("BARS_REGRAIN", "dry")
    assert not vc._must_stop(at(20, 31))
    with caplog.at_level(logging.WARNING):
        assert ffseed._passes_not_run(MON, now=at(20, 31)) == ["BARS_REGRAIN=dry"]
    line, = said(caplog)
    assert "inside their hours" in line and "outside" not in line


def test_N3_it_never_stops_a_build(night):
    night.setattr(vc, "_must_stop", lambda now: 1 / 0)
    assert ffseed._passes_not_run(MON, now=at(20, 17)) == []


def test_N4_every_pass_behind_that_gate_is_in_the_list():
    src = inspect.getsource(ffseed._nightly)
    asked = []
    for name in re.findall(r"^    (\w+)\.before_build\(asof\)", src, re.M):
        if "_must_stop" in inspect.getsource(importlib.import_module(f"api.services.{name}").before_build):
            asked.append(name)
    assert len(asked) >= 6, "NON-VACUITY"
    assert set(asked) <= {p[1] for p in ffseed._NIGHT_PASSES}
    look = [src.index(f"{n}.before_build(asof)") for n in asked]
    at_ = src.index("_passes_not_run(asof, now=looked)")
    assert src.index("looked = datetime.now(ET)") < min(look) and max(look) < at_ < src.index("build_and_publish(")
