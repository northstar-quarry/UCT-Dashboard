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


# ── 5. the follow-ups of the review (2026-12-24) ──────────────────────────────────────────────────────────────────

import os                                                           # noqa: E402
import time                                                         # noqa: E402

from api.services import intraday_precision_heal as ip, intraday_split_heal as ish   # noqa: E402


def _record(name, st, age=0.0):
    p = os.path.join(os.environ["DATA_DIR"], name)
    with open(p, "w", encoding="utf-8") as f:
        f.write(__import__("json").dumps(st))
    t = time.time() - age
    os.utime(p, (t, t))
    return p


def test_it_refuses_while_the_night_has_no_settle_recorded_and_reads_the_servers_marker(store, monkeypatch):
    """The operator's process starts with no settle in memory: bars.db's marker decides, absent = refused."""
    monkeypatch.setitem(bls._settle, "done_ymd", None)
    res = ht.run("2026-12-18", "2026-12-18", "dry", ["CIRC"], clock=lambda: QUIET)
    assert "refused" in res and store["calls"] == []
    bls._save_settle_marker(int(QUIET.strftime("%Y%m%d")))
    monkeypatch.setitem(bls._settle, "done_ymd", None)
    res = ht.run("2026-12-18", "2026-12-18", "dry", ["CIRC"], clock=lambda: QUIET)
    assert "refused" not in res and res["total"]["rows"] == 3


_ENTRIES = [pytest.param(e, id=f"{e[1]}.{e[2]}") for e in ht._RECORDS]


def _one_file(mod, attr):
    """A concrete file name of the entry (a past day's for a per-day pattern)."""
    return ht.record_names(mod, attr)[0].replace("*", "20261208")


@pytest.mark.parametrize("entry", _ENTRIES)
def test_every_record_entry_resolves_to_file_names(entry):
    """A renamed module or attribute fails HERE, loudly (and refuses the run: below), never a vacuous check."""
    _label, mod, attr, _vendor = entry
    names = ht.record_names(mod, attr)
    assert names and all(n.endswith((".json", ".txt")) and "/" not in n and "\\" not in n for n in names)


@pytest.mark.parametrize("entry", _ENTRIES)
def test_it_refuses_while_a_server_pass_has_just_written_its_record(store, entry):
    """M1: the server's passes run in ANOTHER process; what they save on disk is what this one can see."""
    label, mod, attr, _vendor = entry
    _record(_one_file(mod, attr), {"mode": "on", "done": False})
    res = ht.run("2026-12-18", "2026-12-18", "apply", ["CIRC"], clock=lambda: QUIET)
    assert res.get("refused", "").startswith(f"the {label} wrote its record") and store["calls"] == []
    assert _held("CIRC", "5")[T0] == S


@pytest.mark.parametrize("entry", _ENTRIES)
def test_a_dry_record_is_busy_only_for_a_pass_that_reads_the_vendor(store, entry):
    """A dry run of a vendor-reading pass reads as much as an armed one: it shares the budget all the same."""
    _label, mod, attr, vendor = entry
    _record(_one_file(mod, attr), {"mode": "dry", "done": False})
    assert (ht.server_busy(QUIET) is not None) is vendor


def test_an_entry_that_no_longer_resolves_refuses_the_run(store, monkeypatch):
    monkeypatch.setattr(ht, "_RECORDS", ht._RECORDS + (("renamed pass", "bars_night_fill", "_GONE_FILE", True),))
    res = ht.run("2026-12-18", "2026-12-18", "dry", ["CIRC"], clock=lambda: QUIET)
    assert "does not resolve" in res["refused"] and "out of date" in res["refused"] and store["calls"] == []
    monkeypatch.setattr(ht, "_RECORDS", (("gone module", "no_such_module_here", "X", True),))
    assert "does not resolve" in ht.server_busy(QUIET)


def test_an_old_or_dry_record_does_not_refuse(store):
    _record("live_night_fill.json", {"mode": "on", "done": True}, age=ht.RECENT_S + 60)
    _record("bars_regrain.json", {"mode": "dry", "done": False})      # reads no vendor: a dry record is idle
    _record("split_auto.json", {"pass": ["2026-12-10 evening", "off", []]})
    res = ht.run("2026-12-18", "2026-12-18", "dry", ["CIRC"], clock=lambda: QUIET)
    assert "refused" not in res and res["total"]["rows"] == 3


def test_it_refuses_while_the_night_fill_or_vendor_check_has_not_logged_its_end(store, monkeypatch):
    night = int(QUIET.strftime("%Y%m%d"))
    monkeypatch.setenv("BARS_NIGHT_FILL", "1")
    assert ht.server_busy(QUIET) == f"the night fill has not logged its end of {night}"
    _record("live_night_fill.json", {"night": night, "mode": "on", "done": False, "attempts": nf.MAX_ATTEMPTS,
                                     "inserted": 0, "last_at": 0.0, "finished": []}, age=ht.RECENT_S + 60)
    assert ht.server_busy(QUIET) is None                     # spent its attempts: ended
    _record("live_night_fill.json", {"night": night, "mode": "on", "done": True, "attempts": 1, "inserted": 0,
                                     "last_at": 0.0, "finished": []}, age=ht.RECENT_S + 60)
    assert ht.server_busy(QUIET) is None
    monkeypatch.setenv("BARS_VENDOR_CHECK", "1")
    assert ht.server_busy(QUIET) == f"the vendor check has not logged its end of {night}"
    _record("bars_vendor_check.json", {"night": night, "mode": "on", "done": True, "attempts": 1},
            age=ht.RECENT_S + 60)
    assert ht.server_busy(QUIET) is None
    res = ht.run("2026-12-18", "2026-12-18", "dry", ["CIRC"], clock=lambda: QUIET)
    assert "refused" not in res


def test_a_pass_that_starts_mid_run_stops_it_at_the_next_ticker(store):
    _raw("PTIV", "5", {T0: (0.3263, 0.3263, 0.3263, 0.3263, 10)})
    store["5"]["PTIV"] = [{"t": T0, "o": 0.3264, "h": 0.3264, "l": 0.3264, "c": 0.3264, "v": 10}]
    real = nf.read_proven

    def read(sym, lo, hi, minutes=5, take=None):
        _record("bars_regrain.json", {"mode": "on"})       # the server's regrain starts while CIRC is read
        return real(sym, lo, hi, minutes=minutes, take=take)
    res = ht.run("2026-12-18", "2026-12-18", "apply", ["CIRC", "PTIV"], clock=lambda: QUIET, read=read)
    assert res["ended"].startswith("stopped: the regrain") and res["total"]["tickers"] == 1
    assert _held("PTIV", "5")[T0] == (0.3263, 0.3263, 0.3263, 0.3263, 10)


def test_a_row_written_between_the_plan_and_the_write_is_raced_and_kept(store):
    real = nf.read_proven
    theirs = (0.2633, 0.2635, 0.2620, 0.2630, 9000)

    def read(sym, lo, hi, minutes=5, take=None):
        _raw("CIRC", "5", {T0: theirs})                     # the store moves after the tool read it
        return real(sym, lo, hi, minutes=minutes, take=take)
    res = ht.run("2026-12-18", "2026-12-18", "apply", ["CIRC"], clock=lambda: QUIET, read=read)
    assert res["total"]["raced"] == 1 and res["total"]["written"] == 2
    assert _held("CIRC", "5")[T0] == theirs


def test_undo_keeps_a_row_written_since_and_reports_it(store):
    res = ht.run("2026-12-18", "2026-12-18", "apply", ["CIRC"], clock=lambda: QUIET)
    later = (0.27, 0.28, 0.26, 0.275, 1)
    _raw("CIRC", "5", {T0: later})
    assert ht.undo(res["run"]) == {"restored": 2, "kept": 1}
    assert _held("CIRC", "5")[T0] == later
    assert _held("CIRC", "5")[T0 + 300] == (0.2622, 0.2648, 0.2622, 0.2643, 5235)


def test_undo_of_an_unknown_run_is_refused_loudly(store, capsys):
    with pytest.raises(ht.UnknownRun):
        ht.undo(202612180000)                                # no table yet
    res = ht.run("2026-12-18", "2026-12-18", "apply", ["CIRC"], clock=lambda: QUIET)
    with pytest.raises(ht.UnknownRun, match=str(res["run"])):
        ht.undo(res["run"] + 1)                              # the runs it holds are named
    assert ht.main(["undo", str(res["run"] + 1)]) == 2
    assert "REFUSED" in capsys.readouterr().err
    assert _held("CIRC", "5")[T0] == (0.2634, 0.2634, 0.2623, 0.2623, 8075)


def test_a_1m_series_is_repaired_from_the_vendors_1m(store):
    _raw("CIRC", "1", {T0: (0.2633, 0.2633, 0.2633, 0.2633, 100), T0 + 60: (0.2627, 0.2633, 0.2627, 0.2633, 50)})
    store["1"]["CIRC"] = [{"t": T0, "o": 0.2634, "h": 0.2634, "l": 0.2634, "c": 0.2634, "v": 999},
                          {"t": T0 + 60, "o": 0.2628, "h": 0.2634, "l": 0.2628, "c": 0.2634, "v": 50}]
    rev = bs.series_meta("CIRC", "1")["history_rev"]
    res = ht.run("2026-12-18", "2026-12-18", "apply", ["CIRC"], clock=lambda: QUIET)
    assert res["per_tf"]["1"] == 2 and (("CIRC", 1) in store["calls"])
    assert _held("CIRC", "1") == {T0: (0.2634, 0.2634, 0.2634, 0.2634, 100),
                                  T0 + 60: (0.2628, 0.2634, 0.2628, 0.2634, 50)}
    assert bs.series_meta("CIRC", "1")["history_rev"] > rev
    assert ht.undo(res["run"])["restored"] == 5


def test_a_series_written_in_parts_moves_its_history_once_even_when_a_later_part_fails(store, monkeypatch):
    """L2: BATCH rows a transaction; a part that raises leaves the parts before it written AND re-read by devices."""
    monkeypatch.setattr(ip, "BATCH", 1)
    rev = bs.series_meta("CIRC", "5")["history_rev"]
    real, n = bs._track, [0]

    def track(pairs):
        real(pairs)
        n[0] += 1
        if n[0] == 1:
            raise RuntimeError("database is locked")         # after part 1 committed
    monkeypatch.setattr(bs, "_track", track)
    dropped = []
    monkeypatch.setattr(ish, "_invalidate_served_caches", lambda sym, tfs: dropped.append((sym, list(tfs))))
    res = ht.run("2026-12-18", "2026-12-18", "apply", ["CIRC"], clock=lambda: QUIET)
    assert res["total"]["failed"] == 1 and res["failed"] == ["CIRC"]
    assert res["total"]["written"] == 1                                         # what the cut series committed
    assert _held("CIRC", "5")[T0] == (0.2634, 0.2634, 0.2623, 0.2623, 8075)      # part 1, committed
    assert _held("CIRC", "5")[T0 + 300][3] == 0.2643                           # part 2 never ran
    assert bs.series_meta("CIRC", "5")["history_rev"] > rev
    assert dropped == [("CIRC", ["5"])]
    assert ht.undo(res["run"]) == {"restored": 1, "kept": 0}


def test_multi_part_series_write_whole(store, monkeypatch):
    monkeypatch.setattr(ip, "BATCH", 1)
    res = ht.run("2026-12-18", "2026-12-18", "apply", ["CIRC"], clock=lambda: QUIET)
    assert res["total"]["written"] == 3 and _held("CIRC", "5")[T0 + 300][3] == 0.2644
    assert ht.undo(res["run"]) == {"restored": 3, "kept": 0}


def test_a_failure_after_a_series_was_written_still_drops_its_caches_and_counts_it(store, monkeypatch):
    real = ip.apply_series

    def apply_series(sym, tf, night, rows, table=ip.UNDO_TABLE):
        if tf == "15":
            raise RuntimeError("database is locked")
        return real(sym, tf, night, rows, table=table)
    monkeypatch.setattr(ip, "apply_series", apply_series)
    dropped = []
    monkeypatch.setattr(ish, "_invalidate_served_caches", lambda sym, tfs: dropped.append((sym, list(tfs))))
    res = ht.run("2026-12-18", "2026-12-18", "apply", ["CIRC"], clock=lambda: QUIET)
    assert res["total"]["written"] == 2 and res["total"]["failed"] == 1 and res["per_tf"] == {
        "1": 0, "5": 2, "15": 0, "30": 0, "60": 0}
    assert dropped == [("CIRC", ["5", "15"])]


def test_top_is_the_largest_share_first(store):
    for sym, p in (("BAK", 0.5569), ("PTIV", 0.3263)):
        _raw(sym, "5", {T0: (p, p, p, p, 10)})
        q = round(p + 0.0001, 4)
        store["5"][sym] = [{"t": T0, "o": q, "h": q, "l": q, "c": q, "v": 10}]
    res = ht.run("2026-12-18", "2026-12-18", "dry", ["BAK", "CIRC", "PTIV"], clock=lambda: QUIET)
    assert [x["sym"] for x in res["top"]][:1] == ["CIRC"] and res["top"][-1]["sym"] == "BAK"
    assert [x["pct"] for x in res["top"]] == sorted((x["pct"] for x in res["top"]), reverse=True)


def test_pick_takes_the_cheapest_names_with_a_row_in_the_span(store):
    _raw("BIG", "5", {T0: (5.0, 5.0, 5.0, 5.0, 10)})
    _raw("ONEM", "1", {T0: (0.1, 0.1, 0.1, 0.1, 10)})
    _raw("OLD", "5", {T0 - 30 * 86400: (0.2, 0.2, 0.2, 0.2, 10)})
    lo, hi = ht.span("2026-12-18", "2026-12-18")
    assert ht.pick(lo, hi, 1.0, 200) == ["ONEM", "CIRC"]
    assert ht.pick(lo, hi, 1.0, 1) == ["ONEM"]
    assert ht.pick(lo, hi, 0.05, 200) == []

# ── 6. what server_busy sees, completed (round 2 of the review, 2026-12-24) ─────────────────────────────────────────

from api.services import halfday_gap, pass_beat, reseal_backfill, reseal_cleanup, spike_repair   # noqa: E402


def test_a_dry_night_fill_or_vendor_check_without_its_end_is_busy(store, monkeypatch):
    night = int(QUIET.strftime("%Y%m%d"))
    monkeypatch.setenv("BARS_NIGHT_FILL", "dry")
    assert ht.server_busy(QUIET) == f"the night fill has not logged its end of {night}"
    monkeypatch.setenv("BARS_NIGHT_FILL", "0")
    monkeypatch.setenv("BARS_VENDOR_CHECK", "dry")
    assert ht.server_busy(QUIET) == f"the vendor check has not logged its end of {night}"
    _record("bars_vendor_check.json", {"night": night, "mode": "dry", "done": True, "attempts": 1},
            age=ht.RECENT_S + 60)
    assert ht.server_busy(QUIET) is None


def test_a_cut_past_day_waiting_to_resume_is_busy(store):
    p = _record("live_settle_progress_20261208.txt", {}, age=ht.RECENT_S + 60)
    assert ht.server_busy(QUIET) == "the settle of the cut day 20261208 is waiting to resume"
    _record("live_settle_resume_20261208.json", {"attempts": bls.RESUME_MAX_ATTEMPTS}, age=ht.RECENT_S + 60)
    assert ht.server_busy(QUIET) is None                     # needs a human: the loop leaves it alone
    _record("live_settle_resume_20261208.json", {"dead": True}, age=ht.RECENT_S + 60)
    assert ht.server_busy(QUIET) is None
    os.remove(p)
    _record("live_settle_resume_20261208.json", {}, age=ht.RECENT_S + 60)
    assert ht.server_busy(QUIET) is None                     # no progress file: nothing to resume


def test_a_beat_is_written_at_most_every_EVERY_S(env):
    pass_beat._reset_for_tests()
    f = pass_beat.file("test_pass")
    assert pass_beat.beat(f, now=1000.0) and os.path.exists(pass_beat.path(f))
    assert not pass_beat.beat(f, now=1000.0 + pass_beat.EVERY_S - 1)
    assert pass_beat.beat(f, now=1000.0 + pass_beat.EVERY_S)
    pass_beat._reset_for_tests()


def test_the_half_day_and_spike_backfills_beat_while_they_work(store, monkeypatch):
    """They record nothing until their end in bars.db: the beat is what another process sees of them at work."""
    pass_beat._reset_for_tests()
    monkeypatch.setattr(halfday_gap, "rebuild", lambda *a, **k: {"written": {}})
    monkeypatch.setattr(halfday_gap, "mark_done", lambda *a, **k: None)
    halfday_gap.run_day(datetime(2026, 12, 8).date(), ["AAA"], lambda: None)
    assert ht.server_busy(QUIET).startswith("the half-day backfill wrote its record")
    os.remove(pass_beat.path(halfday_gap.BEAT_FILE))
    monkeypatch.setattr(spike_repair, "repair_day", lambda *a, **k: {"flagged": 0, "replaced": 0})
    monkeypatch.setattr(spike_repair, "mark_done", lambda *a, **k: None)
    spike_repair.run_day(datetime(2026, 12, 8).date(), ["AAA"], lambda: None)
    assert ht.server_busy(QUIET).startswith("the spike backfill wrote its record")
    pass_beat._reset_for_tests()


@pytest.mark.parametrize("fn", [reseal_backfill.run, reseal_cleanup.run], ids=["reseal_backfill", "reseal_cleanup"])
def test_the_reseal_runs_beat_once_per_series(fn):
    """Operator-started, threaded, bars.db-bound: their per-series loop carries the beat (`_record` then the beat)."""
    import inspect
    src = inspect.getsource(fn)
    assert src.count("pass_beat.beat(BEAT_FILE)") == 1
    assert src.index("pass_beat.beat(BEAT_FILE)") > src.index("_record(sym")


def test_the_night_passes_the_review_found_are_all_listed():
    """Round 2 of the #6416 review: every bars-api pass that writes 1m-60m rows or reads the vendor in the quiet hours."""
    have = {(m, a) for _l, m, a, _v in ht._RECORDS}
    assert {("pack_reconcile", "_PROGRESS_FILE"), ("pack_reconcile", "_APPLIED_FILE"), ("pack_reconcile", "_DONE_FILE"),
            ("bars_live_store", "_progress_path"), ("bars_live_store", "_resume_path"), ("one_writer", "_INSTALL_FILE"),
            ("halfday_gap", "BEAT_FILE"), ("spike_repair", "BEAT_FILE"), ("reseal_backfill", "BEAT_FILE"),
            ("reseal_cleanup", "BEAT_FILE"), ("daily_precision_heal", "STATE_FILE"),
            ("bars_live_store", "_RETAIN1_FILE")} <= have
    vendor = {m for _l, m, _a, v in ht._RECORDS if v}
    assert {"bars_vendor_check", "bars_junk_remove", "daily_precision_heal", "pack_reconcile", "bars_night_fill"} <= vendor
