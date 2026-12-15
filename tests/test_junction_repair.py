"""Junction repair (2026-11-30, review of #3422): base tiers (1m/5m) from the vendor's ADJUSTED bar, field by field;
a spike-repaired side moves only by a listed split factor; the APH shape (a raw OPEN) is fixed; a close mismatch is
refused; 15/30/60 are RE-DERIVED from the repaired 5m; the undo restores and leaves a row changed since; only an
approved digest is written. Synthetic; invented prices."""
from __future__ import annotations

import random

import pytest

from api.services import bars_fetch
from api.services import bars_sqlite as bs
from api.services import junction_repair as jr
from tests.test_intraday_split_heal_basis import _grid, _sessions, _truth, store  # noqa: F401

FACTORS = [8.0, 0.125, 10.0, 0.1, 2.0, 0.5]
I_RAWH, J_MISMATCH, K_SPIKE, M_APH = 100, 200, 300, 150


@pytest.fixture
def series(store, monkeypatch):
    import api.services.bars_api_roles as roles
    monkeypatch.setattr(roles, "leader_only", lambda *a, **k: None)
    days = _sessions(6)
    truth = _truth(random.Random(3), _grid("5", days))
    vend = {b["t"]: dict(b) for b in truth}
    stored = [dict(b) for b in truth]
    stored[I_RAWH]["h"] = truth[I_RAWH]["h"] * 8.0                     # SNDK: a raw high on an adjusted bar
    stored[J_MISMATCH]["l"] = truth[J_MISMATCH]["l"] / 10.0            # a raw low, but the close does not match
    stored[J_MISMATCH]["c"] = truth[J_MISMATCH]["c"] * 1.02
    stored[J_MISMATCH]["h"] = max(stored[J_MISMATCH]["h"], stored[J_MISMATCH]["c"])
    stored[K_SPIKE]["l"] = truth[K_SPIKE]["l"] / 10.0                  # a raw low...
    vend[truth[K_SPIKE]["t"]]["h"] = truth[K_SPIKE]["h"] * 1.3         # ...beside a high spike_repair already cut
    m = truth[M_APH]                                                   # APH: a raw OPEN and high, adjusted l/c
    stored[M_APH] = dict(m, o=m["o"] * 2.0, h=max(m["o"], m["c"]) * 2.0 * 1.001)
    bs.put_bars("JNC", "5", stored)
    from api.services import spike_repair
    spike_repair.record_keys("JNC", "5", [truth[K_SPIKE]["t"]], 1.0)
    vendor = lambda sym, tf, d: {t: b for t, b in vend.items() if jr._day(t) == d}
    one = lambda s: jr.plan_symbol(s, vendor=vendor, factors=FACTORS, tfs=("5",))
    return truth, vend, one


def _row(t, tf="5"):
    return {r[0]: r for r in bs.get_bars("JNC", tf, 10 ** 6)}[t]


def test_fields_are_replaced_by_the_vendor_one_by_one_and_a_mismatch_refused(series):
    truth, vend, one = series
    p = one("JNC")
    e = p["tfs"]["5"]
    assert sorted(r[0] for r in e["rows"]) == sorted(truth[x]["t"] for x in (I_RAWH, K_SPIKE, M_APH))
    assert p["refused"] == [f"5:{truth[J_MISMATCH]['t']}:close-mismatch"]
    jr.apply_series("JNC", "5", e)
    a = _row(truth[I_RAWH]["t"])
    px = bars_fetch._px   # (#5214) the open and low were stored through the door, at the store's grain
    assert a[2] == pytest.approx(truth[I_RAWH]["h"]) and a[1] == px(truth[I_RAWH]["o"]) and a[3] == px(truth[I_RAWH]["l"])
    assert _row(truth[J_MISMATCH]["t"])[3] == px(truth[J_MISMATCH]["l"] / 10.0)   # refused: the stored row, as it was


def test_J1_a_raw_low_beside_a_spike_repaired_high_changes_only_the_low(series):
    truth, vend, one = series
    jr.apply_series("JNC", "5", one("JNC")["tfs"]["5"])
    k = _row(truth[K_SPIKE]["t"])
    assert k[3] == pytest.approx(truth[K_SPIKE]["l"])                  # the low: the vendor's
    assert k[2] == pytest.approx(truth[K_SPIKE]["h"])                  # the repaired high: kept (not the vendor's 1.3x)


def test_J2_the_APH_shape_ends_with_the_vendors_open_high_low(series):
    truth, vend, one = series
    jr.apply_series("JNC", "5", one("JNC")["tfs"]["5"])
    m = _row(truth[M_APH]["t"])
    assert (m[1], m[2], m[3]) == pytest.approx((truth[M_APH]["o"], truth[M_APH]["h"], truth[M_APH]["l"]))


def test_J3_derived_tiers_are_re_derived_from_the_repaired_5m(series):
    truth, vend, one = series
    from api.services import bars_fetch
    stored5 = {r[0]: r for r in bs.get_bars("JNC", "5", 10 ** 6)}
    rows15 = {}
    for t, r in sorted(stored5.items()):
        k = bars_fetch._derived_bucket_start("15", t)
        x = rows15.setdefault(k, {"t": k, "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": 0})
        x["h"], x["l"], x["c"], x["v"] = max(x["h"], r[2]), min(x["l"], r[3]), r[4], x["v"] + r[5]
    bs.put_bars("JNC", "15", list(rows15.values()))
    p = jr.plan_symbol("JNC", vendor=lambda s, tf, d: {t: b for t, b in vend.items() if jr._day(t) == d},
                       factors=FACTORS, tfs=("5", "15"))
    assert p["rederive_days"]
    out = jr.run(["JNC"], [p["digest"]], plan_one=lambda s: p)
    assert any(":derived:" in w for w in out["written"])
    five = {r[0]: r for r in bs.get_bars("JNC", "5", 10 ** 6)}
    for t, r in {r[0]: r for r in bs.get_bars("JNC", "15", 10 ** 6)}.items():
        kids = [x for k, x in five.items() if bars_fetch._derived_bucket_start("15", k) == t]
        if kids:
            assert r[2] == pytest.approx(max(x[2] for x in kids)) and r[3] == pytest.approx(min(x[3] for x in kids))


def test_the_undo_restores_and_leaves_a_row_changed_since(series):
    truth, vend, one = series
    t = truth[I_RAWH]["t"]
    before = _row(t)
    jr.apply_series("JNC", "5", one("JNC")["tfs"]["5"])
    assert jr.undo("JNC", "5")["restored"] == 3
    assert _row(t) == before
    jr.apply_series("JNC", "5", one("JNC")["tfs"]["5"])
    bs.put_bars("JNC", "5", [dict(truth[I_RAWH], h=truth[I_RAWH]["h"] * 1.001)])
    u = jr.undo("JNC", "5")
    assert u["restored"] == 2 and u["skipped"] == 1
    assert _row(t)[2] == pytest.approx(truth[I_RAWH]["h"] * 1.001)


def test_a_row_changed_after_the_plan_is_not_written_and_only_an_approved_digest_is(series):
    truth, vend, one = series
    e = one("JNC")["tfs"]["5"]
    bs._conn().execute("UPDATE ohlcv SET h = h * 1.0001 WHERE ticker='JNC' AND tf='5' AND ts=?", (truth[I_RAWH]["t"],))
    bs._conn().commit()
    assert jr.apply_series("JNC", "5", e)["skipped"] == 1
    assert jr.run(["JNC"], ["0" * 16], plan_one=one)["written"] == []


def _put15_from_stored5():
    from api.services import bars_fetch
    stored5 = {r[0]: r for r in bs.get_bars("JNC", "5", 10 ** 6)}
    rows15 = {}
    for t, r in sorted(stored5.items()):
        k = bars_fetch._derived_bucket_start("15", t)
        x = rows15.setdefault(k, {"t": k, "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": 0})
        x["h"], x["l"], x["c"], x["v"] = max(x["h"], r[2]), min(x["l"], r[3]), r[4], x["v"] + r[5]
    bs.put_bars("JNC", "15", list(rows15.values()))


def test_F1_one_undo_restores_exactly_this_runs_base_and_derived_rows_and_a_later_settle_change_survives(series):
    truth, vend, one = series
    _put15_from_stored5()
    before5 = {r[0]: r for r in bs.get_bars("JNC", "5", 10 ** 6)}
    before15 = {r[0]: r for r in bs.get_bars("JNC", "15", 10 ** 6)}
    vendor = lambda s, tf, d: {t: b for t, b in vend.items() if jr._day(t) == d}
    p = jr.plan_symbol("JNC", vendor=vendor, factors=FACTORS, tfs=("5", "15"))
    jr.run(["JNC"], [p["digest"]], plan_one=lambda s: p)
    after15 = {r[0]: r for r in bs.get_bars("JNC", "15", 10 ** 6)}
    changed15 = [t for t in after15 if after15[t] != before15.get(t)]
    assert changed15
    settle_t = changed15[0]                                             # a settle rewrites one derived row since
    bs.put_bars("JNC", "15", [{"t": settle_t, "o": after15[settle_t][1], "h": after15[settle_t][2] * 1.002,
                               "l": after15[settle_t][3], "c": after15[settle_t][4], "v": after15[settle_t][5]}])
    out = jr.undo_run("JNC")
    assert out["status"] == "reverted" and set(out["by_tf"]) >= {"5", "15"}
    now5 = {r[0]: r for r in bs.get_bars("JNC", "5", 10 ** 6)}
    now15 = {r[0]: r for r in bs.get_bars("JNC", "15", 10 ** 6)}
    assert now5 == before5                                              # the base rows: back exactly
    assert now15[settle_t][2] == pytest.approx(after15[settle_t][2] * 1.002)   # the settle's change: kept
    assert all(now15[t] == before15[t] for t in changed15[1:] if t in before15)


def test_F2_a_day_whose_5m_rows_were_not_applied_is_not_re_derived(series):
    truth, vend, one = series
    _put15_from_stored5()
    vendor = lambda s, tf, d: {t: b for t, b in vend.items() if jr._day(t) == d}
    p = jr.plan_symbol("JNC", vendor=vendor, factors=FACTORS, tfs=("5", "15"))
    calls = []
    out = jr.run(["JNC"], [p["digest"]], plan_one=lambda s: p,
                 apply=lambda sym, tf, e, at: {"status": "raced", "rows": 0},
                 derive=lambda sym, days, at: calls.append(days) or {"written": 0, "deleted": 0})
    planned = {jr._day(r[0]).isoformat() for r in p["tfs"]["5"]["rows"]}
    assert all(not (set(d) & planned) for d in calls)


def test_scope_a_symbol_with_no_listed_split_is_never_touched(series):
    truth, vend, one = series
    vendor = lambda s, tf, d: {t: b for t, b in vend.items() if jr._day(t) == d}
    p = jr.plan_symbol("JNC", vendor=vendor, factors=[], tfs=("5",))
    assert p.get("skipped") == "no-listed-split" and "digest" not in p and p["tfs"] == {}


def test_N2_undo_run_restores_exactly_what_a_normal_run_wrote(series):
    truth, vend, one = series
    _put15_from_stored5()
    before = {tf: {r[0]: r for r in bs.get_bars("JNC", tf, 10 ** 6)} for tf in ("5", "15")}
    vendor = lambda s, tf, d: {t: b for t, b in vend.items() if jr._day(t) == d}
    p = jr.plan_symbol("JNC", vendor=vendor, factors=FACTORS, tfs=("5", "15"))
    jr.run(["JNC"], [p["digest"]], plan_one=lambda s: p)
    assert {tf: {r[0]: r for r in bs.get_bars("JNC", tf, 10 ** 6)} for tf in ("5", "15")} != before
    jr.undo_run("JNC")
    assert {tf: {r[0]: r for r in bs.get_bars("JNC", tf, 10 ** 6)} for tf in ("5", "15")} == before


def test_N1_undoing_an_inserted_derived_row_bumps_with_delete_semantics(series, monkeypatch):
    truth, vend, one = series
    _put15_from_stored5()
    gone = min(r[0] for r in bs.get_bars("JNC", "15", 10 ** 6))
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker='JNC' AND tf='15' AND ts=?", (gone,))   # the run will insert it
    bs._conn().commit()
    vendor = lambda s, tf, d: {t: b for t, b in vend.items() if jr._day(t) == d}
    p = jr.plan_symbol("JNC", vendor=vendor, factors=FACTORS, tfs=("5", "15"))
    p["rederive_days"] = sorted({jr._day(gone).isoformat()} | set(p["rederive_days"]))
    p["digest"] = jr.digest("JNC", p)
    jr.run(["JNC"], [p["digest"]], plan_one=lambda s: p)
    assert gone in {r[0] for r in bs.get_bars("JNC", "15", 10 ** 6)}
    calls = []
    real = bs.bump_series_revs
    monkeypatch.setattr(bs, "bump_series_revs", lambda c, keys, **k: calls.append(k) or real(c, keys, **k))
    jr.undo_run("JNC")
    assert gone not in {r[0] for r in bs.get_bars("JNC", "15", 10 ** 6)}
    assert any(k.get("deleted") and k.get("deleted_from") is not None and k["deleted_from"] <= gone for k in calls)


def test_a_listed_split_with_ratio_0_is_skipped_by_the_junction_factors(monkeypatch):
    from api.services import bars_sanitize as san
    monkeypatch.setattr(san, "_meta_cached", lambda s: {"splits": [("2026-01-01", 0.0), ("2026-02-01", 2.0)]})
    facs = jr._split_factors("ZZZ")
    assert 0.0 not in facs and 2.0 in facs and 0.5 in facs


def test_a_listed_split_with_an_infinite_ratio_is_skipped(monkeypatch):
    from api.services import bars_sanitize as san
    monkeypatch.setattr(san, "_meta_cached", lambda s: {"splits": [("2026-01-01", float("inf")), ("2026-02-01", 2.0)]})
    facs = jr._split_factors("ZZZ")
    assert all(f == f and f not in (float("inf"), 0.0) for f in facs) and 2.0 in facs
