"""tools/overnight_check.py: the nightly overnight-candles check grades what it must, and every verdict can fire."""
import datetime as dt
import importlib.util
import pathlib

_P = pathlib.Path(__file__).resolve().parents[1] / "tools" / "overnight_check.py"
_spec = importlib.util.spec_from_file_location("overnight_check", _P)
oc = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(oc)

ET = oc.ET
S = int(dt.datetime(2026, 12, 13, 21, tzinfo=ET).timestamp())
NOW = S + 3600


def bar(t, c=10.0, v=100):
    return {"t": t, "o": c, "h": c, "l": c, "c": c, "v": v}


VEND = [bar(S + 60 * i) for i in range(50)]


def verdicts(ours, theirs):
    return {v for v, _ in oc.grade(ours, theirs, 60, NOW, S)}


def test_self_check_passes():
    assert oc.self_check() == 0


def test_identical_series_is_ok():
    assert verdicts(VEND, VEND) == set()


def test_each_verdict_fires():
    gap = [b for b in VEND if b["t"] != S + 600]
    assert verdicts(gap, VEND) == {"MISSING"}
    assert verdicts([bar(b["t"], 10.5) if b["t"] == S + 600 else b for b in VEND], VEND) == {"WRONG"}
    assert verdicts(VEND, gap) == {"EXTRA"}
    assert verdicts(VEND[:30], VEND) == {"MISSING", "BEHIND"}


def test_young_buckets_and_late_vendor_minutes_are_not_problems():
    assert verdicts([], [bar(NOW - 90)]) == set()                  # not settled yet
    assert verdicts([bar(NOW - 300)], []) == set()                 # vendor may publish its minute late


def test_session_hours_and_trade_date():
    at = lambda *a: dt.datetime(*a, tzinfo=ET).timestamp()  # noqa: E731
    assert oc.session_open(at(2026, 12, 13, 21, 0)) is True       # Sunday open
    assert oc.session_open(at(2026, 12, 13, 20, 59)) is False      # the pause before it
    assert oc.session_open(at(2026, 12, 18, 3, 59)) is True        # Friday early morning (Thursday night)
    assert oc.session_open(at(2026, 12, 18, 21, 0)) is False       # Friday night
    assert oc.session_open(at(2026, 12, 19, 2, 0)) is False        # Saturday
    assert oc.trade_date(at(2026, 12, 13, 23, 0)) == "2026-12-14"
    assert oc.trade_date(at(2026, 12, 14, 3, 0)) == "2026-12-14"
