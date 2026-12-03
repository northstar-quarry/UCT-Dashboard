"""Agency revisions are vintages, not bad data (econ/revisions-vintage, 2026-12-01).

Prod 2026-11 (after #3492): 11 series VALIDATION_FAILED on `mutation:` -- a revision older than the registry window
refused the WHOLE payload, so the series' new periods were blocked behind it every week -- and USCAPUTIL failed its
weekly reconcile twice over: the pull started 2016-01-01 while its 10-year window (counted back from 2026-10) starts
2016-11, and the G.17 annual revision of April 2020 (the COVID collapse, ~19 sigma, already in the prior vintage)
was quarantined.

The rails here:
  * an out-of-window revision sized like an agency revision LANDS as a new vintage (the prior one is kept);
  * no revision, anomalous or not, blocks the payload's NEW periods;
  * the reconcile's start is the oldest period the revision window admits;
  * point in time: a revised value is visible only from the instant it became public (the release it came with,
    or first sight for a reconcile), never earlier; an as-of read before that still shows the prior vintage;
  * an extreme the prior vintage already showed is not re-quarantined by a small revision; an ordinary period
    revised INTO a spike is held on its own.
Run ONLY this file:  python -m pytest -q tests/econ/test_revisions_vintage.py
"""
from __future__ import annotations

import calendar as _cal
import copy
from datetime import date

import pytest

from api.services.econ import currentness as cur
from api.services.econ import ingest, registry
from api.services.econ import scheduler as sch
from api.services.econ import store as st
from api.services.econ import validate as va
from api.services.econ.adapters.fake import FakeAdapter
from api.services.econ.model import FetchResult, RawObs
from tests.econ.test_ingest import CPI_OCT, NOW0, SEP, _no_archive, ents, keyed, months, seeded  # noqa: F401

NOW = 1_790_000_000          # 2026-09-21
T0 = 1_700_000_000


def wobble(n: int) -> dict:
    """A deterministic +-0.05 wiggle so the series' moves have a spread to size a revision against."""
    out, y, m = {}, 2023, 1
    for i in range(n):
        out[f"{y:04d}-{m:02d}-01"] = 0.05 if i % 2 else -0.05
        m += 1
        if m == 13:
            y, m = y + 1, 1
    return out


HIST = months(44, bump=wobble(44))           # 2023-01 .. 2026-08, moves 0.4 / 0.6
MINOR = {"USCPI": {"revision.type": "minor_routine"}}          # window = the newest 3 periods


def value(sym, ps):
    return [h for h in HIST if h[1] == ps][0][3]


# ───────────────────────── ingest: lands, never blocks ─────────────────────────

def test_a_live_release_carrying_an_out_of_window_revision_lands_both(tmp_path, keyed):
    """BEFORE: 'mutation: 1 period(s) outside the minor_routine revision window changed' -> NOTHING written, the
    new September print blocked. AFTER: September lands AND the March revision lands as a second vintage."""
    E = ents("USCPI", **MINOR)
    s = seeded(tmp_path, E, hist=HIST)
    mar = "2026-03-01"
    old = value("USCPI", mar)
    fa = FakeAdapter([{"observations": [h if h[1] != mar else h[:3] + (old + 0.1,) for h in HIST[-8:]] + [SEP]}],
                     name="bls")
    out = ingest.run_fetch(s, E, "latest", CPI_OCT + 5, None, fa, entries=E, publish=False)
    r = out.series["USCPI"]
    assert r.status == "written" and r.inserted == 1 and r.revised == 1, (r.status, r.reasons)
    v = s.versions("USCPI", mar)
    assert [x.value for x in v] == [old, old + 0.1], "the prior vintage is kept (append-only)"
    # PIT: the revision is placed on the release it came with, never earlier
    assert v[1].available_at == CPI_OCT and v[1].release_id == s.versions("USCPI", "2026-09-01")[0].release_id
    assert {p.period_start: p.value for p in s.latest_rows("USCPI", asof=CPI_OCT - 1)}[mar] == old
    assert {p.period_start: p.value for p in s.latest_rows("USCPI", asof=CPI_OCT)}[mar] == old + 0.1
    ev = s.validation_events("USCPI")
    assert [e["severity"] for e in ev] == ["warn"] and ev[0]["reasons"][0].startswith("revision:")
    assert cur.series_ops(s, "USCPI").get("last_validation_failure_at") is None


def test_an_anomalous_revision_is_held_alone_and_the_new_period_still_lands(tmp_path, keyed):
    E = ents("USCPI", **MINOR)
    s = seeded(tmp_path, E, hist=HIST)
    mar = "2026-03-01"
    old = value("USCPI", mar)
    fa = FakeAdapter([{"observations": [h if h[1] != mar else h[:3] + (old + 50.0,) for h in HIST[-8:]] + [SEP]}],
                     name="bls")
    out = ingest.run_fetch(s, E, "latest", CPI_OCT + 5, None, fa, entries=E, publish=False)
    r = out.series["USCPI"]
    assert r.status == "written" and r.inserted == 1 and r.revised == 0, (r.status, r.reasons)
    assert [x.value for x in s.versions("USCPI", mar)] == [old], "the anomalous value is never written"
    ev = s.validation_events("USCPI")
    assert [e["severity"] for e in ev] == ["quarantine"] and "held as anomalous" in ev[0]["reasons"][0]
    assert out.validators_committed == 0, "a held period must be re-offered: no conditional GET is armed"


def test_a_block_of_oversized_out_of_window_revisions_is_held_even_where_the_moves_look_ordinary(tmp_path):
    """Three consecutive old months each moved by +50 (a units slip on a block): only the FIRST of them has an
    extreme move -- inside the block the moves are ordinary -- so the plausibility rule alone would let two
    through. The revision-size bound (judge_out_of_window) holds all three; the new period still lands."""
    s = st.connect(str(tmp_path / "econ.db"))
    hist = [RawObs(*h) for h in HIST]
    r = s.upsert_release("seed", None, "backfill", None, None)
    s.write_observations("USCPI", r, [(o.period_start, o.period_end, o.value, "", T0, "rule", "L", None, None)
                                      for o in hist])
    spec = dict(ents("USCPI", **MINOR)[0])
    block = {"2025-03-01", "2025-04-01", "2025-05-01"}
    pay = [RawObs(o.series_id, o.period_start, o.period_end, o.value + (50.0 if o.period_start in block else 0.0))
           for o in hist] + [RawObs(*SEP)]
    a = va.assess_fetch(spec, FetchResult(adapter="bls", request_key="t", observations=pay), s, now=NOW + 86400 * 10)
    assert a.reasons == [] and set(a.held) == block, a.held
    assert "2026-09-01" in {o.period_start for o in a.accepted}


def test_a_reconcile_revision_is_a_vintage_at_first_sight_and_earlier_reads_do_not_move(tmp_path, keyed):
    E = ents("USCPI", **MINOR)
    s = seeded(tmp_path, E, hist=HIST)
    jan = "2025-01-01"
    old = value("USCPI", jan)
    t = NOW0 + sch.RECONCILE_EVERY_S
    fa = FakeAdapter([{"observations": [h if h[1] != jan else h[:3] + (old - 0.2,) for h in HIST]}], name="bls")
    out = ingest.run_fetch(s, E, "history", t, None, fa, purpose="reconcile", entries=E, publish=False)
    assert out.series["USCPI"].revised == 1, out.series["USCPI"].reasons
    v = s.versions("USCPI", jan)
    assert (v[1].value, v[1].available_at, v[1].available_method) == (old - 0.2, t, "detected")
    assert v[1].available_at > v[0].available_at
    for asof in (v[0].available_at, t - 1):
        assert {p.period_start: p.value for p in s.latest_rows("USCPI", asof=asof)}[jan] == old
    assert {p.period_start: p.value for p in s.latest_rows("USCPI", asof=t)}[jan] == old - 0.2


# ───────────────────────── the reconcile asks only for the window ─────────────────────────

def _monthly(sym, y0, m0, n, f=lambda i: 75.0 + 0.3 * ((i * 7) % 5 - 2)):
    out, y, m = [], y0, m0
    for i in range(n):
        out.append(RawObs(sym, f"{y:04d}-{m:02d}-01", f"{y:04d}-{m:02d}-{_cal.monthrange(y, m)[1]:02d}", round(f(i), 4)))
        m += 1
        if m == 13:
            y, m = y + 1, 1
    return out


def _store_with(tmp_path, sym, obs):
    s = st.connect(str(tmp_path / "econ.db"))
    r = s.upsert_release("seed", None, "backfill", None, None)
    s.write_observations(sym, r, [(o.period_start, o.period_end, o.value, "", T0, "rule", "L", None, None)
                                  for o in obs])
    return s


def test_the_reconcile_start_is_the_oldest_period_the_window_admits(tmp_path):
    """USCAPUTIL: annual_benchmark (10 years), monthly 1967-01..2026-10. BEFORE: 2016-01-01, ten periods
    (2016-01..2016-10) the window refuses. AFTER: 2016-11-01, and a revision of EVERY period the pull carries is
    inside the window."""
    spec = registry.get("USCAPUTIL")
    obs = _monthly("USCAPUTIL", 1967, 1, 718)
    assert obs[-1].period_start == "2026-10-01"
    s = _store_with(tmp_path, "USCAPUTIL", obs)
    sc = sch.Scheduler(s, entries=[spec], adapter_for=lambda n: None, publish=False)
    now = st_now = 1_796_000_000                       # 2026-11-29
    start = sc.reconcile_start(sch.SeriesSpec(spec), st_now)
    assert start == date(2016, 11, 1)
    stored = {r.period_start: r for r in s.latest_rows("USCAPUTIL")}
    pulled = [RawObs(o.series_id, o.period_start, o.period_end, o.value + 0.01) for o in obs
              if o.period_start >= start.isoformat()]
    assert va.out_of_window_changes(spec, pulled, stored) == ([], [])
    one_more = [o for o in obs if o.period_start == "2016-10-01"]
    bumped = [RawObs(o.series_id, o.period_start, o.period_end, o.value + 0.01) for o in one_more]
    assert va.out_of_window_changes(spec, bumped, stored)[1] == ["2016-10-01"], "the boundary is exact"
    # a periods window: the reconcile starts at the n-th newest period
    mxp = copy.deepcopy(spec)
    mxp["revision"] = {"type": "minor_routine", "window_periods": 4, "evidence_url": "https://x"}
    assert sc.reconcile_start(sch.SeriesSpec(mxp), now) == date(2026, 7, 1)
    # an unbounded window keeps the bounded re-pull
    comp = copy.deepcopy(spec)
    comp["revision"] = {"type": "comprehensive"}
    assert sc.reconcile_start(sch.SeriesSpec(comp), now) == date(2016, 1, 1)


def test_first_period_after_is_on_the_series_grid():
    assert va.first_period_after(date(2016, 10, 1), "2026-10-01", "M") == date(2016, 11, 1)
    assert va.first_period_after(date(2016, 10, 1), "2026-10-01", "Q") == date(2017, 1, 1)
    assert va.first_period_after(date(2016, 1, 1), "2026-01-01", "A") == date(2017, 1, 1)
    w = va.first_period_after(date(2016, 11, 19), "2026-11-19", "W")
    assert w > date(2016, 11, 19) and (date(2026, 11, 19) - w).days % 7 == 0 and (w - date(2016, 11, 19)).days <= 7


# ───────────────────────── the COVID rule ─────────────────────────

def _caputil_like(n=120, crash_at=88):
    """Monthly capacity-utilization-like series with a -10 point collapse at `crash_at` (Apr 2020 analogue)."""
    def f(i):
        base = 77.0 + 0.3 * ((i * 7) % 5 - 2)
        return base - 10.0 if i == crash_at else base
    return _monthly("USCAPUTIL", 2013, 1, n, f)


def test_a_revision_of_an_extreme_the_prior_vintage_showed_is_not_quarantined(tmp_path):
    obs = _caputil_like()
    crash = obs[88].period_start
    s = _store_with(tmp_path, "USCAPUTIL", obs)
    spec = {"symbol": "USCAPUTIL", "frequency": "M", "week_anchor": "", "revision": {"type": "comprehensive"},
            "units": {"raw": "Percent", "display": "%", "fmt": "pct1", "scale": 1}}
    revised = [RawObs(o.series_id, o.period_start, o.period_end, round(o.value + (0.2 if i >= 60 else 0.0), 4))
               for i, o in enumerate(obs)]
    a = va.assess_fetch(spec, FetchResult(adapter="fed_ddp", request_key="t", observations=revised), s, now=NOW,
                        mode="history")
    assert a.reasons == [] and a.held == {} and len(a.accepted) == len(obs), (a.reasons, a.held)
    assert crash in {o.period_start for o in a.accepted}
    # negative control: an ORDINARY month revised into a spike is held on its own; the rest still lands
    spike = list(revised)
    o = spike[100]
    spike[100] = RawObs(o.series_id, o.period_start, o.period_end, o.value - 12.0)
    a = va.assess_fetch(spec, FetchResult(adapter="fed_ddp", request_key="t", observations=spike), s, now=NOW,
                        mode="history")
    assert a.reasons == [] and list(a.held) == [o.period_start] and len(a.accepted) == len(obs) - 1
    # ... including one whose revision alone is under 12 sigma (8.4 points, ~11.5 sigma of the moves) but whose
    # new move (~12.5 sigma) is an extreme the prior vintage never showed: the MOVE decides, not the revision size
    near = list(revised)
    near[100] = RawObs(o.series_id, o.period_start, o.period_end, round(near[100].value - 8.4, 4))
    a = va.assess_fetch(spec, FetchResult(adapter="fed_ddp", request_key="t", observations=near), s, now=NOW,
                        mode="history")
    assert a.reasons == [] and list(a.held) == [o.period_start], a.held
    # and the extreme revised by MORE than a revision (12 sigma of moves) is held too
    big = list(revised)
    c = big[88]
    big[88] = RawObs(c.series_id, c.period_start, c.period_end, c.value - 15.0)
    assert crash in va.assess_fetch(spec, FetchResult(adapter="fed_ddp", request_key="t", observations=big), s,
                                    now=NOW, mode="history").held


def test_a_new_spike_still_quarantines_the_payload(tmp_path):
    obs = _caputil_like(n=100, crash_at=-1)
    s = _store_with(tmp_path, "USCAPUTIL", obs)
    spec = {"symbol": "USCAPUTIL", "frequency": "M", "week_anchor": "", "revision": {"type": "annual_benchmark"},
            "units": {"raw": "Percent", "display": "%", "fmt": "pct1", "scale": 1}}
    nxt = _monthly("USCAPUTIL", 2013, 1, 101)[-1]
    acc, reasons = va.validate_fetch(spec, FetchResult(adapter="fed_ddp", request_key="t",
                                                       observations=obs + [RawObs(nxt.series_id, nxt.period_start,
                                                                                  nxt.period_end, 40.0)]),
                                     s, now=NOW)
    assert acc == [] and reasons[0].startswith("plausibility:")


# ───────────────────────── the registry matches agency practice ─────────────────────────

EXPECT = {
    "USBANKCRED": ("annual_benchmark", None), "USCILOANS": ("annual_benchmark", None),
    "USCONSCRED": ("comprehensive", None), "USIMPPRICE": ("minor_routine", 4), "USPPIFDNSA": ("minor_routine", 5),
    "USBUSINV": ("comprehensive", None), "USBUSISR": ("comprehensive", None),
    "USEXPORTS": ("seasonal_factor_revision", None), "USTRADEBAL": ("seasonal_factor_revision", None),
    "USM1": ("annual_benchmark", None), "USM2": ("annual_benchmark", None),
}


@pytest.mark.parametrize("sym", sorted(EXPECT))
def test_registry_revision_matches_the_cited_agency_policy(sym):
    rev = registry.get(sym)["revision"]
    assert (rev["type"], rev.get("window_periods")) == EXPECT[sym]
    assert rev["evidence_url"].startswith("https://www.") and rev["evidence"].strip()


def test_registry_refuses_an_uncited_or_malformed_window():
    real = copy.deepcopy(registry.all())
    i = [e["symbol"] for e in real].index("USIMPPRICE")
    for mut, needle in [(lambda r: r.pop("evidence_url"), "without an agency evidence_url"),
                        (lambda r: r.update(window_periods=0), "must be a positive integer"),
                        (lambda r: r.update(window_years=2), "both window_periods and window_years"),
                        (lambda r: r.update(type="none"), "contradicts revision.type none")]:
        ents_ = copy.deepcopy(real)
        mut(ents_[i]["revision"])
        if ents_[i]["revision"]["type"] == "none":
            ents_[i]["pit"]["backfill_class"] = "U"
        errs = registry.validate_registry(ents_)
        assert any(needle in e for e in errs), (needle, errs[:5])
