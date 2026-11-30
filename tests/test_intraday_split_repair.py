"""The intraday split repair (api/services/intraday_split_repair.py, 2026-11-30).

SNDK (1:8, executed 2026-11-20) held its 1m on the RAW basis through 11-19 while every other tier and the vendor were
adjusted; SSG (2:1) held 1m/5m/30m/60m raw and 15m/D adjusted. The repair rebases every held intraday tier's raw days
onto the vendor's adjusted bars (a stream-only key is scaled), leaves an adjusted day alone, logs every change to the
reseal undo log, and runs from the settle for a newly executed split. A real bars.db, a stubbed vendor.
"""
from __future__ import annotations

from datetime import date

import pytest

from api.services import bars_live_store as bls
from api.services import intraday_split_repair as isr
from api.services import reseal_backfill as rb
from tests.test_bars_live_settle import _rows, _ts, env  # noqa: F401

D1, D2, EX = (2026, 11, 18), (2026, 11, 19), date(2026, 11, 20)


def _day_rows(step, day):
    base = _ts(4, 0, day=day) - _ts(4, 0)
    return [dict(b, t=b["t"] + base) for b in _rows(step)]


def _tier(sq, tf):
    return {int(r[0]): (float(r[1]), float(r[2]), float(r[3]), float(r[4]), int(r[5])) for r in sq.get_bars("SNDK", tf, 10 ** 6)}


@pytest.fixture
def world(env, monkeypatch):
    sq, vendor = env
    isr._reset_for_tests()
    monkeypatch.setattr(rb, "_take", lambda: None)
    monkeypatch.setattr(bls, "_settle_take", lambda: None)
    return sq, vendor


@pytest.mark.parametrize("f", [8.0, 0.5])            # SNDK's 1:8 forward, SSG's 2:1 reverse (raw = adjusted x f)
def test_raw_days_of_every_held_tier_are_rebased_onto_the_vendors_adjusted_bars(world, f):
    sq, vendor = world
    adj = {tf: _day_rows(int(tf), D1) + _day_rows(int(tf), D2) for tf in ("1", "5")}
    vendor["rows"] = {("SNDK", tf): [dict(b) for b in rows] for tf, rows in adj.items()}
    # 1m raw on both days; 5m raw on D1 only (adjusted on D2 already); one stream-only 1m key on D1
    raw = lambda b: dict(b, o=b["o"] * f, h=b["h"] * f, l=b["l"] * f, c=b["c"] * f, v=max(1, int(round(b["v"] / f))))  # noqa: E731
    sq.put_bars("SNDK", "1", [raw(b) for b in adj["1"]])
    sq.put_bars("SNDK", "5", [raw(b) for b in adj["5"] if b["t"] < _ts(4, 0, day=D2)]
                + [b for b in adj["5"] if b["t"] >= _ts(4, 0, day=D2)])
    stream_t = _ts(11, 0, day=D1) + 30 * 60 + 7 * 60                      # a 1m key the vendor lacks
    vendor["rows"][("SNDK", "1")] = [b for b in vendor["rows"][("SNDK", "1")] if b["t"] != stream_t]
    p = isr.assess("SNDK", EX, f, "1")
    assert p["raw_days"] == ["2026-11-18", "2026-11-19"] and stream_t in p["scale"]
    assert isr.assess("SNDK", EX, f, "5")["raw_days"] == ["2026-11-18"]        # an adjusted day is left alone
    got = isr.repair("SNDK", EX, f)
    assert set(got) == {"1", "5"}
    want1 = {int(b["t"]): (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"])) for b in adj["1"]}
    one = _tier(sq, "1")
    assert {t: v for t, v in one.items() if t != stream_t} == {t: v for t, v in want1.items() if t != stream_t}
    s0 = raw(next(b for b in adj["1"] if b["t"] == stream_t))
    assert one[stream_t][3] == pytest.approx(s0["c"] / f)                     # the stream-only key: scaled
    assert _tier(sq, "5") == {int(b["t"]): (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"]))
                              for b in adj["5"]}
    assert sq._conn().execute("SELECT COUNT(*) FROM reseal_changes WHERE reason='split-repair'").fetchone()[0] == sum(got.values())
    assert isr.repair("SNDK", EX, f) == {}                                    # idempotent: nothing raw is left


def test_a_series_already_adjusted_is_untouched(world):
    sq, vendor = world
    adj = _day_rows(1, D1)
    vendor["rows"] = {("SNDK", "1"): [dict(b) for b in adj]}
    sq.put_bars("SNDK", "1", adj)
    assert isr.repair("SNDK", EX, 8.0) == {}


def test_a_vendor_fault_leaves_the_tier_as_it_was(world):
    sq, vendor = world
    adj = _day_rows(1, D1)
    f = 8.0
    sq.put_bars("SNDK", "1", [dict(b, o=b["o"] * f, h=b["h"] * f, l=b["l"] * f, c=b["c"] * f) for b in adj])
    before = _tier(sq, "1")
    vendor["fail"].add(("SNDK", "1"))
    with pytest.raises(RuntimeError):
        isr.repair("SNDK", EX, f)
    assert _tier(sq, "1") == before


def test_the_plan_is_read_only_and_counts_per_symbol_and_tier(world, monkeypatch):
    sq, vendor = world
    adj = _day_rows(1, D1)
    vendor["rows"] = {("SNDK", "1"): [dict(b) for b in adj]}
    sq.put_bars("SNDK", "1", [dict(b, o=b["o"] * 8, h=b["h"] * 8, l=b["l"] * 8, c=b["c"] * 8) for b in adj])
    monkeypatch.setattr(isr, "splits", lambda a, b: [("SNDK", EX, 8.0), ("NOTHELD", EX, 2.0)])
    before = _tier(sq, "1")
    p = isr.plan(today=date(2026, 11, 29))
    assert p["totals"]["symbols"] == 1 and p["totals"]["by_tf"] == {"1": len(adj)}
    assert p["symbols"][0]["tfs"]["1"]["raw_days"] == 1 and _tier(sq, "1") == before


def test_the_settle_hook_repairs_a_split_executed_this_week(world, monkeypatch):
    sq, vendor = world
    adj = _day_rows(1, D1)
    vendor["rows"] = {("SNDK", "1"): [dict(b) for b in adj]}
    sq.put_bars("SNDK", "1", [dict(b, o=b["o"] * 8, h=b["h"] * 8, l=b["l"] * 8, c=b["c"] * 8) for b in adj])
    monkeypatch.setattr(isr, "splits", lambda a, b: [("SNDK", EX, 8.0)])
    out = isr.run_recent(EX)
    assert out["symbols"] == 1 and out["rows"] == len(adj) and out["failed"] == 0
    assert _tier(sq, "1")[adj[0]["t"]][3] == pytest.approx(float(adj[0]["c"]))
