"""RAIL: THE CALIBRATED VETO (scripts/proofs/switch-rig/verdict.py, 2026-12-27).

The WORSE side of the cloud A/B is one family: every reading that can make a NO-ARM (p50, p90 and <=60 per trigger, the paired
date, the counts) is WORSE past c(k) * sqrt(a + b/k), where sqrt(a + b/k) is that reading's own between-run spread fitted to the
A/A's pairs resampled at several pair counts (no sqrt(k) shrinkage assumed) and c(k) is ONE multiplier, the max-statistic's 90%
quantile, so a same build reads some WORSE in about 10% of runs (it was 31% normal / 42% slow at 8 pairs). What this rail holds:

  * the variance model and the multiplier do what they say (a + b/k recovered; a flat spread is all `a`; c(k) is the quantile);
  * the noise file records what the veto was calibrated on, and the design-6 entries carry one calibrated on their own A/A run;
  * an entry from before the veto (or of another format) still loads, reads the legacy tolerance and says so: it can only
    over-veto, never miss a regression;
  * a real regression still reads NO-ARM under the calibrated veto, and a count the swap test confirms inside its calibrated
    tolerance no longer vetoes on its own.

Standard library + pytest.
"""
from __future__ import annotations

import json
import math
import pathlib
import random
import sys

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
RIG = ROOT / "scripts" / "proofs" / "switch-rig"
sys.path.insert(0, str(RIG))
import verdict as V  # noqa: E402

NOISE_FILE = RIG / "noise.json"
#: the design-6 A/A runs the veto on file was calibrated on (c-d6n / c-d6w, 8 pairs each)
D6 = {"normal": "52057135698", "slow": "52057647972"}


def test_fit_var_recovers_the_model_and_a_flat_spread_is_all_a():
    m = V.fit_var([(k, 4.0 + 100.0 / k) for k in (4, 8, 16, 24)])
    assert m["a"] == pytest.approx(4.0, abs=1e-6) and m["b"] == pytest.approx(100.0, abs=1e-6)
    m0 = V.fit_var([(k, 100.0 / k) for k in (4, 8, 16, 24)])
    assert m0["a"] == pytest.approx(0.0, abs=1e-6) and m0["b"] == pytest.approx(100.0, abs=1e-6)
    flat = V.fit_var([(4, 9.0), (8, 9.0), (16, 9.0)])
    assert flat["a"] == pytest.approx(9.0) and flat["b"] == pytest.approx(0.0, abs=1e-6)
    # millisecond-squared spreads (the determinant's scale must not decide): a clearly shrinking spread is not read as flat
    big = V.fit_var([(4, 43.4 ** 2), (8, 29.2 ** 2), (16, 21.9 ** 2), (24, 15.9 ** 2)])
    assert big["b"] > 5000 and V.veto_scale(big, 24) < V.veto_scale(big, 4) / 2


def test_the_spread_does_not_shrink_by_sqrt_k_when_part_of_it_does_not_average_away():
    m = {"a": 4.0, "b": 100.0}
    assert V.veto_scale(m, 16) > V.veto_scale(m, 8) / math.sqrt(2) + 0.1
    assert V.veto_scale({"a": 0.0, "b": 100.0}, 16) == pytest.approx(V.veto_scale({"a": 0.0, "b": 100.0}, 8) / math.sqrt(2))


def test_the_family_multiplier_is_the_max_statistics_quantile_and_never_under_z95():
    X = {8: [({("a", "p50"): float(i), ("b", "p50"): -float(i)}, {}) for i in range(100)]}
    model = {("a", "p50"): {"a": 1.0, "b": 0.0}, ("b", "p50"): {"a": 1.0, "b": 0.0}}
    assert V.veto_family_c(X, model, 0.10)[8] == pytest.approx(V.pct([float(i) for i in range(100)], 90))
    assert V.veto_family_c({8: [({("a", "p50"): 0.0}, {})] * 20}, model)[8] == V.Z95
    # against the run's own spread where it is larger than the model's
    own = {8: [({("a", "p50"): float(i)}, {("a", "p50"): 4.0}) for i in range(100)]}
    assert V.veto_family_c(own, model)[8] == pytest.approx(max(V.Z95, V.pct([float(i) for i in range(100)], 90) / 4))


def test_veto_own_is_the_runs_rms_per_pair_at_the_readings_scale():
    D = {("typed", "p50"): [3.0, -4.0], ("all", "staged"): [1.0, -1.0, 1.0, 1.0], ("click", "p50"): [60.0] * 8}
    o = V.veto_own(D, [0.1, -0.1], 4)
    assert o[("typed", "p50")] == pytest.approx(V.sd([3.0, -4.0]) / math.sqrt(2))
    assert o[("all", "staged")] == pytest.approx(V.sd([1.0, -1.0, 1.0, 1.0]) * 2 / 4)   # (a sum of 4 over k = 4: sd * sqrt(4) / 4)
    assert o[("date", "phl")] == pytest.approx(V.sd([0.1, -0.1]) / math.sqrt(2))
    # centred: a regression the same in every pair does not widen the run's own spread (it would hide itself)
    assert o[("click", "p50")] == 0.0
    cal = {"c": {4: 3.0, 8: 2.6, 16: 2.5}}
    assert [V.veto_c(cal, k) for k in (2, 8, 40)] == [3.0, 2.6, 2.5] and V.veto_c(cal, 12) == pytest.approx(2.55)


@pytest.mark.parametrize("entry, why", [
    ({}, "no `veto`"),
    ({"veto": {"version": 0}}, "format"),
    ({"veto": "x"}, "format"),
    ({"veto": {"version": V.VETO_VERSION, "c": {"8": 2.6}, "model": {"typed|p50": {"a": 0, "b": 1}}, "calibratedOn": {"run": "1"}}}, "malformed"),
    ({"veto": {"version": V.VETO_VERSION, "c": {"8": 2.6}, "model": {"typed|p50": {"b": 1}}, "calibratedOn": {"pairs": ["1"]}}}, "malformed"),
])
def test_an_entry_without_a_readable_veto_loads_and_says_why(entry, why):
    v, reason = V.veto_of_entry(entry)
    assert v is None and why in reason


@pytest.fixture(scope="module")
def book():
    return json.loads(NOISE_FILE.read_text(encoding="utf-8"))


@pytest.mark.parametrize("device", ["normal", "slow"])
def test_the_design_6_entries_carry_a_veto_calibrated_on_their_own_aa(book, device):
    e = book["device"][V.noise_key(device, "all", 6)]
    n = V.load_noise(str(NOISE_FILE), device, "all", 6)
    assert n["veto"] is not None, n["vetoWhy"]
    on = n["veto"]["calibratedOn"]
    assert on["run"] == e["run"] == D6[device] and on["pairs"] == [str(i) for i in range(1, 9)] and on["design"] == 6 and on["mix"] == "all"
    assert on["draws"] == V.VETO_DRAWS and on["seed"] == V.VETO_SEED and on["ks"] == list(V.VETO_KS) and n["veto"]["fw"] == V.VETO_FW
    held = n["veto"]["heldOut"]
    assert held and len(held["folds"]) == 2 and {tuple(f["calibratedOn"]) for f in held["folds"]} == {("1", "2", "3", "4"), ("5", "6", "7", "8")}
    # the multiplier is a family's: above a single reading's one-sided 95%
    assert all(c > V.Z95 for c in n["veto"]["c"].values())


@pytest.mark.parametrize("device, mix, design", [("slow", "core", 1), ("normal", "all", 1), ("slow", "all", 5)])
def test_older_entries_still_load_as_legacy(device, mix, design):
    n = V.load_noise(str(NOISE_FILE), device, mix, design)
    assert n is not None and n["sd"] and n["veto"] is None and "before THE CALIBRATED VETO" in n["vetoWhy"]


def _rows(rnd, shift=0.0, typed_shift=0.0, le60_loss=0.0):
    rows = []
    for t in V.TRIGGERS:
        for i in range(60):
            ms = max(20, round(rnd.gauss(70 + shift + (typed_shift if t == "typed" else 0.0), 25)))
            rows.append({"surface": "charts", "trigger": t, "sym": f"{t[0].upper()}{i}", "status": "shown", "ms": ms,
                         "charts": [{"id": "a", "staged": [], "painted": "device"}], "checks": {"c": True}})
    return rows


def _pairs(rnd, k=8, **kw):
    out = []
    for i in range(k):
        lvl = rnd.gauss(0, 6)
        out.append({"n": str(i + 1), "base": _rows(rnd, lvl), "cand": _rows(rnd, lvl + rnd.gauss(0, 6), **kw), "meta": {"aa": True}, "ok": True, "why": []})
    return out


@pytest.fixture(scope="module")
def model_noise():
    rnd = random.Random(41)
    aa = _pairs(rnd, 10)
    e = V.run_aa(aa, "slow", 12)[2]["noise"]
    cal = V.calibrate_veto(aa, ks=(4, 8, 16), draws=150, run="test")
    return V.noise_of_entry({**e, "veto": cal}, e["mix"], e["design"]), V.noise_of_entry(e, e["mix"], e["design"]), rnd


def test_a_real_regression_still_reads_no_arm(model_noise):
    noise, legacy, rnd = model_noise
    _c, lines, o = V.run_ab(_pairs(rnd, typed_shift=60.0), "slow", noise, 4, ci_on=False)
    assert o["vetoCalibrated"] and o["verdict"] == "NO-ARM" and any(w.startswith("typed") and "p50 worse" in w for w in o["worse"])
    assert any(x.startswith("THE CALIBRATED VETO:") and "calibrated on run test" in x for x in lines)
    assert o["veto"]["calibratedOn"]["run"] == "test" and o["tolVeto"]["typed|p50"] > o["tol"]["typed|p50"]


def test_a_legacy_entry_reads_the_legacy_veto_and_says_so(model_noise):
    _noise, legacy, rnd = model_noise
    _c, lines, o = V.run_ab(_pairs(rnd, typed_shift=60.0), "slow", legacy, 4, ci_on=False)
    assert not o["vetoCalibrated"] and o["verdict"] == "NO-ARM" and o["tolVeto"] == o["tol"]
    assert any(x.startswith("VETO NOT CALIBRATED") for x in lines)


def test_same_builds_of_the_model_veto_less_than_the_legacy_tolerance(model_noise):
    noise, legacy, rnd = model_noise
    cal = leg = 0
    for _ in range(30):
        ps = _pairs(rnd)
        cal += V.run_ab(ps, "slow", noise, 4, ci_on=False)[2]["verdict"] == "NO-ARM"
        leg += V.run_ab(ps, "slow", legacy, 4, ci_on=False)[2]["verdict"] == "NO-ARM"
    assert cal <= 6 and cal < leg


def test_a_count_needs_its_calibrated_tolerance_as_well_as_the_swap_test():
    sw = {"p": 0.004}
    assert V.count_reading("staged", 2, 3.0, sw, 8, calibrated=True)[0] == "within noise"
    assert V.count_reading("staged", 4, 3.0, sw, 8, calibrated=True)[0] == "worse"
    assert V.count_reading("staged", 2, 3.0, sw, 8)[0] == "worse"   # (legacy: the swap test alone)


def test_the_veto_keeps_the_legacy_floors(model_noise):
    noise, _legacy, _rnd = model_noise
    b, c = {"n": 300, "le60": 99.5}, {"n": 300, "le60": 99.5}
    tiny = {**noise, "veto": {**noise["veto"], "model": {**noise["veto"]["model"], "typed|le60": {"a": 0.0, "b": 0.0}, "tf|p50": {"a": 0.0, "b": 0.0}}}}
    TV = V.veto_table(tiny, 8, ("tf",), (), ("tf",), {"typed": b}, {"typed": c})
    assert TV[("typed", "le60")] == pytest.approx(V.share_floor(b, c)) and TV[("tf", "p50")] == V.FLOOR["p50"]


def test_apply_effect_moves_the_candidate_only():
    rnd = random.Random(5)
    ps = _pairs(rnd, k=2)
    before = [r["ms"] for r in ps[0]["cand"]]
    slow = V.apply_effect(ps, "typed*1.1")
    assert [r["ms"] for r in ps[0]["cand"]] == before and slow[0]["base"] is ps[0]["base"]
    assert all(abs(x["ms"] - y["ms"] * 1.1) < 1e-9 for x, y in zip(slow[0]["cand"], ps[0]["cand"]) if x["trigger"] == "typed")
    lost = V.apply_effect(ps, "click-le60:10")
    share = lambda rows: 100.0 * sum(r["ms"] <= 60 for r in rows if r["trigger"] == "click") / sum(r["trigger"] == "click" for r in rows)  # noqa: E731
    assert share(ps[0]["cand"]) - share(lost[0]["cand"]) == pytest.approx(10.0, abs=1.7)


def test_the_share_floor_with_unequal_sides_and_below_two_switches():
    # (review #6593 r2) 1/nb + 1/nc, clamped on the SMALLER side; 2/n would give 0.47, a clamp on the larger side 0.21
    assert round(V.share_floor({"n": 2000, "le60": 0.0}, {"n": 600, "le60": 0.0}), 2) == 0.38
    assert V.share_floor({"n": 1, "le60": 0.0}, {"n": 1, "le60": 100.0}) == V.FLOOR["le60"]


def test_grade_reads_never_counts_a_veto_only_gain(model_noise):
    # an extra trigger with no A/A entry is VETO-ONLY in run_ab: grade_reads (--pseudo-ab) must not count its gain either
    noise, _legacy, rnd = model_noise
    ps = _pairs(rnd)
    for p in ps:
        for side, ms in (("base", 90), ("cand", 40)):
            p[side] += [{"surface": "charts", "trigger": "tf", "sym": f"T{i}", "status": "shown", "ms": ms + rnd.randrange(8), "charts": [], "checks": {"c": True}} for i in range(20)]
    o = V.run_ab(ps, "slow", noise, 4, ci_on=False)[2]
    assert "tf" in o["vetoOnly"] and not any(g.startswith("tf") for g in o["gain"]) and o["tol"]["tf|p50"] < 50   # (a gain past its tolerance, printed only)
    assert not any(r.startswith("tf ") and r.endswith("better") for r in V.grade_reads(ps, noise))


def test_the_paired_date_vetoes_past_its_calibrated_tolerance_and_gains_past_the_aas():
    phl = {"E": 0.08, "tol": 0.06, "reading": "worse"}
    assert V.phl_veto(phl, {("date", "phl"): 0.09})["reading"] == "within noise"
    assert V.phl_veto({**phl, "E": 0.10}, {("date", "phl"): 0.09})["reading"] == "worse"
    assert V.phl_veto({**phl, "E": -0.07}, {("date", "phl"): 0.09})["reading"] == "better"
    assert V.phl_veto(phl, None) is phl and V.phl_veto(None, {("date", "phl"): 0.09}) is None


def test_run_ab_reads_the_paired_date_through_the_veto(model_noise, monkeypatch):
    noise, _legacy, rnd = model_noise
    seen = []
    real = V.phl_veto
    monkeypatch.setattr(V, "phl_veto", lambda phl, TV: seen.append(TV) or real(phl, TV))
    o = V.run_ab(_pairs(rnd), "slow", noise, 4, ci_on=False)[2]
    assert len(seen) == 1 and seen[0] is not None and seen[0][("typed", "p50")] == pytest.approx(o["tolVeto"]["typed|p50"], abs=0.01)


def test_run_ab_reads_a_noisy_run_against_its_own_spread(model_noise):
    # a same build in a NOISIER stretch than its A/A (a per-pair level 5x the A/A's): the veto widens to the run's own spread
    noise, _legacy, rnd = model_noise
    ps = []
    for i in range(8):
        lvl = rnd.gauss(0, 30)
        ps.append({"n": str(i + 1), "base": _rows(rnd, 0.0), "cand": _rows(rnd, lvl), "meta": {"aa": True}, "ok": True, "why": []})
    o = V.run_ab(ps, "slow", noise, 4, ci_on=False)[2]
    own = V.veto_own(V.diffs_of([p for p in ps if p["ok"]]), [], 8)[("typed", "p50")]
    m = noise["veto"]["model"]["typed|p50"]
    assert own > V.veto_scale(m, 8)
    assert o["tolVeto"]["typed|p50"] == pytest.approx(V.veto_c(noise["veto"], 8) * own, abs=0.01)
