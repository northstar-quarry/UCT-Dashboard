"""The vendor check (2026-12-10): a stored intraday bar that is not Massive's is found at night and, when switched on, put
right; dry by default. A real bars.db in a temp dir, a stubbed vendor; prices synthetic."""
import json
import threading
import time
from datetime import date, timedelta

import pytest

from api.services import bars_fetch, bars_live_store as bls, bars_night_fill as nf, bars_sqlite, bars_vendor_check as vc
from api.services import data_sync, ffseed_known_wrong as kw, split_auto
from api.services.ffseed_known_wrong import FEED_KEY
from tests.test_bars_night_fill import AT, D0, D1, NIGHT, env, everything, five, seed, stored, ts  # noqa: F401 -- fixture

TEN = ts(10, 20)
R2: dict = {}
END = ts(20, 0)


def massive(rows):
    """What the vendor answers: `five` bars, and the 15m it builds from the same trades."""
    return {5: rows, 15: bars_fetch._resample_derived("15", rows)}


@pytest.fixture
def sq(env, monkeypatch):
    s, v = env
    monkeypatch.setenv("BARS_NIGHT_FILL", "0")
    monkeypatch.setenv("BARS_VENDOR_CHECK", "1")
    monkeypatch.setenv("BARS_SPLIT_AUTO", "0")
    monkeypatch.setitem(split_auto._status, "loop", False)
    monkeypatch.setattr(vc, "PAUSE_S", 0.0)
    monkeypatch.setattr(vc, "REST", 0.0)
    monkeypatch.setattr(vc, "RETRY_S", 0.0)
    monkeypatch.setattr(bls, "_universe", lambda: [])
    R2.clear()
    monkeypatch.setattr(data_sync, "get_bytes", R2.get)
    monkeypatch.setattr(data_sync, "put_bytes", lambda key, data, kind: R2.update({key: data}) is None)
    v["by"], v["reads"] = {}, []

    def read(sym, lo, hi, minutes=5, take=None):
        take()
        v["reads"].append((sym, minutes))
        if sym in v["fail"]:
            raise RuntimeError("provider 503")
        return [dict(b) for b in v["by"].get(sym, {}).get(minutes, []) if lo <= b["t"] < hi]
    monkeypatch.setattr(nf, "read_proven", read)
    vc._reset_for_tests()
    yield s, v
    vc._reset_for_tests()


def put(sq, sym, rows):
    """Store `rows` whole on 5m / 15m / 30m / 60m; Massive answers the same."""
    s, v = sq
    seed(s, sym, rows)
    v["by"][sym] = massive([dict(b) for b in rows])


def spoil(s, sym, tf, t, **px):
    o, h, l, c, v = stored(s, sym, tf)[t]
    s.put_bars(sym, tf, [{**dict(zip("ohlcv", (o, h, l, c, v))), "t": t, **px}])


def found(sym="XYZ"):
    return {tf: [r[0] for r in rows] for tf, rows in vc.check(sym, END, [0]).items()}


def built(*tfs, at=None):
    """The worker's build of the packs (of `tfs`, or of all) took the list that is published."""
    if FEED_KEY in R2:
        at = kw._parse(R2[FEED_KEY])[0] if at is None else at
        R2["ffseed/latest.json"] = json.dumps({"build": "B", "site_fixes": 9e9, "tfs": {
            "D": {"key": "x"}, **{tf: {"key": "x", "site_fixes": at} if not tfs or tf in tfs else {"key": "old"}
                                  for tf in vc.TFS}}}).encode()


def run(now=AT, splits=frozenset(), night=NIGHT):
    """The night's check, the packs built with what it found, and the bars written."""
    out = vc.run(night, clock=lambda: now, splits=lambda first: set(splits))
    built()
    vc._looked[0] = 0.0
    vc.tick(lambda: now)
    return out


DAY = five(D0) + five(D1)


# ---- what is wrong -----------------------------------------------------------------------------------------------

def test_a_bar_of_another_source_becomes_massives(sq):
    s, v = sq
    put(sq, "LBRDK", DAY)
    want = {tf: stored(s, "LBRDK", tf) for tf in vc.TFS}
    for tf in vc.TFS:
        t = ts(10, 30) if tf != "60" else ts(10, 30)
        r = stored(s, "LBRDK", tf)[t]
        spoil(s, "LBRDK", tf, t, o=r[0] + 0.11, h=r[1] + 0.2, c=r[3] - 0.07, v=r[4] + 1135)
    others = {tf: {t: r for t, r in stored(s, "LBRDK", tf).items() if t != ts(10, 30)} for tf in vc.TFS}
    out = run()
    assert out["wrong_tickers"] == 1 and out["wrong_bars"] == 4 and out["ended"] == "done"
    assert {tf: stored(s, "LBRDK", tf) for tf in vc.TFS} == want
    for tf, rows in others.items():
        assert {t: stored(s, "LBRDK", tf)[t] for t in rows} == rows


def test_a_print_massive_took_back(sq):
    """SSB 12-03 11:05: the live bar kept 24,300 shares at 93.335."""
    s, _v = sq
    put(sq, "SSB", DAY)
    r = stored(s, "SSB", "5")[TEN]
    for tf, t in (("5", TEN), ("15", ts(10, 15)), ("30", ts(10, 0)), ("60", ts(9, 30))):
        x = stored(s, "SSB", tf)[t]
        spoil(s, "SSB", tf, t, l=r[2] - 3.1, v=x[4] + 24300)
    assert found("SSB") == {"5": [TEN], "15": [ts(10, 15)], "30": [ts(10, 0)], "60": [ts(9, 30)]}


def test_the_hour_that_lost_a_bar(sq):
    s, _v = sq
    put(sq, "PUMP", DAY)
    part = [b for b in DAY if b["t"] != TEN]
    f15 = bars_fetch._resample_derived("15", part)
    s.put_bars("PUMP", "15", f15)
    for tf in ("30", "60"):
        s.put_bars("PUMP", tf, bars_fetch._resample_derived(tf, f15))
    assert found("PUMP") == {"15": [ts(10, 15)], "30": [ts(10, 0)], "60": [ts(9, 30)]}


def test_a_right_ticker_costs_one_read_and_changes_nothing(sq):
    s, v = sq
    put(sq, "XYZ", DAY)
    was = everything(s)
    assert found() == {} and v["reads"] == [("XYZ", 5)]
    run()
    assert everything(s) == was


def test_the_browser_is_told(sq):
    s, _v = sq
    put(sq, "XYZ", DAY)
    spoil(s, "XYZ", "60", ts(9, 30, D0), v=5)
    rev = s.series_meta("XYZ", "60")["history_rev"]
    run()
    assert s.series_meta("XYZ", "60")["history_rev"] > rev


def test_the_write_is_tracked(sq, monkeypatch):
    s, _v = sq
    put(sq, "XYZ", DAY)
    spoil(s, "XYZ", "60", ts(9, 30, D0), v=5)
    seen = set()
    monkeypatch.setattr(bars_sqlite, "_track", lambda pairs: seen.update(pairs))
    run()
    assert seen == {("XYZ", "60")}


# ---- what it never does ------------------------------------------------------------------------------------------

def test_no_bar_is_added_or_removed(sq):
    s, v = sq
    put(sq, "XYZ", DAY)
    s.delete_rows("XYZ", "5", [TEN])                                           # (one Massive has)
    s.put_bars("XYZ", "5", [{"t": ts(17, 0), "o": 78, "h": 78, "l": 78, "c": 78, "v": 500}])       # (one it has not)
    was = everything(s)
    run()
    assert everything(s) == was


def test_a_shorter_wick_alone_is_the_spike_repairs(sq):
    s, _v = sq
    put(sq, "WYNN", DAY)
    r = stored(s, "WYNN", "5")[TEN]
    spoil(s, "WYNN", "5", TEN, h=max(r[0], r[3]), l=min(r[0], r[3]))
    assert found("WYNN") == {}
    spoil(s, "WYNN", "5", TEN, h=max(r[0], r[3]), l=min(r[0], r[3]), v=r[4] + 9000)
    assert found("WYNN") == {}, "whatever the volume"
    spoil(s, "WYNN", "5", TEN, h=r[1] + 1.0, l=min(r[0], r[3]))
    assert found("WYNN") == {}, "nor the other wick: Massive's bar is the one in doubt"
    spoil(s, "WYNN", "5", TEN, h=r[1], l=r[2], v=r[4] + 9000)
    assert found("WYNN") == {"5": [TEN]}, "the same four prices: the volume is wrong"
    spoil(s, "WYNN", "5", TEN, h=r[1], l=min(r[0], r[3]), c=r[3] - 0.03)
    assert found("WYNN") == {"5": [TEN]}, "another close: it is another bar"
    spoil(s, "WYNN", "5", TEN, o=r[0] + 0.03, h=r[1], l=min(r[0], r[3]), c=r[3])
    assert found("WYNN") == {"5": [TEN]}, "another open too"


@pytest.mark.parametrize("sym, ours, theirs", [
    ("NVDA", (130.9, 130.99, 130.08, 130.08, 3884904), (130.9, 131.655, 130.08, 130.08, 3889526)),
    ("META", (654.22, 655.18, 653.8782, 653.99, 188956), (654.22, 655.18, 644.385, 653.99, 189326)),
    ("CRWD", (245.575, 246.685, 245.575, 245.89, 187836), (245.575, 255.315, 245.575, 245.89, 188392)),
    ("ULS", (82.12, 82.14, 81.96, 82.14, 4652), (82.12, 82.875, 81.96, 82.14, 109449)),
    ("GEO", (33.74, 33.85, 33.74, 33.835, 18948), (33.74, 34.8, 33.74, 33.835, 118548))])
def test_massives_bad_prints_are_not_copied_in(sq, sym, ours, theirs):
    """2026-12-07 11:25 ET (and ULS on 12-03 at 15:25): Massive keeps the print, our bar does not."""
    s, _v = sq
    flat = [{**b, "o": ours[0], "h": ours[1], "l": ours[2], "c": ours[3], "v": ours[4]} for b in DAY]
    put(sq, sym, flat)
    was = everything(s)
    by = [dict(b, **dict(zip("ohlcv", theirs))) if b["t"] == ts(11, 25) else b for b in flat]
    _v["by"][sym] = massive(by)
    assert found(sym) == {}
    run()
    assert everything(s) == was


def test_a_recorded_spike_repair_is_left(sq):
    from api.services import spike_repair
    s, _v = sq
    put(sq, "XYZ", DAY)
    spoil(s, "XYZ", "5", TEN, v=9)
    spoil(s, "XYZ", "5", TEN + 300, v=9)
    spike_repair.record_keys("XYZ", "5", [TEN], 1.0)
    assert found() == {"5": [TEN + 300]}


def test_a_bar_made_from_a_repaired_one_is_left_too(sq):
    from api.services import spike_repair
    s, _v = sq
    put(sq, "XYZ", DAY)
    spike_repair.record_keys("XYZ", "5", [TEN], 1.0)
    for tf, t in (("15", ts(10, 15)), ("30", ts(10, 0)), ("60", ts(9, 30))):
        spoil(s, "XYZ", tf, t, v=9)
        spoil(s, "XYZ", tf, t + int(tf) * 60, v=9)
    assert found() == {"15": [ts(10, 30)], "30": [ts(10, 30)], "60": [ts(10, 30)]}


def test_a_shorter_wick_of_a_day_repaired_before_the_record_is_left(sq, monkeypatch):
    """2026-11-06 10:00: repaired by the backfill, with another close since."""
    from api.services import spike_repair
    s, _v = sq
    put(sq, "WYNN", DAY)
    for d in (D0, D1):
        r = stored(s, "WYNN", "5")[ts(10, 20, d)]
        spoil(s, "WYNN", "5", ts(10, 20, d), h=max(r[0], r[3]), c=r[3] - 0.03)
        spoil(s, "WYNN", "5", ts(11, 0, d), v=9)
    monkeypatch.setattr(spike_repair, "unrecorded_repair_days", lambda: {20261209})
    assert found("WYNN") == {"5": [ts(11, 0, D0), ts(10, 20), ts(11, 0)]}


def test_a_half_days_afternoon_is_left(sq, monkeypatch):
    """Massive's bars hold no trade of 13:01 to 16:00 ET there; ours were rebuilt from its trades."""
    from api.services import halfday_gap
    s, _v = sq
    put(sq, "XYZ", DAY)
    monkeypatch.setattr(halfday_gap, "gap_window", lambda d: (ts(13, 1), ts(15, 50)) if d == date(*D1) else None)
    for hm in ((12, 55), (13, 0), (13, 5), (15, 45), (15, 50)):
        spoil(s, "XYZ", "5", ts(*hm), v=9)
    for hm in ((11, 30), (12, 30), (15, 30)):
        spoil(s, "XYZ", "60", ts(*hm), v=9)
    spoil(s, "XYZ", "60", ts(12, 30, D0), v=9)
    assert found() == {"5": [ts(12, 55), ts(15, 50)], "60": [ts(12, 30, D0), ts(11, 30)]}


def test_an_impossible_bar_is_not_written(sq):
    s, v = sq
    put(sq, "XYZ", DAY)
    for tf, rows in v["by"]["XYZ"].items():
        v["by"]["XYZ"][tf] = [{**b, "h": b["l"] - 1.0} if b["t"] == TEN else b for b in rows]
    spoil(s, "XYZ", "5", ts(11, 0), v=9)
    was = stored(s, "XYZ", "5")[TEN]
    run()
    assert stored(s, "XYZ", "5")[TEN] == was and stored(s, "XYZ", "5")[ts(11, 0)][4] != 9


def test_a_thin_names_15m_that_massives_own_15m_agrees_with_is_left(sq):
    s, v = sq
    put(sq, "CGW", DAY)
    t = ts(10, 15)
    spoil(s, "CGW", "15", t, h=stored(s, "CGW", "15")[t][1] + 0.4)
    assert found("CGW") == {"15": [t]}
    v["by"]["CGW"][15] = [{**b, "h": b["h"] + 0.4} if b["t"] == t else b for b in v["by"]["CGW"][15]]
    v["reads"].clear()
    assert found("CGW") == {} and v["reads"] == [("CGW", 5), ("CGW", 15)]


def test_a_difference_the_settle_calls_nothing_is_left(sq):
    s, _v = sq
    put(sq, "XYZ", DAY)
    r = stored(s, "XYZ", "5")[TEN]
    spoil(s, "XYZ", "5", TEN, c=r[3] + 0.00004, v=r[4] + 90)
    assert found() == {}


@pytest.mark.parametrize("why", ["split", "correction", "another price basis", "no answer", "left alone"])
def test_a_ticker_it_must_not_judge_is_left_whole(sq, monkeypatch, why):
    from api.services import bars_corrections
    s, v = sq
    put(sq, "BRK-B", DAY)
    spoil(s, "BRK-B", "60", ts(9, 30), v=5)
    if why == "correction":
        monkeypatch.setattr(bars_corrections, "_index", lambda sym: {"5": {"2026-12-09": {}}})
    if why == "another price basis":
        v["by"]["BRK-B"] = massive([{**b, **{k: b[k] * 2 for k in "ohlc"}} for b in DAY])
    if why == "no answer":
        v["by"]["BRK-B"] = {}
    if why == "left alone":
        vc.leave(["BRK-B"])
    was = everything(s)
    out = run(splits={"BRK.B"} if why == "split" else ())
    assert out["skipped"] == {why: 1} and everything(s) == was
    assert vc.due(AT) is None, "and is not asked again tonight"


def test_an_old_correction_is_not_in_the_way(sq, monkeypatch):
    from api.services import bars_corrections
    s, _v = sq
    put(sq, "XYZ", DAY)
    spoil(s, "XYZ", "60", ts(9, 30), v=5)
    monkeypatch.setattr(bars_corrections, "_index", lambda sym: {"5": {"2019-12-09": {}}})
    assert found() == {"60": [ts(9, 30)]}


def test_one_series_on_another_basis_leaves_the_whole_ticker(sq):
    s, v = sq
    put(sq, "XYZ", DAY)
    s.put_bars("XYZ", "60", [{**dict(zip("ohlcv", r)), "t": t, **{k: x * 3 for k, x in zip("ohlc", r)}}
                             for t, r in stored(s, "XYZ", "60").items()])
    spoil(s, "XYZ", "5", TEN, v=9)
    with pytest.raises(vc.Skip, match="basis"):
        vc.check("XYZ", END, [0])


# ---- dry ---------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("value", [None, "", "dry", "what"])
def test_dry_is_the_default_it_names_each_bar_and_writes_nothing(sq, monkeypatch, caplog, value):
    s, _v = sq
    put(sq, "XYZ", DAY)
    o, h, l, c, v = stored(s, "XYZ", "60")[ts(9, 30)]
    spoil(s, "XYZ", "60", ts(9, 30), v=5)
    was = everything(s)
    monkeypatch.delenv("BARS_VENDOR_CHECK") if value is None else monkeypatch.setenv("BARS_VENDOR_CHECK", value)
    with caplog.at_level("WARNING"):
        out = run()
    assert out["mode"] == "dry" and out["wrong_bars"] == 1 and everything(s) == was
    said = [r.getMessage() for r in caplog.records if "vendor-check" in r.getMessage() and "odd lots" not in r.getMessage()]
    assert said == [
        f"[vendor-check] (dry) XYZ 60m 2026-12-10 09:30 ET: o {o:.8g} h {h:.8g} l {l:.8g} c {c:.8g} v 5 -> "
        f"o {o:.8g} h {h:.8g} l {l:.8g} c {c:.8g} v {v}",
        f"[vendor-check] (dry) {NIGHT} done: 1 tickers, 1 wrong (1 bars), 2 vendor reads, skipped {{}}"]
    monkeypatch.setenv("BARS_VENDOR_CHECK", "1")
    assert vc.due(AT) == NIGHT, "turned on the same night, it does it"
    run()
    assert stored(s, "XYZ", "60")[ts(9, 30)][4] == v


def test_the_log_of_one_series_is_short(sq, monkeypatch, caplog):
    s, _v = sq
    put(sq, "XYZ", DAY)
    for b in DAY[:30]:
        spoil(s, "XYZ", "5", b["t"], v=b["v"] + 5000)
    monkeypatch.setenv("BARS_VENDOR_CHECK", "dry")
    with caplog.at_level("WARNING"):
        run()
    said = [r.getMessage() for r in caplog.records if "XYZ 5m" in r.getMessage()]
    assert len(said) == vc.LOG_BARS + 1 and said[-1].endswith("XYZ 5m: and 10 more")


def test_odd_lot_bars_are_counted_and_left(sq, caplog):
    """Under 100 shares at under $100 with no bar of Massive's: no exchange bar is that small."""
    s, v = sq
    put(sq, "XYZ", DAY)
    put(sq, "ABC", DAY)
    tiny = {"o": 78, "h": 78, "l": 78, "c": 78}
    for sym, hm, px in (("XYZ", (17, 0), dict(tiny, v=99)), ("XYZ", (17, 5), dict(tiny, v=0)),
                        ("XYZ", (17, 10), dict(tiny, v=100)), ("ABC", (17, 0), {k: 100 for k in "ohlc"} | {"v": 5})):
        s.put_bars(sym, "5", [{"t": ts(*hm), **px}])
    r = stored(s, "XYZ", "5")[TEN]
    spoil(s, "XYZ", "5", TEN, v=7)                                   # (Massive has this one)
    was = everything(s)
    with caplog.at_level("WARNING"):
        out = run(splits=())
    assert out["odd"] == {"tickers": 1, "bars": 2, "recent": 2}
    said = [x.getMessage() for x in caplog.records if "odd lots" in x.getMessage()]
    assert said == ["[vendor-check] odd lots, left as they are: XYZ {'5': 2}, such as 5m 2026-12-10 17:05 ET: "
                    "o 78 h 78 l 78 c 78 v 0",
                    "[vendor-check] odd lots, left as they are: 1 tickers, 2 bars, 2 of them in the last 30 sessions"]
    now = {tuple(x) for x in everything(s)}
    assert len(now) == len(was) and len(now - {tuple(x) for x in was}) == 1 and stored(s, "XYZ", "5")[TEN][4] == r[4]


def test_the_odd_lots_of_long_ago_are_not_called_recent(sq, monkeypatch):
    s, _v = sq
    put(sq, "XYZ", DAY)
    s.put_bars("XYZ", "5", [{"t": ts(17, 0), "o": 78, "h": 78, "l": 78, "c": 78, "v": 1}])
    monkeypatch.setattr(vc, "ODD_RECENT_DAYS", 0)
    assert run()["odd"] == {"tickers": 1, "bars": 1, "recent": 0}


# ---- taking it back ----------------------------------------------------------------------------------------------

def damaged(sq, *syms):
    s, _v = sq
    for sym in syms:
        put(sq, sym, DAY)
        spoil(s, sym, "60", ts(9, 30), v=5)
        spoil(s, sym, "5", TEN, c=1.5, l=1.0)


def test_undo_puts_back_exactly_and_it_is_not_done_again(sq, monkeypatch):
    s, v = sq
    monkeypatch.setattr(bls, "_settle_due", lambda now: False)
    damaged(sq, "AAA", "BBB")
    was = everything(s)
    run()
    assert everything(s) != was
    out = vc.undo()
    assert everything(s) == was
    assert out == {"tickers": ["AAA", "BBB"], "restored": 4, "kept": 0}
    assert vc.left_alone() == {"AAA", "BBB"} and vc.undo() == {"tickers": [], "restored": 0, "kept": 0}
    v["reads"].clear()
    out = run(night=NIGHT + 1)
    assert out["ended"] == "done" and out["skipped"] == {"left alone": 2} and v["reads"] == []
    assert everything(s) == was, "the next night leaves them alone"
    vc.resume(["AAA"])
    run(night=NIGHT + 4)
    assert stored(s, "AAA", "60")[ts(9, 30)][4] != 5 and stored(s, "BBB", "60")[ts(9, 30)][4] == 5


def test_undo_of_one_ticker_and_a_bar_written_since_is_kept(sq):
    s, _v = sq
    damaged(sq, "AAA", "BBB")
    run()
    fixed = everything(s)
    spoil(s, "AAA", "60", ts(9, 30), v=777)                       # another repair, after it
    out = vc.undo(["aaa"])
    assert out == {"tickers": ["AAA"], "restored": 1, "kept": 1}
    assert stored(s, "AAA", "60")[ts(9, 30)][4] == 777 and stored(s, "AAA", "5")[TEN][3] == 1.5
    assert [r for r in everything(s) if r[0] == "BBB"] == [r for r in fixed if r[0] == "BBB"]


def test_a_bar_that_changed_while_it_was_judged_is_not_written(sq, monkeypatch):
    s, _v = sq
    damaged(sq, "AAA")
    real = vc.check

    def late(*a):
        got = real(*a)
        spoil(s, "AAA", "60", ts(9, 30), v=777)
        return got
    monkeypatch.setattr(vc, "check", late)
    assert run()["wrong_bars"] == 2
    assert stored(s, "AAA", "60")[ts(9, 30)][4] == 777 and stored(s, "AAA", "5")[TEN][3] != 1.5
    assert s._conn().execute("SELECT tf, wrote IS NULL, undone IS NULL FROM vendor_check_bars ORDER BY tf").fetchall() == [
        ("5", 0, 1), ("60", 1, 0)], "the other is given up"


def test_a_write_that_fails_leaves_neither_row_nor_log(sq, monkeypatch):
    s, _v = sq
    damaged(sq, "AAA")
    was = everything(s)
    monkeypatch.setattr(bars_sqlite, "bump_series_revs", lambda *a, **k: 1 / 0)
    with pytest.raises(ZeroDivisionError):
        run()
    assert everything(s) == was
    assert s._conn().execute("SELECT COUNT(*) FROM vendor_check_bars WHERE wrote IS NULL AND undone IS NULL").fetchone()[0] == 2


def test_by_hand(sq, capsys):
    s, _v = sq
    damaged(sq, "AAA")
    was = everything(s)
    run()
    assert vc._cli(["undo"]) == 2 and everything(s) != was
    assert vc._cli(["undo", "ALL"]) == 0 and everything(s) == was
    assert vc._cli(["resume", "AAA"]) == 0 and vc.left_alone() == set()
    assert vc._cli(["leave", "zzz"]) == 0 and vc.left_alone() == {"ZZZ"}


# ---- the device packs first ---------------------------------------------------------------------------------------

def feed():
    """{(tf, ticker): rows} of the list the worker reads."""
    return {k: json.loads(x) for k, x in kw._parse(R2[FEED_KEY])[1].items()}


def tick(now=AT):
    vc._looked[0] = 0.0
    return vc.tick(lambda: now)


def check_only(night=NIGHT):
    return vc.run(night, clock=lambda: AT, splits=lambda first: set())


def test_nothing_is_written_until_the_packs_hold_it(sq):
    s, _v = sq
    damaged(sq, "AAA")
    was = everything(s)
    check_only()
    assert tick() == 0 and everything(s) == was, "no build yet"
    for other in (b'{"build": "old"}', b'{"tfs": {"5": {}, "60": {}}}', b'{"tfs": []}', b'{"tfs": {"5": {"site_fixes": "x"}}}'):
        R2["ffseed/latest.json"] = other
        assert tick() == 0
    built(at=vc._planned() - 1)
    assert tick() == 0, "a build with an older list"
    R2["ffseed/latest.json"] = b"not json"
    assert tick() == 0 and everything(s) == was
    built()
    assert tick() == 2 and found("AAA") == {} and tick() == 0


def test_one_timeframe_whose_pack_was_not_published_waits(sq):
    s, _v = sq
    damaged(sq, "AAA")
    check_only()
    built("60", "15")
    assert tick() == 1 and found("AAA") == {"5": [TEN]}
    assert tick() == 0 and vc._planned()
    m = json.loads(R2["ffseed/latest.json"])
    m["tfs"]["5"]["site_fixes"] = vc._planned() - 1
    R2["ffseed/latest.json"] = json.dumps(m).encode()
    assert tick() == 0, "its pack holds an older list"
    built()
    assert tick() == 1 and found("AAA") == {}


def test_a_bar_that_has_changed_since_is_listed_no_more(sq):
    s, _v = sq
    damaged(sq, "AAA", "BBB", "CCC")
    want = stored(s, "AAA", "5")
    put(sq, "ZZZ", DAY)
    right = stored(s, "ZZZ", "5")[TEN]
    vc.run(NIGHT, clock=lambda: AT, splits=lambda first: set())
    assert len(feed()) == 6
    spoil(s, "AAA", "5", TEN, c=1.7)                                     # planned, and now a third thing
    spoil(s, "BBB", "5", TEN, **dict(zip("ohlcv", right)))               # planned, and already right
    vc.publish()
    assert {k for k in feed() if k[0] == "5"} == {("5", "BBB"), ("5", "CCC")}
    assert feed()[("5", "BBB")] == [[TEN, list(want[TEN][:4]), list(right)]]
    built()
    assert tick() == 4
    vc.publish()
    assert {k for k in feed() if k[0] == "5"} == {("5", "CCC")}, "AAA and BBB were given up"
    spoil(s, "CCC", "5", TEN, **dict(zip("ohlcv", want[TEN])))           # written, and since put back as it was
    vc.publish()
    assert not [k for k in feed() if k[0] == "5"]
    spoil(s, "CCC", "5", TEN, **dict(zip("ohlcv", right)))
    vc.publish()
    assert [k for k in feed() if k[0] == "5"] == [("5", "CCC")]
    spoil(s, "CCC", "5", TEN, v=1)                                       # written, and changed since
    s.delete_rows("CCC", "60", [ts(9, 30)])                              # written, and gone
    vc.publish()
    assert not [k for k in feed() if k[1] == "CCC"]


def test_a_ticker_left_alone_is_neither_planned_nor_listed(sq):
    s, _v = sq
    damaged(sq, "AAA", "BBB")
    run()                                                                # (both written)
    for sym in ("AAA", "BBB"):
        spoil(s, sym, "60", ts(10, 30), v=5)
    check_only(NIGHT + 1)
    vc.leave(["AAA"])
    vc.publish()
    assert len(feed()[("60", "BBB")]) == 2 and len(feed()[("60", "AAA")]) == 1, "what is written stands"
    with pytest.raises(vc.Skip):
        vc.plan("AAA", NIGHT + 2, {"60": [(ts(9, 30), (ts(9, 30), 1, 1, 1, 1, 1), (2, 2, 2, 2, 2))]})
    n = s._conn().execute("SELECT COUNT(*) FROM vendor_check_bars WHERE ticker='AAA' AND night>?", (NIGHT + 1,)).fetchone()[0]
    assert n == 0


def test_dropping_what_is_planned(sq):
    s, _v = sq
    damaged(sq, "AAA", "BBB", "CCC")
    run(splits={"BBB", "CCC"})                                           # AAA is written
    fixed = [r for r in everything(s) if r[0] == "AAA"]
    check_only(NIGHT + 1)
    assert {k[1] for k in feed()} == {"AAA", "BBB", "CCC"}
    assert vc.drop(["bbb"]) == {"dropped": 2, "published": True} and {k[1] for k in feed()} == {"AAA", "CCC"}
    assert vc._cli(["drop"]) == 2 and vc._cli(["drop", "ALL"]) == 0 and {k[1] for k in feed()} == {"AAA"}
    built()
    was = everything(s)
    assert tick() == 0 and everything(s) == was and [r for r in was if r[0] == "AAA"] == fixed
    assert vc.left_alone() == set() and vc.drop() == {"dropped": 0, "published": True}
    check_only(NIGHT + 4)
    assert {k[1] for k in feed()} == {"AAA", "BBB", "CCC"}, "it may find them again"


def test_a_plan_or_a_drop_that_fails_changes_nothing(sq):
    s, _v = sq
    damaged(sq, "AAA")
    check_only()
    rows = s._conn().execute("SELECT * FROM vendor_check_bars").fetchall()
    assert len(rows) == 2
    with pytest.raises(Exception):
        vc.plan("AAA", object(), vc.check("AAA", END, [0]))
    with pytest.raises(Exception):
        vc._drop("no such column = ?", (1,))
    assert not s._conn().in_transaction
    assert s._conn().execute("SELECT * FROM vendor_check_bars").fetchall() == rows
    built()
    assert tick() == 2


def test_the_packs_own_rules(sq):
    """Its copies of the packs' builder, which bars-api never loads."""
    from api.services import ffseed
    assert vc.SEED_MANIFEST == f"{ffseed.PREFIX}/latest.json"
    half, full = (2026, 11, 27), (2026, 12, 10)
    for d in (half, full):
        for hm in ((4, 0), (9, 25), (9, 30), (12, 59), (13, 0), (15, 55), (16, 0), (19, 55)):
            assert vc._regular(ts(*hm, d)) == ffseed.is_rth_bar(ts(*hm, d)), (d, hm)
    assert [vc._regular(ts(13, 0, d)) for d in (half, full)] == [False, True]


def test_when_they_are_written(sq, monkeypatch):
    s, _v = sq
    damaged(sq, "AAA")
    check_only()
    built()
    was = everything(s)
    assert tick(AT.replace(hour=12)) == 0 and everything(s) == was, "not in the daytime"
    for value in ("dry", "0"):
        monkeypatch.setenv("BARS_VENDOR_CHECK", value)
        assert tick() == 0 and everything(s) == was
    monkeypatch.setenv("BARS_VENDOR_CHECK", "1")
    vc._looked[0] = vc.time.time()
    assert vc.tick(lambda: AT) == 0, "it looked a moment ago"
    vc._looked[0] = vc.time.time() - vc.LOOK_S - 1
    assert vc.tick(lambda: AT) == 2


def test_a_long_check_writes_what_the_packs_hold_meanwhile(sq):
    s, _v = sq
    damaged(sq, "AAA")
    check_only()
    built()
    damaged(sq, "BBB")
    check_only(NIGHT + 1)
    assert found("AAA") == {} and found("BBB") != {}


def test_the_list_for_the_packs(sq):
    s, v = sq
    rows = DAY + [{"t": ts(17, 0), "o": 78, "h": 78, "l": 78, "c": 78, "v": 5000}]
    put(sq, "AAA", rows)
    put(sq, "BBB", rows)
    new = {tf: stored(s, "AAA", tf) for tf in vc.TFS}
    spoil(s, "AAA", "5", TEN, c=77.5, l=77.0)
    spoil(s, "AAA", "5", ts(17, 0), v=9)
    spoil(s, "AAA", "60", ts(9, 30), v=5)
    old = {tf: stored(s, "AAA", tf) for tf in vc.TFS}
    assert run()["wrong_bars"] == 3
    assert feed() == {("5", "AAA"): [[TEN, list(old["5"][TEN][:4]), list(new["5"][TEN])]],
                      ("60", "AAA"): [[ts(9, 30), list(old["60"][ts(9, 30)][:4]), list(new["60"][ts(9, 30)])]]}


def test_a_bar_found_twice_is_listed_from_both(sq):
    s, _v = sq
    put(sq, "AAA", DAY)
    right = stored(s, "AAA", "5")[TEN]
    spoil(s, "AAA", "5", TEN, c=77.5, l=77.0)
    one = stored(s, "AAA", "5")[TEN]
    run()
    spoil(s, "AAA", "5", TEN, c=77.6, l=77.1)
    two = stored(s, "AAA", "5")[TEN]
    run(night=NIGHT + 1)
    assert feed() == {("5", "AAA"): [[TEN, list(one[:4]), list(right)], [TEN, list(two[:4]), list(right)]]}


def test_a_bar_massive_changed_since_is_listed_as_it_now_is(sq):
    s, v = sq
    put(sq, "AAA", DAY)
    right = stored(s, "AAA", "5")[TEN]
    spoil(s, "AAA", "5", TEN, c=77.5, l=77.0)
    one = stored(s, "AAA", "5")[TEN]
    run()
    v["by"]["AAA"][5] = [{**b, "c": b["c"] - 0.05} if b["t"] == TEN else b for b in v["by"]["AAA"][5]]
    run(night=NIGHT + 1)
    now = stored(s, "AAA", "5")[TEN]
    assert now != right and [x for x in feed()[("5", "AAA")] if x[0] == TEN] == [
        [TEN, list(one[:4]), list(now)], [TEN, list(right[:4]), list(now)]]


def test_at_four_in_the_morning_the_rest_wait(sq):
    s, _v = sq
    damaged(sq, "AAA", "BBB")
    check_only()
    built()
    hours = iter([AT, AT, AT + timedelta(hours=6, minutes=1)])
    vc._looked[0] = 0.0
    assert vc.tick(lambda: next(hours)) == 2
    assert found("AAA") == {} and found("BBB") != {} and vc._planned()
    assert tick() == 2 and found("BBB") == {}, "till the next evening"


def test_what_was_planned_and_not_written_is_planned_anew(sq):
    s, v = sq
    damaged(sq, "AAA")
    check_only()
    s.put_bars("AAA", "60", [dict(v["by"]["AAA"][15][0], t=1)])          # (some other bar)
    r = bars_fetch._resample_derived("60", v["by"]["AAA"][15])
    s.put_bars("AAA", "60", [b for b in r if b["t"] == ts(9, 30)])       # put right by something else
    check_only(NIGHT + 1)
    assert list(feed()) == [("5", "AAA")]
    built()
    assert tick() == 1


def test_undo_drops_what_was_planned_and_tells_the_packs(sq):
    s, _v = sq
    damaged(sq, "AAA", "BBB")
    was = everything(s)
    check_only()
    assert {k[1] for k in feed()} == {"AAA", "BBB"}
    assert vc.undo(["aaa"]) == {"tickers": ["AAA"], "restored": 0, "kept": 0}
    assert {k[1] for k in feed()} == {"BBB"}
    vc.undo()
    assert feed() == {}
    built()
    assert tick() == 0 and everything(s) == was and vc.left_alone() == {"AAA", "BBB"}


def test_a_list_that_cannot_be_published_writes_nothing(sq, monkeypatch):
    s, _v = sq
    damaged(sq, "AAA")
    was = everything(s)
    monkeypatch.setattr(data_sync, "put_bytes", lambda *a: False)
    run()
    assert everything(s) == was


def test_a_dry_night_publishes_nothing(sq, monkeypatch):
    damaged(sq, "AAA")
    monkeypatch.setenv("BARS_VENDOR_CHECK", "dry")
    run()
    assert R2 == {}


def test_the_settle_loop_writes_them(sq, monkeypatch):
    import inspect
    body = inspect.getsource(bls._settle_loop)
    assert body.index("_vcheck.run(_ymd_due)") < body.index("_vcheck.tick()")
    tick_line = next(x for x in body.splitlines() if "_vcheck.tick()" in x)
    assert len(tick_line) - len(tick_line.lstrip()) == 12, "every minute, not only after a run"


# ---- the night ---------------------------------------------------------------------------------------------------

def test_when(sq, monkeypatch):
    assert vc.due(AT) == NIGHT and vc.due(AT + timedelta(hours=5)) == NIGHT, "22:00 and 03:00"
    for h in (4, 9, 12, 16, 20):
        assert vc.due(AT.replace(hour=h, minute=0)) is None, h
    for where, key, value in ((bls._settle, "running", True), (bls._settle, "done_ymd", 0), (nf._state, "running", True),
                              (split_auto._status, "running", True)):
        with monkeypatch.context() as m:
            m.setitem(where, key, value)
            assert vc.due(AT) is None, key
    with monkeypatch.context() as m:
        m.setattr(nf, "due", lambda now: NIGHT)
        assert vc.due(AT) is None, "the fill goes first"
    monkeypatch.setenv("BARS_VENDOR_CHECK", "0")
    assert vc.due(AT) is None


def test_the_split_check_goes_first(sq, monkeypatch):
    s, v = sq
    damaged(sq, "AAA", "BBB")
    was = everything(s)
    monkeypatch.setenv("BARS_SPLIT_AUTO", "dry")
    assert vc.due(AT) == NIGHT, "where no split check runs, nothing waits for it"
    monkeypatch.setitem(split_auto._status, "loop", True)
    assert split_auto.due(AT) and vc.due(AT) is None
    monkeypatch.setitem(vc._state, "running", True)
    assert split_auto.pending(AT) and not split_auto.due(AT), "it waits for the ticker at work"
    assert run()["ended"] == "out of time" and v["reads"] == [] and everything(s) == was
    assert split_auto.due(AT)
    split_auto._save({**split_auto._open(split_auto._load(), AT), "done": True})
    assert not split_auto.pending(AT) and vc.due(AT) == NIGHT, "and goes on after it"
    assert split_auto.pending(AT + timedelta(hours=3)) and vc.due(AT + timedelta(hours=3)) is None, "the morning's pass"


def test_never_in_the_daytime_of_any_day(sq):
    saturday = AT + timedelta(days=2)
    assert vc.due(saturday) == NIGHT and vc.due(saturday + timedelta(hours=5)) == NIGHT
    for h in (4, 12, 19):
        assert vc.due(saturday.replace(hour=h)) is None, h


def test_it_rests_between_tickers(sq, monkeypatch):
    damaged(sq, "AAA", "BBB")
    slept, clock = [], iter(range(100))
    monkeypatch.setattr(vc, "REST", 3.0)
    # (2026-12-11) `vc.time` IS the global `time` module: a bare counter also advanced for every OTHER live thread
    # that reads thread_time (bar_stream, memory_probe), and the master deploy gate saw [45, 45, ...]. The fake
    # clock is this thread's; any other thread reads the real one.
    me, real = threading.get_ident(), time.thread_time
    monkeypatch.setattr(vc.time, "thread_time", lambda: next(clock) if threading.get_ident() == me else real())
    monkeypatch.setattr(vc.time, "sleep", slept.append)
    run()
    assert [x for x in slept if x] == [3.0, 3.0]


def test_an_undo_while_it_runs_stops_it(sq, monkeypatch):
    s, _v = sq
    damaged(sq, "AAA", "BBB")
    was = everything(s)
    real = vc.check

    def late(sym, *a):
        got = real(sym, *a)
        vc.leave(["AAA"])
        return got
    monkeypatch.setattr(vc, "check", late)
    run()
    assert [r for r in everything(s) if r[0] == "AAA"] == [r for r in was if r[0] == "AAA"]
    assert [r for r in everything(s) if r[0] == "BBB"] != [r for r in was if r[0] == "BBB"]


def test_one_ticker_cannot_go_past_tonights_share(sq, monkeypatch):
    s, _v = sq
    damaged(sq, "AAA")
    was = everything(s)
    monkeypatch.setattr(vc, "MAX_ROWS", 1)
    out = run()
    assert out["wrong_bars"] == 1 and out["skipped"] == {"the rest another night": 1}
    assert len(set(everything(s)) - set(was)) == 1 and vc.due(AT) is None
    assert "AAA" not in vc._load()["checked"]["on"], "so it comes first the next night"
    run(night=NIGHT + 1)
    assert found("AAA") == {}


def test_once_a_night_and_again_the_next(sq):
    put(sq, "XYZ", DAY)
    run()
    assert vc.due(AT) is None
    bls._settle["done_ymd"] = NIGHT + 1
    assert vc._order(vc._open(NIGHT + 1), NIGHT + 1, ts(4, 0, D0)) == ["XYZ"]


def test_the_charted_universe_first_then_the_longest_unchecked(sq, monkeypatch):
    for sym in ("AAA", "BBB", "CCC", "DDD"):
        put(sq, sym, DAY)
    monkeypatch.setattr(bls, "_universe", lambda: ["CCC", "DDD"])
    st = vc._open(NIGHT)
    st["checked"]["on"] = {"CCC": NIGHT - 1, "AAA": NIGHT - 2}
    assert vc._order(st, NIGHT, ts(4, 0, D0)) == ["DDD", "CCC", "BBB", "AAA"]


@pytest.mark.parametrize("names, want", [
    ("", ["CCC", "DDD", "AAA", "BBB", "CRD-A"]),
    ("bbb", ["BBB", "CCC", "DDD", "AAA", "CRD-A"]),
    (" CRD.A,DDD  AAA ZZZ", ["DDD", "AAA", "CRD-A", "CCC", "BBB"]),       # (the charted one among them first; ZZZ is none of ours)
])
def test_the_named_ones_before_all_every_night(sq, monkeypatch, names, want):
    for sym in ("AAA", "BBB", "CCC", "DDD", "CRD-A"):
        put(sq, sym, DAY)
    monkeypatch.setattr(bls, "_universe", lambda: ["CCC", "DDD"])
    monkeypatch.setenv("BARS_VENDOR_CHECK_FIRST", names)
    st = vc._open(NIGHT)
    assert vc._order(st, NIGHT, ts(4, 0, D0)) == want
    st["checked"]["on"] = {"AAA": NIGHT - 1, "DDD": NIGHT}
    assert vc._order(st, NIGHT, ts(4, 0, D0)) == [s for s in {"": ["CCC", "BBB", "CRD-A", "AAA"], "bbb": [
        "BBB", "CCC", "CRD-A", "AAA"]}.get(names, ["CRD-A", "AAA", "CCC", "BBB"])], "once a night"


@pytest.mark.parametrize("names, said", [("AAA, CRD.A", None), ("", None), ("AAA, SPYY crd/a", "CRD/A, SPYY")])
def test_a_name_that_is_none_of_ours_is_said(sq, monkeypatch, caplog, names, said):
    for sym in ("AAA", "CRD-A"):
        put(sq, sym, DAY)
    monkeypatch.setenv("BARS_VENDOR_CHECK_FIRST", names)
    st = vc._open(NIGHT)
    st["checked"]["on"] = {"AAA": NIGHT}                           # (checked tonight already is one of ours all the same)
    with caplog.at_level("WARNING"):
        vc._order(st, NIGHT, ts(4, 0, D0))
    assert [r.getMessage().split(": ")[-1] for r in caplog.records] == ([said] if said else [])


def test_tonights_share(sq, monkeypatch):
    s, v = sq
    damaged(sq, "AAA", "BBB", "CCC")
    monkeypatch.setattr(vc, "MAX_CALLS", 3)
    assert run()["ended"] == "tonight's share is spent"
    assert [r[0] for r in v["reads"]] == ["AAA", "AAA", "BBB", "BBB"] and vc.due(AT) is None
    v["reads"].clear()
    monkeypatch.setattr(vc, "MAX_CALLS", 100)
    monkeypatch.setattr(vc, "MAX_ROWS", 1)
    run(night=NIGHT + 1)
    assert {r[0] for r in v["reads"]} == {"CCC"}, "the next night starts with the one not reached"


def test_a_read_that_fails_concludes_nothing_and_is_asked_again(sq):
    s, v = sq
    damaged(sq, "AAA", "BBB")
    v["fail"].add("AAA")
    was = [r for r in everything(s) if r[0] == "AAA"]
    assert run()["skipped"] == {"failed": 1}
    assert [r for r in everything(s) if r[0] == "AAA"] == was
    assert "AAA" not in vc._load()["checked"]["on"] and "BBB" in vc._load()["checked"]["on"]


def test_errors_in_a_row_stop_it_and_it_gives_up(sq, monkeypatch):
    s, v = sq
    names = [f"T{i:02d}" for i in range(14)]
    for sym in names:
        put(sq, sym, five(D1))
    v["fail"].update(names)
    for _ in range(vc.MAX_ATTEMPTS):
        assert vc.due(AT) == NIGHT
        v["reads"].clear()
        assert run()["ended"] == "breaker" and len(v["reads"]) == vc.BREAKER
    assert vc.due(AT) is None
    monkeypatch.setattr(vc, "RETRY_S", 1800.0)
    monkeypatch.setattr(vc, "MAX_ATTEMPTS", 99)
    assert vc.due(AT) is None, "not at once"


def test_errors_far_apart_do_not_stop_it_and_the_rest_are_not_read_twice(sq):
    s, v = sq
    names = [f"T{i:02d}" for i in range(30)]
    for sym in names:
        put(sq, sym, five(D1))
    v["fail"].update(names[::2])
    out = run()
    assert out["ended"] == "done" and out["skipped"] == {"failed": 15}
    v["reads"].clear()
    v["fail"].clear()
    vc._save({**vc._load(), "done": False})
    run()
    assert sorted(r[0] for r in v["reads"]) == names[::2]


def test_an_unread_split_list_checks_nothing(sq):
    s, v = sq
    damaged(sq, "AAA")
    out = vc.run(NIGHT, clock=lambda: AT, splits=lambda first: None)
    assert out["ended"] == "no split list" and v["reads"] == [] and vc.due(AT) == NIGHT


def test_the_split_list_is_read_for_the_whole_span(sq):
    asked: list = []
    vc.run(NIGHT, clock=lambda: AT, splits=lambda first: asked.append(first) or set())
    assert asked[0] <= date(2026, 12, 10) - timedelta(days=vc.SPAN_DAYS - 1)


def test_the_morning_cuts_it_and_it_goes_on_later(sq):
    damaged(sq, "AAA")
    for _ in range(vc.MAX_ATTEMPTS + 1):
        assert run(now=AT.replace(hour=12))["ended"] == "out of time"
    assert vc.due(AT) == NIGHT, "a cut is not a failed attempt"


def test_the_settle_loop_runs_it_and_the_status_says_so(sq, monkeypatch):
    ran: list = []

    class Stop(BaseException):
        pass
    naps = iter([None])

    def nap(_s):
        try:
            next(naps)
        except StopIteration:
            raise Stop from None
    monkeypatch.setattr(bls.time, "sleep", nap)
    monkeypatch.setattr(bls, "_settle_due", lambda now: False)
    monkeypatch.setattr(bls, "resume_cut_pass", lambda now: None)
    monkeypatch.setattr(bls, "_halfday_backfill_due", lambda now: False)
    monkeypatch.setattr(nf, "due", lambda now: None)
    monkeypatch.setattr(vc, "due", lambda now: NIGHT)
    monkeypatch.setattr(vc, "run", ran.append)
    with pytest.raises(Stop):
        bls._settle_loop()
    assert ran == [NIGHT]
    monkeypatch.undo()
    json.dumps(bls.status()["vendor_check"])


def test_read_proven_asks_for_the_minutes_it_is_told(monkeypatch):
    asked: list = []

    class Client:
        _api_key = "k"

        def _get(self, url):
            asked.append(url)
            return {"status": "OK", "results": [{"t": (ts(9, 30) + 900 * i) * 1000, "o": 1, "h": 2, "l": 1, "c": 2, "v": 5}
                                                for i in (len(asked) - 1,)],
                    **({"next_url": "https://x/next"} if len(asked) == 1 else {})}
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: Client())
    taken: list = []
    got = nf.read_proven("AAA", ts(9, 30), END, minutes=15, take=lambda: taken.append(1))
    assert "/range/15/minute/" in asked[0] and len(got) == 2 and len(taken) == 2, "one token a page"
    asked.clear()
    nf.read_proven("AAA", ts(9, 30), END)
    assert "/range/5/minute/" in asked[0]
