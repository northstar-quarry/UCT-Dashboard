"""The days beside a hole kept as they stood in mid-session (api/services/bars_daily_holes.py, `frozen_day`): their own
switch and list, replaced by the vendor's only where it opens where ours does and holds ours inside it."""
from __future__ import annotations

from datetime import datetime

import pytest

from api.services import bars_daily_holes as dh
from api.services import bars_fetch as bf
from tests.test_bars_daily_holes import (  # noqa: F401 - the fixture
    CAL, ET, HOLE, NOW, _periods, _revs, bar, env, go, iso, seed, stored)

D = CAL[CAL.index(HOLE[0]) - 1]                                  # the last day before the hole
OURS = (99.0, 101.0, 98.0, 100.5, 200)
VENDOR = (99.0, 103.0, 97.0, 98.2, 1000)


@pytest.mark.parametrize("ours, vendor, want", [
    (OURS, VENDOR, True),
    ((99.0, 103.0, 97.0, 98.2, 300), VENDOR, True),                # every price in, the volume not
    ((99.4, 101.0, 98.0, 100.5, 200), VENDOR, True),               # the open, within half a percent
    ((99.6, 101.0, 98.0, 100.5, 200), VENDOR, None),
    ((99.0, 103.1, 98.0, 100.5, 200), VENDOR, None),               # higher than the vendor's day ever was
    ((99.0, 101.0, 96.9, 100.5, 200), VENDOR, None),
    ((99.0, 101.0, 98.0, 100.5, 1001), VENDOR, None),              # more volume than its whole day
    (VENDOR, VENDOR, False), ((99.0, 103.02, 97.0, 98.2, 990), VENDOR, False),
    ((49.5, 50.5, 49.0, 50.2, 200), VENDOR, None),                 # another price basis
    ((0, 0, 0, 0, 0), VENDOR, None), (OURS, (0, 0, 0, 0, 0), None), ((99.0, None, 98.0, 100.5, 200), VENDOR, None),
])
def test_a_day_in_mid_session(ours, vendor, want):
    assert dh.frozen_day(ours, vendor) is want


def freeze(sq, v, d=D, sym="XLP"):
    """Our row of `d` as it stood at 11:00; the vendor's is `bar(d)`."""
    o, h, l, c, vol = bar(d)
    mine = (o, round(o + 0.3, 4), round(o - 0.2, 4), round(o + 0.1, 4), 400)
    sq.put_bars(sym, "D", [dict(zip("ohlcv", mine), t=iso(d))], date_tf=True)
    return mine


@pytest.fixture
def frozen(env, monkeypatch):  # noqa: F811
    sq, v = env
    monkeypatch.setenv("BARS_DAILY_FROZEN", "1")
    seed(sq)
    return sq, v, freeze(sq, v)


def test_it_is_replaced_by_the_vendors(frozen):
    sq, v, mine = frozen
    before = stored(sq)
    go(v)
    after = stored(sq)
    assert after[D] == bar(D) and {d: r for d, r in after.items() if d != D and d not in HOLE} == {
        d: r for d, r in before.items() if d != D}
    t = dh._load()["frozen"]["XLP"]
    assert t["days"] == [[iso(D), list(mine), list(bar(D))]] and t["wrote"] == 1


@pytest.mark.parametrize("value, replaced, listed", [("1", True, True), ("dry", False, True), (None, False, True), ("0", False, False)])
def test_its_own_switch_dry_by_default(frozen, monkeypatch, value, replaced, listed):
    sq, v, mine = frozen
    monkeypatch.delenv("BARS_DAILY_FROZEN") if value is None else monkeypatch.setenv("BARS_DAILY_FROZEN", value)
    go(v)
    assert (stored(sq)[D] == bar(D)) is replaced and (stored(sq)[D] == mine) is not replaced
    assert ("XLP" in dh._load()["frozen"]) is listed and HOLE[0] in stored(sq)


def test_with_the_repair_off_it_does_not_run(frozen, monkeypatch):
    monkeypatch.setenv("BARS_DAILY_HOLES", "0")
    assert not dh.due(NOW)


def test_flipping_it_runs_again_the_same_day(frozen, monkeypatch):
    sq, v, _m = frozen
    monkeypatch.setenv("BARS_DAILY_FROZEN", "dry")
    go(v)
    assert not dh.due(NOW)
    monkeypatch.setenv("BARS_DAILY_FROZEN", "1")
    assert dh.due(NOW)
    go(v)                                                          # the hole is filled by now: the day is found in the log
    assert stored(sq)[D] == bar(D)


def test_the_day_after_a_hole_too_and_no_other(env, monkeypatch):  # noqa: F811
    sq, v = env
    monkeypatch.setenv("BARS_DAILY_FROZEN", "1")
    seed(sq)
    i = CAL.index(HOLE[-1])
    after, next_ = CAL[i + 1], CAL[i + 2]
    freeze(sq, v, after)
    mine = freeze(sq, v, next_)
    go(v)
    assert stored(sq)[after] == bar(after) and stored(sq)[next_] == mine


def test_beside_is_the_holes_found_and_the_days_filled(env):  # noqa: F811
    sq, v = env
    i, j = CAL.index(HOLE[0]), CAL.index(HOLE[-1])
    assert dh.beside({}, CAL) == {}
    seed(sq)
    found = dh.find(CAL, {}, lambda s: False, 0)
    assert dh.beside(found, CAL) == {"XLP": {CAL[i - 1], CAL[j + 1]}}
    go(v)
    assert dh.beside({}, CAL) == {"XLP": {CAL[i - 1], CAL[j + 1]}}
    dh.undo()
    assert dh.beside({}, CAL) == {}


def test_one_that_is_the_vendors_is_not_asked_about_again(env, monkeypatch):  # noqa: F811
    sq, v = env
    monkeypatch.setenv("BARS_DAILY_FROZEN", "dry")
    seed(sq)
    go(v)
    v["asked"].clear()
    assert go(v)["reads"] == 0 and v["asked"] == []


def test_not_where_the_hole_was_refused(frozen, monkeypatch):
    sq, v, mine = frozen
    v["k"].update({("XLP", d): 2.0 for d in CAL if d > HOLE[-1]})      # the vendor's other side: another basis
    assert go(v)["refused"] == 1
    assert stored(sq)[D] == mine and dh._load()["frozen"] == {}


def test_not_one_that_has_not_settled(env, monkeypatch):  # noqa: F811
    sq, v = env
    monkeypatch.setenv("BARS_DAILY_FROZEN", "1")
    seed(sq, skip=[CAL[-2]])
    mine = freeze(sq, v, CAL[-1])
    go(v)
    assert CAL[-2] in stored(sq) and stored(sq)[CAL[-1]] == mine


def test_not_when_the_session_was_not_read(frozen):
    sq, v, mine = frozen
    v["fail"].add(D)
    go(v)
    assert stored(sq)[D] == mine


def test_not_a_row_that_changed_meanwhile(frozen, monkeypatch):
    sq, v, _m = frozen
    new = (99.0, 99.5, 98.5, 99.2, 777)
    sq.put_bars("XLP", "W", [dict(p, v=p["v"] + 7) for p in _periods(sq, "W", CAL)], date_tf=True)      # every week differs
    k = bf._wm_key_of("W", D)
    real = dh._thaw
    monkeypatch.setattr(dh, "_thaw", lambda s, at, days: sq.put_bars(s, "D", [dict(zip("ohlcv", new), t=iso(D))], date_tf=True)
                        and real(s, at, days))
    week = stored(sq, tf="W")[k]
    go(v)
    assert stored(sq)[D] == new and dh._load()["frozen"]["XLP"]["wrote"] == 0 and stored(sq, tf="W")[k] == week


def test_its_week_is_written_before_it_and_left_alone_by_the_fill(frozen, monkeypatch):
    """The fill leaves the week an unfinished day is in (`leave`), also one the store lacks; the day's own turn makes it."""
    sq, v, _m = frozen
    i = CAL.index(HOLE[-1])
    late, week = CAL[i + 1], [d for d in CAL if bf._wm_key_of("W", d) == bf._wm_key_of("W", CAL[i + 1])]
    freeze(sq, v, late)
    k = bf._wm_key_of("W", late)
    sq.put_bars("XLP", "W", [p for p in _periods(sq, "W", CAL) if int(p["t"].replace("-", "")) != k], date_tf=True)
    order = []
    add, cas = sq.put_bars, bf._wm_write
    monkeypatch.setattr(sq, "put_bars", lambda s, tf, b, **kw: order.append((tf, len(b))) or add(s, tf, b, **kw))
    monkeypatch.setattr(bf, "_wm_write", lambda s, tf, t, p, at: order.append((tf + "*", len(p))) or cas(s, tf, t, p, at))
    go(v)
    want = {int(p["t"].replace("-", "")): tuple(p[x] for x in "ohlcv") for p in _periods(sq, "W", CAL)}
    assert len(week) > 1 and stored(sq, tf="W")[k] == want[k]
    assert order == [("D", len(HOLE)), ("W", 1), ("D*", 2)]      # (the fill's own weeks were there already)
    dh.undo()
    assert k not in stored(sq, tf="W") and stored(sq)[D] == _m


@pytest.mark.parametrize("tf", ["W", "M"])
def test_its_week_and_month_follow(env, monkeypatch, tf):  # noqa: F811
    """A frozen day beside a hole filled on another day: only its own week and month move."""
    sq, v = env
    monkeypatch.setenv("BARS_DAILY_FROZEN", "0")
    seed(sq)
    go(v)
    freeze(sq, v)
    rows = [dict(zip("ohlcv", r), t=iso(d)) for d, r in sorted(stored(sq).items())]
    resample = bf._resample_weekly_iso if tf == "W" else bf._resample_monthly_iso
    sq.put_bars("XLP", tf, resample(rows, "XLP"), date_tf=True)
    monkeypatch.setenv("BARS_DAILY_FROZEN", "dry")
    go(v)
    was = stored(sq, tf=tf)
    k = bf._wm_key_of(tf, D)
    listed = dh._load()["frozen"]["XLP"]["periods"][tf]
    monkeypatch.setenv("BARS_DAILY_FROZEN", "1")
    go(v)
    want = {int(p["t"].replace("-", "")): tuple(p[x] for x in "ohlcv") for p in _periods(sq, tf, CAL)}
    after = stored(sq, tf=tf)
    assert after[k] == want[k] != was[k] and {x: r for x, r in after.items() if x != k} == {x: r for x, r in was.items() if x != k}
    assert [x[0] for x in listed] == [iso(k)] and tuple(listed[0][1]) == was[k] and tuple(listed[0][2]) == want[k]


def test_undo_puts_ours_back_and_raises_history_rev(frozen):
    sq, v, mine = frozen
    sq.put_bars("XLP", "W", _periods(sq, "W", CAL), date_tf=True)
    before = {tf: stored(sq, tf=tf) for tf in "DWM"}
    go(v)
    r = _revs(sq)
    assert stored(sq)[D] == bar(D)
    out = dh.undo(["XLP"])
    assert {tf: stored(sq, tf=tf) for tf in "DWM"} == before and stored(sq)[D] == mine
    assert out["kept"] == 0 and all(_revs(sq)[tf] > r[tf] for tf in "DW") and dh.recent_fills() == {}
    go(v)
    assert stored(sq)[D] == mine                                  # left alone


def test_a_fill_of_the_row_raises_history_rev_of_all_three(env, monkeypatch):  # noqa: F811
    sq, v = env
    monkeypatch.setenv("BARS_DAILY_FROZEN", "0")
    seed(sq)
    for tf in "WM":
        sq.put_bars("XLP", tf, _periods(sq, tf, CAL), date_tf=True)
    go(v)
    freeze(sq, v)
    monkeypatch.setenv("BARS_DAILY_FROZEN", "1")
    r = _revs(sq)
    go(v)
    assert all(_revs(sq)[tf] > r[tf] for tf in "DWM")


def test_the_browsers_copies_get_it(frozen):
    sq, v, _m = frozen
    go(v)
    assert dh.recent_fills() == {"XLP": iso(D)}


def test_the_report_names_it(frozen, capsys):
    _sq, v, _m = frozen
    go(v)
    dh._cli(["report"])
    assert f"XLP replaced: {iso(D)}" in capsys.readouterr().out


def test_one_failure_does_not_end_it(frozen, monkeypatch):
    sq, v, _m = frozen
    v["names"] = ["AAA", "XLP"]
    seed(sq, "AAA")
    real = dh._frozen
    monkeypatch.setattr(dh, "_frozen", lambda s, *a: 1 / 0 if s == "AAA" else real(s, *a))
    go(v, datetime(2026, 12, 10, 21, 0, tzinfo=ET))
    assert stored(sq)[D] == bar(D) and dh._load()["done"] is False


def test_it_waits_for_the_other_servers_lists_like_the_holes(frozen):
    sq, v, mine = frozen
    theirs = v["r2"].pop("daily-holes/list-worker.json")
    go(v)
    assert stored(sq)[D] == mine and "wrote" not in dh._load()["frozen"]["XLP"]
    v["r2"]["daily-holes/list-worker.json"] = theirs
    go(v)
    assert stored(sq)[D] == bar(D) and dh._load()["frozen"]["XLP"]["wrote"] == 1


def test_undo_takes_both_marks_off(frozen):
    sq, v, mine = frozen
    go(v)
    dh.undo()
    assert stored(sq)[D] == mine and HOLE[0] not in stored(sq)
    assert sq._conn().execute("SELECT COUNT(*) FROM daily_holes_log WHERE undone IS NULL").fetchone()[0] == 0
