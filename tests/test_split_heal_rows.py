"""The intraday split heal's ROW planner and universe driver (2026-11-29). Synthetic stores; invented prices.

  E3  compounded splits, three eras (x20, x4, adjusted: SSG's shape) all end on the vendor's basis;
  M   a 60/40 mixed day with stream-only rows on BOTH bases: each row scaled by its own factor, an adjusted
      stream-only row never double-scaled;
  I   a raw island between two junctions (SNDK 15m's shape) is scaled, the rows on either side untouched;
  S   a spike-repaired row keeps its own values, scaled (never replaced by the vendor's);
  A   a small factor beside 1 that the daily band cannot separate refuses the series ("ambiguous", small_factor);
  D   derived tiers (5m and 15m judged independently) agree after the heal;
  W   the write is the heal's: history_rev moves, adj_basis stamped, the undo restores; the driver writes only an
      approved digest and skips a plan that changed.
"""
from __future__ import annotations

import random
from datetime import datetime

import pytest

from api.services import bars_fetch
from api.services import bars_sqlite as bs
from api.services import split_heal_driver as drv
from api.services import split_heal_rows as shr
from tests.test_intraday_split_heal_basis import (  # noqa: F401 -- `store` is a fixture used by name
    ET, _grid, _rows, _sessions, _truth, store)


def _day(t):
    return datetime.fromtimestamp(t, ET).date().isoformat()


def _scaled(b, f):
    return {"t": b["t"], "o": b["o"] * f, "h": b["h"] * f, "l": b["l"] * f, "c": b["c"] * f, "v": int(round(b["v"] / f))}


def _daily_band(truth):
    out = {}
    for b in truth:
        d = _day(b["t"])
        h, l = out.get(d, (0.0, 1e18))
        out[d] = (max(h, b["h"]), min(l, b["l"]))
    return out


def _vendor(truth, drop=()):
    by = {b["t"]: b["c"] for b in truth if b["t"] not in drop}
    return lambda frm, to: {t: c for t, c in by.items() if frm <= _day(t) <= to}


def _plan(tk, tf, events, truth, drop=(), daily=None):
    return shr.plan_rows(tk, tf, events, vendor=_vendor(truth, drop),
                         daily=_daily_band(truth) if daily is None else daily, take=lambda: None)


def _apply(tk, tf, p):
    return bs.apply_split_basis(tk, {tf: {"rev": p["rev"], "adj_events": p["adj_events"], "rescale": p["rescale"]}})


def _closes(tk, tf):
    return {r[0]: r[4] for r in _rows(tk, tf)}


#: (#5214) half a tick of the store's price grain: the most a stored price is off the arithmetic that made it
_HALF_TICK = 0.5 * 10 ** -bars_fetch.PRICE_DP


def _on_truth(tk, tf, truth, tol=5e-6, min_scale=None):
    """Every stored close on the vendor's basis. `min_scale`: the smallest factor a stored row was scaled by before
    the heal; the store kept that row at its grain and the heal divides by the factor and rounds again, so such a row
    can be off by up to half a tick / min_scale + half a tick (x0.05: 0.00105), which no relative `tol` absorbs."""
    got = _closes(tk, tf)
    slack = 0.0 if min_scale is None else _HALF_TICK * (1 + 1 / min_scale)
    return all(abs(got[b["t"]] - b["c"]) <= tol * abs(b["c"]) + slack for b in truth)


def test_E3_three_eras_compounded_all_end_on_the_vendors_basis(store):
    days = _sessions(30)
    truth = _truth(random.Random(7), _grid("5", days))
    ex1, ex2 = days[10].isoformat(), days[20].isoformat()
    events = [(ex1, 0.2), (ex2, 0.25)]
    era = lambda d: 0.05 if d < days[5].isoformat() else (0.25 if d < days[15].isoformat() else 1.0)
    bs.put_bars("SSG", "5", [_scaled(b, era(_day(b["t"]))) for b in truth])
    p = _plan("SSG", "5", events, truth)
    assert p["status"] == "ok" and p["ambiguous"] == 0 and p["unjudged"] == 0
    assert set(p["by_factor"]) == {"0.05", "0.25", "1"}
    assert len(p["rescale"]) == 2                                    # one span per raw era
    _apply("SSG", "5", p)
    assert _on_truth("SSG", "5", truth, min_scale=0.05)
    assert bs.series_meta("SSG", "5")["adj_basis"] == p["adj_basis"] is not None


def test_M_a_mixed_day_with_stream_only_rows_on_both_bases(store):
    days = _sessions(12)
    truth = _truth(random.Random(11), _grid("5", days))
    ex = days[8].isoformat()
    mixed = [b for b in truth if _day(b["t"]) == days[6].isoformat()]
    raw_t = {b["t"] for i, b in enumerate(mixed) if i % 5 < 3}      # 60% of the day raw, 40% already adjusted
    stream_only = {b["t"] for i, b in enumerate(mixed) if i % 2}     # half the day's keys the vendor does not hold
    assert raw_t & stream_only and (stream_only - raw_t)              # stream-only rows on BOTH bases
    stored = [_scaled(b, 2.0) if (_day(b["t"]) < days[6].isoformat() or b["t"] in raw_t) else b for b in truth]
    bs.put_bars("MIX", "5", stored)
    p = _plan("MIX", "5", [(ex, 2.0)], truth, drop=stream_only)
    assert p["status"] == "ok" and p["by_judge"]["band"] == len(stream_only)
    _apply("MIX", "5", p)
    assert _on_truth("MIX", "5", truth)                               # nothing double-scaled, nothing left raw


def test_I_a_raw_island_between_two_junctions(store):
    days = _sessions(30)
    truth = _truth(random.Random(5), _grid("15", days))
    lo, hi = days[6].isoformat(), days[18].isoformat()
    stored = [_scaled(b, 8.0) if lo <= _day(b["t"]) < hi else b for b in truth]
    bs.put_bars("ISL", "15", stored)
    p = _plan("ISL", "15", [(days[25].isoformat(), 8.0)], truth)
    assert p["status"] == "ok" and len(p["rescale"]) == 1
    span = p["rescale"][0]
    assert _day(span[0]) == lo and _day(span[1] - 1) < hi and span[2] == 8.0
    _apply("ISL", "15", p)
    assert _on_truth("ISL", "15", truth)


def test_S_a_spike_repaired_row_is_scaled_not_replaced(store):
    days = _sessions(12)
    truth = _truth(random.Random(3), _grid("5", days))
    k = truth[100]["t"]
    stored = [_scaled(b, 2.0) for b in truth if _day(b["t"]) < days[8].isoformat()] + \
             [b for b in truth if _day(b["t"]) >= days[8].isoformat()]
    stored = [dict(b, h=b["h"] * 1.003) if b["t"] == k else b for b in stored]     # its own repaired high
    bs.put_bars("SPK", "5", stored)
    before = {r[0]: r for r in _rows("SPK", "5")}[k]
    p = _plan("SPK", "5", [(days[8].isoformat(), 2.0)], truth)
    _apply("SPK", "5", p)
    after = {r[0]: r for r in _rows("SPK", "5")}[k]
    assert after[2] == pytest.approx(before[2] / 2.0, abs=6e-5)    # its own high, scaled
    assert after[2] != pytest.approx(truth[100]["h"], rel=1e-6)     # not the vendor's value


def test_A_a_small_factor_the_band_cannot_separate_refuses_and_is_listed(store):
    days = _sessions(12)
    truth = _truth(random.Random(9), _grid("5", days))
    bs.put_bars("DIV", "5", [_scaled(b, 1.05) if _day(b["t"]) < days[8].isoformat() else b for b in truth])
    p = _plan("DIV", "5", [(days[8].isoformat(), 1.05)], truth, drop={b["t"] for b in truth})   # all stream-only
    assert p["status"] == "ambiguous" and p["small_factor"] and p["rescale"] == [] and "digest" not in p


def test_D_derived_tiers_agree_after_the_heal(store):
    days = _sessions(20)
    t5 = _truth(random.Random(21), _grid("5", days))
    t15 = [dict(t5[i], h=max(b["h"] for b in t5[i:i + 3]), l=min(b["l"] for b in t5[i:i + 3]), c=t5[i + 2]["c"])
           for i in range(0, len(t5) - 2, 3)]
    lo = days[4].isoformat()
    for tf, tr in (("5", t5), ("15", t15)):
        bs.put_bars("DRV", tf, [_scaled(b, 4.0) if _day(b["t"]) >= lo and _day(b["t"]) < days[15].isoformat() else b
                                for b in tr])
        _apply("DRV", tf, _plan("DRV", tf, [(days[15].isoformat(), 4.0)], tr))
    c5, c15 = _closes("DRV", "5"), _closes("DRV", "15")
    for b in t15:
        assert c15[b["t"]] == pytest.approx(c5[b["t"] + 600], rel=5e-6)   # the 15m close is its last 5m close


def test_W_the_write_is_the_heals_and_the_driver_writes_only_an_approved_digest(store, monkeypatch):
    days = _sessions(12)
    truth = _truth(random.Random(13), _grid("5", days))
    ex = days[8].isoformat()
    raw = [_scaled(b, 2.0) if _day(b["t"]) < days[3].isoformat() else b for b in truth]
    bs.put_bars("DRW", "5", raw)
    monkeypatch.setattr(drv, "_held_tfs", lambda s: ["5"])
    monkeypatch.setattr(drv.bars_api_roles if hasattr(drv, "bars_api_roles") else __import__(
        "api.services.bars_api_roles", fromlist=["x"]), "leader_only", lambda *a, **k: None)
    rows_planner = lambda s, tf, ev, max_rows: _plan(s, tf, ev, truth)
    one = lambda s: drv.plan_symbol(s, events=[(ex, 2.0)], rows_planner=rows_planner)
    planned = drv.plan(symbols=["DRW"], plan_one=one)
    ent = planned["symbols"][0]["tfs"]["5"]
    assert ent["planner"] == "rows" and ent["status"] == "ok" and ent["digest"]
    assert _closes("DRW", "5") == {r[0]: r[4] for r in _rows("DRW", "5")}            # the plan wrote nothing
    h0 = bs.series_meta("DRW", "5")["history_rev"]
    out = drv.run(["DRW"], ["0000000000000000"], plan_one=one)                        # not approved
    assert out["written"] == [] and _closes("DRW", "5")[truth[0]["t"]] == pytest.approx(truth[0]["c"] * 2.0)
    out = drv.run(["DRW"], [ent["digest"]], plan_one=one)
    assert len(out["written"]) == 1 and _on_truth("DRW", "5", truth)
    meta = bs.series_meta("DRW", "5")
    assert meta["history_rev"] != h0 and meta["adj_basis"] == ent["adj_basis"] is not None
    undo = bs.undo_split_basis("DRW", "5")
    assert undo["status"] == "reverted"
    assert _closes("DRW", "5")[truth[0]["t"]] == bars_fetch._px(truth[0]["c"] * 2.0)   # (#5214) the stored pre-image


def test_A2_a_factor_inside_the_vendor_tolerance_of_1_is_ambiguous_even_with_the_vendors_rows(store):
    days = _sessions(12)
    truth = _truth(random.Random(17), _grid("5", days))
    bs.put_bars("TNY", "5", [_scaled(b, 1.008) if _day(b["t"]) < days[8].isoformat() else b for b in truth])
    p = _plan("TNY", "5", [(days[8].isoformat(), 1.008)], truth)
    assert p["status"] == "ambiguous" and p["by_judge"]["band"] == 0 and p["rescale"] == []


def test_U_rows_no_judge_can_place_refuse_the_series_unjudged(store):
    """Stream-only rows outside every band (a bad print stretch): never guessed, the series is refused."""
    days = _sessions(12)
    truth = _truth(random.Random(19), _grid("5", days))
    odd = {b["t"] for b in truth[:40]}
    stored = [_scaled(b, 5.0) if b["t"] in odd else _scaled(b, 2.0) if _day(b["t"]) < days[8].isoformat() else b
              for b in truth]
    bs.put_bars("UNJ", "5", stored)
    p = _plan("UNJ", "5", [(days[8].isoformat(), 2.0)], truth, drop=odd)
    assert p["status"] == "unjudged" and p["unjudged"] == 40 and p["rescale"] == []


def _f1_series(tk, odd_c):
    """A x8 raw stretch whose middle row the vendor lacks and the band cannot place (its close `odd_c(b)`)."""
    days = _sessions(12)
    truth = _truth(random.Random(23), _grid("5", days))
    k = 300
    stored = [_scaled(b, 8.0) if _day(b["t"]) < days[8].isoformat() else b for b in truth]
    stored[k] = dict(stored[k], o=odd_c(truth[k]), h=odd_c(truth[k]), l=odd_c(truth[k]), c=odd_c(truth[k]))
    bs.put_bars(tk, "5", stored)
    return days, truth, k


def test_F1_an_unjudged_row_between_two_x8_neighbours_is_scaled_with_them(store):
    """No vendor row and no daily band for its session: its price continuity with its x8 neighbours places it."""
    days, truth, k = _f1_series("CTX", lambda b: b["c"] * 8.0)
    band = {d: v for d, v in _daily_band(truth).items() if d != _day(truth[k]["t"])}
    p = _plan("CTX", "5", [(days[8].isoformat(), 8.0)], truth, drop={truth[k]["t"]}, daily=band)
    assert p["status"] == "ok" and p["by_context"] == 1 and p["unjudged"] == 0
    assert len(p["rescale"]) == 1                                         # one span through it: never left raw
    _apply("CTX", "5", p)
    assert _closes("CTX", "5")[truth[k]["t"]] == pytest.approx(truth[k]["c"], rel=5e-6)


def test_F1_an_outlier_print_no_factor_makes_continuous_refuses_the_series(store):
    days, truth, k = _f1_series("RFS", lambda b: b["c"] * 8.0 * 1.4)     # outside every band, continuous with nothing
    p = _plan("RFS", "5", [(days[8].isoformat(), 8.0)], truth, drop={truth[k]["t"]})
    assert p["status"] == "unjudged" and p["rescale"] == [] and "digest" not in p


def test_M1_a_contradicted_band_verdict_refuses_never_re_resolved(store):
    days, truth, k = _f1_series("DWN", lambda b: b["c"] * 8.0)
    band = _daily_band(truth)
    c = truth[k]["c"] * 8.0
    band[_day(truth[k]["t"])] = (c * 1.0, c * 0.9)                        # a band that admits only factor 1 for it
    p = _plan("DWN", "5", [(days[8].isoformat(), 8.0)], truth, drop={truth[k]["t"]}, daily=band)
    assert p["band_downgraded"] == 1 and not p.get("by_context") and p["status"] == "unjudged" and p["rescale"] == []


def test_M1_a_correct_squeeze_bar_beside_a_2_to_1_candidate_is_refused_not_halved(store):
    """A real f=1 print at 2x its neighbours (a squeeze), stream-only, before a 2:1 split whose rows are adjusted."""
    days = _sessions(12)
    truth = _truth(random.Random(59), _grid("5", days))
    k = 300
    sq = dict(truth[k], o=truth[k]["c"] * 2, h=truth[k]["c"] * 2, l=truth[k]["c"] * 2, c=truth[k]["c"] * 2)
    bs.put_bars("SQZ", "5", [sq if i == k else b for i, b in enumerate(truth)])
    band = _daily_band(truth)
    band[_day(truth[k]["t"])] = (sq["c"] * 1.05, sq["c"] * 0.95)
    p = _plan("SQZ", "5", [(days[8].isoformat(), 2.0)], [sq if i == k else b for i, b in enumerate(truth)],
              drop={truth[k]["t"]}, daily=band)
    assert p["status"] == "unjudged" and p["rescale"] == []
    assert _closes("SQZ", "5")[truth[k]["t"]] == bars_fetch._px(sq["c"])  # nothing written, never halved (#5214 grain)


def _lone(tk, mult, r=2.0):
    days = _sessions(12)
    truth = _truth(random.Random(61), _grid("5", days))
    d6 = days[6].isoformat()
    sess = {b["t"] for b in truth if _day(b["t"]) == d6}
    k = min(sess)
    stored = [_scaled(b, r) if _day(b["t"]) < days[8].isoformat() else b for b in truth]
    stored = [dict(b, c=b["c"] * mult, h=max(b["h"], b["c"] * mult)) if b["t"] == k else b for b in stored]
    bs.put_bars(tk, "5", stored)
    return _plan(tk, "5", [(days[8].isoformat(), r)], truth, drop=sess)


def test_LoneB_a_lone_band_verdict_must_fit_without_slack_where_candidates_are_under_3x_apart(store):
    assert _lone("LON", 1.0)["status"] == "ok"                             # strictly inside its band: accepted
    p = _lone("LOO", 1.12)                                                 # 2x apart, inside only with slack: refused
    assert p["status"] == "unjudged" and p["band_lone_loose"] >= 1 and p["rescale"] == []
    assert _lone("LOX", 1.12, r=4.0)["status"] == "ok"                     # 4x apart: the slack cannot confuse them


def test_LoneB_a_lone_eth_print_at_0_55_h_on_a_1_0_5_series_is_refused_not_doubled(store):
    """A reverse 1:2 (factor 0.5): a lone stream-only print at 0.55 x the day's high fits f=0.5 only with the slack."""
    days = _sessions(12)
    truth = _truth(random.Random(71), _grid("5", days))
    d6 = days[6].isoformat()
    sess = {b["t"] for b in truth if _day(b["t"]) == d6}
    k = min(sess)
    h = _daily_band(truth)[d6][0]
    stored = [dict(b, o=h * 0.55, h=h * 0.55, l=h * 0.55, c=h * 0.55) if b["t"] == k else b for b in truth]
    bs.put_bars("HLF", "5", stored)
    p = _plan("HLF", "5", [(days[8].isoformat(), 0.5)], truth, drop=sess)
    assert p["status"] == "unjudged" and p["rescale"] == []
    assert _closes("HLF", "5")[k] == pytest.approx(h * 0.55)


def _eth_series(seed, lift):
    from tests.test_intraday_split_heal_basis import _ts
    days = _sessions(12)
    eth = []
    for d in days:
        t = _ts(d, 4, 0)
        while t < _ts(d, 9, 30):
            eth.append(t)
            t += 300
    truth = _truth(random.Random(seed), sorted(eth + _grid("5", days)), step=0.0005)
    d6 = days[6].isoformat()

    def is_pre(b):
        t = datetime.fromtimestamp(b["t"], ET)
        return _day(b["t"]) == d6 and t.hour * 60 + t.minute < 570
    pre6 = {b["t"] for b in truth if is_pre(b)}
    rth6 = [b for b in truth if _day(b["t"]) == d6 and b["t"] not in pre6]
    stored = [_scaled(b, 2.0 * (lift if b["t"] in pre6 else 1.0)) if _day(b["t"]) < days[8].isoformat() else b
              for b in truth]
    return days, truth, d6, pre6, rth6, stored


def test_ETH_band_verdicts_of_a_premarket_run_are_verified_across_it(store):
    """66 stream-only premarket rows, 3% above the RTH-only daily band (loose): verified by price continuity with the
    session's RTH vendor rows across the ETH run, accepted and halved."""
    days, truth, d6, pre6, rth6, stored = _eth_series(67, 1.03)
    bs.put_bars("ETH", "5", stored)
    band = _daily_band(truth)
    band[d6] = (max(b["h"] for b in rth6), min(b["l"] for b in rth6))
    before = _closes("ETH", "5")
    p = _plan("ETH", "5", [(days[8].isoformat(), 2.0)], truth, drop=pre6, daily=band)
    assert len(pre6) == 66 and p["status"] == "ok" and not p.get("band_lone_loose")
    _apply("ETH", "5", p)
    got = _closes("ETH", "5")
    assert all(got[t] == pytest.approx(before[t] / 2.0, rel=5e-6) for t in pre6)


def test_ETH_an_unjudged_premarket_run_is_never_resolved_past_8_rows(store):
    """The same run with NO daily band: unjudged rows resolve only within 8 rows; the rest refuse the series."""
    days, truth, d6, pre6, rth6, stored = _eth_series(73, 1.0)
    bs.put_bars("EUN", "5", stored)
    band = {d: v for d, v in _daily_band(truth).items() if d != d6}
    p = _plan("EUN", "5", [(days[8].isoformat(), 2.0)], truth, drop=pre6, daily=band)
    assert p["status"] == "unjudged" and p["by_context"] == 8 and p["unjudged"] == 58


def test_C1_interleaved_stream_only_old_basis_rows_between_new_basis_vendor_rows_are_scaled(store):
    """SSG 30m's shape: after-hours stream rows at x0.5 alternate with the vendor's rows already adjusted."""
    days = _sessions(12)
    truth = _truth(random.Random(41), _grid("30", days))
    pre = [b for b in truth if _day(b["t"]) < days[8].isoformat()]
    odd = {b["t"] for i, b in enumerate(pre) if i % 2}
    bs.put_bars("ILV", "30", [_scaled(b, 0.5) if b["t"] in odd else b for b in truth])
    p = _plan("ILV", "30", [(days[8].isoformat(), 0.5)], truth, drop=odd)
    assert p["status"] == "ok" and p["by_judge"]["band"] == len(odd) and not p.get("band_downgraded")
    _apply("ILV", "30", p)
    assert _on_truth("ILV", "30", truth)                                  # scaled, not resolved to 1


def test_C2_a_two_week_stream_only_run_with_a_step_inside_is_refused(store):
    """Ten sessions the vendor and the daily do not hold, x8 then x1 inside, between x8 vendor rows: no context
    reaches across a session, so nothing is guessed."""
    days = _sessions(20)
    truth = _truth(random.Random(43), _grid("5", days))
    run = [d.isoformat() for d in days[3:13]]
    stored = [_scaled(b, 8.0) if (_day(b["t"]) < days[8].isoformat() or _day(b["t"]) not in run) and
              _day(b["t"]) < days[16].isoformat() else b for b in truth]
    bs.put_bars("RUN", "5", stored)
    band = {d: v for d, v in _daily_band(truth).items() if d not in run}
    p = _plan("RUN", "5", [(days[16].isoformat(), 8.0)], truth,
              drop={b["t"] for b in truth if _day(b["t"]) in run}, daily=band)
    assert p["status"] == "unjudged" and p["rescale"] == [] and not p.get("by_context")


def test_undo_never_touches_a_row_written_after_the_heal(store):
    days = _sessions(12)
    truth = _truth(random.Random(29), _grid("5", days))
    bs.put_bars("GAP", "5", [_scaled(b, 2.0) if _day(b["t"]) < days[8].isoformat() else b
                             for b in truth if b["t"] != truth[50]["t"]])          # a hole at truth[50]
    _apply("GAP", "5", _plan("GAP", "5", [(days[8].isoformat(), 2.0)], truth))
    bs.put_bars("GAP", "5", [truth[50], dict(truth[60], c=truth[60]["c"] * 1.001)])   # a gap fill + a rewrite
    assert bs.undo_split_basis("GAP", "5")["status"] == "reverted"
    got = _closes("GAP", "5")
    px = bars_fetch._px   # (#5214) every row was written through the door, at the store's grain
    assert got[truth[50]["t"]] == px(truth[50]["c"])                                # the gap row survives
    assert got[truth[60]["t"]] == px(truth[60]["c"] * 1.001)                        # the rewrite survives
    assert got[truth[0]["t"]] == px(truth[0]["c"] * 2.0)                            # the rest restored


def test_W2_a_raced_series_is_replanned_and_retried_once(store, monkeypatch):
    days = _sessions(12)
    truth = _truth(random.Random(31), _grid("5", days))
    bs.put_bars("RCE", "5", [_scaled(b, 2.0) if _day(b["t"]) < days[3].isoformat() else b for b in truth])
    monkeypatch.setattr(drv, "_held_tfs", lambda s: ["5"])
    import api.services.bars_api_roles as roles
    monkeypatch.setattr(roles, "leader_only", lambda *a, **k: None)
    one = lambda s: drv.plan_symbol(s, events=[(days[8].isoformat(), 2.0)],
                                    rows_planner=lambda s2, tf, ev, max_rows: _plan(s2, tf, ev, truth))
    dig = one("RCE")["tfs"]["5"]["digest"]
    calls = []

    def racing(sym, plans):
        calls.append(1)
        if len(calls) == 1:                          # a tail write lands between the plan and the write
            bs.put_bars("RCE", "5", [dict(truth[-1], c=truth[-1]["c"] * 1.0001)])
        return bs.apply_split_basis(sym, plans)
    out = drv.run(["RCE"], [dig], plan_one=one, apply=racing)
    assert len(calls) == 2 and len(out["written"]) == 1 and _on_truth("RCE", "5", truth[:-1])


def test_P_a_symbol_with_a_split_not_yet_executed_is_split_pending_never_planned(store, monkeypatch):
    days = _sessions(12)
    truth = _truth(random.Random(37), _grid("5", days))
    bs.put_bars("PND", "5", truth)
    monkeypatch.setattr(drv, "_held_tfs", lambda s: ["5"])
    p = drv.plan_symbol("PND", events=[(days[4].isoformat(), 2.0), (days[11].isoformat(), 2.0)], today=days[10])
    assert p["tfs"]["5"]["status"] == "split-pending" and "digest" not in p["tfs"]["5"]


def test_C2_context_reaches_at_most_8_rows_inside_the_session(store):
    """Twenty stream-only rows at a session's start, no band: rows more than 8 from the first vendor row stay unplaced."""
    days = _sessions(12)
    truth = _truth(random.Random(47), _grid("5", days))
    d6 = days[6].isoformat()
    first = [b["t"] for b in truth if _day(b["t"]) == d6][:20]
    bs.put_bars("RCH", "5", [_scaled(b, 2.0) if _day(b["t"]) < days[8].isoformat() else b for b in truth])
    band = {d: v for d, v in _daily_band(truth).items() if d != d6}
    p = _plan("RCH", "5", [(days[8].isoformat(), 2.0)], truth, drop=set(first), daily=band)
    assert p["by_context"] == 8 and p["unjudged"] == 12 and p["status"] == "unjudged"


def test_C2_a_row_continuous_under_two_candidates_is_never_resolved(store):
    """A 1.05 stock dividend: both 1 and 1.05 are continuous within 12%: the row stays unplaced and the series refuses."""
    days = _sessions(12)
    truth = _truth(random.Random(53), _grid("5", days))
    k = 300
    bs.put_bars("TWO", "5", [_scaled(b, 1.05) if _day(b["t"]) < days[8].isoformat() else b for b in truth])
    band = {d: v for d, v in _daily_band(truth).items() if d != _day(truth[k]["t"])}
    p = _plan("TWO", "5", [(days[8].isoformat(), 1.05)], truth, drop={truth[k]["t"]}, daily=band)
    assert p["status"] in ("unjudged", "ambiguous") and not p.get("by_context") and p["rescale"] == []



# ── 2026-12-01: a ZERO-VOLUME row the vendor does not hold never refuses a series (ASTN 1m, WCT 5m, AXG 15m) ──────────
def _zv_series(tk, odd_c, v=0, k=300):
    """A x8 raw stretch whose row k the vendor lacks, with close `odd_c(b)` and volume `v`."""
    days = _sessions(12)
    truth = _truth(random.Random(23), _grid("5", days))
    stored = [_scaled(b, 8.0) if _day(b["t"]) < days[8].isoformat() else b for b in truth]
    stored[k] = dict(stored[k], o=odd_c(truth[k]), h=odd_c(truth[k]), l=odd_c(truth[k]), c=odd_c(truth[k]), v=v)
    bs.put_bars(tk, "5", stored)
    return days, truth, k


def test_Z_an_unplaceable_zero_volume_row_carries_its_spans_factor(store):
    """ASTN 1m 09-09 16:00's shape: a v=0 bar at a price no factor explains, which the vendor lacks."""
    days, truth, k = _zv_series("ZV1", lambda b: b["c"] * 8.0 * 1.4)
    p = _plan("ZV1", "5", [(days[8].isoformat(), 8.0)], truth, drop={truth[k]["t"]})
    assert p["status"] == "ok" and p["unjudged"] == 0 and p["zero_volume_carried"] == 1
    assert len(p["rescale"]) == 1                                         # one span through it: kept, never dropped
    _apply("ZV1", "5", p)
    got = _closes("ZV1", "5")
    assert got[truth[k]["t"]] == pytest.approx(truth[k]["c"] * 1.4, rel=5e-6)   # scaled by its span's x8, kept
    assert all(abs(got[b["t"]] / b["c"] - 1) <= 5e-6 for i, b in enumerate(truth) if i != k)


def test_Z_a_contradicted_band_verdict_on_a_zero_volume_row_carries(store):
    """WCT 5m 09-08 09:20 / AXG 15m 09-09 08:30's shape: the band places the v=0 bar, its vendor neighbours disagree."""
    days, truth, k = _zv_series("ZV2", lambda b: b["c"] * 8.0)
    band = _daily_band(truth)
    c = truth[k]["c"] * 8.0
    band[_day(truth[k]["t"])] = (c * 1.0, c * 0.9)                        # admits only factor 1 for it
    p = _plan("ZV2", "5", [(days[8].isoformat(), 8.0)], truth, drop={truth[k]["t"]}, daily=band)
    assert p["band_downgraded"] == 1 and p["zero_volume_carried"] == 1 and p["status"] == "ok"
    assert p["by_judge"]["carry"] == 1


def test_Z_the_same_row_WITH_volume_still_refuses(store):
    days, truth, k = _zv_series("ZV3", lambda b: b["c"] * 8.0 * 1.4, v=500)
    last = _rows("ZV3", "5")[-1]                                       # another v=0 row in the series (the set is
    bs.put_bars("ZV3", "5", [{"t": last[0], "o": last[1], "h": last[2], "l": last[3], "c": last[4], "v": 0}])  # not empty)
    assert bs._conn().execute("SELECT count(*) FROM ohlcv WHERE ticker='ZV3' AND v=0").fetchone()[0] == 1
    p = _plan("ZV3", "5", [(days[8].isoformat(), 8.0)], truth, drop={truth[k]["t"]})
    assert p["status"] == "unjudged" and p["rescale"] == [] and not p.get("zero_volume_carried")


def test_Z_a_zero_volume_row_the_vendor_HOLDS_still_refuses(store):
    """The vendor's row at the key is evidence: a close it contradicts is not a carry."""
    days, truth, k = _zv_series("ZV4", lambda b: b["c"] * 8.0 * 1.4)
    p = _plan("ZV4", "5", [(days[8].isoformat(), 8.0)], truth)            # the vendor holds every key
    assert p["status"] == "unjudged" and p["rescale"] == [] and not p.get("zero_volume_carried")


def test_Z_a_leading_zero_volume_row_takes_the_first_factor_after_it(store):
    days, truth, k = _zv_series("ZV5", lambda b: b["c"] * 8.0 * 1.4, k=0)
    p = _plan("ZV5", "5", [(days[8].isoformat(), 8.0)], truth, drop={truth[0]["t"]})
    assert p["status"] == "ok" and p["zero_volume_carried"] == 1
    assert p["rescale"][0][0] == truth[0]["t"] and p["rescale"][0][2] == 8.0


def test_Z_the_driver_reports_the_carried_count(store, monkeypatch):
    days, truth, k = _zv_series("ZV6", lambda b: b["c"] * 8.0 * 1.4)
    monkeypatch.setattr(shr, "_default_vendor", lambda tk, tf, f, t: _vendor(truth, {truth[k]["t"]})(f, t))
    monkeypatch.setattr(shr, "_default_daily", lambda tk, lo, hi: _daily_band(truth))
    monkeypatch.setattr(shr, "_default_take", lambda: None)
    out = drv.plan_symbol("ZV6", events=[(days[8].isoformat(), 8.0)])
    assert out["tfs"]["5"]["zero_volume_carried"] == 1 and out["tfs"]["5"]["status"] == "ok"



def test_Z1_leading_pre_split_carries_never_take_the_post_split_factor(store):
    """(review of #3553, Z1) v=0 carries at the very start, BEFORE the first split, whose first resolved row comes
    AFTER that split's session (another era, another factor): carrying it would leave them on the wrong basis beside
    healed rows. They stay unresolved: refused. (Only rows before the LAST split are judged, so two splits.)"""
    days = _sessions(14)
    truth = _truth(random.Random(29), _grid("5", days))
    ex1, ex2 = days[5].isoformat(), days[10].isoformat()
    era = lambda d: 0.1 if d < ex1 else (0.5 if d < ex2 else 1.0)
    stored = [_scaled(b, era(_day(b["t"]))) for b in truth]
    zv = {b["t"] for b in truth if _day(b["t"]) < ex1}                  # the whole first era: v=0 carries
    stored = [dict(b, v=0) if b["t"] in zv else b for b in stored]
    bs.put_bars("ZL1", "5", stored)
    band = {d: v for d, v in _daily_band(truth).items() if d >= ex1}      # no band for the carries' sessions
    p = _plan("ZL1", "5", [(ex1, 0.2), (ex2, 0.5)], truth, drop=zv, daily=band)
    assert p["status"] == "unjudged" and p["rescale"] == [] and not p.get("zero_volume_carried")


def test_Z1_a_carry_never_takes_a_factor_across_an_ex_date_from_behind(store):
    """Two splits: a v=0 carry in the second era whose nearest resolved row before it sits in the first era."""
    days = _sessions(14)
    truth = _truth(random.Random(31), _grid("5", days))
    ex1, ex2 = days[5].isoformat(), days[10].isoformat()
    era = lambda d: 0.1 if d < ex1 else (0.5 if d < ex2 else 1.0)
    stored = [_scaled(b, era(_day(b["t"]))) for b in truth]
    mid = [b["t"] for b in truth if ex1 <= _day(b["t"]) < ex2]
    zv = set(mid)                                                        # the whole middle era: v=0 carries
    stored = [dict(b, v=0) if b["t"] in zv else b for b in stored]
    bs.put_bars("ZL2", "5", stored)
    band = {d: v for d, v in _daily_band(truth).items() if not (ex1 <= d < ex2)}
    # the vendor holds only the first era: the middle era's nearest resolved row before it is era 1 (x0.1)
    p = _plan("ZL2", "5", [(ex1, 0.2), (ex2, 0.5)], truth, drop=zv | {b["t"] for b in truth if _day(b["t"]) >= ex2},
              daily=band)
    assert p["status"] != "ok" and p["rescale"] == []



def test_Z2_a_stale_zero_volume_carry_at_a_key_the_vendor_HOLDS_carries_its_spans_factor(store):
    """AXG 15m 09-09 08:30's shape: a v=0 bar the vendor HOLDS, 12.5% off the vendor's bar under the span's factor (a
    stale carry beside the real bar): it carries the factor (kept, scaled), so the series is no longer refused."""
    days, truth, k = _zv_series("ZV7", lambda b: b["c"] * 8.0 * 1.125)
    band = _daily_band(truth)
    c = truth[k]["c"] * 8.0 * 1.125
    band[_day(truth[k]["t"])] = (c * 1.0, c * 0.95)                      # a band only factor 1 fits: contradicted
    p = _plan("ZV7", "5", [(days[8].isoformat(), 8.0)], truth, daily=band)   # the vendor holds every key
    assert p["status"] == "ok" and p["zero_volume_carried"] == 1 and len(p["rescale"]) == 1
