"""The split check (2026-12-10): every split the vendor lists is applied to the stored history by itself, only on the
vendor's own proof, and what it cannot apply raises an alert. A real bars.db in a temp dir, a stubbed vendor; invented prices."""
from __future__ import annotations

import json
import random
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch
from api.services import bars_live_store as bls
from api.services import bars_split_repair as bsr
from api.services import bars_sqlite as bs
from api.services import split_auto as sa
from tests.test_intraday_split_heal_basis import _grid, _rows, _sessions, _truth, store  # noqa: F401 -- `store` is a fixture

ET = ZoneInfo("America/New_York")
DAYS = [d for d in _sessions(61) if d != date(2026, 9, 7)]        # 2026-09-01 .. 2026-11-24, without Labor Day
EX = DAYS[45]                                                    # 2026-11-04
R = 1 / 6                                    # 1-for-6, as SMU


def key(d):
    return int(d.strftime("%Y%m%d"))


def start_of(d):
    return int(datetime(d.year, d.month, d.day, tzinfo=ET).timestamp())


def old_scale(b, f=R):
    return {**b, "o": b["o"] * f, "h": b["h"] * f, "l": b["l"] * f, "c": b["c"] * f, "v": int(round(b["v"] / f))}


@pytest.fixture
def tk(store, monkeypatch):
    """SMU: every timeframe stored, all of it on today's scale. `truth` is what the vendor answers."""
    monkeypatch.setenv("DATA_DIR", str(store))
    monkeypatch.setenv("BARS_SPLIT_AUTO", "1")
    monkeypatch.setattr(sa, "_take", lambda: None)
    monkeypatch.setattr(sa, "PAUSE_S", 0.003)
    t = {"1": _truth(random.Random(5), _grid("1", DAYS[-25:]))}
    t["5"] = _truth(random.Random(5), _grid("5", DAYS))
    t["15"] = bars_fetch._resample_derived("15", t["5"])
    t["30"] = bars_fetch._resample_derived("30", t["15"])
    t["60"] = bars_fetch._resample_derived("60", t["15"])
    by: dict = {}
    for b in t["5"]:
        by.setdefault(datetime.fromtimestamp(b["t"], ET).date(), []).append(b)
    t["D"] = [{"t": key(d), "o": x[0]["o"], "h": max(b["h"] for b in x), "l": min(b["l"] for b in x), "c": x[-1]["c"],
               "v": sum(b["v"] for b in x)} for d, x in sorted(by.items())]
    iso = [{**b, "t": sa._iso(b["t"])} for b in t["D"]]
    for tf, f in (("W", bars_fetch._resample_weekly_iso), ("M", bars_fetch._resample_monthly_iso)):
        t[tf] = [{**b, "t": int(b["t"].replace("-", ""))} for b in f(iso, "SMU")]
    for tf, rows in t.items():
        bs.put_bars("SMU", tf, rows)
    v = {"calls": [], "fail": False, "applied": True}

    def daily(sym, frm, to, adjusted=True):
        v["calls"].append(("D", frm, to, adjusted))
        if v["fail"]:
            raise RuntimeError("provider 503")
        out = {}
        for b in t["D"]:
            if frm <= sa._iso(b["t"]) <= to:
                raw = b["t"] < key(EX) and not (adjusted and v["applied"])
                out[b["t"]] = b["c"] * R if raw else b["c"]
        return out

    def minutes(sym, tf, frm, to):
        v["calls"].append((tf, frm, to))
        lo, hi = start_of(date.fromisoformat(frm)), start_of(date.fromisoformat(to) + timedelta(days=1))
        return [b for b in t[tf] if lo <= b["t"] < hi and b["t"] not in v.get("hole", ())]
    monkeypatch.setattr(sa, "_daily", daily)
    monkeypatch.setattr(sa, "_minutes", minutes)
    monkeypatch.setattr(sa, "_second_source", lambda sym, before: {})      # (its own tests below give it one)
    monkeypatch.setattr(sa, "_events", lambda sym, today: [(EX.isoformat(), R)])
    return t, v


def spoil(t, tf, keep=lambda b: False, f=R):
    """Store `tf` on the old scale before the split, except where `keep`."""
    old = (lambda b: b["t"] < key(EX)) if tf in "DWM" else (lambda b: b["t"] < start_of(EX))
    bs.put_bars("SMU", tf, [old_scale(b, f) if old(b) and not keep(b) else b for b in t[tf]])


def right(t, tf):
    want = {b["t"]: b["c"] for b in t[tf]}
    got = {int(r[0]): float(r[4]) for r in _rows("SMU", tf)}
    assert set(got) == set(want)
    return [k for k in want if abs(got[k] / want[k] - 1.0) > 1e-3]


def check(write=True, today=DAYS[-1]):
    return sa.check("SMU", today, write=write)


ALL = ("D", "W", "M", "1", "5", "15", "30", "60")


# ---- what it repairs --------------------------------------------------------------------------------------------

@pytest.mark.parametrize("tf", ["D", "5", "15", "30", "60"])
def test_a_series_left_on_the_old_scale_is_put_on_todays(tk, tf):
    t, _v = tk
    spoil(t, tf)
    assert len(right(t, tf)) > 20
    res = check()
    assert res["rows"][tf] > 20 and not res["refused"]
    assert right(t, tf) == []


def test_the_smu_shape_only_part_of_the_series_is_on_the_old_scale(tk):
    """SMU 60m: the rows re-read after the split are right, the ones before them are not."""
    t, _v = tk
    cut = start_of(DAYS[44]) + 12 * 3600
    spoil(t, "60", keep=lambda b: b["t"] >= cut or start_of(DAYS[10]) <= b["t"] < start_of(DAYS[14]))
    check()
    assert right(t, "60") == []


def test_the_whole_ticker_every_timeframe(tk):
    t, _v = tk
    spoil(t, "D")
    iso = [{**b, "t": sa._iso(b["t"]), **({k: b[k] * R for k in "ohlc"} if b["t"] < key(EX) else {})} for b in t["D"]]
    bs.put_bars("SMU", "W", [{**b, "t": int(b["t"].replace("-", ""))} for b in bars_fetch._resample_weekly_iso(iso, "SMU")])
    bs.put_bars("SMU", "M", [{**b, "t": int(b["t"].replace("-", ""))} for b in bars_fetch._resample_monthly_iso(iso, "SMU")])
    for tf in ("1", "5", "15", "30", "60"):
        spoil(t, tf)
    res = check()
    assert not res["refused"] and set(res["rows"]) == set(ALL)
    last_month = t["M"][-1]["t"]                          # (still forming: the live path builds it)
    assert {tf: [k for k in right(t, tf) if k != last_month] for tf in ALL} == {tf: [] for tf in ALL}
    assert check()["rows"] == {}, "a second check finds nothing"


def test_a_weekly_on_the_old_scale_over_a_right_daily(tk):
    t, _v = tk
    bs.put_bars("SMU", "W", [old_scale(b) if b["t"] < key(EX) else b for b in t["W"]])
    assert check()["rows"] == {"W": sum(1 for b in t["W"] if b["t"] < key(EX))}
    assert right(t, "W") == []


def test_the_weekly_is_judged_by_the_daily_not_by_a_drop_of_the_splits_size(tk):
    """RUBI: a 3:2 split in a week the stock fell a third. Nothing is wrong; nothing is touched."""
    t, _v = tk
    before = _rows("SMU", "W")
    fallen = [{**b, **{k: b[k] * (1.5 if b["t"] < key(DAYS[44]) else 1.0) for k in "ohlc"}} for b in t["D"]]
    bs.put_bars("SMU", "D", fallen)
    iso = [{**b, "t": sa._iso(b["t"])} for b in fallen]
    weeks = [{**b, "t": int(b["t"].replace("-", ""))} for b in bars_fetch._resample_weekly_iso(iso, "SMU")]
    bs.put_bars("SMU", "W", weeks)
    rows = _rows("SMU", "W")
    assert rows != before
    out, facts, short = sa._period_plan("SMU", "W", [(EX.isoformat(), 1.5)], fallen)
    assert out == [] and facts.rows == 0 and short is None


def test_two_splits_one_row_can_need_both(tk, monkeypatch):
    t, _v = tk
    first = DAYS[20]
    monkeypatch.setattr(sa, "_events", lambda sym, today: [(first.isoformat(), 0.5), (EX.isoformat(), R)])
    bs.put_bars("SMU", "5", [old_scale(b, R * (0.5 if b["t"] < start_of(first) else 1)) if b["t"] < start_of(EX) else b
                             for b in t["5"]])
    check()
    assert right(t, "5") == []


def test_a_bar_the_vendor_does_not_hold_follows_the_proven_bars_beside_it(tk):
    t, v = tk
    spoil(t, "5")
    want, t["5"] = t["5"], [b for i, b in enumerate(t["5"]) if i % 40 != 7]       # what the vendor answers
    assert check()["refused"] == {}
    got = {int(r[0]): r for r in _rows("SMU", "5")}
    assert len(want) > len(t["5"]) + 50 and all(abs(got[b["t"]][4] / b["c"] - 1.0) < 1e-3 for b in want)


def test_undo_puts_every_row_back(tk):
    t, _v = tk
    spoil(t, "60")
    spoil(t, "D")
    h, d = _rows("SMU", "60"), _rows("SMU", "D")
    check()
    assert _rows("SMU", "60") != h and _rows("SMU", "D") != d
    assert bs.undo_split_basis("SMU", "60")["status"] == "reverted"
    bsr.undo_repair("SMU", "D")
    assert _rows("SMU", "60") == h and _rows("SMU", "D") == d


@pytest.fixture
def small(monkeypatch):
    monkeypatch.setattr(sa, "BATCH", 100)


def test_one_undo_takes_back_the_whole_ticker_and_leaves_it_alone(tk, small):
    t, _v = tk
    for tf in ("D", "60", "15", "5"):
        spoil(t, tf)
    was = {tf: _rows("SMU", tf) for tf in ALL}
    check()
    log = bs._conn().execute("SELECT tf, rows FROM split_auto_log").fetchall()
    assert {r[0] for r in log} == {"D", "60", "15", "5"} and len(log) > 30
    assert len(set(bs._conn().execute("SELECT at_ms, tf FROM split_auto_log").fetchall())) == len(log)
    out = sa.undo(["SMU"])
    assert {tf: _rows("SMU", tf) for tf in ALL} == was
    assert out["tickers"] == ["SMU"] and out["kept"] == 0 and out["failed"] == [] and out["restored"] == sum(r[1] for r in log)
    assert sa.left_alone() == {"SMU"}
    assert bs._conn().execute("SELECT COUNT(*) FROM split_auto_log WHERE undone IS NULL").fetchone()[0] == 0
    assert sa.undo(["SMU"])["tickers"] == [], "once"
    sa.resume(["SMU"])
    assert sa.left_alone() == set()


def test_undo_all_and_a_row_written_since_is_kept(tk):
    t, _v = tk
    spoil(t, "60")
    was = _rows("SMU", "60")
    check()
    later = {**t["60"][3], "c": 99.0, "h": 99.5}
    bs.put_bars("SMU", "60", [later])
    out = sa.undo()
    got = {r[0]: r for r in _rows("SMU", "60")}
    assert out["kept"] == 1 and got[later["t"]][4] == 99.0
    assert all(got[r[0]] == r for r in was if r[0] != later["t"])
    assert sa.left_alone() == {"SMU"}


def test_undo_of_another_ticker_touches_nothing_and_still_marks_it(tk):
    t, _v = tk
    spoil(t, "60")
    check()
    now = _rows("SMU", "60")
    assert sa.undo(["ZZZ"])["restored"] == 0
    assert _rows("SMU", "60") == now and sa.left_alone() == {"ZZZ"}


def test_by_hand(tk, capsys):
    t, _v = tk
    spoil(t, "60")
    was = _rows("SMU", "60")
    check()
    assert sa._cli(["undo"]) == 2 and _rows("SMU", "60") != was, "undo alone does nothing"
    assert sa._cli(["undo", "ALL"]) == 0 and _rows("SMU", "60") == was
    assert sa._cli(["leave", "brk.b"]) == 0 and sa.left_alone() == {"SMU", "BRK-B"}
    assert sa._cli(["resume", "SMU", "BRK.B"]) == 0 and sa.left_alone() == set()
    assert sa._cli([]) == 2 and "undo ALL" in capsys.readouterr().out


# ---- how it writes -----------------------------------------------------------------------------------------------

def test_every_price_has_four_decimals_and_fits_a_device_pack(tk):
    from api.services import ffseed_format as fmt
    t, _v = tk
    for tf in ("60", "5", "D"):
        spoil(t, tf)
    check()
    for tf in ("60", "5", "D"):
        rows = _rows("SMU", tf)
        assert all(round(x, 4) == x for r in rows if r[0] < (key(EX) if tf == "D" else start_of(EX)) for x in r[1:5]), tf
    old = [dict(zip("tohlcv", r)) for r in _rows("SMU", "60") if r[0] < start_of(EX)]
    assert fmt.served_to_ints(old, "60")["pscale"] <= 10 ** 4


def test_a_price_is_never_rounded_to_nothing(store):
    bs.put_bars("PNY", "5", [{"t": start_of(DAYS[0]) + 36000, "o": 0.0002, "h": 0.0003, "l": 0.0001, "c": 0.0002, "v": 10}])
    rev = bs.series_meta("PNY", "5")["rev"]
    bs.apply_split_basis("PNY", {"5": {"rev": rev, "adj_events": None, "rescale": [(start_of(DAYS[1]), 100.0)]}})
    assert all(x == 0.0001 for x in _rows("PNY", "5")[0][1:5])


def test_it_writes_in_small_batches(tk, small, monkeypatch):
    t, _v = tk
    for tf in ("D", "5"):
        spoil(t, tf)
    sizes: list = []
    real, dated = bs.apply_split_basis, bsr.repair_ticker

    def spy(sym, plans):
        got = real(sym, plans)
        sizes.append(got["rows"])
        return got
    monkeypatch.setattr(bs, "apply_split_basis", spy)
    monkeypatch.setattr(sa, "BATCH", 30)
    monkeypatch.setattr(bsr, "repair_ticker", lambda *a, **k: (sizes.append(len(k["plan"]["rows"])), dated(*a, **k))[1])
    check()
    assert right(t, "5") == [] and right(t, "D") == []
    assert len(sizes) > 100 and max(sizes) <= 30


def test_rows_flipping_from_bar_to_bar_are_still_small_batches(tk, monkeypatch):
    t, _v = tk
    monkeypatch.setattr(sa, "BATCH", 50)
    odd = {b["t"] for i, b in enumerate(t["5"]) if i % 2}
    spoil(t, "5", keep=lambda b: b["t"] in odd)
    sizes: list = []
    real = bs.apply_split_basis
    monkeypatch.setattr(bs, "apply_split_basis", lambda s, p: (lambda g: (sizes.append(g["rows"]), g)[1])(real(s, p)))
    check()
    assert right(t, "5") == [] and max(sizes) <= 50


def test_the_night_ending_stops_it_before_a_ticker_never_inside_one(tk, small):
    t, _v = tk
    for tf in ("D", "5"):
        spoil(t, tf)
    before = {tf: _rows("SMU", tf) for tf in ALL}
    with pytest.raises(sa.OutOfTime):
        sa.check("SMU", DAYS[-1], write=True, stop=lambda: True)
    assert {tf: _rows("SMU", tf) for tf in ALL} == before
    asked = []
    sa.check("SMU", DAYS[-1], write=True, stop=lambda: len(asked) > 0 or bool(asked.append(1)))      # it ends as the first batch begins
    assert right(t, "5") == [] and right(t, "D") == []


def test_the_browser_is_told_the_history_changed(tk):
    t, _v = tk
    spoil(t, "60")
    rev = bs.series_meta("SMU", "60")["history_rev"]
    check()
    assert bs.series_meta("SMU", "60")["history_rev"] > rev


# ---- what it never does ------------------------------------------------------------------------------------------

def test_a_price_step_without_a_listed_split_is_nothing(tk, monkeypatch):
    t, v = tk
    spoil(t, "60")
    before = _rows("SMU", "60")
    monkeypatch.setattr(sa, "_events", lambda sym, today: [])
    assert check()["rows"] == {}
    assert _rows("SMU", "60") == before and v["calls"] == []


def test_a_right_series_is_left_exactly_as_it_is(tk):
    before = {tf: _rows("SMU", tf) for tf in ALL}
    res = check()
    assert res["rows"] == {} and res["refused"] == {}
    assert {tf: _rows("SMU", tf) for tf in ALL} == before


def test_a_split_the_vendor_has_not_applied_yet_writes_nothing(tk):
    """Listed for today and called off at the last minute: the list alone proves nothing."""
    t, v = tk
    v["applied"] = False
    before = {tf: _rows("SMU", tf) for tf in ALL}
    with pytest.raises(sa.NotYet):
        check(today=EX)
    assert {tf: _rows("SMU", tf) for tf in ALL} == before


def test_it_runs_before_the_first_print_of_the_splits_day(tk):
    t, _v = tk
    for tf in ("1", "5", "15", "30", "60"):
        bs._conn().execute("DELETE FROM ohlcv WHERE tf=? AND ts>=?", (tf, start_of(EX)))
    bs._conn().execute("DELETE FROM ohlcv WHERE tf='D' AND ts>=?", (key(EX),))
    bs._conn().commit()
    bs.put_bars("SMU", "60", [old_scale(b) for b in t["60"] if b["t"] < start_of(EX)])
    bs.put_bars("SMU", "D", [old_scale(b) for b in t["D"] if b["t"] < key(EX)])
    res = check(today=EX)
    assert not res["refused"] and res["rows"]["60"] and res["rows"]["D"]
    want = {b["t"]: b["c"] for b in t["60"]}
    assert all(abs(r[4] / want[r[0]] - 1) < 1e-5 for r in _rows("SMU", "60"))


def halted(t, days):
    """No trade in the last `days` days before the split: neither the vendor nor the store has a bar there."""
    lo = EX - timedelta(days=days)
    for tf in ALL:
        a, b = (key(lo), key(EX)) if tf in "DWM" else (start_of(lo), start_of(EX))
        t[tf] = [x for x in t[tf] if not a <= x["t"] < b]
        bs._conn().execute("DELETE FROM ohlcv WHERE tf=? AND ts>=? AND ts<?", (tf, a, b))
    bs._conn().execute("DELETE FROM ohlcv WHERE tf IN ('W', 'M')")
    bs._conn().commit()
    iso = [{**x, "t": sa._iso(x["t"])} for x in t["D"]]           # the weeks and months of what did trade
    for tf, f in (("W", bars_fetch._resample_weekly_iso), ("M", bars_fetch._resample_monthly_iso)):
        t[tf] = [{**x, "t": int(x["t"].replace("-", ""))} for x in f(iso, "SMU")]
        bs.put_bars("SMU", tf, t[tf])


@pytest.mark.parametrize("today", [EX, DAYS[-1]])                # its first days (`require_applied`), and after them
def test_a_company_halted_for_two_weeks_before_its_split_is_repaired(tk, today):
    """AZTR, DDC and ITP, 2026-12-23: 13 and 14 days without a trade, and the check looked back 12."""
    t, _v = tk
    halted(t, 20)
    spoil(t, "D")
    spoil(t, "5")
    res = check(today=today)
    assert res["refused"] == {}, res
    assert right(t, "D") == [] and right(t, "5") == []


def closes(v, monkeypatch, over):
    """The vendor's adjusted daily closes, with `over` = [(factor, which days)] on top."""
    real = sa._daily

    def daily(sym, frm, to, adjusted=True):
        out = real(sym, frm, to, adjusted)
        for f, pick in over:
            out = {k: c * f if pick(k) else c for k, c in out.items()}
        return out
    monkeypatch.setattr(sa, "_daily", daily)


@pytest.mark.parametrize("ratio,jump,kept", [
    (2.0, 1.92, False),                            # LAB: a 2-for-1 never made
    (2.0, 1.43, False), (2.0, 1.25, True),         # a 43% day could be either; a 25% one cannot
    (0.5, 1.997, False),                           # GCTK: adjusted for twice
    (0.1, 0.47, True), (0.1, 0.37, False),         # GNS, down by half the day of its 1-for-10
    (0.1, 3.9, True), (0.1, 4.1, False),
])
def test_the_price_must_run_on_across_the_split(tk, monkeypatch, ratio, jump, kept):
    t, v = tk
    monkeypatch.setattr(sa, "_events", lambda sym, today: [(EX.isoformat(), ratio)])
    last = {b["t"]: b["c"] for b in t["D"]}
    was, on = last[key(DAYS[44])], last[key(EX)]
    closes(v, monkeypatch, [(jump * was / on, lambda k: k >= key(EX))])
    for tf in ("D", "60"):
        spoil(t, tf, f=ratio)
    before = {tf: _rows("SMU", tf) for tf in ALL}
    res = check()
    if kept:
        assert not res["refused"] and res["rows"]["60"] and right(t, "60") == []
    else:
        assert list(res["refused"]) == ["split"] and EX.isoformat() in res["refused"]["split"] and res["rows"] == {}
        assert {tf: _rows("SMU", tf) for tf in ALL} == before


def test_every_split_of_the_window_must_have_been_made_and_none_before_it(tk, monkeypatch):
    t, v = tk
    closes(v, monkeypatch, [(1 / 3.0, lambda k: k < key(DAYS[20]))])                     # the first one was not
    for tf in ("D", "60"):
        spoil(t, tf)
    ev = [(DAYS[20].isoformat(), 3.0), (EX.isoformat(), R)]
    monkeypatch.setattr(sa, "_events", lambda sym, today: ev)
    assert list(check()["refused"]) == ["split"]
    assert sa.never_made("SMU", ev, DAYS[-1])[0] == DAYS[20].isoformat()
    both = [(DAYS[10].isoformat(), 3.0), *ev]                                         # (nor is the newest alone asked)
    assert sa.never_made("SMU", both, DAYS[-1])[0] == DAYS[20].isoformat()
    assert sa.never_made("SMU", ev, DAYS[20] + timedelta(days=sa.WINDOW_DAYS + 1)) is None, "too old to be asked about"
    assert sa.never_made("SMU", [(DAYS[0].isoformat(), 2.0)], DAYS[-1])[1].startswith("the vendor has no bar before")


@pytest.mark.parametrize("write", [True, False])
def test_a_split_not_traded_since_is_applied_and_what_was_written_stands_if_it_was_never_made(tk, monkeypatch, write):
    """LAB at dawn, and that evening: refused, and the alert says what stands. It may have been right after all."""
    t, v = tk
    for tf in ("D", "60"):
        spoil(t, tf)
    before = _rows("SMU", "60")
    real = sa._daily
    monkeypatch.setattr(sa, "_daily", lambda s, a, b, adj=True: {k: c for k, c in real(s, a, b, adj).items() if k < key(EX)})
    dawn = check(today=EX)
    assert not dawn["refused"] and dawn["rows"]["60"] and _rows("SMU", "60") != before
    n = sum(dawn["rows"].values())
    sa._logged("OTHER", "D", 10 ** 13, 7)
    sa._logged("SMU", "D", start_of(EX - timedelta(days=9)) * 1000, 50)               # a split before it, rightly applied
    sa._logged("SMU", "W", start_of(EX) * 1000 + 5, 90)
    bs._conn().execute("UPDATE split_auto_log SET undone=1 WHERE rows=90")           # (one a person took back)
    bs._conn().commit()
    monkeypatch.setattr(sa, "_daily", lambda s, a, b, adj=True: {k: c / (R if k >= key(EX) else 1) for k, c in real(s, a, b, adj).items()})
    was = {tf: _rows("SMU", tf) for tf in ALL}
    res = check(write=write)
    assert list(res["refused"]) == ["split"] and res["refused"]["split"].endswith(f"the {n} rows already rescaled for it stand (undo SMU)")
    assert {tf: _rows("SMU", tf) for tf in ALL} == was and res["rows"] == {} and sa.left_alone() == set()


def dawn_then(tk, monkeypatch, jump):
    """The split applied at dawn on EX, before its first trade; that day the vendor's adjusted close is `jump` x the one before."""
    t, v = tk
    for tf in ("D", "W", "M", "60"):
        spoil(t, tf)
    was = {tf: _rows("SMU", tf) for tf in ALL}
    real = sa._daily
    monkeypatch.setattr(sa, "_daily", lambda s, a, b, adj=True: {k: c for k, c in real(s, a, b, adj).items() if k < key(EX)})
    assert check(today=EX)["rows"]["60"] and _rows("SMU", "60") != was["60"]
    monkeypatch.setattr(sa, "_daily", real)
    last = {b["t"]: b["c"] for b in t["D"]}
    closes(v, monkeypatch, [(jump * last[key(DAYS[44])] / last[key(EX)], lambda k: k >= key(EX))])
    return was


def test_a_split_put_off_is_taken_back_and_applied_when_it_is_made(tk, monkeypatch):
    """IRE 2026-12-22: listed for the day, made the day after. The old scale is back that evening, and the ticker stays ours."""
    made = sa._daily
    was = dawn_then(tk, monkeypatch, R)
    res = check()
    assert "were put back" in res["refused"]["split"] and "stand" not in res["refused"]["split"]
    assert {tf: _rows("SMU", tf) for tf in ALL} == was and res["rows"] == {}
    assert sa.left_alone() == set() and sa._log_rows("SMU", EX.isoformat()) == []
    again = check()
    assert list(again["refused"]) == ["split"] and "put back" not in again["refused"]["split"], "once"
    monkeypatch.setattr(sa, "_daily", made)                                            # and then it is made
    done = check()
    assert not done["refused"] and done["rows"]["60"] and right(tk[0], "60") == [] and right(tk[0], "D") == []


@pytest.mark.parametrize("share", [0.7, 1.3, -1.0])
def test_a_jump_of_part_of_the_split_or_past_it_is_left_to_a_person(tk, monkeypatch, share):
    dawn_then(tk, monkeypatch, R ** share)
    now = {tf: _rows("SMU", tf) for tf in ALL}
    assert "stand (undo SMU)" in check()["refused"]["split"]
    assert {tf: _rows("SMU", tf) for tf in ALL} == now


def test_a_small_factor_or_a_day_that_is_over_takes_nothing_back(tk, monkeypatch):
    dawn_then(tk, monkeypatch, R)
    now = {tf: _rows("SMU", tf) for tf in ALL}
    assert "stand (undo SMU)" in sa.check("SMU", DAYS[-1], write=True, stop=lambda: True)["refused"]["split"]
    monkeypatch.setattr(sa, "NOT_MADE_BY", 1000.0)
    assert "stand (undo SMU)" in check()["refused"]["split"]
    assert {tf: _rows("SMU", tf) for tf in ALL} == now


def test_one_refused_and_nothing_stood_says_no_more(tk, monkeypatch):
    _t, v = tk
    closes(v, monkeypatch, [(6.0, lambda k: k >= key(EX))])
    monkeypatch.setattr(sa, "_events", lambda sym, today: [(EX.isoformat(), 6.0)])
    assert "stand" not in check()["refused"]["split"]


def called_off(tk, monkeypatch):
    """The split applied at dawn on EX; then the vendor takes it out of its list and answers as if it never was."""
    t, v = tk
    was = dawn_then(tk, monkeypatch, 1.0)
    now = {tf: _rows("SMU", tf) for tf in ALL}
    assert now["D"] != was["D"] and now["60"] != was["60"]
    monkeypatch.setattr(sa, "_events", lambda sym, today: [])
    monkeypatch.setattr(sa, "_daily", lambda s, a, b, adj=True: {
        x["t"]: x["c"] * (R if x["t"] < key(EX) else 1.0) for x in t["D"] if a <= sa._iso(x["t"]) <= b})
    monkeypatch.setattr(sa, "_quiet", lambda now: True)
    monkeypatch.setattr(sa.time, "time", lambda: datetime(2026, 11, 24, 21, 30, tzinfo=ET).timestamp())
    return was, now


def night(named):
    return sa.run(AT, splits=lambda _t: named, clock=lambda: AT)


def test_a_split_called_off_after_it_was_applied_is_put_back(tk, monkeypatch, caplog):
    """JZ 2026-12-24: the vendor's list no longer names it, so no other check ever reads the ticker again."""
    was, _now = called_off(tk, monkeypatch)
    with caplog.at_level("WARNING"):
        assert night({"OTHER": "2026-11-20"})["done"] is True
    assert {tf: _rows("SMU", tf) for tf in ALL} == was and "SMU: the split of 2026-11-04 (x0.166667) is no longer" in caplog.text
    assert sa.left_alone() == set() and sa._off_the_list({}, DAYS[-1]) == [], "once, and the ticker stays ours"


@pytest.mark.parametrize("why", ["listed", "listed for another day", "the vendor applied it", "left alone", "dry", "no list",
                                 "too old", "the vendor holds none of it"])
def test_and_not_when(tk, monkeypatch, why):
    _was, now = called_off(tk, monkeypatch)
    named = {"OTHER": "2026-11-20"}
    if why == "listed":
        named = {"SMU": EX.isoformat()}
        monkeypatch.setattr(sa, "_wanted", lambda *a: [])
    elif why == "listed for another day":                      # (the newest of two is what the list names)
        monkeypatch.setattr(sa, "_events", lambda sym, today: [(EX.isoformat(), R), ("2026-11-20", 0.5)])
    elif why == "the vendor applied it":
        monkeypatch.setattr(sa, "_daily", lambda s, a, b, adj=True: {
            x["t"]: x["c"] for x in tk[0]["D"] if a <= sa._iso(x["t"]) <= b})
    elif why == "left alone":
        sa.leave(["SMU"])
    elif why == "dry":
        monkeypatch.setenv("BARS_SPLIT_AUTO", "dry")
    elif why == "no list":
        named = {}
    elif why == "too old":
        monkeypatch.setattr(sa, "WINDOW_DAYS", 15)
    else:
        monkeypatch.setattr(sa, "_daily", lambda *a, **k: {})
    night(named)
    assert {tf: _rows("SMU", tf) for tf in ALL} == now


def test_a_called_off_split_that_could_not_be_asked_about_is_asked_again(tk, monkeypatch):
    was, now = called_off(tk, monkeypatch)
    asked = sa._events

    def fails(*_a):
        raise RuntimeError("503")
    monkeypatch.setattr(sa, "_events", fails)
    assert night({"OTHER": "2026-11-20"})["done"] is False and {tf: _rows("SMU", tf) for tf in ALL} == now
    monkeypatch.setattr(sa, "_events", asked)
    assert night({"OTHER": "2026-11-20"})["done"] is True and {tf: _rows("SMU", tf) for tf in ALL} == was


# ---- all of a ticker or nothing ---------------------------------------------------------------------------------

def unproven(t, tf):
    """Store `tf` before the split so that nothing proves it."""
    old = (lambda b: b["t"] < key(EX)) if tf in "DWM" else (lambda b: b["t"] < start_of(EX))
    bs.put_bars("SMU", tf, [{**b, "h": b["h"] * 9, "c": b["c"] * 1.7} if old(b) else b for b in t[tf]])


@pytest.mark.parametrize("tf", ALL)
def test_one_timeframe_refused_and_nothing_of_the_ticker_is_written(tk, tf):
    """Its chart would change scale from one timeframe to the next."""
    t, v = tk
    for x in ALL:
        spoil(t, x)
    if tf in "WM":
        bs._conn().execute("DELETE FROM ohlcv WHERE tf=? AND ts<?", (tf, key(EX)))
        bs._conn().commit()
    unproven(t, tf)
    before = {x: _rows("SMU", x) for x in ALL}
    res = check()
    assert tf in res["refused"] and res["rows"] == {}
    assert {x: _rows("SMU", x) for x in ALL} == before
    if tf == "D":
        assert set(res["refused"]) == {"D", "W", "M"} and not [c for c in v["calls"] if c[0] != "D"], "no more reads for it"
    if tf in ("1", "5", "15"):
        assert list(res["refused"]) == [tf] and "D" in res["facts"], "what the others hold is still said"


# ---- a proven daily is not held back by another timeframe (BARS_SPLIT_AUTO_ALONE, 2026-12-19) ----------------------
# The W/M seam audit's 42 thin names: the daily proven, the ticker refused whole for an intraday stretch (CBRX, SMU ...) or a
# monthly on another basis (GMHS, VIVK ...), so the store kept its old-scale D and W next to the other store's right ones.

def refuse_one(t, tf):
    """Every timeframe on the old scale, `tf` unprovable."""
    for x in ALL:
        spoil(t, x)
    if tf in "WM":
        bs._conn().execute("DELETE FROM ohlcv WHERE tf=? AND ts<?", (tf, key(EX)))
        bs._conn().commit()
    unproven(t, tf)


@pytest.mark.parametrize("tf", ["W", "M", "1", "5", "15", "30", "60"])
def test_alone_on_a_proven_daily_is_written_and_the_refused_timeframe_is_left(tk, monkeypatch, tf):
    t, _v = tk
    monkeypatch.setenv("BARS_SPLIT_AUTO_ALONE", "1")
    refuse_one(t, tf)
    left = _rows("SMU", tf)
    res = check()
    assert list(res["refused"]) == [tf] and res["alone"]["mode"] == "on" and "D" in res["alone"]["tfs"]
    assert tf not in res["alone"]["tfs"] and tf not in res["rows"] and res["rows"]["D"] > 20
    assert _rows("SMU", tf) == left, "the refused timeframe is left exactly as stored"
    last_month = t["M"][-1]["t"]
    for x in ALL:
        if x != tf:
            assert [k for k in right(t, x) if k != last_month] == [], x
    again = check()
    assert list(again["refused"]) == [tf] and again["rows"] == {}, "a second check finds nothing more to write"
    words = sa.line("SMU", {"ex": EX.isoformat(), "mode": "on", "state": "refused", **res})
    assert f"{tf} REFUSED" in words and "written alone (BARS_SPLIT_AUTO_ALONE=on)" in words


def test_alone_a_weekly_refused_for_its_open_period_keeps_every_row_it_planned_unwritten(tk, monkeypatch):
    """A W refused by name (the daily lacks a session of the split's week) still PLANNED its older rows: none is written."""
    t, _v = tk
    monkeypatch.setenv("BARS_SPLIT_AUTO_ALONE", "1")
    for x in ("D", "W"):
        spoil(t, x)
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker='SMU' AND tf='D' AND ts=?", (key(DAYS[44]),))
    bs._conn().commit()
    weekly = _rows("SMU", "W")
    res = check()
    assert "period of the split" in res["refused"]["W"] and "W" not in res["rows"] and "W" not in res["alone"]["tfs"]
    assert _rows("SMU", "W") == weekly and res["rows"]["D"] > 20


def test_alone_no_daily_stored_at_all_proves_nothing(tk, monkeypatch):
    t, _v = tk
    monkeypatch.setenv("BARS_SPLIT_AUTO_ALONE", "1")
    spoil(t, "60")
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker='SMU' AND tf='D'")
    bs._conn().commit()
    before = _rows("SMU", "60")
    res = check()
    assert set(res["refused"]) == {"W", "M"} and res["rows"] == {} and "alone" not in res
    assert _rows("SMU", "60") == before


@pytest.mark.parametrize("value", [None, "dry", "maybe"])
def test_alone_is_dry_by_default_names_what_it_would_write_and_writes_nothing(tk, monkeypatch, value):
    t, _v = tk
    if value is None:
        monkeypatch.delenv("BARS_SPLIT_AUTO_ALONE", raising=False)
    else:
        monkeypatch.setenv("BARS_SPLIT_AUTO_ALONE", value)
    refuse_one(t, "15")
    before = {x: _rows("SMU", x) for x in ALL}
    res = check()
    assert res["rows"] == {} and res["alone"] == {"mode": "dry", "tfs": ["D", "W", "M", "1", "5", "30", "60"]}
    assert {x: _rows("SMU", x) for x in ALL} == before
    words = sa.line("SMU", {"ex": EX.isoformat(), "mode": "on", "state": "refused", **res})
    assert "D W M 1 5 30 60 would be written alone (BARS_SPLIT_AUTO_ALONE=dry)" in words


def test_alone_off_is_all_of_a_ticker_or_nothing_and_reads_no_intraday_after_a_dated_refusal(tk, monkeypatch):
    t, v = tk
    monkeypatch.setenv("BARS_SPLIT_AUTO_ALONE", "0")
    refuse_one(t, "M")
    before = {x: _rows("SMU", x) for x in ALL}
    res = check()
    assert list(res["refused"]) == ["M"] and res["rows"] == {} and "alone" not in res
    assert {x: _rows("SMU", x) for x in ALL} == before
    assert not [c for c in v["calls"] if c[0] != "D"], "no intraday read for a ticker refused already"


@pytest.mark.parametrize("why", ["D", "split", "all"])
def test_alone_never_writes_without_a_proven_daily_a_believed_split_or_room(tk, monkeypatch, why):
    t, _v = tk
    monkeypatch.setenv("BARS_SPLIT_AUTO_ALONE", "1")
    if why == "D":
        refuse_one(t, "D")
        res = check()
    elif why == "split":
        _t, v = tk
        closes(v, monkeypatch, [(6.0, lambda k: k >= key(EX))])
        monkeypatch.setattr(sa, "_events", lambda sym, today: [(EX.isoformat(), 6.0)])
        before = {x: _rows("SMU", x) for x in ALL}
        res = check()
        assert {x: _rows("SMU", x) for x in ALL} == before
    else:
        refuse_one(t, "15")
        before = {x: _rows("SMU", x) for x in ALL}
        res = sa.check("SMU", DAYS[-1], write=True, room=10)
        assert "cap" in res["refused"]["all"] and {x: _rows("SMU", x) for x in ALL} == before
    assert why in res["refused"] and res["rows"] == {} and "alone" not in res
    if why == "D":
        assert right(t, "D") != []


def test_alone_written_in_a_night_is_counted_and_the_ticker_stays_refused(day, monkeypatch):
    """The pass's row count holds what was written alone; the ticker is still refused: alerted, re-read, held by regrain."""
    go, _asked, answer, sent = day
    monkeypatch.setenv("BARS_SPLIT_AUTO_ALONE", "1")
    answer["SMU"] = {"rows": {"D": 7, "W": 2}, "refused": {"15": "0 of 9 proven"}, "facts": {}, "split": [],
                     "alone": {"mode": "on", "tfs": ["D", "W"]}}
    go({"SMU": "2026-11-24"})
    st = sa._load()
    assert st["rows"] == 9 and st["tickers"]["SMU"]["state"] == "refused"
    assert "SMU" in sa.summary(st)["unrepaired"] and sent and "SMU" in sent[0][2]


@pytest.mark.parametrize("nth", [1, 2, 4])
def test_a_write_that_fails_puts_all_of_it_back(tk, small, monkeypatch, nth):
    t, _v = tk
    for tf in ("D", "60", "5"):
        spoil(t, tf)
    before = {tf: _rows("SMU", tf) for tf in ALL}
    real, n = bs.apply_split_basis, []

    def cut(sym, plans):
        n.append(1)
        if len(n) < nth:
            return real(sym, plans)
        return {"rows": 0, "by_tf": {next(iter(plans)): {"status": "raced"}}}
    monkeypatch.setattr(bs, "apply_split_basis", cut)
    res = check()
    assert list(res["refused"]) == ["write"] and "kept being written; put back" in res["refused"]["write"] and res["rows"] == {}
    assert {tf: _rows("SMU", tf) for tf in ALL} == before and sa.left_alone() == set()
    assert bs._conn().execute("SELECT COUNT(*) FROM split_auto_log WHERE undone IS NULL").fetchone()[0] == 0


def test_a_daily_the_store_refuses_too(tk, monkeypatch):
    t, _v = tk
    for tf in ("D", "60"):
        spoil(t, tf)
    before = {tf: _rows("SMU", tf) for tf in ALL}
    monkeypatch.setattr(bsr, "repair_ticker", lambda *a, **k: {"written": 0, "skipped": "half-adjusted"})
    res = check()
    assert "D not written: half-adjusted; put back" == res["refused"]["write"]
    assert {tf: _rows("SMU", tf) for tf in ALL} == before


def test_an_error_puts_it_back_and_is_still_an_error(tk, small, monkeypatch):
    t, _v = tk
    for tf in ("D", "60"):
        spoil(t, tf)
    before = {tf: _rows("SMU", tf) for tf in ALL}
    monkeypatch.setattr(bs, "apply_split_basis", lambda *a: 1 / 0)
    with pytest.raises(ZeroDivisionError):
        check()
    assert {tf: _rows("SMU", tf) for tf in ALL} == before


def test_what_could_not_be_put_back_is_said(tk, monkeypatch):
    t, _v = tk
    for tf in ("D", "60"):
        spoil(t, tf)

    def landed(*_a):
        bs.put_bars("SMU", "D", [{**t["D"][0], "c": t["D"][0]["c"] * 1.001}])         # somebody wrote one of them since
        return {"rows": 0, "by_tf": {"60": {"status": "raced"}}}
    monkeypatch.setattr(bs, "apply_split_basis", landed)
    assert "LEFT MIXED" in check()["refused"]["write"]


# ---- the week and the month of the split, not over yet ------------------------------------------------------------

@pytest.mark.parametrize("tf", ["W", "M"])
def test_the_open_period_of_the_split_is_rebuilt_too(tk, tf):
    """PRZO: its week opened at 0.32 and traded at 7.49. Not left so until Friday evening."""
    t, _v = tk
    seen = [b for b in t["D"] if b["t"] <= key(EX)]                                  # the evening of the split: a Wednesday
    for x in ALL:
        bs._conn().execute("DELETE FROM ohlcv WHERE tf=? AND ts>?", (x, key(EX) if x in "DWM" else start_of(EX + timedelta(days=1))))
    bs._conn().execute("DELETE FROM ohlcv WHERE tf='W'")
    bs._conn().commit()
    iso = lambda rows: [{**b, "t": sa._iso(b["t"])} for b in rows]                     # noqa: E731
    make = bars_fetch._resample_weekly_iso if tf == "W" else bars_fetch._resample_monthly_iso
    as_int = lambda bars: [{**b, "t": int(b["t"].replace("-", ""))} for b in bars]     # noqa: E731
    mixed = [old_scale(b) if b["t"] < key(EX) else b for b in seen]
    bs._conn().execute("DELETE FROM ohlcv WHERE tf=?", (tf,))
    bs._conn().commit()
    bs.put_bars("SMU", tf, as_int(make(iso(mixed), "SMU")))
    k = _rows("SMU", tf)[-1][0]
    assert k == as_int(make(iso(seen), "SMU"))[-1]["t"]
    want = as_int(make(iso(seen), "SMU"))[-1]
    res = check(today=EX)
    assert not res["refused"] and res["rows"][tf] >= 1
    got = [r for r in _rows("SMU", tf) if r[0] == k][0]
    assert [round(x, 3) for x in got[1:5]] == [round(want[x], 3) for x in "ohlc"]
    assert check(today=EX)["rows"] == {}


@pytest.mark.parametrize("tf", ["W", "M"])
def test_an_open_period_the_daily_does_not_hold_whole_refuses_the_ticker(tk, tf):
    t, _v = tk
    for x in ALL:
        bs._conn().execute("DELETE FROM ohlcv WHERE tf=? AND ts>?", (x, key(EX) if x in "DWM" else start_of(EX + timedelta(days=1))))
    bs._conn().execute("DELETE FROM ohlcv WHERE tf='D' AND ts=?", (key(DAYS[44]),))        # the day before the split
    bs._conn().commit()
    bs.put_bars("SMU", "W", [b for b in t["W"] if b["t"] == key(date(2026, 11, 6))])
    bs.put_bars("SMU", "M", [b for b in t["M"] if b["t"] == 20261101])
    spoil(t, "60", keep=lambda b: b["t"] >= start_of(EX))
    before = _rows("SMU", "60")
    res = check(today=EX)
    assert "does not hold all of it" in res["refused"][tf] and res["rows"] == {} and _rows("SMU", "60") == before


# ---- a daily older than the vendor's -------------------------------------------------------------------------------

def older(closes, after=(30.0, 1.0), events=((EX.isoformat(), R),), gap=1, at=date(2026, 6, 1)):
    """`sa.older` of days on these closes (oldest first), one every `gap` days up to the day before `at`."""
    n = len(closes)
    rows = [((at - timedelta(days=gap * (n - i))).isoformat(), i, c) for i, c in enumerate(closes)]
    return sa.older(rows, (at.isoformat(), *after), list(events))


r_ = pytest.approx(R)


@pytest.mark.parametrize("closes, after, want", [
    ([5.0, 5.1, 4.9], (5.0, R), [r_] * 3),                          # all on the old scale, as the vendor's first day was
    ([30.0, 31.0], (30.0, 1.0), [1.0, 1.0]),                        # all right already
    ([5.0, 30.0, 5.2, 31.0], (5.0, R), [r_, 1.0, r_, 1.0]),         # some of each
    ([9.0, 5.0], (5.0, R), [r_, r_]),                               # it fell 45% in a day: still no 1-for-6
    ([5.0, 12.2, 5.0], (5.0, R), [r_, r_, r_]),                     # one that fits neither: the day after's...
    ([5.0] + [12.2] * 4 + [5.0], (5.0, R), [r_] * 6),               # ...up to four in a row
    ([5.0, 30.0] + [12.2] * 5 + [5.0], (5.0, R), [1.0] * 7 + [r_]),         # five: they and all before them are left
    ([12.2] * 3 + [5.0] + [12.2] * 3 + [5.0], (5.0, R), [r_] * 8),          # (in a row)
    ([22.0, 17.0, 13.0, 10.0, 7.7, 6.0, 5.0], (5.0, R), [r_] * 7),          # each by the day after it, not by the last
])
def test_days_the_vendor_does_not_hold_continue_the_day_after(closes, after, want):
    assert older(closes, after) == want


@pytest.mark.parametrize("gap, joined", [(45, True), (46, False)])
def test_but_not_across_months_without_a_bar(gap, joined):
    """SNDK before 2016 was another company."""
    assert older([5.0, 5.0], (5.0, R), gap=gap) == ([r_, r_] if joined else [1.0, 1.0])


def test_a_days_move_is_no_1_for_40():
    """AIFC 2024-03-04: it fell by a third. The other scale is forty times off."""
    ev = ((EX.isoformat(), 0.025),)
    assert older([1.6] * 6, (2.5, 0.025), ev) == [0.025] * 6
    assert older([1.6] * 6, (2.5, 0.5), ((EX.isoformat(), 0.5),)) != [0.5] * 6, "but it may be a 1-for-2"


BRTX = (("2021-10-27", 0.00025), ("2026-09-08", 0.05))


def test_three_violent_days_in_a_row_are_not_a_split():
    """BRTX 2020-08-04..07: 24, 40, 56, 184, all real. Two days fit nothing and the third, against 184, fitted 1-for-20."""
    assert older([16.0] * 20 + [24.0, 24.0, 40.0, 56.0], (184.0, 1.0), BRTX, at=date(2020, 8, 7)) == [1.0] * 24


def test_a_split_past_a_violent_day_is_still_found():
    """The day before the crash is on the old scale: 100, 30, then 40 stored as 2."""
    assert older([2.0, 2.0, 30.0], (100.0, 1.0), BRTX, at=date(2026, 8, 7)) == [0.05, 0.05, 1.0]


def test_a_day_that_fits_both_is_neither():
    assert older([8.5] * 5, (7.5, 0.75), ((EX.isoformat(), 0.75),)) == [1.0] * 5


def test_a_day_that_could_be_a_move_or_a_2_for_1_is_neither():
    two = ((EX.isoformat(), 0.5),)
    assert older([7.1] * 5, (5.0, 0.5), two) == [1.0] * 5
    assert older([5.0, 4.0], (5.0, 0.5), two) == [0.5, 0.5] and older([10.0, 9.0], (5.0, 0.5), two) == [1.0, 1.0]


@pytest.mark.parametrize("held_from, ok", [(0, True), (30, True), (45, False)])
def test_a_daily_the_vendor_holds_the_end_of_is_put_right_whole(tk, monkeypatch, held_from, ok):
    """VIVS: 3,724 days stored, the vendor has 407 under that ticker. None of them: nothing to prove it by."""
    t, _v = tk
    for tf in ("D", "60"):
        spoil(t, tf, keep=lambda b: tf == "D" and b["t"] == key(DAYS[44]))             # (the last one is right already)
    before = {tf: _rows("SMU", tf) for tf in ALL}
    real = sa._daily
    monkeypatch.setattr(sa, "_daily", lambda s, a, b, adj=True: {k: c for k, c in real(s, a, b, adj).items() if k >= key(DAYS[held_from])})
    res = check()
    if not ok:
        assert res["refused"] and {tf: _rows("SMU", tf) for tf in ALL} == before
        return
    assert not res["refused"] and right(t, "D") == [] and right(t, "60") == []
    assert f"{45 - held_from} proven {held_from} inferred" in res["facts"]["D"]


SECOND = sa._second_source                                         # (the fixture stubs it)


def crashed(t, monkeypatch, at=20, held_from=30, by=4.0):
    """The price fell to a quarter on DAYS[at]; the vendor holds DAYS[held_from] on; every timeframe is on the old scale."""
    for tf in ALL:
        cut = key(DAYS[at]) if tf in "DWM" else start_of(DAYS[at])
        t[tf] = [{**b, **{k: b[k] * by for k in "ohlc"}} if b["t"] < cut else b for b in t[tf]]
    iso = [{**b, "t": sa._iso(b["t"])} for b in t["D"]]
    for tf, f in (("W", bars_fetch._resample_weekly_iso), ("M", bars_fetch._resample_monthly_iso)):
        t[tf] = [{**b, "t": int(b["t"].replace("-", ""))} for b in f(iso, "SMU")]
    for tf in ("D", "W", "M"):
        spoil(t, tf)
    for tf in ("1", "5", "15", "30", "60"):
        bs.put_bars("SMU", tf, t[tf])
    real = sa._daily
    monkeypatch.setattr(sa, "_daily", lambda s, a, b, adj=True: {
        k: c for k, c in real(s, a, b, adj).items() if k >= key(DAYS[held_from])})


def test_a_violent_day_older_than_the_vendor_is_not_taken_for_the_split(tk, monkeypatch):
    """OPNW, ZNB, CYPH, GMHS, OLB, 2026-12-21..23: `older` stops at the crash and leaves every day before it on the old
    scale. The second source holds those days: they are judged by it."""
    t, _v = tk
    crashed(t, monkeypatch)
    asked = []
    monkeypatch.setattr(sa, "_second_source", lambda sym, before: asked.append((sym, before)) or {
        b["t"]: b["c"] for b in t["D"] if b["t"] < before})
    res = check()
    assert res["refused"] == {} and [right(t, tf) for tf in ("D", "W")] == [[], []]
    assert asked == [("SMU", key(DAYS[29]) + 1)]
    assert "45 proven 0 inferred" in res["facts"]["D"]
    assert check()["rows"] == {}


def test_and_without_one_it_is_what_it_was(tk, monkeypatch):
    """The control of the one above: the same store with no second source is left half right."""
    t, _v = tk
    crashed(t, monkeypatch)
    monkeypatch.setenv("BARS_SPLIT_AUTO_ALONE", "1")
    check()
    wrong = right(t, "D")
    assert wrong and max(wrong) < key(DAYS[20])


@pytest.mark.parametrize("theirs", [
    lambda t: {b["t"]: 77.0 + i % 9 * 11 for i, b in enumerate(t["D"])},             # another company's prices
    lambda t: {t["D"][0]["t"]: t["D"][0]["c"]},                                      # a single day of it
])
def test_a_second_source_that_proves_nothing_is_not_followed(tk, monkeypatch, theirs):
    t, _v = tk
    spoil(t, "D")
    real = sa._daily
    monkeypatch.setattr(sa, "_daily", lambda s, a, b, adj=True: {k: c for k, c in real(s, a, b, adj).items() if k >= key(DAYS[30])})
    monkeypatch.setattr(sa, "_second_source", lambda sym, before: {k: c for k, c in theirs(t).items() if k < before})
    res = check()
    assert not res["refused"] and right(t, "D") == [] and "15 proven 30 inferred" in res["facts"]["D"]


def test_what_the_second_source_is(monkeypatch):
    bar = lambda d, c: {"t": d, "o": c, "h": c, "l": c, "c": c, "v": 1}      # noqa: E731
    full = [bs.AddOnlyBar(bar("2026-09-01", 9.0)), bar("2026-09-02", 5.0), bar("2026-09-03", 6.0), bar("2026-09-04", 7.0)]
    monkeypatch.setattr(sa, "_take", lambda: None)
    monkeypatch.setattr(bars_fetch, "_fetch_daily", lambda sym, n, deep=False: full if deep else [])
    assert SECOND("SMU", 20260904) == {20260902: 5.0, 20260903: 6.0}, "no unproven join, and none the vendor holds"
    monkeypatch.setattr(bars_fetch, "_fetch_daily", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("no answer")))
    assert SECOND("SMU", 20260904) == {}


def test_the_days_older_than_the_step_are_judged_by_the_days_beside_them(tk, monkeypatch):
    """BTLN: the second source proves its whole days, and `older` takes the ones before from there."""
    t, _v = tk
    spoil(t, "D")
    real = sa._daily
    monkeypatch.setattr(sa, "_daily", lambda s, a, b, adj=True: {k: c for k, c in real(s, a, b, adj).items() if k >= key(DAYS[30])})
    monkeypatch.setattr(sa, "_second_source", lambda sym, before: {
        b["t"]: b["c"] for b in t["D"] if key(DAYS[10]) <= b["t"] < before})
    res = check()
    assert not res["refused"] and right(t, "D") == [] and "35 proven 10 inferred" in res["facts"]["D"]


# ---- what it would change must be proven -------------------------------------------------------------------------

@pytest.mark.parametrize("sure, guessed, stray, refused", [
    (10, 10, 0, False), (9, 10, 0, True), (0, 12, 0, True), (12, 0, 0, False), (10, 9, 1, False), (10, 10, 1, True)])
def test_half_of_what_it_would_change_must_be_proven(sure, guessed, stray, refused):
    """ROM's 15m: 500 rows the vendor proves right already, and every one to be changed a guess. (No proven row near
    them on the other side: else they are proven by the two, below.)"""
    ev = [("2026-11-04", R)]
    rows = ([("2026-09-01", k, 30.0) for k in range(100)] + [("2026-10-01", 100 + k, 5.0) for k in range(sure)]
            + [("2026-10-01", 200 + k, 5.0) for k in range(guessed)] + [("2026-10-01", 250, 12.2)] * stray
            + [("2026-10-20", 300, 30.0)])
    vendor = {k: 30.0 for k in [*range(100 + sure), 300]}
    if not sure:                                                  # (one proven beside them, so that they can be guessed)
        vendor[200] = 30.0
    if refused:
        with pytest.raises(ValueError, match="rows it would change are proven"):
            sa.judge(rows, vendor, ev)
    else:
        f, _p, inferred = sa.judge(rows, vendor, ev)
        assert inferred == guessed + stray and sum(1 for x in f if x != 1.0) == sure + guessed + stray


BESIDE = [("2026-10-01", k, 30.0) for k in range(20)]


def strays(closes, day="2026-10-01", after="2026-10-01", ref=30.0, ev=(("2026-11-04", R),)):
    """20 proven rows, `closes` the vendor does not hold, one proven row at `ref`."""
    rows = BESIDE + [(day, 100 + i, c) for i, c in enumerate(closes)] + [(after, 300, ref)]
    return sa.judge(rows, {**{k: 30.0 for k in range(20)}, 300: ref}, list(ev))


@pytest.mark.parametrize("n", [1, 12, 200])
def test_stray_prints_between_two_proven_rows_are_put_right(n):
    """BIB, CIEG, COZX, 2026-12-22: every row the vendor holds was right, the after-hours prints it does not hold stayed
    on the old scale, and being all that was left to change they were refused every night. 200: a thin ETF (MZZ), more
    of them than of the rows the vendor holds."""
    f, proven, inferred = strays([5.0] * n)
    assert f == [1.0] * 20 + [r_] * n + [1.0] and (proven, inferred) == (21, n)


@pytest.mark.parametrize("why, kw", [
    ("the proven row after them is weeks later", {"after": "2026-10-09"}),
    ("the proven row after them is on another price: it may have moved", {"ref": 5.2}),
])
def test_one_side_does_not_prove_them(why, kw):
    with pytest.raises(ValueError, match="rows it would change are proven"):
        strays([5.0] * 12, **kw)


def test_a_real_after_hours_spike_is_not_a_split():
    """+23% to +30% on the news and back: for a 3-for-2 that is neither scale, for a 1-for-6 it is today's."""
    with pytest.raises(ValueError, match="could not be placed"):
        strays([36.8] * 12, ev=(("2026-11-04", 1.5),))
    assert strays([39.0] * 12)[0] == [1.0] * 33


def test_rows_the_vendor_holds_and_disagrees_with_are_not_outvoted_by_strays():
    rows = BESIDE + [("2026-10-01", 100 + i, 5.0) for i in range(50)] + [("2026-10-01", 300, 30.0)]
    vendor = {**{k: 30.0 for k in range(20)}, 300: 30.0, **{100 + i: 77.0 for i in range(10)}}
    with pytest.raises(ValueError, match="rows the vendor holds agree"):
        sa.judge(rows, vendor, [("2026-11-04", R)])


def test_strays_in_a_stored_series_are_written(tk):
    t, v = tk
    last = [b for b in t["60"] if b["t"] < start_of(EX)]
    gone = {b["t"] for b in last[3::5]}                           # the vendor does not hold these: old scale
    spoil(t, "60", keep=lambda b: b["t"] not in gone)
    v["hole"] = gone
    res = check()
    assert not res["refused"] and res["rows"] == {"60": len(gone)} and right(t, "60") == []


# ---- a daily the vendor does not hold, and a thin period ----------------------------------------------------------

def test_a_funds_week_and_month_are_judged_by_its_own_daily(tk, monkeypatch):
    """JHYMX, 2026-11-20: the vendor lists the split and holds no day before it; the daily (another provider's) runs on
    across it, the W jumped 6.48 -> 12.95."""
    t, _v = tk
    for tf in sa.INTRADAY:
        bs.delete_bars("SMU", tf)
    spoil(t, "W")
    spoil(t, "M")
    real = sa._daily
    monkeypatch.setattr(sa, "_daily", lambda s, a, b, adj=True: {k: c for k, c in real(s, a, b, adj).items() if k >= key(EX)})
    monkeypatch.setattr(sa, "require_applied", lambda *a: None)
    monkeypatch.setattr(sa, "never_made", lambda *a: None)
    before = _rows("SMU", "D")
    res = check()
    assert "D" not in res["refused"] and _rows("SMU", "D") == before
    assert right(t, "W") == [] and right(t, "M") == []


@pytest.mark.parametrize("closes, ok", [([30.0] * 9, True), ([5.0] * 9, False), ([5.0] * 4 + [30.0] * 5, False),
                                        ([30.0, 30.0, 12.0, 30.0], False)])
def test_a_daily_that_steps_anywhere_does_not_run_on(closes, ok):
    n = len(closes)
    rows = [((EX - timedelta(days=n - i)).isoformat(), i, c) for i, c in enumerate(closes)]
    assert sa._runs_on(rows, [{"t": key(EX), "c": 30.5}], [(EX.isoformat(), R)]) is ok
    assert sa._runs_on(rows, [], [(EX.isoformat(), R)]) is False


@pytest.mark.parametrize("vendor_too, ok", [(True, True), (False, False)])
def test_the_week_of_the_split_of_a_ticker_that_did_not_trade_a_day_of_it(tk, monkeypatch, vendor_too, ok):
    """Complete when the daily has every day the VENDOR has; a day only the vendor has is a hole of ours."""
    t, _v = tk
    monday = EX - timedelta(days=EX.weekday())
    quiet = key(monday + timedelta(days=1))                       # a Tuesday without a trade, in the week of the split
    days = [b for b in t["D"] if b["t"] != quiet]
    if vendor_too:
        t["D"][:] = days                                          # (the stubbed vendor answers from t["D"])
    own = [b for b in days if key(monday) <= b["t"] <= key(monday + timedelta(days=4))]
    k = next(b["t"] for b in t["W"] if key(monday) <= b["t"] <= key(monday + timedelta(days=6)))
    assert sa._period_bar("SMU", "W", k, own, days[-1]["t"]) is None
    got = sa._thin_period_bar("SMU", "W", k, own, key(monday), key(monday + timedelta(days=4)))
    assert (got is not None) is ok
    if ok:
        assert got["o"] == own[0]["o"] and got["c"] == own[-1]["c"] and got["h"] == max(b["h"] for b in own)


# ---- the alert names the charts that are wrong, and only counts the rest --------------------------------------------

def test_a_refused_ticker_says_whether_its_chart_jumps(tk, monkeypatch):
    t, _v = tk
    monkeypatch.setattr(sa, "_minutes", lambda *a: [])            # the vendor holds none of its intraday
    assert check()["refused"].keys() >= {"60"} and check()["steps"] == {}, "all of it is on today's scale"
    gone = [b["t"] for b in t["60"] if b["t"] < start_of(EX)][10:13]
    spoil(t, "60", keep=lambda b: b["t"] not in gone)
    res = check()
    assert "60" in res["refused"] and res["steps"] == {"60": 2}, "down to the old scale, and back"


def test_the_alert_names_the_ones_that_jump_and_counts_the_others():
    st = {"tickers": {"JUMPS": {"state": "refused", "checked": 0, "steps": {"15": 4}},
                      "FINE": {"state": "refused", "checked": 0, "steps": {}},
                      "BEFORE": {"state": "refused", "checked": 0},            # (an entry of an earlier version)
                      "BROKE": {"state": "failed", "checked": 0},
                      "OK": {"state": "right", "checked": 0}}}
    s = sa.summary(st)
    assert s["unrepaired"] == ["BEFORE", "BROKE", "JUMPS"] and s["unproven"] == ["FINE"]


@pytest.mark.parametrize("steps, alerts", [({"15": 4}, 1), ({}, 0)])
def test_a_ticker_that_only_cannot_be_proven_raises_no_alert(monkeypatch, steps, alerts):
    from api.services import chart_health_alerts
    sent = []
    monkeypatch.setattr(chart_health_alerts, "emit", lambda *a, **k: sent.append(a))
    monkeypatch.setenv("BARS_SPLIT_AUTO", "1")
    st = {"pass": ["2026-12-23 evening", "on", []], "done": True, "attempts": 1, "told": [],
          "tickers": {"X": {"state": "refused", "checked": 0, "steps": steps}, "Y": {"state": "refused", "checked": 0, "steps": {}}}}
    sa._alert(st, datetime(2026, 12, 23, 20, 30, tzinfo=ET), "done")
    assert len(sent) == alerts
    if alerts:
        assert "still on the old scale: 1 (X)" in sent[0][2] and "not provable: 1" in sent[0][2] and st["told"] == ["X"]


def test_a_series_that_cannot_be_proven_is_refused_whole(tk):
    t, v = tk
    spoil(t, "60")
    rng = random.Random(9)
    noise = [{**b, "c": b["c"] * rng.uniform(3, 60)} for i, b in enumerate(t["60"]) if b["t"] < start_of(EX) and i % 3 == 0]
    bs.put_bars("SMU", "60", [{**b, "h": max(b["h"], b["c"])} for b in noise])        # a third of it proves nothing
    before = _rows("SMU", "60")
    res = check()
    assert "60" in res["refused"]
    assert _rows("SMU", "60") == before


def test_one_agreeing_row_does_not_prove_the_rest():
    ev = [("2026-11-04", R)]
    rows = [(f"2026-10-{d:02d}", d, 5.0) for d in range(1, 29)]
    assert sa.judge(rows, {d: 30.0 for d in range(1, 29)}, ev)[1:] == (28, 0)
    for agree in (1, 5, 14, 20):                                  # the vendor holds every row and agrees with these
        with pytest.raises(ValueError, match="agree"):
            sa.judge(rows, {d: 30.0 if d <= agree else 17.0 for d in range(1, 29)}, ev)
    for holds in (1, 5, 13):                                      # it agrees with every row it holds: these
        with pytest.raises(ValueError, match="agree"):
            sa.judge(rows, {d: 30.0 for d in range(1, holds + 1)}, ev)
    f, proven, inferred = sa.judge(rows, {d: 30.0 if d != 9 else 17.0 for d in range(1, 24)}, ev)
    assert (proven, inferred) == (22, 6) and f == [pytest.approx(R)] * 28


def test_rows_that_cannot_be_placed_refuse_the_series():
    ev = [("2026-11-04", R)]
    rows = [("2026-10-01", k, 5.0 if k % 5 else 11.0) for k in range(1, 101)]          # 11.0 continues neither scale
    vendor = {k: 30.0 for _s, k, _c in rows if k % 5}
    with pytest.raises(ValueError, match="could not be placed"):
        sa.judge(rows, vendor, ev)
    few = [r for r in rows if r[1] % 5 or r[1] == 50]
    assert sa.judge(few, vendor, ev)[1:] == (80, 1), "a stray one is taken with the row before it"


def test_the_week_of_the_split_is_rebuilt_whole(tk):
    t, _v = tk
    spoil(t, "D")
    iso = [{**b, "t": sa._iso(b["t"]), **({k: b[k] * R for k in "ohlc"} if b["t"] < key(EX) else {})} for b in t["D"]]
    bs.put_bars("SMU", "W", [{**b, "t": int(b["t"].replace("-", ""))} for b in bars_fetch._resample_weekly_iso(iso, "SMU")])
    want = {b["t"]: b for b in t["W"]}
    week = [k for k in want if k >= key(EX)][0]
    was = {r[0]: r for r in _rows("SMU", "W")}[week]
    assert was[1] < want[week]["o"] / 5 and abs(was[4] / want[week]["c"] - 1) < 1e-6, "its open is on the old scale, its close is not"
    check()
    got = {r[0]: r for r in _rows("SMU", "W")}[week]
    assert all(abs(got[i] / want[week][k] - 1) < 1e-3 for i, k in enumerate("ohlc", 1))


def test_every_stretch_must_be_proven_not_only_the_series(tk, monkeypatch):
    """A 5m read spans 120 days. The vendor answers one read well and the one before it with a single bar."""
    t, v = tk
    monkeypatch.setitem(sa._SPAN, "5", 20)
    spoil(t, "5")
    before = _rows("SMU", "5")
    b = DAYS[0].toordinal() // 20
    first = date.fromordinal((b + 1) * 20)
    t["5"] = [x for i, x in enumerate(t["5"]) if i == 0 or x["t"] >= start_of(first)]
    res = check()
    assert "agree" in res["refused"]["5"] and _rows("SMU", "5") == before


def coarse_first(t, monkeypatch, by=0.08, first=True):
    """The 5m on the old scale; one stretch of it (its oldest, or its newest before the split) `by` beside the vendor."""
    monkeypatch.setitem(sa._SPAN, "5", 20)
    cut = date.fromordinal((DAYS[0].toordinal() // 20 + 1) * 20)
    if not first:
        cut = date.fromordinal(EX.toordinal() // 20 * 20)
    rng, rows, mine = random.Random(3), [], []
    for b in t["5"]:
        if b["t"] < start_of(EX):
            if (b["t"] < start_of(cut)) == first:
                f = 1 + rng.uniform(-by, by)
                b = {**b, **{k: b[k] * f for k in "ohlc"}}
                mine.append(b["t"])
            b = old_scale(b)
        rows.append(b)
    bs.put_bars("SMU", "5", rows)
    return mine


def test_a_coarse_oldest_stretch_does_not_keep_the_series_on_the_old_scale(tk, monkeypatch):
    """INVZ's 1m and MDXH's 5m, 2026-12-23: whole cents from another source, a few percent beside the vendor."""
    t, _v = tk
    mine = coarse_first(t, monkeypatch)
    assert len(mine) > 100
    res = check()
    assert "5" not in res["refused"] and res["rows"]["5"] == sum(1 for b in t["5"] if b["t"] < start_of(EX))
    want = {b["t"]: b["c"] for b in t["5"]}
    assert all(abs(r[4] / want[r[0]] - 1) < 0.09 for r in _rows("SMU", "5"))
    assert check()["rows"] == {}, "and the next night finds it right"


def test_a_coarse_stretch_with_no_proven_one_after_it_is_refused(tk, monkeypatch):
    t, _v = tk
    coarse_first(t, monkeypatch, first=False)
    before = _rows("SMU", "5")
    res = check()
    assert "agree" in res["refused"]["5"] and _rows("SMU", "5") == before


def test_two_coarse_stretches_in_a_row_are_refused(tk, monkeypatch):
    t, _v = tk
    monkeypatch.setitem(sa._SPAN, "5", 12)
    rng = random.Random(3)
    cut = start_of(date.fromordinal((DAYS[0].toordinal() // 12 + 2) * 12))
    bs.put_bars("SMU", "5", [old_scale({**b, **{k: b[k] * (1 + x) for k in "ohlc"}}) if b["t"] < start_of(EX) else b
                             for b in t["5"] for x in [rng.uniform(-.08, .08) if b["t"] < cut else 0]])
    before = _rows("SMU", "5")
    assert "agree" in check()["refused"]["5"] and _rows("SMU", "5") == before


def test_a_stretch_further_than_coarse_from_the_vendor_is_refused(tk, monkeypatch):
    t, _v = tk
    coarse_first(t, monkeypatch, by=0.5)
    before = _rows("SMU", "5")
    assert "5" in check()["refused"] and _rows("SMU", "5") == before


@pytest.mark.parametrize("ratio, far", [(1 / 6, True), (0.05, True), (2.0, True), (1.5, True), (0.8, False), (1.1, False)])
def test_coarse_only_where_no_factor_can_be_taken_for_another(ratio, far):
    assert sa._far_apart([("2026-10-01", 1, 5.0)], [("2026-11-04", ratio)]) is far


def test_coarse_is_refused_for_a_small_split(tk, monkeypatch):
    t, _v = tk
    monkeypatch.setattr(sa, "_far_apart", lambda rows, events: False)
    coarse_first(t, monkeypatch)
    before = _rows("SMU", "5")
    assert "agree" in check()["refused"]["5"] and _rows("SMU", "5") == before


def test_a_weekly_older_than_the_daily_is_repaired_by_the_weeks_beside_it(tk):
    t, _v = tk
    bs.put_bars("SMU", "W", [old_scale(b) if b["t"] < key(EX) else b for b in t["W"]])
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker='SMU' AND tf='D' AND ts<?", (key(DAYS[14]),))
    bs._conn().commit()
    res = check()
    assert "W" not in res["refused"] and right(t, "W") == []
    assert "inferred" in res["facts"]["W"] and " 0 inferred" not in res["facts"]["W"]


def test_a_weekly_far_older_than_the_daily_is_judged_on_the_weeks_the_daily_holds(tk):
    """(review of #4743) as a daily older than the vendor's: the weeks before the daily take the factor that continues
    the week after them. It was refused: 1 of 9 old weeks held."""
    t, _v = tk
    bs.put_bars("SMU", "W", [old_scale(b) if b["t"] < key(EX) else b for b in t["W"]])
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker='SMU' AND tf='D' AND ts<?", (key(DAYS[40]),))
    bs._conn().commit()
    res = check()
    assert "W" not in res["refused"] and right(t, "W") == []
    assert "inferred" in res["facts"]["W"] and " 0 inferred" not in res["facts"]["W"]


def test_a_monthly_older_than_the_daily_is_judged_on_the_months_the_daily_holds(tk):
    """SMU: four monthly rows of 2003-09..12, older than its daily, kept the whole ticker refused."""
    t, _v = tk
    first = t["M"][0]
    extra = [{**first, "t": k} for k in (20260601, 20260701, 20260801)]
    bs.put_bars("SMU", "M", [old_scale(b) for b in extra] + [old_scale(b) if b["t"] < key(EX) else b for b in t["M"]])
    res = check()
    assert "M" not in res["refused"]
    got = {int(r[0]): float(r[4]) for r in _rows("SMU", "M")}
    assert all(abs(got[k] / first["c"] - 1) < 1e-3 for k in (20260601, 20260701, 20260801))
    assert all(abs(got[b["t"]] / b["c"] - 1) < 1e-3 for b in t["M"][:-1])


def test_a_weekly_with_no_daily_at_all_is_refused_by_name(tk):
    t, _v = tk
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker='SMU' AND tf='D'")
    bs._conn().commit()
    assert set(check()["refused"]) == {"W", "M"}


def test_the_week_of_the_split_it_cannot_rebuild_is_refused_by_name(tk):
    t, _v = tk
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker='SMU' AND tf='D' AND ts=?", (key(DAYS[44]),))
    bs._conn().commit()
    assert "period of the split" in check()["refused"]["W"]


def test_not_one_proven_row_is_no_proof_however_short_the_series():
    rows = [("2026-11-02", 20261102, 5.0), ("2026-11-03", 20261103, 5.0)]
    for vendor in ({}, {20261102: 7.0, 20261103: 7.0}):
        with pytest.raises(ValueError):
            sa.judge(rows, vendor, [("2026-11-04", R)])
    assert sa.judge(rows, {20261102: 30.0}, [("2026-11-04", R)]) == ([pytest.approx(R)] * 2, 1, 1)


def test_a_failed_read_writes_nothing(tk):
    t, v = tk
    spoil(t, "60")
    spoil(t, "D")
    before = {tf: _rows("SMU", tf) for tf in ALL}
    v["fail"] = True
    with pytest.raises(RuntimeError):
        check()
    assert {tf: _rows("SMU", tf) for tf in ALL} == before


def test_dry_reads_and_counts_and_writes_nothing(tk):
    t, _v = tk
    spoil(t, "60")
    spoil(t, "D")
    before = {tf: _rows("SMU", tf) for tf in ALL}
    res = check(write=False)
    assert set(res["rows"]) >= {"60", "D"}
    n = sum(1 for b in t["60"] if b["t"] < start_of(EX))
    last = [b for b in t["60"] if b["t"] < start_of(EX)][-1]
    then = [b for b in t["60"] if b["t"] >= start_of(EX)][0]
    assert res["split"] == [[EX.isoformat(), pytest.approx(R, abs=1e-6)]]
    words = res["facts"]["60"]
    assert words == (f"{n} rows 2026-09-01..{DAYS[44].isoformat()}, the last {last['c'] * R:.6g} -> {last['c']:.6g} "
                     f"(then {then['c']:.6g}), {n} proven 0 inferred")
    told = sa.line("SMU", {"ex": EX.isoformat(), "mode": "dry", "state": "repaired", **res})
    assert told.startswith(f"SMU split {EX.isoformat()} x0.166667: repaired (dry: would be) | D ") and words in told
    assert {tf: _rows("SMU", tf) for tf in ALL} == before


def test_a_bar_written_while_it_is_judged_is_judged_again(tk, small, monkeypatch):
    t, v = tk
    spoil(t, "60")
    real, hit = bs.apply_split_basis, []

    def raced(sym, plans):
        hit.append(1)
        if len(hit) == 2:                                          # the second batch
            bs.put_bars("SMU", "60", [{**t["60"][-1], "v": 5}])      # a live bar lands in between
        return real(sym, plans)
    monkeypatch.setattr(bs, "apply_split_basis", raced)
    check()
    assert right(t, "60") == []
    reads = [c for c in v["calls"] if c[0] == "15"]
    assert len(reads) == len(set(reads)), "the vendor is not asked again"


def test_the_days_row_cap(tk):
    t, _v = tk
    spoil(t, "60")
    before = _rows("SMU", "60")
    res = sa.check("SMU", DAYS[-1], write=True, room=10)
    assert "cap" in res["refused"]["all"] and _rows("SMU", "60") == before and res["rows"] == {}
    spoil(t, "5")
    n = sum(sa.check("SMU", DAYS[-1], write=False)["rows"].values())
    assert sa.check("SMU", DAYS[-1], write=True, room=n - 1)["refused"] and _rows("SMU", "60") == before
    assert not sa.check("SMU", DAYS[-1], write=True, room=n)["refused"] and right(t, "60") == []


# ---- the day -----------------------------------------------------------------------------------------------------

AT = datetime(2026, 11, 24, 21, 30, tzinfo=ET)               # a Tuesday evening
NEXT = datetime(2026, 11, 25, 0, 30, tzinfo=ET)              # and the morning after it


@pytest.fixture
def day(store, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(store))
    monkeypatch.setenv("BARS_SPLIT_AUTO", "1")
    monkeypatch.delenv("BARS_SPLIT_ONLY", raising=False)
    monkeypatch.setattr(sa, "RETRY_S", 0.0)
    monkeypatch.setattr(sa, "_held", lambda s: s)
    monkeypatch.setitem(bls._settle, "running", False)
    monkeypatch.setattr(bls, "_settle_due", lambda now: False)
    sent: list = []
    from api.services import chart_health_alerts
    monkeypatch.setattr(chart_health_alerts, "emit", lambda k, sev, msg, meta=None, **_k: sent.append((k, sev, msg)))
    asked: list = []
    answer: dict = {}
    clock = [AT]
    monkeypatch.setattr(sa.time, "time", lambda: clock[0].timestamp())

    def one(sym, today, *, write, room, stop):
        asked.append((sym, write))
        a = answer.get(sym, {"rows": {}, "refused": {}})
        if isinstance(a, Exception):
            raise a
        return a

    def go(splits, now=AT):
        asked.clear()
        clock[0] = now
        if isinstance(splits, Exception):
            def names(_today):
                raise splits
        else:
            def names(_today):
                return splits
        return sa.run(now, splits=names, one=one, clock=lambda: now)
    return go, asked, answer, sent


def at(h, m, d=24):
    return datetime(2026, 11, d, h, m, tzinfo=ET)


def test_off_by_default_and_only_from_eight_in_the_evening_to_four(store, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(store))
    monkeypatch.setitem(bls._settle, "running", False)
    monkeypatch.setattr(bls, "_settle_due", lambda now: False)
    monkeypatch.delenv("BARS_SPLIT_AUTO", raising=False)
    assert sa.mode() == "off" and not sa.due(AT)
    monkeypatch.setenv("BARS_SPLIT_AUTO", "1")
    for h, m in ((20, 0), (23, 59), (0, 5), (3, 59)):
        assert sa.due(at(h, m)), (h, m)
    for h, m in ((0, 2), (4, 0), (4, 5), (8, 0), (9, 10), (12, 0), (16, 30), (19, 59)):
        assert not sa.due(at(h, m)), (h, m)
        assert not sa.due(at(h, m, 22)), "nor on a Sunday"


def test_never_beside_the_settle_or_the_night_fill(store, monkeypatch):
    from api.services import bars_night_fill
    monkeypatch.setenv("DATA_DIR", str(store))
    monkeypatch.setenv("BARS_SPLIT_AUTO", "1")
    monkeypatch.setattr(bls, "_settle_due", lambda now: False)
    monkeypatch.setitem(bls._settle, "running", True)
    assert not sa.due(AT)
    monkeypatch.setitem(bls._settle, "running", False)
    monkeypatch.setitem(bars_night_fill._state, "running", True)
    assert not sa.due(AT)
    monkeypatch.setitem(bars_night_fill._state, "running", False)
    assert sa.due(AT)
    monkeypatch.setattr(bls, "_settle_due", lambda now: True)
    assert not sa.due(AT), "about to run"


def test_the_night_ending_stops_the_run_and_it_is_not_done(day, monkeypatch):
    go, asked, answer, _s = day
    answer["A"] = sa.OutOfTime("A")
    assert go({"A": "2026-11-23", "B": "2026-11-20"}) == {"ended": "out of time", "done": False}
    assert [s for s, _w in asked] == ["A"] and "A" not in sa._load()["tickers"]
    answer.clear()
    monkeypatch.setitem(bls._settle, "running", True)
    assert go({"A": "2026-11-23"})["ended"] == "out of time" and asked == []


def test_a_clean_night_is_done_and_asks_nothing_twice(day):
    go, asked, _a, sent = day
    names = {"OLD": "2026-11-02", "NEW": "2026-11-23"}
    assert go(names)["done"] is True
    assert [s for s, _w in asked] == ["NEW", "OLD"], "the newest split first"
    assert not sa.due(AT) and sent == []
    assert sa.due(NEXT)
    go({**names, "TODAY": "2026-11-25"}, NEXT)
    assert [s for s, _w in asked] == ["TODAY"], "the morning reads the new day's splits, not the evening's again"
    go(names, AT + timedelta(days=1))
    assert [s for s, _w in asked] == ["NEW"], "a finished one is checked again only for its first days"
    go(names, AT + timedelta(days=5))
    go(names, AT + timedelta(days=6))
    assert asked == []
    go(names, AT + timedelta(days=12))
    assert [s for s, _w in asked] == ["OLD"], "and once after its month closed"


def test_the_last_retry_wait(day, monkeypatch):
    go, _asked, answer, _s = day
    monkeypatch.setattr(sa, "RETRY_S", 1800.0)
    answer["BAD"] = RuntimeError("503")
    go({"BAD": "2026-11-23"})
    assert not sa.due(AT)
    monkeypatch.setattr(sa.time, "time", lambda: AT.timestamp() + 1801)
    assert sa.due(AT)


def test_a_failed_call_is_asked_again_and_the_night_is_not_done(day):
    go, asked, answer, sent = day
    answer["BAD"] = RuntimeError("503")
    assert go({"BAD": "2026-11-23", "OK": "2026-11-23"})["done"] is False
    assert sa.due(AT) and sent == []
    answer.pop("BAD")
    assert go({"BAD": "2026-11-23", "OK": "2026-11-23"})["done"] is True
    assert [s for s, _w in asked] == ["BAD"]


def test_only_the_tickers_named(day, monkeypatch):
    go, asked, _a, _s = day
    names = {"SNDK": "2026-11-20", "SMU": "2026-11-23", "BRK.B": "2026-11-10", "XYZ": "2026-11-23"}
    monkeypatch.setenv("BARS_SPLIT_ONLY", " sndk, SMU brk-b")
    assert go(names)["done"] is True
    assert [s for s, _w in asked] == ["SMU", "SNDK", "BRK.B"]
    assert not sa.due(AT) and sa.status()["only"] == ["BRK-B", "SMU", "SNDK"]
    monkeypatch.setenv("BARS_SPLIT_ONLY", "")
    assert sa.due(AT), "a changed list starts over"
    go(names)
    assert [s for s, _w in asked] == ["XYZ"], "and reads only what it has not"


def test_a_ticker_left_alone_is_not_read_nor_alerted(day):
    go, asked, answer, sent = day
    answer["SMU"] = {"rows": {"D": 9}, "refused": {"60": "x"}}
    sa.leave(["SMU"])
    go({"SMU": "2026-11-20", "OK": "2026-11-20"})
    assert [s for s, _w in asked] == ["OK"] and sent == [] and sa.summary()["left_alone"] == ["SMU"]
    sa.resume(["SMU"])
    go({"SMU": "2026-11-20", "OK": "2026-11-20"}, NEXT)
    assert [s for s, _w in asked] == ["SMU"] and len(sent) == 1
    assert sa.summary()["unrepaired"] == ["SMU"]
    sa.leave(["SMU"])
    assert sa.summary()["unrepaired"] == [] and sa.summary()["late"] == []


def test_a_missed_split_repaired_late_raises_one_alert(day):
    go, _asked, answer, sent = day
    answer["SMU"] = {"rows": {"D": 1200, "60": 900}, "refused": {}}
    go({"SMU": "2026-11-20", "TODAY": "2026-11-24"})
    assert [(s[1], "SMU" in s[2], "late" in s[2]) for s in sent] == [("critical", True, True)]
    answer.clear()
    go({"SMU": "2026-11-20"}, NEXT)
    go({"SMU": "2026-11-20"}, AT + timedelta(days=1))
    assert len(sent) == 1, "the next check is clean and says nothing"


def test_a_split_repaired_on_its_own_day_is_not_an_alert(day):
    go, _asked, answer, sent = day
    answer["TODAY"] = {"rows": {"D": 1200}, "refused": {}}
    go({"TODAY": "2026-11-24"})
    assert sent == []


def test_a_split_it_cannot_apply_raises_one_alert_and_again_after_a_week(day):
    go, _asked, answer, sent = day
    answer["BAD"] = {"rows": {}, "refused": {"60": "no row agrees"}}
    go({"BAD": "2026-11-24"})
    assert len(sent) == 1 and sent[0][1] == "critical" and "BAD" in sent[0][2] and "still on the old scale" in sent[0][2]
    go({"BAD": "2026-11-24"}, NEXT)
    assert len(sent) == 1, "not again in the morning"
    for n in range(1, 7):
        go({"BAD": "2026-11-24"}, AT + timedelta(days=n))
    assert len(sent) == 1, "nothing new: the same ticker, for the same reason"
    go({"BAD": "2026-11-24"}, AT + timedelta(days=7))
    assert len(sent) == 2 and sent[0][0] != sent[1][0], "again after a week, while it stands"


@pytest.mark.parametrize("change", ["another ticker", "another reason", "another split", "right, then wrong again"])
def test_news_is_told_the_same_night_and_names_what_is_new(day, change):
    go, _asked, answer, sent = day
    answer["BAD"] = {"rows": {}, "refused": {"60": "no row agrees"}}
    go({"BAD": "2026-11-20"})
    names, nights = {"BAD": "2026-11-20"}, 1
    if change == "another ticker":
        answer["WORSE"] = {"rows": {}, "refused": {"D": "x"}}
        names["WORSE"] = "2026-11-24"
    elif change == "another reason":
        answer["BAD"] = {"rows": {}, "refused": {"D": "x"}}
    elif change == "another split":
        names["BAD"] = "2026-11-24"
    else:
        bad = answer.pop("BAD")
        go(names, AT + timedelta(days=1))
        answer["BAD"], nights = bad, 2
    assert len(sent) == 1
    go(names, AT + timedelta(days=nights))
    assert len(sent) == 2 and "BAD" in sent[1][2]
    assert ("; new or due again: 1 (WORSE)" in sent[1][2]) == (change == "another ticker")


def test_a_night_with_news_puts_off_the_reminder_of_all_it_named(day):
    go, _asked, answer, sent = day
    answer["BAD"] = answer["WORSE"] = {"rows": {}, "refused": {"60": "x"}}
    go({"BAD": "2026-11-20"})
    go({"BAD": "2026-11-20", "WORSE": "2026-11-24"}, AT + timedelta(days=4))
    go({"BAD": "2026-11-20", "WORSE": "2026-11-24"}, AT + timedelta(days=8))
    assert len(sent) == 2, "one message a week, not one a name"


def test_a_vendor_that_has_not_applied_it_yet_is_alerted_by_the_evening_not_at_dawn(day):
    go, _asked, answer, sent = day
    answer["WAIT"] = sa.NotYet("not yet")
    assert go({"WAIT": "2026-11-25"}, NEXT)["done"] is False
    go({"WAIT": "2026-11-25"}, at(3, 30, 25))
    assert sent == [] and sa.summary()["waiting"] == ["WAIT"]
    go({"WAIT": "2026-11-25"}, at(20, 30, 25))
    assert sent == [], "still asked again"
    go({"WAIT": "2026-11-25"}, at(23, 5, 25))
    assert len(sent) == 1 and "WAIT" in sent[0][2]


def test_an_unread_split_list_is_not_no_split(day):
    go, _asked, _a, sent = day
    assert go(RuntimeError("503")) == {"ended": "no split list", "done": False} and sa.due(AT) and sent == []
    go(RuntimeError("503"), at(23, 5))
    assert len(sent) == 1 and "could not be read" in sent[0][2]


def test_errors_in_a_row_stop_the_run(day):
    go, asked, answer, _s = day
    names = {f"T{i:02d}": "2026-11-23" for i in range(40)}
    answer.update({s: RuntimeError("503") for s in names})
    assert go(names)["ended"] == "breaker" and len(asked) == sa.BREAKER
    answer.update({s: sa.NotYet("not yet") for s in names})
    assert go(names)["ended"] == "done" and len(asked) == 40, "a vendor that is merely late is not an error"


def test_dry_pages_nobody_and_turning_it_on_checks_everything_again(day, monkeypatch, caplog):
    go, asked, answer, sent = day
    monkeypatch.setenv("BARS_SPLIT_AUTO", "dry")
    answer["SMU"] = {"rows": {"D": 1200}, "refused": {}, "facts": {"D": "1200 rows, said"}, "split": [["2026-11-02", 0.25]]}
    with caplog.at_level("WARNING"):
        go({"SMU": "2026-11-02", "OK": "2026-11-02"})
    assert asked == [("SMU", False), ("OK", False)]
    assert "SMU split 2026-11-02 x0.25: repaired (dry: would be) | D 1200 rows, said" in caplog.text
    assert [s[1] for s in sent] == ["warning"]
    monkeypatch.setenv("BARS_SPLIT_AUTO", "1")
    go({"SMU": "2026-11-02", "OK": "2026-11-02"})
    assert asked == [("SMU", True), ("OK", True)]


def test_a_split_the_vendor_took_back_is_forgotten(day):
    go, _asked, answer, _s = day
    answer["GONE"] = {"rows": {}, "refused": {"D": "x"}}
    go({"GONE": "2026-11-23", "OK": "2026-11-23"})
    assert sa.summary()["unrepaired"] == ["GONE"]
    go({"OK": "2026-11-23"}, AT + timedelta(days=1))
    assert sa.summary()["unrepaired"] == []


def test_the_list_is_the_vendors_and_a_small_stock_dividend_is_not_a_split(monkeypatch):
    from api.services import reference_corp_actions as rca
    rows = [{"ticker": "SMU", "execution_date": "2026-09-22", "split_from": 4, "split_to": 1},
            {"ticker": "SMU", "execution_date": "2026-11-20", "split_from": 6, "split_to": 1},
            {"ticker": "CBSH", "execution_date": "2026-11-20", "split_from": 1, "split_to": 1.05}]
    monkeypatch.setattr(rca, "fetch_confirmed_splits_strict",
                        lambda lo, hi, timeout=None: [r for r in rows if lo <= r["execution_date"] <= hi])
    assert sa.listed(date(2026, 11, 24)) == {"SMU": "2026-11-20"}


def test_a_status_read_names_what_is_wrong(day):
    go, _asked, answer, _s = day
    answer["BAD"] = {"rows": {}, "refused": {"60": "x"}}
    go({"BAD": "2026-11-23"})
    s = sa.status()
    assert s["unrepaired"] == ["BAD"] and s["mode"] == "on" and s["pass"][0] == "2026-11-24 evening"
    json.dumps(s)
    assert bls.status()["split_auto"]["unrepaired"] == ["BAD"]
    assert sa.line("BAD", sa._load()["tickers"]["BAD"]) == "BAD split 2026-11-23: refused | 60 REFUSED (x)"


# ---- the worker's packs --------------------------------------------------------------------------------------------

def test_the_evenings_packs_wait_for_the_check_and_not_for_ever(store, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(store))
    monkeypatch.setenv("BARS_SPLIT_AUTO", "1")
    slept: list = []
    tick = [0.0]

    def sleep(s):
        slept.append(s)
        tick[0] += s
        if len(slept) == 3:
            state["due"] = False
        if len(slept) == 6:
            sa._status["running"] = False
    state = {"due": True}
    monkeypatch.setattr(sa, "due", lambda now: state["due"])
    monkeypatch.setattr(sa.time, "sleep", sleep)
    monkeypatch.setattr(sa.time, "monotonic", lambda: tick[0])
    monkeypatch.setitem(sa._status, "loop", True)
    monkeypatch.setitem(sa._status, "running", True)
    sa.finish_first()
    assert len(slept) == 6, "while it is due or running"
    slept.extend([0] * 9)
    sa._status["running"] = True
    sa.finish_first(limit_s=20.0)
    assert tick[0] <= 12 + 22
    n = len(slept)
    monkeypatch.setitem(sa._status, "loop", False)
    sa.finish_first()
    monkeypatch.setitem(sa._status, "loop", True)
    monkeypatch.setenv("BARS_SPLIT_AUTO", "dry")
    sa.finish_first()
    assert len(slept) == n, "nothing to wait for"


def test_the_nightly_build_waits_before_its_first_pass(monkeypatch):
    from api.services import ffseed, ffseed_intraday, ffseed_onemin
    order: list = []

    class Done(Exception):
        pass

    def stop(*_a, **_k):
        order.append("pass")
        raise Done
    monkeypatch.setattr(sa, "finish_first", lambda: order.append("wait"))
    monkeypatch.setattr(ffseed_onemin, "backfill_enabled", stop)
    monkeypatch.setattr(ffseed_intraday, "enabled", stop)
    with pytest.raises(Done):
        ffseed.nightly(date(2026, 11, 24))
    assert order == ["wait", "pass"]


def test_a_weekly_or_monthly_step_is_taken_only_under_the_wide_move_rule():
    """(review of #4756) a month moves far more than a day: one real -50% month makes a wrong 2-for-1 fit."""
    two = ((EX.isoformat(), 0.5),)
    n = 3
    at = date(2026, 6, 1)
    rows = [((at - timedelta(days=30 * (n - i))).isoformat(), i, 5.0) for i in range(n)]
    assert sa.older(rows, (at.isoformat(), 5.0, 0.5), list(two)) == [0.5] * 3          # a day's rule takes it
    assert sa.older(rows, (at.isoformat(), 5.0, 0.5), list(two), wide_only=True) == [1.0] * 3
    rows6 = [(s, k, 5.0) for s, k, _c in rows]
    assert sa.older(rows6, (at.isoformat(), 5.0, R), [(EX.isoformat(), R)], wide_only=True) == [r_] * 3   # 1-for-6: wide
    mixed = [rows6[0], (rows6[1][0], 1, 12.2), rows6[2]]                                 # a month that fits neither...
    assert sa.older(mixed, (at.isoformat(), 5.0, R), [(EX.isoformat(), R)], wide_only=True) == [1.0, 1.0, r_]   # ...ends it


# ---- a bar on two scales inside (2026-12-23) ---------------------------------------------------------------------

def mix(b, *ks, f=R):
    """`b` with only `ks` on the old scale, as a bar made of smaller ones while some were converted."""
    b = {**b, **{k: round(b[k] * f, 4) for k in ks}}
    return {**b, "h": max(b[k] for k in "ohlc"), "l": min(b[k] for k in "ohlc")}


def store_mixed(t, tf, at, *ks):
    bs.put_bars("SMU", tf, [mix(t[tf][i], *ks) for i in at])


def apart(t, tf):
    """The bars whose stored prices are not the vendor's, to the store's own grain."""
    got = {int(r[0]): r[1:5] for r in _rows("SMU", tf)}
    return [b["t"] for b in t[tf] if any(abs(float(p) / b[k] - 1.0) > 1e-3 for p, k in zip(got[b["t"]], "ohlc"))]


@pytest.mark.parametrize("tf,ks", [("60", "ol"), ("30", "l"), ("15", "o"), ("5", "ol")])
def test_a_bar_on_two_scales_is_replaced_by_the_vendors(tk, tf, ks):
    t, _v = tk
    store_mixed(t, tf, [3, 4, 90], *ks)
    assert len(apart(t, tf)) == 3
    res = check()
    assert res["rows"] == {tf: 3} and "two scales" in res["facts"][tf]
    assert apart(t, tf) == []
    assert check()["rows"] == {}                                     # and it is found right from then on


def test_a_bar_moved_whole_by_its_close_ends_right(tk):
    """The night's order: the rescale puts the closes right, then the bar that was mixed inside is replaced."""
    t, _v = tk
    spoil(t, "60")
    bs.put_bars("SMU", "60", [{**mix(t["60"][5], "h", "l", "c"), "o": t["60"][5]["o"], "h": t["60"][5]["o"]}])
    res = check()
    assert apart(t, "60") == [] and "two scales" in res["facts"]["60"]


def test_undo_puts_a_mixed_bar_back(tk):
    t, _v = tk
    store_mixed(t, "60", [3, 90], "o", "l")
    was = _rows("SMU", "60")
    check()
    assert _rows("SMU", "60") != was
    out = sa.undo(["SMU"])
    assert _rows("SMU", "60") == was and out["restored"] == 2


def test_a_dry_check_counts_them_and_writes_nothing(tk):
    t, _v = tk
    store_mixed(t, "60", [3], "o", "l")
    was = _rows("SMU", "60")
    assert check(write=False)["rows"] == {"60": 1} and _rows("SMU", "60") == was


@pytest.mark.parametrize("why", ["the vendor has the spike too", "another close", "the vendor has no bar", "refused",
                                 "not a split's size"])
def test_a_bar_that_is_not_proven_mixed_stays(tk, why, monkeypatch):
    t, v = tk
    i = 3
    if why == "not a split's size":
        bs.put_bars("SMU", "5", [mix(t["5"][i], "l", f=0.5)])
    else:
        store_mixed(t, "5", [i], "l")
    if why == "the vendor has the spike too":
        t["5"][i] = mix(t["5"][i], "l")
    elif why == "another close":
        t["5"][i] = {**t["5"][i], "c": t["5"][i]["c"] * 1.03}
    elif why == "the vendor has no bar":
        v["hole"] = (t["5"][i]["t"],)
    was = _rows("SMU", "5")
    if why == "refused":
        monkeypatch.setattr(sa, "_check", lambda *a, **k: {"rows": {}, "refused": {"5": "x"}, "facts": {}, "split": []})
        monkeypatch.setattr(sa, "alone", lambda: "on")
    assert check()["rows"] == {} and _rows("SMU", "5") == was


@pytest.mark.parametrize("refused,how,done", [({"60": "x"}, "on", True), ({"60": "x"}, "off", False), ({"D": "x"}, "on", False),
                                              ({"write": "x"}, "on", False), ({}, "off", True)])
def test_it_keeps_to_the_checks_own_rule_about_a_refused_ticker(tk, monkeypatch, refused, how, done):
    t, _v = tk
    store_mixed(t, "5", [3], "l")
    monkeypatch.setattr(sa, "_check", lambda *a, **k: {"rows": {}, "refused": dict(refused), "facts": {}, "split": []})
    monkeypatch.setattr(sa, "alone", lambda: how)
    assert check()["rows"] == ({"5": 1} if done else {})
