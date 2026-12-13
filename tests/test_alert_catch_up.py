"""(2026-12-12) A MISSED OR LONG CYCLE STILL FIRES EVERY BAR THAT SHOULD HAVE FIRED -- once each, in order.

The closed cycle judged only the newest closed bar, so a cycle that was skipped (a deploy, a restart) or ran past a bar
close (a 1-minute chart, a slow group) lost the fires of every bar that closed meanwhile. The alert row now carries the
close of the newest bar judged (`judged_through`); each cycle judges the bars that closed after it, oldest first, then
the newest closed bar as before (`indicator_alert_evaluator.catch_up_indices`).

Driven through the shipped cycle (`_run_one_cycle`), the real fired log and the real delivery hook, spied downstream of
the fire-once gate, on the ma_cross fixture whose crosses an independent oracle names.
"""
from __future__ import annotations

import pytest

from api.services import indicator_alert_evaluator as ev
from api.services import indicator_alert_service as ias
from tests.test_alert_ma_cross import BARS, CLOSES, _oracle_crosses, delivered, tmp_db  # noqa: F401 (fixtures)

PARAMS = {"ma_type": "ema", "fast": 5, "slow": 13, "direction": "above", "confirm": "close"}


@pytest.fixture
def feed(monkeypatch):
    holder = {"bars": BARS[:2]}
    monkeypatch.setattr(ev, "_fetch_bars_for_alert", lambda sym, tf, count=400: [dict(b) for b in holder["bars"]])
    return holder


def _arm() -> int:
    return ias.create(user_id="u1", sym="TEST", indicator="ma_cross", condition="cross_above", threshold=None,
                      tf="5", params_json=PARAMS)


def _fired_bars(delivered) -> list:
    out = []
    for args, kw in delivered:
        data = kw.get("data") or kw.get("extra_data") or (args[-1] if args and isinstance(args[-1], dict) else {})
        out.append(data.get("bar_time") if isinstance(data, dict) else None)
    return out


def _crosses():
    up, _ = _oracle_crosses(CLOSES, "ema", 5, 13)
    assert len(up) >= 2, "the fixture must cross more than once to prove order"
    return up


def test_cycles_that_skip_bars_still_fire_every_cross_once_in_order(tmp_db, delivered, feed):
    up = _crosses()
    feed["bars"] = BARS[:2]
    _arm()
    ev._run_one_cycle()                                   # the first judged bar: the cursor starts here
    stride = 4                                            # three of every four cycles missed
    seen = list(range(1 + stride, len(BARS), stride)) + [len(BARS) - 1]
    lost_without = [k for k in up if k not in seen]
    assert lost_without, "CONTROL: the skipped cycles must straddle a cross, or this proves nothing"
    for newest in seen:
        feed["bars"] = BARS[:newest + 1]
        ev._run_one_cycle()
        ev._run_one_cycle()                               # a repeat on the same bar never re-fires
    fires = ias.list_fires("u1", 100)
    keys = sorted(f["fire_key"] for f in fires)
    want = sorted(f"bar:{BARS[k]['t']}" for k in up)
    assert keys == want, "every cross, once: no bar missed, none twice"
    assert len(delivered) == len(up)
    times = [int(f["fire_key"].split(":")[1]) for f in sorted(fires, key=lambda f: f["id"])]
    assert times == sorted(times), "delivered oldest first"


def test_a_new_alert_never_fires_for_bars_from_before_it_was_armed(tmp_db, delivered, feed):
    up = _crosses()
    feed["bars"] = BARS[:up[-1] + 3]                       # history full of crosses, the newest bar not one
    _arm()
    ev._run_one_cycle()
    ev._run_one_cycle()
    assert delivered == [] and ias.list_fires("u1", 10) == []


def test_bars_that_closed_while_the_alert_was_off_are_not_caught_up(tmp_db, delivered, feed):
    up = _crosses()
    feed["bars"] = BARS[:2]
    aid = _arm()
    ev._run_one_cycle()
    ias.set_active(aid, False)
    feed["bars"] = BARS[:up[-1] + 3]                       # every cross happens while it is off
    ev._run_one_cycle()
    ias.set_active(aid, True)
    ev._run_one_cycle()
    assert delivered == []
    assert ias.get(aid)["judged_through"] == ev.bar_close_epoch(BARS[up[-1] + 2]["t"], "5")


def test_the_cursor_only_moves_forward():
    """A stale fetch (an older window) can never make the next cycle re-judge bars already judged."""
    assert ev.catch_up_indices(BARS, "5", 10, None) == [10]
    through = ev.bar_close_epoch(BARS[6]["t"], "5")
    assert ev.catch_up_indices(BARS, "5", 10, through) == [7, 8, 9, 10]
    assert ev.catch_up_indices(BARS, "5", 10, ev.bar_close_epoch(BARS[10]["t"], "5")) == [10]


def test_set_judged_through_never_moves_backwards(tmp_db):
    aid = _arm()
    ias.set_judged_through(aid, 200.0)
    ias.set_judged_through(aid, 100.0)
    assert ias.get(aid)["judged_through"] == 200.0


def test_a_long_outage_catches_up_at_most_the_newest_bars_never_a_flood(monkeypatch):
    through = ev.bar_close_epoch(BARS[1]["t"], "5")
    monkeypatch.setattr(ev, "CATCH_UP_MAX_BARS", 5)
    got = ev.catch_up_indices(BARS, "5", 40, through)
    assert got == [35, 36, 37, 38, 39, 40]
