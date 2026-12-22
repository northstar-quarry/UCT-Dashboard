"""RAIL: the cloud A/B's CORRECTNESS gate (scripts/proofs/switch-rig/verdict.py, 2026-12-22).

Run 51137046932 (#5802) read ARM while its candidate painted 18 wrong-bar switches (candles unlike the server) to base's
7, ahead in 6 of 8 pairs and behind in none; nothing in the rule looked at wrong bars. The gate reads the pooled counts a
member sees go wrong (wrong bars, staged charts) per pair, cand - base, with the swap test (every sign flip of the pairs):

  * wrong bars: WORSE when the swap test confirms the excess (p < 0.05, from 5 valid pairs); past a small tolerance
    (max(2, 1.645 * sd_d * sqrt(k)), sd_d from the A/A) but not confirmed, or with too few pairs to confirm, UNRESOLVED:
    MORE, never ARM;
  * staged: WORSE past its tolerance (as before) or when the swap test confirms it; ANY stub on the candidate: NO-ARM;
  * the same-build run (A/A 50941088359), in EVERY orientation of its pairs, never reads a count WORSE or UNRESOLVED,
    and no run's orientations read a count WORSE in more than 5% of them;
  * the gate only adds readings: it never ARMs what the rule before it did not.

Fixtures (tests/fixtures/switch_rig_verdict/): <run>.json = the scored switch ms per valid pair, side and trigger;
counts.json = per valid pair and side the wrong-bar switches, staged charts and stub charts. Numbers only.
Standard library + pytest.
"""
from __future__ import annotations

import json
import pathlib
import sys

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
RIG = ROOT / "scripts" / "proofs" / "switch-rig"
FIX = ROOT / "tests" / "fixtures" / "switch_rig_verdict"
sys.path.insert(0, str(RIG))
import verdict as V  # noqa: E402

#: the A/A noise of 2026-12-22 (run 50941088359), pinned so a new A/A does not move the rail; all|wrongBar re-measured
#: from the same run's pairs (rms of the per-pair differences: 0.791)
NOISE = {"pairs": 8, "at": "2026-12-22", "run": "50941088359", "sd": {
    ("all", "staged"): 5.523, ("all", "wrongBar"): 0.791, ("all", "stub"): 0.0,
    ("arrow", "le60"): 8.11, ("arrow", "p50"): 20.437, ("arrow", "p90"): 87.656,
    ("click", "le60"): 3.253, ("click", "p50"): 5.12, ("click", "p90"): 114.952,
    ("typed", "le60"): 9.367, ("typed", "p50"): 45.848, ("typed", "p90"): 158.5}}
NOISE_OLD = {**NOISE, "sd": {k: v for k, v in NOISE["sd"].items() if k[1] not in ("wrongBar", "stub")}}

RUNS = ("aa", "arw", "tfr", "one", "mrl", "l0b2", "l0h2")


@pytest.fixture(scope="module")
def fx():
    counts = json.loads((FIX / "counts.json").read_text(encoding="utf-8"))["runs"]
    return {n: (json.loads((FIX / f"{n}.json").read_text(encoding="utf-8")), counts[n]) for n in RUNS}


def rows_of(side, times, n):
    """the side's scored switches; the first n[...] of them carry a wrong bar / a staged chart / a stub chart"""
    rows = []
    for t in V.TRIGGERS:
        for i, m in enumerate(times[t]):
            rows.append({"surface": "charts", "trigger": t, "ms": m, "sym": f"{side}{t[0]}{i}", "status": "shown", "checks": {"c": True}, "charts": []})
    if any(n[k] > len(rows) for k in n):
        raise ValueError("more counts than switches")
    for i, r in enumerate(rows):
        c = {"id": "a", "staged": ["x"] if i < n["staged"] else [], "painted": "device",
             "join": [{"why": "forming", "tail": None, "dev": 3}] if i < n["stub"] else None}
        r["charts"] = [c]
        if i < n["wrongBar"]:
            r["checks"] = {"c": False}
    return rows


def pairs_of(fx, name, edit=None, k=None):
    times, counts = fx[name]
    out = []
    for i, (e, n) in enumerate(zip(times["pairs"], counts["pairs"])):
        nb, nc = dict(n["base"]), dict(n["cand"])
        if edit:
            edit(i, nb, nc)
        out.append({"n": str(i + 1), "base": rows_of("b", e["base"], nb), "cand": rows_of("c", e["cand"], nc),
                    "meta": {"slots": {"cand": e["candSlot"]}}, "ok": True, "why": []})
    return out[: k or None]


_cache = {}


def ab(fx, name, edit=None, key=None, k=None, noise=NOISE):
    ck = (name, key, k, id(noise))
    if ck not in _cache:
        _cache[ck] = V.run_ab(pairs_of(fx, name, edit, k), "slow", noise, 4)[2]
    return _cache[ck]


def per_pair(fx, name, key):
    return [n["cand"][key] - n["base"][key] for n in fx[name][1]["pairs"]]


#: the pooled counts the published summaries show (C:/uct-runs/builders/cloud-ab/c-*/summary.md, 2026-12-22)
PUBLISHED = {"arw": {"wrongBar": (18, 7), "staged": (149, 129)}, "aa": {"wrongBar": (1, 4), "staged": (115, 115)}}


@pytest.mark.parametrize("name", sorted(PUBLISHED))
def test_the_fixtures_reproduce_the_published_counts(fx, name):
    o = ab(fx, name)
    for key, (c, b) in PUBLISHED[name].items():
        assert (o["counts"][key]["cand"], o["counts"][key]["base"]) == (c, b)
        assert (o["pooled"]["cand"][key], o["pooled"]["base"][key]) == (c, b)


def test_5802_arm_turns_no_arm_on_its_wrong_bars(fx):
    o = ab(fx, "arw")
    w = o["counts"]["wrongBar"]
    assert w["perPair"] == [3, 1, 0, 3, 1, 1, 2, 0]
    # exact: only the 4 orientations that flip the two zero pairs are as bad => 4 / 256
    assert w["swapP"] == pytest.approx(4 / 256, abs=1e-4) and w["reading"] == "worse" and w["decidedBy"] == "swap test"
    assert o["verdict"] == "NO-ARM" and "wrong bars 18 vs 7" in o["why"]
    # the rule before the gate read it ARM, and its speed reading is untouched
    assert o["verdictTolOnly"] == "ARM" and "click p50 better" in o["whyTolOnly"]
    # its staged excess (+20, p 0.055) stays within noise
    assert o["counts"]["staged"]["reading"] == "within noise"


@pytest.mark.parametrize("name", RUNS)
def test_no_run_reads_a_count_worse_in_more_than_5_percent_of_its_orientations(fx, name):
    k = len(fx[name][1]["pairs"])
    for key in ("wrongBar", "staged"):
        d = per_pair(fx, name, key)
        tol = max(V.COUNT_FLOOR[key], V.tol_of(NOISE["sd"], k)[("all", key)])
        worse = 0
        for i in range(2 ** k):
            dd = [-x if (i >> j) & 1 else x for j, x in enumerate(d)]
            r, _by = V.count_reading(key, sum(dd), tol, V.swap_sum(dd), k)
            worse += r == "worse"
        assert worse / 2 ** k <= 0.05, (name, key, worse)


def test_the_same_build_never_reads_wrong_bars_worse_or_unresolved_in_any_orientation(fx):
    k = len(fx["aa"][1]["pairs"])
    d = per_pair(fx, "aa", "wrongBar")
    tol = max(V.COUNT_FLOOR["wrongBar"], V.tol_of(NOISE["sd"], k)[("all", "wrongBar")])
    for i in range(2 ** k):
        dd = [-x if (i >> j) & 1 else x for j, x in enumerate(d)]
        assert V.count_reading("wrongBar", sum(dd), tol, V.swap_sum(dd), k)[0] == "within noise", dd
    # staged: the swap rule's NO-ARMs on the same build are no more than the tolerance alone's were (3.9% vs 5.5%)
    d = per_pair(fx, "aa", "staged")
    tol = V.tol_of(NOISE["sd"], k)[("all", "staged")]
    flips = [[-x if (i >> j) & 1 else x for j, x in enumerate(d)] for i in range(2 ** k)]
    new = sum(1 for dd in flips if V.count_reading("staged", sum(dd), tol, V.swap_sum(dd), k)[0] == "worse")
    old = sum(1 for dd in flips if sum(dd) > tol)
    assert new <= old and new / 2 ** k <= 0.05 and old / 2 ** k > 0.05
    # the whole verdict of the A/A as measured: a count never decides it
    o = ab(fx, "aa")
    assert all(o["counts"][c]["reading"] == "within noise" for c in ("wrongBar", "staged")), o["counts"]
    assert not any(w.startswith(("wrong bars", "staged")) for w in o["worse"]) and not any(u.startswith("wrong bars") for u in o["unresolved"])


def swapped_aa(i, nb, nc):
    nb["wrongBar"], nc["wrongBar"] = nc["wrongBar"], nb["wrongBar"]


def test_the_aa_turned_around_is_still_quiet(fx):
    o = ab(fx, "aa", swapped_aa, key="aa wrong swapped")
    assert o["counts"]["wrongBar"]["d"] == 3 and o["counts"]["wrongBar"]["reading"] == "within noise"


def test_two_wrong_bars_more_in_every_pair_are_worse(fx):
    o = ab(fx, "aa", lambda _i, _nb, nc: nc.update(wrongBar=nc["wrongBar"] + 2) or None, key="aa +2 wrong every pair")
    assert o["counts"]["wrongBar"]["reading"] == "worse" and o["counts"]["wrongBar"]["swapP"] < V.SWAP_ALPHA
    assert o["verdict"] == "NO-ARM" and "wrong bars" in o["why"]


def test_wrong_bars_in_one_pair_are_unresolved_never_an_arm(fx):
    o = ab(fx, "arw", lambda i, nb, nc: nc.update(wrongBar=nb["wrongBar"] + (8 if i == 2 else 0)) or None, key="arw +8 in one pair")
    w = o["counts"]["wrongBar"]
    assert w["d"] == 8 and w["d"] > w["tol"] and w["swapP"] >= V.SWAP_ALPHA
    assert w["reading"] == "unresolved" and o["verdict"] == "MORE" and o["verdictTolOnly"] == "ARM"
    assert any(u.startswith("wrong bars") for u in o["unresolved"])


def test_a_small_excess_past_nothing_is_within_noise(fx):
    # +2 in one pair: neither past the floor (2) nor across the pairs
    o = ab(fx, "arw", lambda i, nb, nc: nc.update(wrongBar=nb["wrongBar"] + (2 if i == 0 else 0)) or None, key="arw +2 in one pair")
    assert o["counts"]["wrongBar"]["reading"] == "within noise" and o["verdict"] == "ARM"


def test_fewer_wrong_bars_on_the_candidate_is_never_worse(fx):
    o = ab(fx, "arw", lambda _i, nb, nc: nb.update(wrongBar=nb["wrongBar"] + 3) or None, key="arw base +3 every pair")
    assert o["counts"]["wrongBar"]["d"] < 0 and o["counts"]["wrongBar"]["reading"] == "within noise" and o["verdict"] == "ARM"


def test_with_fewer_than_five_pairs_a_wrong_bar_excess_is_unresolved(fx):
    o = ab(fx, "arw", k=4, key="arw 4 pairs")
    w = o["counts"]["wrongBar"]
    assert w["d"] == 7 and w["reading"] == "unresolved" and w["decidedBy"].startswith("fewer than")
    assert any(u.startswith("wrong bars") for u in o["unresolved"]) and not any(x.startswith("wrong bars") for x in o["worse"])
    assert o["verdict"] != "ARM"  # (its first 4 pairs read click p90 worse by the tolerance alone: NO-ARM on that)


def test_an_a_a_on_file_without_the_wrong_bar_noise_falls_back_to_the_pairs_spread(fx):
    o = ab(fx, "arw", noise=NOISE_OLD, key="old noise")
    w = o["counts"]["wrongBar"]
    assert w["tol"] is not None and w["tol"] > 2.0  # t95(7) * sd(per pair) / sqrt(8) * 8 = 6.1
    assert w["reading"] == "worse" and o["verdict"] == "NO-ARM"


def test_a_staged_excess_the_swap_test_confirms_is_worse_even_inside_its_tolerance(fx):
    o = ab(fx, "aa", lambda _i, nb, nc: nc.update(staged=nb["staged"] + 2) or None, key="aa staged = base + 2 every pair")
    s = o["counts"]["staged"]
    assert s["d"] == 16 and s["d"] < s["tol"] and s["reading"] == "worse" and s["swapP"] < V.SWAP_ALPHA
    assert o["verdict"] == "NO-ARM" and "staged 131 vs 115" in o["why"] and o["verdictTolOnly"] != "NO-ARM"


def test_a_staged_excess_past_its_tolerance_in_one_pair_is_unresolved_never_an_arm(fx):
    edit = lambda i, _nb, nc: nc.update(staged=nc["staged"] + (40 if i == 1 else 0)) or None  # noqa: E731
    o = ab(fx, "aa", edit, key="aa +40 staged one pair")
    s = o["counts"]["staged"]
    assert s["d"] > s["tol"] and s["swapP"] >= V.SWAP_ALPHA and s["reading"] == "unresolved"
    assert o["verdict"] == "MORE" and o["verdictTolOnly"] == "NO-ARM" and any(u.startswith("staged") for u in o["unresolved"])
    # with fewer than 5 pairs the swap test cannot confirm anything: the tolerance alone decides, as before
    o = ab(fx, "aa", edit, key="aa +40 staged one pair", k=4)
    assert o["counts"]["staged"]["reading"] == "worse" and o["verdict"] == "NO-ARM" and "staged" in o["worse"]


def test_any_stub_on_the_candidate_is_still_no_arm(fx):
    o = ab(fx, "arw", lambda i, _nb, nc: nc.update(stub=1 if i == 5 else 0) or None, key="arw one stub")
    assert o["verdict"] == "NO-ARM" and "stub" in o["worse"]


#: today's runs re-read with the gate (offline, 2026-12-22): only arw changes
NEW = {"aa": "MORE", "arw": "NO-ARM", "tfr": "MORE", "one": "NO-ARM", "mrl": "MORE", "l0b2": "MORE", "l0h2": "NO-ARM"}


@pytest.mark.parametrize("name", sorted(NEW))
def test_todays_runs_re_read_with_the_gate(fx, name):
    o = ab(fx, name)
    assert o["verdict"] == NEW[name], o["why"]
    if name != "arw":
        assert o["counts"]["wrongBar"]["reading"] == "within noise"


def test_the_gate_never_arms_what_the_rule_before_it_did_not(fx):
    for name in NEW:
        ab(fx, name)
    assert len(_cache) >= len(NEW)
    for key, o in _cache.items():
        if o["verdict"] == "ARM":
            assert o["verdictTolOnly"] == "ARM", key
        if o["verdictTolOnly"] == "NO-ARM":
            assert o["verdict"] in ("NO-ARM", "MORE"), key


def test_the_tolerance_never_falls_below_two_wrong_bars(fx):
    # an A/A that saw no wrong-bar noise at all (sd 0): two more in one pair is still within noise, three are not
    quiet = {**NOISE, "sd": {**NOISE["sd"], ("all", "wrongBar"): 0.0}}
    two = ab(fx, "arw", lambda i, nb, nc: nc.update(wrongBar=nb["wrongBar"] + (2 if i == 0 else 0)) or None, key="arw +2 sd0", noise=quiet)
    three = ab(fx, "arw", lambda i, nb, nc: nc.update(wrongBar=nb["wrongBar"] + (3 if i == 0 else 0)) or None, key="arw +3 sd0", noise=quiet)
    assert two["counts"]["wrongBar"]["tol"] == 2.0 and two["counts"]["wrongBar"]["reading"] == "within noise" and two["verdict"] == "ARM"
    assert three["counts"]["wrongBar"]["reading"] == "unresolved" and three["verdict"] == "MORE"


def test_the_counts_fixture_is_numbers_only():
    j = json.loads((FIX / "counts.json").read_text(encoding="utf-8"))
    assert set(j) == {"what", "runs"}
    for name, r in j["runs"].items():
        assert set(r) == {"run", "pairs"} and r["run"].isdigit()
        for p in r["pairs"]:
            assert set(p) == {"candSlot", "base", "cand"} and p["candSlot"] in (1, 2)
            for s in ("base", "cand"):
                assert set(p[s]) == {"wrongBar", "staged", "stub"} and all(isinstance(v, int) and v >= 0 for v in p[s].values())
