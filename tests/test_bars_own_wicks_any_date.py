"""The packs' listed bars of any older day in bars-api's own store (2026-12-30): the vendor's bad print of 2026-11-06
10:00 ET, which the pack comparison had brought back. A real bars.db."""
import json
import time

import pytest

from api.services import bars_fetch, bars_live_store as bls, bars_own_wicks as ow, pack_reconcile as pr
from api.services import spike_repair, spike_share
from api.services import bars_night_fill as nf
from tests.test_bars_night_fill import AT, NIGHT, env, everything, five, seed, stored, ts  # noqa: F401 -- fixture
from tests.test_bars_own_wicks import a_list, run, spoil, sq  # noqa: F401 -- fixture

DAY = (2026, 11, 6)
T = ts(10, 0, DAY)
SLOTS = (("5", T), ("15", T), ("30", T))


@pytest.fixture
def old(sq, monkeypatch, tmp_path):  # noqa: F811
    """SPY's 6 November: the print on the low of the 5m, 15m and 30m of 10:00; the 15m and the 30m are listed."""
    sq.put_bars("SPY", "5", five(DAY))
    f15 = bars_fetch._resample_derived("15", five(DAY))
    sq.put_bars("SPY", "15", f15)
    for tf in ("30", "60"):
        sq.put_bars("SPY", tf, bars_fetch._resample_derived(tf, f15))
    was = {tf: stored(sq, "SPY", tf)[t] for tf, t in SLOTS}
    for tf, t in SLOTS:
        spoil(sq, tf, t, l=70.5)
    bad = {tf: stored(sq, "SPY", tf)[t] for tf, t in SLOTS}
    fix = {tf: {"SPY": [[T, list(bad[tf][:4]), list(was[tf][:4])]]} for tf in ("15", "30")}
    a_list(monkeypatch, tmp_path, fix)
    return {"was": was, "bad": bad, "fix": fix}


def keys(sym="SPY"):
    return {tf: got for tf in ("1", "5", "15", "30", "60")
            if (got := spike_repair.repaired_keys(sym, tf, 0, 4_000_000_000))}


def count(out, tf):
    return {k: v for k, v in out["older"][tf].items() if v}


# ---- what is written ----------------------------------------------------------------------------------------------

def test_the_listed_bars_of_an_older_day_are_put_right_and_nothing_else(sq, old):  # noqa: F811
    before = everything(sq)
    out = run()
    now = everything(sq)
    assert [(a[1], a[2]) for a, b in zip(before, now) if a != b] == [("15", T), ("30", T)] and len(before) == len(now)
    for tf in ("15", "30"):
        assert stored(sq, "SPY", tf)[T] == old["was"][tf], tf
        assert count(out, tf) == {"wrong": 1, "written": 1, **({"recorded": 1} if tf == "15" else {})}
    assert stored(sq, "SPY", "5")[T][2] == 70.5, "its 5m holds the print too and is not on the list"
    assert count(out, "5") == count(out, "60") == {} and out["ended"] == "done"
    assert run(NIGHT + 1)["older"]["15"] == dict.fromkeys(ow.OLDER, 0) | {"right": 1}, "the next night finds it right"


def test_a_listed_5m_goes_first_and_is_recorded_too(sq, old, monkeypatch, tmp_path):  # noqa: F811
    a_list(monkeypatch, tmp_path, old["fix"] | {"5": {"SPY": [[T, list(old["bad"]["5"][:4]), list(old["was"]["5"][:4])]]}})
    order = []
    from api.services import bars_vendor_check as vc
    real = vc._swap
    monkeypatch.setattr(vc, "_swap", lambda sym, tf, rows, log=None: order.append(tf) or real(sym, tf, rows, log))
    run()
    assert order == ["5", "15", "30"] and keys() == {"5": {T}, "15": {T}}
    assert {tf: stored(sq, "SPY", tf)[T] for tf in ("5", "15", "30")} == old["was"]


def test_the_volume_stays_unless_the_list_names_one(sq, old, monkeypatch, tmp_path):  # noqa: F811
    fix = json.loads(json.dumps(old["fix"]))
    fix["30"]["SPY"][0][2].append(4321)
    a_list(monkeypatch, tmp_path, fix)
    run()
    assert stored(sq, "SPY", "15")[T][4] == old["bad"]["15"][4] and stored(sq, "SPY", "30")[T] == (*old["was"]["30"][:4], 4321)


def test_a_bar_that_is_not_the_listed_wrong_one_is_left(sq, old, monkeypatch, tmp_path):  # noqa: F811
    was = everything(sq)
    t, wrong, right = old["fix"]["15"]["SPY"][0]
    for i in range(4):
        near = list(wrong)
        near[i] = round(near[i] + 0.0001, 4)
        a_list(monkeypatch, tmp_path, {"15": {"SPY": [[t, near, right]]}})
        out = run()
        assert count(out, "15") == {"other": 1} and everything(sq) == was and keys() == {}, i
    a_list(monkeypatch, tmp_path, {"15": {"SPY": [[t + 60, wrong, right]], "QQQ": [[t, wrong, right]]}})
    assert count(run(), "15") == {"none": 2} and everything(sq) == was and keys() == {}


def test_a_row_without_a_price_is_no_bar(sq, old):  # noqa: F811
    sq._conn().execute("UPDATE ohlcv SET l=NULL WHERE ticker='SPY' AND tf='15' AND ts=?", (T,))
    sq._conn().commit()
    out = run()
    assert count(out, "15") == {"none": 1} and count(out, "30") == {"wrong": 1, "written": 1}


def test_a_bar_a_split_repair_wrote_is_left(sq, old, monkeypatch):  # noqa: F811
    from api.services import bars_regrain
    monkeypatch.setattr(bars_regrain, "_held_keys", lambda c, sym, tf: {T} if (sym, tf) == ("SPY", "15") else set())
    out = run()
    assert count(out, "15") == {"held": 1} and count(out, "30") == {"wrong": 1, "written": 1}
    assert stored(sq, "SPY", "15")[T] == old["bad"]["15"] and keys() == {}


def test_the_last_sessions_are_the_older_rules(sq, old, monkeypatch, tmp_path):  # noqa: F811
    lo = nf.windows(NIGHT)[0][0]
    wrong, right = [1.0, 2.0, 0.5, 1.0], [1.0, 1.5, 0.5, 1.0]
    a_list(monkeypatch, tmp_path, {"15": {"SPY": [[lo - 900, wrong, right], [lo, wrong, right]]}})
    assert ow.older(lo) == {"SPY": [("15", lo - 900, (1.0, 2.0, 0.5, 1.0), (1.0, 1.5, 0.5, 1.0))]}


# ---- it stays right ------------------------------------------------------------------------------------------------

def the_comparison(sq):  # noqa: F811
    """What the pack comparison does when an extended pack's 10:00 hour differs from ours and the vendor, whose 5m has the
    print, agrees with the pack (`_arbitrate_symbols`, a high / low flag)."""
    vendor = [dict(b, l=70.5) if b["t"] == T else b for b in five(DAY)]
    vm = pr._vendor_series(vendor, [])
    span = pr._vendor_span({"tf": "60", "t": T, "pack": "eth"}, vm, pr.HL_FAMILY)
    return pr._correct_bars_api(sq._conn(), "SPY", span, vm, time.time())


def test_the_comparison_brings_an_unrecorded_bar_back(sq, old, monkeypatch):  # noqa: F811
    """The way it came back on 12-23 and 12-25."""
    run()
    spike_repair.forget_keys("SPY", "15", [T])
    assert the_comparison(sq) > 0
    assert stored(sq, "SPY", "15")[T][2] == stored(sq, "SPY", "30")[T][2] == 70.5
    out = run(NIGHT + 1)
    assert (count(out, "15")["written"], count(out, "30")["written"]) == (1, 1), "and the next night it is right again"


def test_the_comparison_leaves_a_recorded_one(sq, old):  # noqa: F811
    run()
    was = everything(sq)
    assert the_comparison(sq) == 0 and everything(sq) == was


def test_so_does_the_derived_bar_rule(sq, old, monkeypatch):  # noqa: F811
    run()
    was = everything(sq)
    monkeypatch.setenv("BARS_DERIVE_RTH_THIN_VOL", "0")
    bars_fetch.rederive_span("SPY", T, T + 1800, how="on")
    assert everything(sq) == was
    spike_repair.forget_keys("SPY", "15", [T])
    bars_fetch.rederive_span("SPY", T, T + 1800, how="on")
    assert stored(sq, "SPY", "15")[T][2] == 70.5, "it would have"


def test_a_listed_bar_that_is_right_now_is_recorded_before_it_can_come_back(sq, old, monkeypatch):  # noqa: F811
    from api.services import intraday_split_heal as ish
    for tf in ("15", "30"):
        spoil(sq, tf, T, l=old["was"][tf][2])
    was = everything(sq)
    monkeypatch.setattr(ish, "_invalidate_served_caches", lambda *a: pytest.fail("no bar changed"))
    out = run()
    assert out["failed"] == 0
    assert count(out, "15") == {"right": 1, "recorded": 1} and count(out, "30") == {"right": 1}
    assert everything(sq) == was and keys() == {"15": {T}}
    assert count(run(NIGHT + 1), "15") == {"right": 1}, "once"


def test_only_a_wick_taken_off_is_recorded(sq, old, monkeypatch, tmp_path):  # noqa: F811
    """Another vendor's bar (another open or close) becomes the listed one; nothing is claimed for the repair."""
    t, wrong, right = old["fix"]["15"]["SPY"][0]
    for new in ([right[0] + 0.01, *right[1:]], [*right[:3], right[3] - 0.01], [right[0], wrong[1] + 0.01, *right[2:]],
                [*right[:2], wrong[2] - 0.01, right[3]]):
        new = [round(x, 4) for x in new]
        spoil(sq, "15", T, **dict(zip("ohlc", wrong)))
        a_list(monkeypatch, tmp_path, {"15": {"SPY": [[t, wrong, new]]}})
        out = run()
        assert count(out, "15") == {"wrong": 1, "written": 1} and keys() == {}
        assert stored(sq, "SPY", "15")[T] == (*new, old["bad"]["15"][4])


def test_first_the_log_then_the_record_then_the_bar(sq, old, monkeypatch, tmp_path):  # noqa: F811
    from api.services import bars_vendor_check as vc
    was, seen = everything(sq), []

    def swap(sym, tf, rows, log=None):
        seen.append((tf, len((tmp_path / ow._LOG_FILE).read_text().splitlines()), keys()))
        raise RuntimeError("the store is busy")
    monkeypatch.setattr(vc, "_swap", swap)
    run()
    assert seen == [("15", 3, {"15": {T}})] and everything(sq) == was
    monkeypatch.setattr(spike_repair, "record_keys", lambda *a: 1 / 0)
    spike_repair.forget_keys("SPY", "15", [T])
    run(NIGHT + 1)
    assert len(seen) == 1, "no record, no bar"


def test_the_served_copies_and_the_browser(sq, old, monkeypatch):  # noqa: F811
    from api.services import intraday_split_heal as ish
    said, rev = [], sq.series_meta("SPY", "15")["history_rev"]
    monkeypatch.setattr(ish, "_invalidate_served_caches", lambda sym, tfs: said.append((sym, list(tfs))))
    run()
    assert said == [("SPY", ["5", "15", "30", "60"])] and sq.series_meta("SPY", "15")["history_rev"] > rev
    run(NIGHT + 1)
    assert len(said) == 1, "nothing written, nothing dropped"


# ---- the lake ------------------------------------------------------------------------------------------------------

@pytest.fixture
def r2(monkeypatch):
    from api.services import bars_api_roles, data_sync
    box = {"up": True}
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: False)
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(data_sync, "get_bytes", lambda k: box.get(k))
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, ct: box["up"] and bool(box.update({k: b}) or True))
    return box


def test_the_day_goes_to_the_lake_with_the_right_bars_once(sq, old, r2):  # noqa: F811
    assert run()["sent"] == [20261106]
    got = spike_share.load_day(20261106, get=r2.get)["tickers"]["SPY"]
    assert got["keys"] == {"15": [T]} and set(got["rows"]) == {"15", "30", "60"}
    for tf in ("15", "30"):
        assert got["rows"][tf] == [[T, *old["was"][tf]]], tf
    assert run(NIGHT + 1)["sent"] == [], "the same record: once"


def test_a_day_that_could_not_be_sent_goes_the_next_night(sq, old, r2):  # noqa: F811
    r2["up"] = False
    out = run()
    assert out["sent"] == [] and out["ended"] == "done" and out["older"]["15"]["written"] == 1
    r2["up"] = True
    assert run(NIGHT + 1)["sent"] == [20261106]


def test_dry_and_a_bar_nobody_recorded_send_nothing(sq, old, r2, monkeypatch, tmp_path):  # noqa: F811
    seed(sq, "QQQ", five(DAY))
    spike_repair.record_keys("QQQ", "15", [T], 1.0)                  # (another pass's record of that day, not sent yet)
    monkeypatch.setenv("BARS_OWN_WICKS", "dry")
    assert run()["sent"] == [] and set(r2) == {"up"}
    monkeypatch.setenv("BARS_OWN_WICKS", "1")
    a_list(monkeypatch, tmp_path, {"30": old["fix"]["30"]})
    assert run()["sent"] == [] and set(r2) == {"up"}


# ---- dry, undo, when -----------------------------------------------------------------------------------------------

def test_dry_counts_by_timeframe_and_writes_nothing(sq, old, monkeypatch, caplog, tmp_path):  # noqa: F811
    monkeypatch.delenv("BARS_OWN_WICKS")
    was = everything(sq)
    with caplog.at_level("WARNING"):
        out = run()
    assert count(out, "15") == {"wrong": 1, "recorded": 1} and count(out, "30") == {"wrong": 1}
    assert everything(sq) == was and keys() == {} and not (tmp_path / ow._LOG_FILE).exists()
    said = [r.getMessage() for r in caplog.records]
    assert [x for x in said if x.startswith("[own-wicks] (dry) LISTED SPY 15m 2026-11-06 10:00 ET: o 78.6 h ")]
    assert "'15': {'wrong': 1, 'right': 0, 'other': 0, 'none': 0, 'held': 0, 'recorded': 1, 'written': 0}" in said[-1]


def test_only_so_many_are_named(sq, old, monkeypatch, caplog):  # noqa: F811
    monkeypatch.setattr(ow, "LOG_BARS", 1)
    with caplog.at_level("WARNING"):
        run()
    assert len([r for r in caplog.records if " LISTED " in r.getMessage()]) == 1


def test_undo_puts_back_the_bars_and_takes_the_record_back(sq, old, r2, monkeypatch):  # noqa: F811
    seed(sq, "QQQ", five(DAY))
    spike_repair.record_keys("QQQ", "15", [T], 1.0)                  # (another pass's record)
    was = everything(sq)
    run()
    assert everything(sq) != was and keys() == {"15": {T}}
    monkeypatch.setenv("BARS_OWN_WICKS", "undo")
    out = run()
    assert out["written"] == 2 and out["older"] == {} and everything(sq) == was
    assert keys() == {} and keys("QQQ") == {"15": {T}}
    assert out["sent"] == [20261106], "the lake is told"
    day = spike_share.load_day(20261106, get=r2.get)
    assert set(day["tickers"]) == {"QQQ"} and day["released"]["SPY"]["rows"]["15"] == [[T, *old["bad"]["15"]]]
    spike_repair.record_keys("SPY", "15", [T], 2.0)                  # (another pass's record, made since)
    assert ow.undo() == 0 and keys() == {"15": {T}}, "once"


def test_undo_leaves_a_record_that_was_there_before(sq, old, monkeypatch):  # noqa: F811
    spike_repair.record_keys("SPY", "15", [T], 1.0)
    assert "recorded" not in count(run(), "15")
    monkeypatch.setenv("BARS_OWN_WICKS", "undo")
    run()
    assert keys() == {"15": {T}} and stored(sq, "SPY", "15")[T] == old["bad"]["15"]


def test_cut_by_the_clock_nothing_is_written_and_it_goes_on_later(sq, old):  # noqa: F811
    was = everything(sq)
    out = run(now=AT.replace(hour=12))
    assert out["ended"] == "out of time" and everything(sq) == was and keys() == {} and ow.due(AT) == NIGHT
    assert run()["ended"] == "done" and ow.due(AT) is None


def test_another_list_is_another_pass_the_same_night(sq, old, monkeypatch, tmp_path):  # noqa: F811
    run()
    assert ow.due(AT) is None
    a_list(monkeypatch, tmp_path, {"15": old["fix"]["15"]})
    assert ow.due(AT) == NIGHT


def test_forgetting_a_key(sq):  # noqa: F811
    spike_repair.record_keys("SPY", "15", [T, T + 900], 1.0)
    spike_repair.record_keys("SPY", "5", [T], 1.0)
    assert spike_repair.forget_keys("spy", "15", [T, T + 1800]) == 1 and spike_repair.forget_keys("SPY", "15", []) == 0
    assert keys() == {"15": {T + 900}, "5": {T}}


def test_the_shipped_list_names_the_print_of_6_november():
    from api.services import ffseed_known_wrong as kw
    fix = kw._load(kw.PATH)["fix"]
    at = {tf: {s: (ow._four(o), n) for s, rows in m.items() for t, o, n in rows if t == T} for tf, m in fix.items()}
    assert len(at["15"]) == 784 and len(at["30"]) == 778
    assert at["15"]["AAPL"] == ((342.97, 343.65, 339.105, 343.2401), [342.97, 343.65, 340.21, 343.2401])
    assert all(ow._wick_off(o, n) for o, n in at["15"].values()) and set(at["30"]) - set(at["15"]) == {"YB"}


def test_the_shipped_5m_of_6_november_fit_their_listed_15m():
    """The 10:00 5m of a listed 15m (made 2026-12-30: `ffseed_known_wrong`): wicks taken off; the right one opens as the
    right 15m does and stays inside it, the wrong one reaches past it. So the 15m made of it cannot hold the print."""
    from api.services import ffseed_known_wrong as kw
    fix = kw._load(kw.PATH)["fix"]
    five, q = ({s: (ow._four(o), ow._four(n)) for s, rows in fix[tf].items() for t, o, n in rows if t == T}
               for tf in ("5", "15"))
    assert len(five) == 645 and set(five) <= set(q)
    assert five["AAPL"] == ((342.97, 343.545, 339.105, 341.825), (342.97, 343.45, 341.71, 341.825))
    for s, (old, new) in five.items():
        (o, h, l, _), (o15, h15, l15, _) = new, q[s][1]
        assert ow._wick_off(old, new) and o == o15 and h <= h15 and l >= l15, s
        assert old[1] > h15 or old[2] < l15, s


def test_the_longer_bars_of_the_shipped_list_fit_the_listed_15m_inside_them():
    """(2026-12-30, the thirteen of #6863's review) A listed 30m or 60m that holds a listed 15m with a wick taken off: right,
    it holds the right 15m and reaches no print of it; wrong, it reached as far as the wrong one. So the pass and the
    packs cannot put a longer bar at a price its own 15m do not have."""
    from api.services import ffseed_known_wrong as kw
    fix = kw._load(kw.PATH)["fix"]
    q = {(s, t): (ow._four(o), ow._four(n)) for s, rows in fix["15"].items() for t, o, n in rows if ow._wick_off(ow._four(o), n)}
    seen = {"30": 0, "60": 0}
    for tf, step in (("30", 1800), ("60", 3600)):
        for s, rows in fix[tf].items():
            for t, old, new in rows:
                if not ow._wick_off(ow._four(old), new):
                    continue                                       # (another kind of entry: SNDK's 60m, a split)
                old, new = ow._four(old), ow._four(new)
                for (o15, n15) in (q[s, k] for k in range(t, t + step, 900) if (s, k) in q):
                    seen[tf] += 1
                    assert old[1] >= o15[1] and old[2] <= o15[2] and new[1] >= n15[1] and new[2] <= n15[2], (s, tf, t)
                    assert not (old[1] == o15[1] > n15[1] and new[1] == old[1]), (s, tf, t, "keeps the high")
                    assert not (old[2] == o15[2] < n15[2] and new[2] == old[2]), (s, tf, t, "keeps the low")
    assert seen["30"] > 780 and seen["60"] >= 20, seen
    assert fix["30"]["SPY"][-1] == [1796659200, [721.53, 724.02, 720.31, 720.3299], [721.53, 722.07, 720.31, 720.3299]]
    assert fix["60"]["META"] == [[1796657400, [649.325, 657.65, 644.385, 653.99], [649.325, 657.65, 648.755, 653.99]]]


def test_a_ticker_that_fails_is_left_and_the_next_one_goes_on(sq, old, monkeypatch, tmp_path):  # noqa: F811
    seed(sq, "AAA", five(DAY))
    spoil(sq, "15", T, "AAA", l=70.5)
    fix = json.loads(json.dumps(old["fix"]))
    fix["15"]["AAA"] = fix["15"]["SPY"]
    a_list(monkeypatch, tmp_path, fix)
    real = bls._stored_rows
    monkeypatch.setattr(bls, "_stored_rows", lambda sym, *a: 1 / 0 if sym == "AAA" else real(sym, *a))
    out = run()
    assert stored(sq, "SPY", "15")[T] == old["was"]["15"] and stored(sq, "AAA", "15")[T][2] == 70.5
    assert out["older"]["15"]["written"] == 1 and out["failed"] == 1
