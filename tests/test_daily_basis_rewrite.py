"""The split-only D rewrite (api/services/daily_basis_rewrite.py): vendor-proven, digest-gated, undo-logged.

Synthetic stores and a synthetic vendor; invented prices.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch
from api.services import bars_rebuild as R
from api.services import bars_split_repair as bsr
from api.services import bars_sqlite as bs
from api.services import daily_basis_rewrite as dbr
from tests.test_intraday_split_heal_basis import store  # noqa: F401 -- fixture

#: (2026-12-15) both clocks are New York times, said so: `in_session` reads `now.astimezone(ET)`, and a NAIVE datetime is
#: read there as the runner's LOCAL time (11:00 on a UTC runner is 06:00 ET: not in session, and the refusal never fired)
ET = ZoneInfo("America/New_York")
ET_NIGHT = datetime(2026, 12, 1, 22, 0, tzinfo=ET)          # a Tuesday, after the session
ET_SESSION = datetime(2026, 12, 1, 11, 0, tzinfo=ET)
SPIN = 20031101                                    # the rows before it are stored x0.5 (the defect)
VF = 20030910                                      # the vendor's first bar
#: (#5214) the store keeps every price at its grain; a row rescaled from a stored x0.5 row is off by up to half a tick
#: / 0.5 + half a tick, which a relative 1e-6 at $20-$40 does not absorb
GRAIN_SLACK = 0.5 * 10 ** -bars_fetch.PRICE_DP * (1 + 1 / 0.5)


def _days(lo=date(2003, 7, 1), hi=date(2004, 3, 31)):
    out, d = [], lo
    while d <= hi:
        if d.weekday() < 5:
            out.append(int(d.strftime("%Y%m%d")))
        d += timedelta(days=1)
    return out


def _truth():
    px, out = 40.0, {}
    for i, k in enumerate(_days()):
        c = px * (1 + (0.004 if i % 3 else -0.003))
        out[k] = (px, max(px, c) * 1.002, min(px, c) * 0.998, c, 100000 + i)
        px = c
    return out


def _vendor(truth):
    v = {k: r for k, r in truth.items() if k >= VF}
    return lambda sym, frm, to: dict(v)


def _agg(truth):
    daily = [{"t": dbr._iso(k), "o": r[0], "h": r[1], "l": r[2], "c": r[3], "v": r[4]}
             for k, r in sorted(truth.items()) if k >= VF]

    def agg(sym, span, frm, to):
        built = (bars_fetch._resample_weekly_iso if span == "week" else bars_fetch._resample_monthly_iso)(daily, ticker=sym)
        if span == "week":       # the vendor keys a week on its Monday
            return {int((datetime.strptime(b["t"], "%Y-%m-%d") - timedelta(days=4)).strftime("%Y%m%d")): b["c"]
                    for b in built}
        return {int(b["t"].replace("-", "")): b["c"] for b in built}
    return agg


def _put(sym, rows_by_tf):
    for tf, rows in rows_by_tf.items():
        bs.put_bars(sym, tf, [{"t": k, "o": r[0], "h": r[1], "l": r[2], "c": r[3], "v": r[4]}
                              for k, r in sorted(rows.items())], date_tf=False)


def _wm(truth, tf):
    daily = [{"t": dbr._iso(k), "o": r[0], "h": r[1], "l": r[2], "c": r[3], "v": r[4]} for k, r in sorted(truth.items())]
    built = (bars_fetch._resample_weekly_iso if tf == "W" else bars_fetch._resample_monthly_iso)(daily, ticker="X")
    return {int(b["t"].replace("-", "")): (b["o"], b["h"], b["l"], b["c"], b["v"]) for b in built}


def _raw(truth, before=SPIN, f=0.5):
    return {k: ((r[0] * f, r[1] * f, r[2] * f, r[3] * f, r[4]) if k < before else r) for k, r in truth.items()}


def _closes(sym, tf="D"):
    return {r[0]: r[4] for r in bs.get_bars(sym, tf, 10 ** 6)}


@pytest.fixture
def no_rebuild(monkeypatch):
    monkeypatch.setattr(R, "active", lambda t: False)


def _kw(truth):
    return {"vendor": _vendor(truth), "vendor_agg": _agg(truth), "today": "2004-03-31"}


def test_a_raw_span_is_planned_proven_written_once_and_undone(store, no_rebuild):
    truth = _truth()
    _put("SPN", {"D": _raw(truth), "W": _wm(truth, "W"), "M": _wm(truth, "M")})
    before = _closes("SPN")
    p = dbr.plan_symbol("SPN", **_kw(truth))
    assert p["status"] == "ok" and p["proof"]["D"]["off"] == 0
    # (#5214) the factor is measured from the vendor-first close AS STORED, at the grain: off 0.5 by at most half a tick
    # over that close, plus the plan's own 6-decimal rounding (0.500001 here)
    tick = 0.5 * 10 ** -bars_fetch.PRICE_DP
    assert p["pre_vendor"] == "stored-factor"
    assert p["pre_factor"] == pytest.approx(0.5, abs=tick / truth[VF][3] + 0.5e-6)
    out = dbr.start(["SPN"], [p["digest"]], now=ET_NIGHT, **_kw(truth))
    assert out["written"] and not out["refused"]
    got = _closes("SPN")
    # pre-vendor rescaled too: one basis. At the grain: a pre-vendor row is off by the measured factor's own error
    # (relative), its stored half tick / 0.5 and its rewrite's half tick; a vendor row by its half tick
    rel = abs(p["pre_factor"] / 0.5 - 1) + 2e-6
    assert len(got) > 150 and all(abs(got[k] - truth[k][3]) <= rel * truth[k][3] + 3 * tick for k in got)
    again = dbr.plan_symbol("SPN", **_kw(truth))
    assert again["status"] == "clean" and again["counts"] == {"D": 0, "W": 0, "M": 0}
    assert bsr.undo_repair("SPN", "D")["status"] == "reverted"
    assert _closes("SPN") == before


def test_an_unapproved_digest_writes_nothing(store, no_rebuild):
    truth = _truth()
    _put("SPN", {"D": _raw(truth), "W": _wm(truth, "W"), "M": _wm(truth, "M")})
    before = _closes("SPN")
    out = dbr.start(["SPN"], ["0000000000000000"], now=ET_NIGHT, **_kw(truth))
    assert not out["written"] and "digest-not-approved" in out["refused"][0]
    assert _closes("SPN") == before


def test_the_regular_session_refuses(store, no_rebuild):
    truth = _truth()
    _put("SPN", {"D": _raw(truth)})
    p = dbr.plan_symbol("SPN", **_kw(truth))
    out = dbr.start(["SPN"], [p.get("digest")], now=ET_SESSION, **_kw(truth))
    assert "refused" in out and "in-session" in out["refused"]


def test_a_stored_step_at_the_vendors_first_bar_leaves_the_pre_vendor_rows_and_says_so(store, no_rebuild):
    truth = _truth()
    raw = _raw(truth, before=VF, f=0.5)          # the stored series steps x2 INTO the vendor's first bar
    _put("JMP", {"D": raw, "W": _wm(truth, "W"), "M": _wm(truth, "M")})
    p = dbr.plan_symbol("JMP", **_kw(truth))
    assert p["pre_vendor"] == "unproven" and p["pre_step"] == pytest.approx(2.0, rel=0.02)
    assert all(b["t"] >= VF for b in dbr.plan_symbol("JMP", **_kw(truth))["rows"]["D"])


def test_a_rebuilt_ticker_takes_the_rebuilds_pre_vendor_rows_rescaled_to_the_vendor(store, monkeypatch):
    truth = _truth()
    raw = _raw(truth, before=VF, f=0.5)
    _put("RBT", {"D": raw, "W": _wm(truth, "W"), "M": _wm(truth, "M")})
    reb = [{"t": dbr._iso(k), "o": r[0] * 0.9, "h": r[1] * 0.9, "l": r[2] * 0.9, "c": r[3] * 0.9, "v": r[4]}
           for k, r in sorted(truth.items())]   # continuous, on a basis 0.9 x the vendor's
    monkeypatch.setattr(R, "active", lambda t: t == "RBT")
    monkeypatch.setattr(R, "series", lambda t: reb)
    p = dbr.plan_symbol("RBT", **_kw(truth))
    assert p["pre_vendor"] == "rebuild" and p["pre_factor"] == pytest.approx(0.9)
    dbr.start(["RBT"], [p["digest"]], now=ET_NIGHT, **_kw(truth))
    got = _closes("RBT")
    assert len(got) > 150 and all(abs(got[k] - truth[k][3]) < 1e-6 * truth[k][3] + GRAIN_SLACK for k in got)


def test_a_wm_post_image_the_vendor_contradicts_is_unproven_and_not_written(store, no_rebuild):
    truth = _truth()
    _put("WMX", {"D": _raw(truth), "W": _wm(truth, "W"), "M": _wm(truth, "M")})
    bad = _agg({k: (r[0], r[1], r[2], r[3] * 1.3, r[4]) for k, r in truth.items()})
    kw = {**_kw(truth), "vendor_agg": bad}
    p = dbr.plan_symbol("WMX", **kw)
    assert p["status"] == "unproven"
    before = _closes("WMX")
    out = dbr.start(["WMX"], [p["digest"]], now=ET_NIGHT, **kw)
    assert not out["written"] and _closes("WMX") == before


def test_wrong_basis_weekly_rows_are_rebuilt_from_the_rewritten_daily(store, no_rebuild):
    truth = _truth()
    _put("WKB", {"D": _raw(truth), "W": _wm(_raw(truth), "W"), "M": _wm(truth, "M")})
    p = dbr.plan_symbol("WKB", **_kw(truth))
    assert p["status"] == "ok" and p["counts"]["W"] > 0 and p["proof"]["W"]["off"] == 0
    dbr.start(["WKB"], [p["digest"]], now=ET_NIGHT, **_kw(truth))
    want = _wm(truth, "W")
    got = _closes("WKB", "W")
    last = max(want)
    assert all(abs(got[k] - want[k][3]) < 1e-6 * want[k][3] + GRAIN_SLACK for k in want if k != last)


# ── review fixes ────────────────────────────────────────────────────────────
def test_B1_a_symbol_is_all_or_nothing_a_failed_W_restores_the_written_D(store, no_rebuild):
    truth = _truth()
    _put("AON", {"D": _raw(truth), "W": _wm(_raw(truth), "W"), "M": _wm(truth, "M")})
    before = {tf: _closes("AON", tf) for tf in ("D", "W", "M")}
    p = dbr.plan_symbol("AON", **_kw(truth))
    assert p["counts"]["D"] and p["counts"]["W"]

    def repair(sym, tf, **k):
        if tf == "W":
            raise RuntimeError("disk full")
        return bsr.repair_ticker(sym, tf, **k)

    out = dbr.start(["AON"], [p["digest"]], now=ET_NIGHT, repair=repair, **_kw(truth))
    assert out["failed"] == 1 and not out["written"] and "rolled-back:W" in out["refused"][0]
    assert {tf: _closes("AON", tf) for tf in ("D", "W", "M")} == before


def test_B1_a_timeframe_not_applied_in_full_also_rolls_back(store, no_rebuild):
    truth = _truth()
    _put("AON", {"D": _raw(truth), "W": _wm(_raw(truth), "W"), "M": _wm(truth, "M")})
    before = _closes("AON")
    p = dbr.plan_symbol("AON", **_kw(truth))

    def repair(sym, tf, **k):
        if tf == "W":
            return {"applied": False, "written": 0, "skipped": "disabled"}
        return bsr.repair_ticker(sym, tf, **k)

    out = dbr.start(["AON"], [p["digest"]], now=ET_NIGHT, repair=repair, **_kw(truth))
    assert "rolled-back:W:not-applied" in out["refused"][0]
    assert _closes("AON") == before


def test_B2_a_row_off_in_its_high_or_its_volume_is_planned(store, no_rebuild):
    truth = _truth()
    st = dict(truth)
    ks = sorted(k for k in truth if k >= SPIN)
    o, h, l, c, v = st[ks[3]]
    st[ks[3]] = (o, h * 1.05, l, c, v)               # the close agrees, the high does not
    o, h, l, c, v = st[ks[5]]
    st[ks[5]] = (o, h, l, c, int(v * 1.03))          # volume 3% off
    o, h, l, c, v = st[ks[7]]
    st[ks[7]] = (o, h, l, c, int(v * 1.01))          # volume 1% off: within tolerance
    _put("FLD", {"D": st, "W": _wm(truth, "W"), "M": _wm(truth, "M")})
    p = dbr.plan_symbol("FLD", **_kw(truth))
    planned = {b["t"] for b in p["rows"]["D"]}
    assert ks[3] in planned and ks[5] in planned and ks[7] not in planned


def test_N1_todays_row_is_never_planned(store, no_rebuild):
    truth = _truth()
    last = max(truth)
    st = dict(truth)
    o, h, l, c, v = st[last]
    st[last] = (o * 0.9, h * 0.9, l * 0.9, c * 0.9, v)   # the developing session differs from the vendor's snapshot
    _put("TDY", {"D": st, "W": _wm(truth, "W"), "M": _wm(truth, "M")})
    kw = {**_kw(truth), "today": dbr._iso(last)}
    assert last in _closes("TDY")                      # the control: the row IS stored and IS off the vendor's
    p = dbr.plan_symbol("TDY", **kw)
    assert last not in {b["t"] for b in p["rows"]["D"]}
