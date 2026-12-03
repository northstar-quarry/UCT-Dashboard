"""The daily split repair's VENDOR JUDGE (2026-12-01): a raw daily the one detector cannot place a boundary in.

Production, TOPP: a 1:5 reverse split on 2026-11-23 after a halt of 8 sessions (flat v=0 carries 11-11..11-20), and a
reopen 23% away from the split-implied price. `bars_sanitize.unadjusted_splits` saw no traded pair inside its window
and no ratio inside its 15% band, so every pre-split daily row stayed raw (x0.2) and members were served a x5 cliff.
`split_repair_sweep.plan_symbol` now judges each row against the vendor's adjusted close when the detector places
nothing, and `run` writes such a plan ONLY with its digest approved. Synthetic stores; invented prices.
"""
from __future__ import annotations

from datetime import date, timedelta

import pytest

from api.services import bars_split_repair as bsr
from api.services import bars_sqlite as bs
from api.services import split_repair_sweep as srs
from tests.test_intraday_split_heal_basis import store  # noqa: F401 -- fixture


def _days(n, start=date(2026, 9, 1)):
    from api.services import bars_fetch
    out, d = [], start
    while len(out) < n:
        if bars_fetch._is_trading_day_ymd(d):                    # sessions only (Labor Day, Thanksgiving, ...)
            out.append(d)
        d += timedelta(days=1)
    return out


def _truth(days):
    px, out = 0.8, []
    for i, d in enumerate(days):
        c = px * (1 + (0.01 if i % 3 else -0.012))
        out.append({"t": d.isoformat(), "o": px, "h": max(px, c) * 1.01, "l": min(px, c) * 0.99, "c": c,
                    "v": 100000 + i})
        px = c
    return out


def _ymd(t):
    return int(str(t).replace("-", ""))


def _closes(tk):
    return {r[0]: r[4] for r in bs.get_bars(tk, "D", 10 ** 6)}


@pytest.fixture
def leader(monkeypatch):
    import api.services.bars_api_roles as roles
    monkeypatch.setattr(roles, "leader_only", lambda *a, **k: None)


def _topp(tk="TPP", halt=(40, 48), split_i=48, r=0.2, reopen=1.23):
    """TOPP's shape: raw (x r) before the split, a halt of v=0 carries the vendor has no bars for, a reopen that gaps
    `reopen` past the split-implied price, adjusted after."""
    days = _days(60)
    truth = _truth(days)
    for i in range(split_i, len(truth)):                     # the reopen gaps: every post-split bar moves with it
        truth[i] = {**truth[i], **{k: truth[i][k] * reopen for k in ("o", "h", "l", "c")}}
    split = days[split_i].isoformat()
    stored, vendor = [], {}
    for i, b in enumerate(truth):
        if halt[0] <= i < halt[1]:
            carry = stored[-1]["c"]
            stored.append({"t": b["t"], "o": carry, "h": carry, "l": carry, "c": carry, "v": 0})
            continue
        vendor[_ymd(b["t"])] = b["c"]
        stored.append({**b, **{k: b[k] * r for k in ("o", "h", "l", "c")}} if i < split_i else b)
    bs.put_bars(tk, "D", stored, date_tf=True)
    return days, truth, split, (lambda sym, frm, to: dict(vendor))


def test_the_detector_alone_leaves_TOPPs_shape_raw():
    """The defect: the one detector places no boundary (the halt and the 23% reopen)."""
    from api.services import bars_sanitize as san
    days = _days(60)
    truth = _truth(days)
    bars = [{**b, "c": b["c"] * 0.2, "v": (0 if 40 <= i < 48 else b["v"])} for i, b in enumerate(truth[:48])]
    bars += [{**b, "c": b["c"] * 1.23} for b in truth[48:]]
    assert san.unadjusted_splits(bars, [(days[48].isoformat(), 0.2)]) == []


def test_V_a_halted_split_is_judged_against_the_vendor_written_with_its_digest_and_undone(store, leader):
    days, truth, split, vendor = _topp()
    one = lambda s: srs.plan_symbol(s, splits=[(split, 0.2)], vendor=vendor)
    p = one("TPP")
    assert p["status"] == "ok" and p["judge"] == "vendor" and p["digest"]
    assert p["vendor_judge"]["carried"] == 8 and p["vendor_judge"]["refused"] == 0
    before = _closes("TPP")
    out = srs.run(["TPP"], plan_one=one, digests=[p["digest"]])
    assert out["written"] and not out["refused"]
    got = _closes("TPP")
    for i, b in enumerate(truth):
        k = _ymd(b["t"])
        if 40 <= i < 48:                                        # the carries: scaled x5 with their era, kept
            assert got[k] == pytest.approx(before[k] / 0.2, rel=1e-3)
        else:
            assert got[k] == pytest.approx(b["c"], rel=1e-3)
    u = bsr.undo_repair("TPP", "D")
    assert u["status"] == "reverted" and _closes("TPP") == before


def test_V_a_vendor_judged_plan_is_never_written_without_its_digest(store, leader):
    days, truth, split, vendor = _topp()
    one = lambda s: srs.plan_symbol(s, splits=[(split, 0.2)], vendor=vendor)
    before = _closes("TPP")
    assert srs.run(["TPP"], plan_one=one)["refused"] == ["TPP:vendor-judged-unapproved"]      # the nightly shape
    assert srs.run(["TPP"], plan_one=one, digests=["0000000000000000"])["refused"] == ["TPP:vendor-judged-unapproved"]
    assert _closes("TPP") == before


def test_V_digests_gate_a_detector_plan_too_when_given(store, leader):
    days = _days(60)
    truth = _truth(days)
    split = days[30].isoformat()
    bs.put_bars("DET", "D", [{**b, **{k: b[k] * 4 for k in ("o", "h", "l", "c")}} if b["t"] < split else b
                             for b in truth], date_tf=True)
    vendor = lambda sym, frm, to: {_ymd(b["t"]): b["c"] for b in truth}
    one = lambda s: srs.plan_symbol(s, splits=[(split, 4.0)], vendor=vendor)
    p = one("DET")
    assert p["status"] == "ok" and p["judge"] == "detector" and p["digest"]
    before = _closes("DET")
    assert srs.run(["DET"], plan_one=one, digests=["ffffffffffffffff"])["refused"] == ["DET:digest-not-approved"]
    assert _closes("DET") == before
    assert srs.run(["DET"], plan_one=one, digests=[p["digest"]])["written"]


def test_V_a_traded_row_the_vendor_lacks_refuses(store, leader):
    days, truth, split, vendor = _topp()
    v = vendor("TPP", "", "")
    k = _ymd(truth[10]["t"])
    v.pop(k)                                                       # a TRADED row the vendor does not answer for
    p = srs.plan_symbol("TPP", splits=[(split, 0.2)], vendor=lambda *a: dict(v))
    assert p["status"] == "undetected" and p["vendor_judge"]["refused_sample"] == [[k, "vendor-lacks"]]
    assert "digest" not in p


def test_V_a_row_at_no_listed_factor_refuses(store, leader):
    days, truth, split, vendor = _topp()
    k = _ymd(truth[12]["t"])
    v = vendor("TPP", "", "")
    v[k] = v[k] * 0.2 / 0.31                                     # the stored row sits at x0.31 of it: no factor
    p = srs.plan_symbol("TPP", splits=[(split, 0.2)], vendor=lambda *a: dict(v))
    assert p["status"] == "undetected" and [k, "no-factor"] in p["vendor_judge"]["refused_sample"]


def test_V_leading_carries_never_take_a_factor_across_a_split_date(store, leader):
    """Carries at the very start, in an older era than the first traded row the vendor answers for."""
    days = _days(60)
    truth = _truth(days)
    truth = [{**b, **{k: b[k] * 1.23 for k in ("o", "h", "l", "c")}} if i >= 48 else b for i, b in enumerate(truth)]
    first_split, split = days[3].isoformat(), days[48].isoformat()
    stored, vendor = [], {}
    for i, b in enumerate(truth):
        if i < 3:                                              # before the FIRST split: v=0, no vendor bar
            stored.append({**b, "v": 0})
            continue
        vendor[_ymd(b["t"])] = b["c"]
        stored.append({**b, **{k: b[k] * 0.2 for k in ("o", "h", "l", "c")}} if i < 48 else b)
    vendor[_ymd(truth[0]["t"])] = None                           # the vendor's range starts at the first row
    bs.put_bars("LDC", "D", stored, date_tf=True)
    v = {k: c for k, c in vendor.items()}
    p = srs.plan_symbol("LDC", splits=[(first_split, 0.5), (split, 0.2)], vendor=lambda *a: dict(v))
    assert p["status"] == "undetected"
    assert {r[1] for r in p["vendor_judge"]["refused_sample"]} == {"carry"}


def test_V_the_route_and_the_leader_pass_the_digests(monkeypatch):
    import http.server
    import inspect
    import json
    import threading
    import urllib.request
    from api import bars_api_main
    from api.services import bars_api_roles
    src = inspect.getsource(bars_api_main)
    assert "digests: str = Query(default=\"\")" in src and "digests=digs or None" in src
    seen = []
    monkeypatch.setattr(bars_api_roles, "leader_token", lambda: "tok")
    monkeypatch.setattr(srs, "start", lambda syms, limit, digests=None: (seen.append((syms, digests)), {"ok": 1})[1])
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), bars_api_roles._LeaderHandler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        url = f"http://127.0.0.1:{srv.server_address[1]}/internal/split-repair/start?symbols=topp&digests=abc,def"
        req = urllib.request.Request(url, data=b"", method="POST", headers={"X-Bars-Leader-Token": "tok"})
        with urllib.request.urlopen(req, timeout=20) as r:
            assert r.status == 200 and json.loads(r.read()) == {"ok": 1}
        assert seen == [(["TOPP"], ["abc", "def"])]
    finally:
        srv.shutdown()



def _pre_vendor(tk, pre_mult):
    """x4 raw rows judged against the vendor from its first bar on, and OLDER stored rows the vendor never answers for
    (pre-vendor history) at `pre_mult` of the truth."""
    days = _days(60)
    truth = _truth(days)
    truth = [{**b, **{k: b[k] * 1.23 for k in ("o", "h", "l", "c")}} if i >= 48 else b for i, b in enumerate(truth)]
    split = days[48].isoformat()
    stored = [{**b, **{k: b[k] * (pre_mult if i < 10 else 4.0) for k in ("o", "h", "l", "c")}} if i < 48 else b
              for i, b in enumerate(truth)]
    bs.put_bars(tk, "D", stored, date_tf=True)
    vendor = {_ymd(b["t"]): b["c"] for i, b in enumerate(truth) if i >= 10}     # the vendor starts at row 10
    return split, (lambda *a: dict(vendor))


def test_V1_raw_pre_vendor_rows_beside_a_judged_x4_refuse_the_symbol(store, leader):
    """(review of #3558, V1) the judge scales from the vendor's first bar on; raw x4 rows older than it would stay:
    a written x4 jump at the junction. Refused, nothing planned."""
    split, vendor = _pre_vendor("PV1", 4.0)
    p = srs.plan_symbol("PV1", splits=[(split, 4.0)], vendor=vendor)
    assert p["status"] == "unproven-pre-vendor" and p["judge"] == "vendor" and p["pre_vendor_rows"] == 10
    assert all(e["rows"] == 0 for e in p["tfs"].values()) and "digest" not in p


def test_V1_already_adjusted_pre_vendor_rows_are_kept_and_listed(store, leader):
    """Pre-vendor rows ALREADY on the adjusted basis (continuous with the rewritten rows) are kept, as C1 does."""
    split, vendor = _pre_vendor("PV2", 1.0)
    p = srs.plan_symbol("PV2", splits=[(split, 4.0)], vendor=vendor)
    assert p["status"] == "ok" and p["judge"] == "vendor" and p["pre_vendor_kept"] == 10
