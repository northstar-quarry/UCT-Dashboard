"""The daily split repair on bars-api's store (2026-11-30): undo pre-image, vendor proof, visible refusals.

Synthetic stores; invented prices."""

from __future__ import annotations



from datetime import date, timedelta



import pytest



from api.services import bars_split_repair as bsr

from api.services import bars_sqlite as bs

from api.services import split_repair_sweep as srs

from tests.test_intraday_split_heal_basis import store  # noqa: F401 -- fixture





def _days(n, start=date(2026, 6, 1)):

    out, d = [], start

    while len(out) < n:

        if d.weekday() < 5:

            out.append(d)

        d += timedelta(days=1)

    return out





def _truth(days):

    px, out = 80.0, []

    for i, d in enumerate(days):

        c = px * (1 + (0.004 if i % 3 else -0.003))

        out.append({"t": d.isoformat(), "o": px, "h": max(px, c) * 1.002, "l": min(px, c) * 0.998, "c": c,

                    "v": 100000 + i})

        px = c

    return out





def _ymd(t):

    return int(str(t).replace("-", ""))





def _store(tk, rows):

    bs.put_bars(tk, "D", rows, date_tf=True)





def _vendor(truth):

    v = {_ymd(b["t"]): b["c"] for b in truth}

    return lambda sym, frm, to: dict(v)





def _raw(truth, split_iso, r):

    return [dict(b, o=b["o"] * r, h=b["h"] * r, l=b["l"] * r, c=b["c"] * r, v=int(round(b["v"] / r)))

            if b["t"] < split_iso else b for b in truth]





def _closes(tk):

    return {r[0]: r[4] for r in bs.get_bars(tk, "D", 10 ** 6)}





@pytest.fixture

def leader(monkeypatch):

    import api.services.bars_api_roles as roles

    monkeypatch.setattr(roles, "leader_only", lambda *a, **k: None)





def test_ok_a_raw_stretch_is_proven_repaired_and_undone_exactly(store, leader):

    days = _days(120)

    truth = _truth(days)

    split = days[90].isoformat()

    _store("QUAL", _raw(truth, split, 4.0))

    before = _closes("QUAL")

    one = lambda s: srs.plan_symbol(s, splits=[(split, 4.0)], vendor=_vendor(truth))

    p = one("QUAL")

    raw_stored = sum(1 for t, c in _closes("QUAL").items() if t < _ymd(split))

    assert p["status"] == "ok" and p["proof"]["raw_now"] == raw_stored > 80 and p["proof"]["off_after"] == 0

    out = srs.run(["QUAL"], plan_one=one)

    assert out["written"] and not out["refused"]

    got = _closes("QUAL")

    bad = [(b["t"], got.get(_ymd(b["t"])), b["c"]) for b in truth

           if got.get(_ymd(b["t"])) is not None and abs(got[_ymd(b["t"])] / b["c"] - 1) > 2e-6]

    assert not bad, bad[:5]

    # undo: a row rewritten after the repair survives; every other row is back to its exact pre-image

    k = _ymd(truth[5]["t"])

    bs.put_bars("QUAL", "D", [dict(truth[5], c=truth[5]["c"] * 1.001)], date_tf=True)

    u = bsr.undo_repair("QUAL", "D")

    assert u["status"] == "reverted" and u["skipped"] == 1

    after = _closes("QUAL")

    assert after[k] == pytest.approx(truth[5]["c"] * 1.001)

    assert all(after[t] == before[t] for t in before if t != k)





def test_undetected_the_store_is_at_a_split_factor_but_the_detector_sees_no_boundary(store, leader):

    """CRMX's class: the whole stored stretch at x4 with no visible cliff (the split predates the rows). Since

    2026-12-01 the VENDOR JUDGE plans it (every row at exactly x4 of the vendor), but never writes it unapproved."""

    days = _days(60)

    truth = _truth(days)

    _store("CRM", [dict(b, o=b["o"] * 4, h=b["h"] * 4, l=b["l"] * 4, c=b["c"] * 4) for b in truth[:40]] + truth[40:40])

    p = srs.plan_symbol("CRM", splits=[(days[45].isoformat(), 4.0)], vendor=_vendor(truth))

    assert p["status"] == "ok" and p["judge"] == "vendor" and p["proof"]["raw_now"] == len(_closes("CRM")) > 30

    out = srs.run(["CRM"], plan_one=lambda s: p)

    assert out["written"] == [] and out["refused"] == ["CRM:vendor-judged-unapproved"]

    assert [r[1] for r in srs.refusals()] == ["CRM:vendor-judged-unapproved"]       # kept for follow-up





def test_unproven_a_detector_boundary_the_vendor_does_not_share_is_refused(store, leader):

    """A real 4x move (the vendor shows it too): the detector's post-image would disagree with the vendor."""

    days = _days(120)

    truth = _truth(days)

    split = days[90].isoformat()

    moved = [dict(b, o=b["o"] * 4, h=b["h"] * 4, l=b["l"] * 4, c=b["c"] * 4) if b["t"] < split else b for b in truth]

    _store("MOV", moved)

    p = srs.plan_symbol("MOV", splits=[(split, 4.0)], vendor=_vendor(moved))

    assert p["tfs"]["D"]["rows"] > 0 and p["status"] == "unproven"

    before = _closes("MOV")

    srs.run(["MOV"], plan_one=lambda s: p)

    assert _closes("MOV") == before





def test_clean_nothing_to_do_and_a_refused_read_refuses(store, leader):

    days = _days(60)

    truth = _truth(days)

    _store("CLN", truth)

    assert srs.plan_symbol("CLN", splits=[(days[30].isoformat(), 4.0)], vendor=_vendor(truth))["status"] == "clean"



    def boom(*a):

        raise RuntimeError("503")

    _store("VER", _raw(truth, days[30].isoformat(), 4.0))

    assert srs.plan_symbol("VER", splits=[(days[30].isoformat(), 4.0)], vendor=boom)["status"] == "vendor-error"





def test_the_kill_switch_refuses_the_run(store, leader, monkeypatch):

    monkeypatch.setenv("BARS_SPLIT_REPAIR_ENABLED", "0")

    assert srs.run(["X"], plan_one=lambda s: {"sym": s, "status": "ok", "tfs": {}})["refused"]





def test_the_nightly_loop_is_off_by_default(monkeypatch):

    monkeypatch.delenv("BARS_SPLIT_REPAIR_NIGHTLY", raising=False)

    assert srs.nightly_enabled() is False





def _weeks(truth, mult_before=None, split=None):

    """Stored W rows keyed on each week's last session, close = that day's close (x4 before `split` if asked)."""

    out = {}

    for b in truth:

        d = date.fromisoformat(b["t"])

        wk = d - timedelta(days=d.weekday())

        f = mult_before if (mult_before and b["t"] < split) else 1.0

        out[wk] = dict(b, o=b["o"] * f, h=b["h"] * f, l=b["l"] * f, c=b["c"] * f)

    return [dict(v, t=v["t"]) for _k, v in sorted(out.items())]





def test_F1_a_W_plan_the_vendor_contradicts_is_not_written_while_D_is(store, leader):

    days = _days(120)

    truth = _truth(days)

    split = days[90].isoformat()

    _store("WKS", _raw(truth, split, 4.0))

    bs.put_bars("WKS", "W", _weeks(truth, 4.0, split), date_tf=True)

    w_before = {r[0]: r[4] for r in bs.get_bars("WKS", "W", 10 ** 6)}

    raw_weeks = {_ymd(b["t"]) - 4: b["c"] for b in _weeks(truth, 4.0, split)}        # the vendor says: raw (no split)

    one = lambda s: srs.plan_symbol(s, splits=[(split, 4.0)], vendor=_vendor(truth),

                                    vendor_agg=lambda sym, span, f, t: raw_weeks if span == "week" else {})

    p = one("WKS")

    assert p["status"] == "ok" and p["tfs"]["W"].get("status") == "unproven"

    out = srs.run(["WKS"], plan_one=one)

    assert any(w.startswith("WKS:D:") for w in out["written"]) and "WKS:W:unproven" in out["refused"]

    assert {r[0]: r[4] for r in bs.get_bars("WKS", "W", 10 ** 6)} == w_before





def test_F2_the_writer_is_handed_the_proven_plan_and_never_re_plans(store, leader, monkeypatch):

    days = _days(120)

    truth = _truth(days)

    split = days[90].isoformat()

    _store("PRV", _raw(truth, split, 4.0))

    one = lambda s: srs.plan_symbol(s, splits=[(split, 4.0)], vendor=_vendor(truth))

    p = one("PRV")

    monkeypatch.setattr(bsr, "plan_repair", lambda *a, **k: (_ for _ in ()).throw(AssertionError("re-planned")))

    out = srs.run(["PRV"], plan_one=lambda s: p)

    assert out["written"] and out["failed"] == 0





def test_undo_after_apply_restores_every_written_row_exactly(store, leader):

    days = _days(120)

    truth = _truth(days)

    split = days[90].isoformat()

    _store("UND", _raw(truth, split, 4.0))

    before = bs.get_bars("UND", "D", 10 ** 6)

    srs.run(["UND"], plan_one=lambda s: srs.plan_symbol(s, splits=[(split, 4.0)], vendor=_vendor(truth)))

    assert bs.get_bars("UND", "D", 10 ** 6) != before

    u = bsr.undo_repair("UND", "D")

    assert u["skipped"] == 0 and u["restored"] > 80

    assert bs.get_bars("UND", "D", 10 ** 6) == before



def test_the_D_proof_covers_the_whole_rewritten_range(store, leader):
    """A raw stretch far older than the split window: the vendor read starts at the first rewritten row, and every
    rewritten row is compared; a vendor that only answers near the split leaves it unproven."""
    days = _days(300)
    truth = _truth(days)
    split = days[280].isoformat()
    _store("DEP", _raw(truth, split, 4.0))
    seen = {}

    def vendor(sym, frm, to):
        seen["frm"] = frm
        return {_ymd(b["t"]): b["c"] for b in truth}
    p = srs.plan_symbol("DEP", splits=[(split, 4.0)], vendor=vendor)
    assert seen["frm"] <= days[0].isoformat() and p["status"] == "ok"
    assert p["proof"]["rewritten_compared"] == p["proof"]["rewritten"] > 250


def test_raw_pre_vendor_rows_refuse_the_whole_symbol(store, leader):
    """Raw rows before the vendor's first bar, rewritten from vendor_first on, would leave a 4x JUMP there: refused."""
    days = _days(900)                                            # ~3.5 years of stored daily
    truth = _truth(days)
    split = days[880].isoformat()
    _store("PRE", _raw(truth, split, 4.0))
    before = _closes("PRE")
    first = _ymd(days[860].isoformat())                          # the vendor's history starts 20 sessions before
    vend = lambda sym, frm, to: {_ymd(b["t"]): b["c"] for b in truth if _ymd(b["t"]) >= first}
    p = srs.plan_symbol("PRE", splits=[(split, 4.0)], vendor=vend)
    assert p["status"] == "unproven-pre-vendor" and p["pre_vendor_rows"] > 800
    assert p["pre_vendor_junction"] == pytest.approx(0.25, rel=0.02)
    srs.run(["PRE"], plan_one=lambda s_: p)
    assert _closes("PRE") == before                                          # nothing written


def test_a_continuous_pre_vendor_junction_keeps_those_rows_and_is_listed(store, leader):
    """Pre-vendor rows already on the adjusted basis (Yahoo/graft history): the junction is continuous, kept."""
    days = _days(900)
    truth = _truth(days)
    split = days[880].isoformat()
    first = _ymd(days[860].isoformat())
    stored = [b if _ymd(b["t"]) < first else (_raw([b], split, 4.0)[0]) for b in truth]   # raw only from vendor_first
    _store("JCT", stored)
    before = _closes("JCT")
    vend = lambda sym, frm, to: {_ymd(b["t"]): b["c"] for b in truth if _ymd(b["t"]) >= first}
    p = srs.plan_symbol("JCT", splits=[(split, 4.0)], vendor=vend)
    assert p["status"] == "ok" and p["pre_vendor_kept"] > 800
    assert p["pre_vendor_junction"] == pytest.approx(1.0, abs=0.02)
    srs.run(["JCT"], plan_one=lambda s_: p)
    after = _closes("JCT")
    assert all(after[t] == before[t] for t in before if t < first)               # kept as stored
    assert all(abs(after[t] / before[t] * 4.0 - 1) < 1e-6 for t in before if first <= t < _ymd(split))


def test_C1_one_holiday_row_in_range_is_ok_and_six_uncovered_are_refused(store, leader):
    days = _days(120)
    truth = _truth(days)
    split = days[100].isoformat()
    _store("HOL", _raw(truth, split, 4.0))
    keys = [_ymd(b["t"]) for b in truth]
    stored = set(_closes("HOL"))
    inner = [k for k in keys[20:60] if k in stored]

    def lacking(n):
        drop = set(inner[:n])
        return lambda sym, frm, to: {_ymd(b["t"]): b["c"] for b in truth if _ymd(b["t"]) not in drop}
    assert srs.plan_symbol("HOL", splits=[(split, 4.0)], vendor=lacking(1))["status"] == "ok"
    assert srs.plan_symbol("HOL", splits=[(split, 4.0)], vendor=lacking(6))["status"] == "unproven-coverage"


def test_a_listed_split_with_ratio_0_is_skipped_not_a_crash(store, leader):
    """30 symbols errored in the universe plan (a vendor split row with ratio 0: NIVF, VCIG, UVXY ...)."""
    days = _days(120)
    truth = _truth(days)
    split = days[90].isoformat()
    _store("ZER", _raw(truth, split, 4.0))
    p = srs.plan_symbol("ZER", splits=[(split, 4.0), (days[50].isoformat(), 0.0)], vendor=_vendor(truth))
    assert p["status"] == "ok" and p["splits"] == [(split, 4.0)]
    assert srs._factors([("2026-01-01", 0), ("2026-02-01", 2.0)]) == [1.0, 2.0]


def test_a_compounded_factor_far_below_1e_8_never_becomes_zero():
    """NIVF lists eleven reverse splits: their product (~1e-10) rounded to 8 decimals was 0.0 (the plan's 30 errors)."""
    splits = [("2026-11-30", 0.01), ("2026-10-23", 0.125), ("2026-10-12", 0.25), ("2026-09-01", 1 / 3),
              ("2026-07-06", 1 / 3), ("2026-03-16", 0.25), ("2026-01-26", 1 / 3), ("2025-12-01", 0.2),
              ("2025-08-04", 0.2), ("2025-05-05", 0.1), ("2025-02-11", 0.05)]
    facs = srs._factors(splits)
    assert min(facs) > 0 and min(facs) < 1e-8


@pytest.mark.parametrize("r", [1.25, 0.85])                  # 5:4 and a reverse: the junction sits INSIDE the 25% band
def test_J1_a_small_factor_raw_pre_vendor_junction_is_refused(store, leader, r):
    days = _days(300)
    truth = _truth(days)
    split = days[280].isoformat()
    _store("SMF", _raw(truth, split, r))
    first = _ymd(days[260].isoformat())
    vend = lambda sym, frm, to: {_ymd(b["t"]): b["c"] for b in truth if _ymd(b["t"]) >= first}
    p = srs.plan_symbol("SMF", splits=[(split, r)], vendor=vend)
    assert p["status"] == "unproven-pre-vendor" and abs(p["pre_vendor_junction"] - 1.0) <= 0.25


def test_J1_factor_between_rule():
    assert srs._factor_between(0.8, [("2026-01-01", 1.25)])           # 1/1.25 = 0.8: at q
    assert srs._factor_between(0.85, [("2026-01-01", 1.1)])           # 1/1.1 = 0.909 lies between 0.85 and 1
    assert not srs._factor_between(1.003, [("2026-01-01", 4.0)])      # continuous, no factor between


def test_W_is_rebuilt_from_the_repaired_daily_a_mixed_split_week_and_a_stale_week_end_on_the_vendors(store, leader):
    from api.services import bars_fetch
    days = _days(120)
    truth = _truth(days)
    split = days[92].isoformat()                                 # a mid-week split: its week mixes the two bases
    raw = _raw(truth, split, 4.0)
    _store("WRB", raw)
    stored_w = [dict(p) for p in bars_fetch._resample_weekly_iso(raw, "WRB")]
    k_stale = len(stored_w) - 3
    stored_w[k_stale] = dict(stored_w[k_stale], c=stored_w[k_stale]["o"], v=int(stored_w[k_stale]["v"]) // 5)
    bs.put_bars("WRB", "W", stored_w, date_tf=True)
    want = {_ymd(p["t"]): p for p in bars_fetch._resample_weekly_iso(truth, "WRB")}
    vweeks = {}
    for k, p in want.items():                                    # the vendor's adjusted week, keyed on its Monday
        from datetime import date as _d
        f = _d(k // 10000, k // 100 % 100, k % 100)
        vweeks[_ymd((f - timedelta(days=f.weekday())).isoformat())] = p["c"]
    one = lambda s: srs.plan_symbol(s, splits=[(split, 4.0)], vendor=_vendor(truth),
                                    vendor_agg=lambda sym, span, a, b: vweeks if span == "week" else {})
    p = one("WRB")
    assert p["status"] == "ok" and p["tfs"]["W"].get("rebuilt") and p["tfs"]["W"].get("status") != "unproven"
    srs.run(["WRB"], plan_one=one)
    got = {r[0]: r for r in bs.get_bars("WRB", "W", 10 ** 6)}
    for k, w in want.items():
        if k in got:
            assert got[k][4] == pytest.approx(w["c"], rel=1e-6), k                    # every week: the vendor's close
    stale_key = _ymd(stored_w[k_stale]["t"])
    assert got[stale_key][5] == want[stale_key]["v"]                                  # the stale week: finalized
    assert bsr.undo_repair("WRB", "W")["restored"] > 0


def test_W_rebuild_skips_a_week_the_daily_does_not_fully_cover():
    from api.services import bars_fetch
    days = _days(40)
    truth = _truth(days)
    rewritten = [dict(b, t=_ymd(b["t"])) for b in truth[:20]]
    stored_d = [dict(b, t=_ymd(b["t"])) for b in truth if b["t"] != truth[7]["t"]]          # a hole in week 2
    held = [dict(p, t=_ymd(p["t"]), c=p["c"] * 1.01) for p in bars_fetch._resample_weekly_iso(truth, "HOL")]
    rows = srs._rebuild_wm("HOL", "W", stored_d, rewritten, None, series={"W": held})
    hole_week = bars_fetch._wm_key_of("W", _ymd(truth[7]["t"]))
    assert rows and hole_week not in {r["t"] for r in rows}


def test_N1_the_forming_week_is_neither_rebuilt_nor_proven(store, leader):
    """The stored daily ends mid-week; the vendor's CURRENT week is 3% off (intraday movement): the completed weeks are
    still rebuilt and written, the forming week is left as stored, and the run reports per-tf status."""
    from api.services import bars_fetch
    days = _days(120)
    while days[-1].weekday() != 2:                                # end on a Wednesday: a forming week
        days = days[:-1]
    truth = _truth(days)
    split = days[90].isoformat()
    raw = _raw(truth, split, 4.0)
    _store("FRM", raw)
    stored_w = [dict(p) for p in bars_fetch._resample_weekly_iso(raw, "FRM")]
    stored_w[-1] = dict(stored_w[-1], c=stored_w[-1]["o"], v=int(stored_w[-1]["v"]) // 3)   # the forming week: partial
    bs.put_bars("FRM", "W", stored_w, date_tf=True)
    want = {_ymd(p["t"]): p for p in bars_fetch._resample_weekly_iso(truth, "FRM")}
    forming = max(want)
    vweeks = {}
    from datetime import date as _d
    for k, p in want.items():
        f = _d(k // 10000, k // 100 % 100, k % 100)
        vweeks[_ymd((f - timedelta(days=f.weekday())).isoformat())] = p["c"] * (1.03 if k == forming else 1.0)
    one = lambda s: srs.plan_symbol(s, splits=[(split, 4.0)], vendor=_vendor(truth),
                                    vendor_agg=lambda sym, span, a, b: vweeks if span == "week" else {})
    p = one("FRM")
    assert p["tfs"]["W"].get("status") != "unproven" and p["tfs"]["W"]["rows"] > 0
    assert forming not in {r["t"] for r in p["plans"]["W"]["rows"]}
    before_forming = {r[0]: r for r in bs.get_bars("FRM", "W", 10 ** 6)}[forming]
    out = srs.run(["FRM"], plan_one=one)
    assert out["by_symbol"]["FRM"]["D"] == "ok" and out["by_symbol"]["FRM"]["W"] == "ok"
    assert {r[0]: r for r in bs.get_bars("FRM", "W", 10 ** 6)}[forming] == before_forming
