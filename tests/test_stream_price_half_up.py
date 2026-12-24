"""The stream's half ticks at the vendor's own grain (2026-12-24): BARS_STREAM_PRICE_HALF_UP and the repair of the rows
already stored one tick low (api/services/bars_half_tick_repair.py).

The cases are MEASURED (read-only, production 2026-12-24): R2's minute frames hold the vendor's AM bar exactly, the
vendor's REST 1m / 5m / 15m hold the same bar at 4 decimals, and bars-api's store held Python's round of the frame's
price. CIRC 2026-12-18 12:30 frame 0.26335, REST 0.2634, bars-api 0.2633; SITC 11:05 0.74035 / 0.7404 / 0.7403; BAK 10:46
0.55695 / 0.557 / 0.5569; PTIV 10:32 0.32635 / 0.3264 / 0.3263; NPWR 09:45 0.68055 / 0.6806 / 0.6805; FGL 15:27 0.69505 /
0.6951 / 0.695 (half UP, not half even); CIRC 12:32 low 0.26275 / 0.2628 / 0.2627."""
import random
from datetime import datetime

import pytest

from api.services import bars_fetch, bars_live_ingest as bli, bars_live_store as bls, bars_night_fill as nf
from api.services import bars_half_tick_repair as ht, bars_sqlite as bs, bars_vendor_check as vc
from api.services import minute_frame_publisher as mfp, price_grain as pg
from api.services.vendor_minutes import RepairUnproven
from tests.test_bars_night_fill import AT, ET, env, ts  # noqa: F401 -- fixture

#: (the frame's price, the vendor's aggregate, what bars-api stored)
MEASURED = [(0.26335, 0.2634, 0.2633), (0.74035, 0.7404, 0.7403), (0.55695, 0.557, 0.5569), (0.32635, 0.3264, 0.3263),
            (0.68055, 0.6806, 0.6805), (0.69505, 0.6951, 0.695), (0.26275, 0.2628, 0.2627)]


# ── 1. the rule ────────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("frame,vendor,stored", MEASURED)
def test_a_half_tick_rounds_to_the_vendors_price_where_the_old_grain_put_it_one_tick_low(frame, vendor, stored):
    assert pg.px(frame) == stored                    # the defect, as measured
    assert pg.px_half_up(frame) == vendor            # the rule: the vendor's own aggregate


#: (the frame's price, the vendor's REST 1m) where NEITHER Python's round NOR half even gives the vendor's: measured
#: 2026-12-24 over 87 half ticks of three frames (12-17 14:00, 12-18 11:00 / 12:30): the vendor held HALF UP on all 84 not
#: split-adjusted since (Python's round was one tick low on 41 of them, half even on 42; neither was ever right alone).
ONLY_HALF_UP = [(0.20065, 0.2007), (0.49505, 0.4951), (0.96585, 0.9659), (0.42045, 0.4205), (0.92145, 0.9215),
                (0.52645, 0.5265), (0.69505, 0.6951)]


@pytest.mark.parametrize("frame,vendor", ONLY_HALF_UP)
def test_half_up_is_not_half_even(frame, vendor):
    from decimal import ROUND_HALF_EVEN, Decimal
    assert float(Decimal(repr(frame)).quantize(Decimal("0.0001"), ROUND_HALF_EVEN)) != vendor != pg.px(frame)
    assert pg.px_half_up(frame) == vendor


def test_off_a_tie_and_at_the_grain_it_is_the_stores_own_round():
    rng = random.Random(1224)
    for _ in range(20000):
        x = round(rng.uniform(0.0001, 3000.0), 4)
        assert pg.px_half_up(x) == x                 # a price at 4 decimals is unchanged
    for x in (0.334082, 5.565822, 28.836561, 0.270001, 12.34561):
        assert pg.px_half_up(x) == pg.px(x)
    for x in (float("nan"), float("inf"), float("-inf")):
        y = pg.px_half_up(x)
        assert y != y if x != x else y == x


def test_it_is_the_lakes_r5_rule_on_every_micro_price():
    """tools/history_lake/intraday_truth.price4 (the lake's half up on its 1e-6 integers) and px_half_up are ONE rule."""
    from tools.history_lake import intraday_truth as T
    rng = random.Random(7)
    ns = [n for n in range(263000, 264000)] + [rng.randrange(1, 5_000_000_000) for _ in range(20000)]
    ns += [k * 100 + 50 for k in range(1, 30000)]   # every half tick under $3
    for n in ns:
        assert pg.px_half_up(n / 1e6) == T.price4_float(n), n


def test_the_store_door_keeps_a_half_up_price_as_it_is():
    """bars-api writes a pushed row through bars_fetch._px (bars_live_store._write_rows, bars_sqlite._grain_px): the
    rule's price must pass it unchanged, or the push would put the tick back."""
    for frame, vendor, _stored in MEASURED:
        assert bars_fetch._px(pg.px_half_up(frame)) == vendor


def test_vendor_bar_rounds_the_four_prices_only_and_never_the_event():
    ev = {"t": 1797615000000, "o": 0.26335, "h": 0.26335, "l": 0.26275, "c": "0.26305", "v": 1400, "av": 751617,
          "vw": 0.26339}
    out = pg.vendor_bar(ev)
    assert (out["o"], out["h"], out["l"], out["c"]) == (0.2634, 0.2634, 0.2628, 0.2631)
    assert (out["t"], out["v"], out["av"], out["vw"]) == (ev["t"], 1400, 751617, 0.26339)
    assert ev["o"] == 0.26335 and ev["c"] == "0.26305"          # the event is never changed
    junk = pg.vendor_bar({"o": None, "h": "x", "l": True, "c": 1.0})
    assert junk == {"o": None, "h": "x", "l": True, "c": 1.0}


@pytest.mark.parametrize("val,on", [(None, False), ("0", False), ("", False), ("dry", False), ("1", True),
                                    (" ON ", True), ("true", True)])
def test_the_switch_is_off_unless_set(monkeypatch, val, on):
    if val is None:
        monkeypatch.delenv(pg.HALF_UP_ENV, raising=False)
    else:
        monkeypatch.setenv(pg.HALF_UP_ENV, val)
    assert pg.stream_half_up() is on


# ── 2. where the stream enters (stream-ingest) ─────────────────────────────────────────────────────────────────────

def _am():
    return {"t": 1797615000000, "o": 0.26335, "h": 0.26335, "l": 0.26275, "c": 0.26275, "v": 1400}


def test_off_the_handler_is_the_very_same_and_the_price_goes_as_received(monkeypatch):
    monkeypatch.delenv(pg.HALF_UP_ENV, raising=False)
    monkeypatch.delenv("MINUTE_FRAMES_ENABLED", raising=False)
    assert bli.universe_am_handler() is bli.on_am
    monkeypatch.setenv("MINUTE_FRAMES_ENABLED", "1")
    seen = []
    monkeypatch.setattr(bli, "on_am", lambda s, b: seen.append(b["o"]))
    monkeypatch.setattr(mfp, "on_am", lambda s, b: seen.append(b["o"]))
    bli.universe_am_handler()("CIRC", _am())
    assert seen == [0.26335, 0.26335]


@pytest.mark.parametrize("frames", [False, True])
def test_on_both_consumers_get_the_vendors_grain_and_the_event_is_kept(monkeypatch, frames):
    monkeypatch.setenv(pg.HALF_UP_ENV, "1")
    if frames:
        monkeypatch.setenv("MINUTE_FRAMES_ENABLED", "1")
    else:
        monkeypatch.delenv("MINUTE_FRAMES_ENABLED", raising=False)
    seen = []
    monkeypatch.setattr(bli, "on_am", lambda s, b: seen.append(("ingest", s, b["o"], b["l"], b["v"])))
    monkeypatch.setattr(mfp, "on_am", lambda s, b: seen.append(("frames", s, b["o"], b["l"], b["v"])))
    h = bli.universe_am_handler()
    ev = _am()
    h("CIRC", ev)
    want = [("ingest", "CIRC", 0.2634, 0.2628, 1400)] + ([("frames", "CIRC", 0.2634, 0.2628, 1400)] if frames else [])
    assert seen == want
    assert ev == _am()


def test_on_the_push_to_bars_api_carries_the_vendors_grain(monkeypatch):
    """The real on_am: the 5m row and the 1m rows of the push hold the vendor's prices."""
    monkeypatch.setenv(pg.HALF_UP_ENV, "1")
    monkeypatch.delenv("MINUTE_FRAMES_ENABLED", raising=False)
    monkeypatch.setattr(bli, "enabled_1m", lambda: True)
    bli._reset_for_tests()
    t0 = 1797615000000                                    # 2026-12-18 12:30 ET
    bli.mark_connected(now_ms=t0 - 600_000)
    h = bli.universe_am_handler()
    h("CIRC", _am())
    h("CIRC", {"t": t0 + 60_000, "o": 0.26335, "h": 0.26335, "l": 0.263, "c": 0.26305, "v": 3175})
    p = bli.take_payload()
    row = [r for r in p["rows"] if r[0] == "CIRC"][0]
    assert row[2:6] == [0.2634, 0.2634, 0.2628, 0.2631]
    assert [m[2:6] for m in p["m1"] if m[0] == "CIRC"] == [[0.2634, 0.2634, 0.2628, 0.2628], [0.2634, 0.2634, 0.263, 0.2631]]
    bli._reset_for_tests()


# ── 3. the repair of rows already stored low ───────────────────────────────────────────────────────────────────────

def test_half_tick_low_is_this_defect_only():
    for _frame, vendor, stored in MEASURED:
        assert ht.half_tick_low(stored, vendor)
    assert not ht.half_tick_low(0.2634, 0.2633)           # stored ABOVE the vendor
    assert not ht.half_tick_low(0.2632, 0.2634)           # two ticks
    assert not ht.half_tick_low(0.2630, 0.2631)           # 0.26305 rounds UP: round() never stored it low
    assert not ht.half_tick_low(20.16, 20.17)             # a cent apart: not one PRICE_DP tick
    assert not ht.half_tick_low(0.0, 0.0001)


S = (0.2633, 0.2633, 0.2623, 0.2623, 8075)                # CIRC 12-18 12:30 5m as bars-api held it
V = (0.2634, 0.2634, 0.2623, 0.2623)                      # the vendor's


def test_plan_moves_the_half_tick_fields_only_and_never_the_volume():
    plan, n = ht.plan_series({1: S}, {1: V})
    assert plan == [(1, S, (0.2634, 0.2634, 0.2623, 0.2623, 8075))] and n["rows"] == 1 and n["fields"] == 2


def test_plan_leaves_a_row_with_any_other_difference_whole():
    other = (0.2633, 0.2650, 0.2623, 0.2623, 8075)        # h differs by more than the defect
    plan, n = ht.plan_series({1: other, 2: S, 3: S, 4: (None, 1, 1, 1, 1)}, {1: V, 2: (*S[:4],), 4: V}, held={3})
    assert plan == [] and n["not_half_tick"] == 1 and n["same"] == 1 and n["held"] == 1 and n["unpriced"] == 1
    plan, n = ht.plan_series({1: S}, {})
    assert plan == [] and n["vendor_lacks"] == 1


def test_plan_refuses_an_impossible_bar():
    s = (0.2633, 0.2633, 0.2633, 0.2633, 10)              # o / l low, h / c the vendor's: l would rise above c
    plan, n = ht.plan_series({1: s}, {1: (0.2634, 0.2633, 0.2634, 0.2633)})
    assert plan == [] and n["inconsistent"] == 1


D = (2026, 12, 18)
T0 = ts(12, 30, D)
QUIET = AT                                                # the settle of that night done (the fixture's NIGHT)


def _raw(sym, tf, rows):
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.executemany("INSERT OR REPLACE INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES(?,?,?,?,?,?,?,?)",
                      [(sym, tf, t, *r) for t, r in rows.items()])
        lo = min(rows)
        bs.bump_series_revs(c, [(sym, tf)], history={(sym, tf): lo}, changed_from={(sym, tf): lo})
        c.commit()
        bs._committed(c)


def _held(sym, tf):
    return {int(r[0]): tuple(r[1:6]) for r in bs._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts", (sym, tf))}


@pytest.fixture
def store(env, monkeypatch):
    for k, val in (("BARS_NIGHT_FILL", "0"), ("BARS_SPLIT_AUTO", "0"), ("BARS_VENDOR_CHECK", "0"),
                   ("BARS_OWN_WICKS", "0"), ("BARS_REGRAIN", "0")):
        monkeypatch.setenv(k, val)
    monkeypatch.setattr(vc, "REST", 0.0)
    v = {"5": {}, "1": {}, "calls": [], "fail": set()}

    def read(sym, lo, hi, minutes=5, take=None):
        if take is not None:
            take()
        v["calls"].append((sym, minutes))
        if sym in v["fail"]:
            raise RepairUnproven(f"{sym}: status 'ERROR'")
        return [dict(b) for b in v[str(minutes)].get(sym, []) if lo <= b["t"] < hi]
    monkeypatch.setattr(nf, "read_proven", read)
    _raw("CIRC", "5", {T0: S, T0 + 300: (0.2622, 0.2648, 0.2622, 0.2643, 5235)})
    _raw("CIRC", "15", {T0: (0.2633, 0.2648, 0.2622, 0.2643, 13310)})
    v["5"]["CIRC"] = [{"t": T0, "o": 0.2634, "h": 0.2634, "l": 0.2623, "c": 0.2623, "v": 8075},
                      {"t": T0 + 300, "o": 0.2622, "h": 0.2648, "l": 0.2622, "c": 0.2644, "v": 5235}]
    return v


def test_dry_reads_and_plans_and_writes_nothing(store):
    before = {tf: _held("CIRC", tf) for tf in ("5", "15")}
    revs = {tf: bs.series_meta("CIRC", tf)["history_rev"] for tf in ("5", "15")}
    res = ht.run("2026-12-18", "2026-12-18", "dry", ["CIRC"], clock=lambda: QUIET)
    assert res["total"]["rows"] == 3 and res["total"]["written"] == 0 and res["per_tf"]["5"] == 2
    assert {tf: _held("CIRC", tf) for tf in ("5", "15")} == before
    assert {tf: bs.series_meta("CIRC", tf)["history_rev"] for tf in ("5", "15")} == revs


def test_apply_writes_the_vendors_grain_moves_history_once_and_undo_puts_it_back(store):
    before = {tf: _held("CIRC", tf) for tf in ("5", "15")}
    revs = {tf: bs.series_meta("CIRC", tf)["history_rev"] for tf in ("5", "15")}
    res = ht.run("2026-12-18", "2026-12-18", "apply", ["CIRC"], clock=lambda: QUIET)
    assert res["total"]["written"] == 3
    assert _held("CIRC", "5")[T0] == (0.2634, 0.2634, 0.2623, 0.2623, 8075)
    assert _held("CIRC", "5")[T0 + 300] == (0.2622, 0.2648, 0.2622, 0.2644, 5235)
    assert _held("CIRC", "15")[T0] == (0.2634, 0.2648, 0.2622, 0.2644, 13310)    # the volume as stored
    for tf in ("5", "15"):
        assert bs.series_meta("CIRC", tf)["history_rev"] > revs[tf]
    out = ht.undo(res["run"])
    assert out == {"restored": 3, "kept": 0}
    assert {tf: _held("CIRC", tf) for tf in ("5", "15")} == before


def test_an_unproven_read_changes_nothing(store):
    store["fail"].add("CIRC")
    before = _held("CIRC", "5")
    res = ht.run("2026-12-18", "2026-12-18", "apply", ["CIRC"], clock=lambda: QUIET)
    assert res["total"]["failed"] == 1 and res["total"]["written"] == 0 and _held("CIRC", "5") == before


def test_it_refuses_the_session_hours(store):
    res = ht.run("2026-12-18", "2026-12-18", "apply", ["CIRC"], clock=lambda: datetime(2026, 12, 10, 13, 0, tzinfo=ET))
    assert "refused" in res and store["calls"] == []


def test_the_heals_own_undo_log_is_untouched_by_the_repairs(store):
    """The two passes share apply_series / undo but never a log: undoing a run of one leaves the other's rows."""
    from api.services import intraday_precision_heal as ip
    res = ht.run("2026-12-18", "2026-12-18", "apply", ["CIRC"], clock=lambda: QUIET)
    assert ip.undo(res["run"]) == {"restored": 0, "kept": 0}
    assert _held("CIRC", "5")[T0] == (0.2634, 0.2634, 0.2623, 0.2623, 8075)
