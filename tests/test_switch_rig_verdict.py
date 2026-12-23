"""RAIL: the cloud A/B's TAIL reading (scripts/proofs/switch-rig/verdict.py, 2026-12-22).

A pooled p90 past its A/A tolerance is WORSE only when the SWAP TEST agrees (the two sides of every pair exchanged in
every way); past the tolerance but not confirmed it is UNRESOLVED, which is never an ARM (MORE). What this rail holds,
on the switch times of REAL runs (tests/fixtures/switch_rig_verdict/*.json: numbers only, scored switch ms per valid
pair, side and trigger):

  * the fixtures reproduce what the tolerance alone published for those runs (the old reading stays in verdict.json);
  * the same-build run (A/A 50941088359) and every run's own "what if the candidate were the base" orientations read a
    tail WORSE in <= 5% of the orientations, per trigger (the tolerance alone: up to 16% on the A/A, 20-46% on the
    market-hours runs of 2026-12-22);
  * a tail that is worse in EVERY pair still reads WORSE; a candidate that is worse elsewhere (#5868, arrow <=60) stays
    NO-ARM; outliers in ONE pair read UNRESOLVED, never ARM; with fewer than 5 pairs the tolerance alone decides;
  * the new rule never ARMs what the tolerance alone did not.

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

#: the A/A noise these runs were read with (noise.json of 2026-12-22, run 50941088359): pinned, so a new A/A does not move the rail
NOISE = {"pairs": 8, "at": "2026-12-22", "run": "50941088359", "sd": {
    ("all", "staged"): 5.523, ("arrow", "le60"): 8.11, ("arrow", "p50"): 20.437, ("arrow", "p90"): 87.656,
    ("click", "le60"): 3.253, ("click", "p50"): 5.12, ("click", "p90"): 114.952,
    ("typed", "le60"): 9.367, ("typed", "p50"): 45.848, ("typed", "p90"): 158.5}}


def rows_of(side, times):
    return [{"surface": "charts", "trigger": t, "ms": m, "sym": f"{side}{t[0]}{i}", "status": "shown", "charts": [], "checks": {"c": True}}
            for t in V.TRIGGERS for i, m in enumerate(times[t])]


def pairs_of(fix, edit=None):
    out = []
    for n, e in enumerate(fix["pairs"]):
        cand = {t: list(v) for t, v in e["cand"].items()}
        if edit:
            edit(n, cand)
        out.append({"n": str(n + 1), "base": rows_of("b", e["base"]), "cand": rows_of("c", cand),
                    "meta": {"slots": {"cand": e["candSlot"]}}, "ok": True, "why": []})
    return out


@pytest.fixture(scope="module")
def fx():
    return {p.stem: json.loads(p.read_text(encoding="utf-8")) for p in FIX.glob("*.json")}


_cache = {}


def ab(fx, name, edit=None, key=None, k=None):
    ck = (name, key, k)
    if ck not in _cache:
        pairs = pairs_of(fx[name], edit)[: k or None]
        _cache[ck] = V.run_ab(pairs, "slow", NOISE, 4)[2]
    return _cache[ck]


#: what the tolerance alone published for these runs (C:/uct-runs/builders/cloud-ab/c-*/summary.md, 2026-12-22)
PUBLISHED = {"aa": ("MORE", None), "tfr": ("NO-ARM", "arrow p90 worse"), "one": ("NO-ARM", "arrow p90 worse+<=60 worse"),
             "mrl": ("NO-ARM", "click p90 worse"), "l0b2": ("NO-ARM", "arrow p90 worse"), "l0h2": ("NO-ARM", "click p90 worse+<=60 worse")}


@pytest.mark.parametrize("name", sorted(PUBLISHED))
def test_the_fixtures_reproduce_what_the_tolerance_alone_published(fx, name):
    o = ab(fx, name)
    v, part = PUBLISHED[name]
    assert o["verdictTolOnly"] == v
    if part:
        assert part in o["whyTolOnly"]


NEW = {"aa": "MORE", "tfr": "MORE", "mrl": "MORE", "l0b2": "MORE", "one": "NO-ARM", "l0h2": "NO-ARM"}


@pytest.mark.parametrize("name", sorted(NEW))
def test_todays_runs_read_with_the_swap_test(fx, name):
    o = ab(fx, name)
    assert o["verdict"] == NEW[name], o["why"]
    if name in ("tfr", "l0b2"):
        assert o["tail"]["arrow"]["reading"] == "unresolved" and o["unresolved"]
    if name == "mrl":
        assert o["tail"]["click"]["reading"] == "unresolved"
    if name == "one":  # #5868: a real arrow regression stays NO-ARM (its <=60 share), with or without the tail
        assert any(w.startswith("arrow") and "<=60 worse" in w for w in o["worse"])
    if name == "l0h2":  # a click tail the swap test confirms (p 0.023) is still WORSE
        assert o["tail"]["click"]["reading"] == "worse" and o["tail"]["click"]["decidedBy"] == "swap test"
        assert "click p90 worse" in o["why"]
    # the old numbers stay: the pooled difference and the tolerance are in verdict.json and the table
    for t in V.TRIGGERS:
        assert o["tail"][t]["tol"] == pytest.approx(o["tol"][f"{t}|p90"], abs=0.01)


def alarm_rates(pairs, t, k):
    """(swap rule, tolerance alone): the share of the 2^k orientations of `pairs` that read trigger t's tail WORSE."""
    tol = V.tol_of(NOISE["sd"], k)[(t, "p90")]
    _obs, null, exact = V.swap_null(pairs, t)
    assert exact
    new = sum(1 for v in null if v > tol and sum(1 for w in null if w >= v - 1e-9) / len(null) < V.SWAP_ALPHA)
    return new / len(null), sum(1 for v in null if v > tol) / len(null)


@pytest.mark.parametrize("name", sorted(NEW))
def test_a_same_build_reads_the_tail_worse_in_at_most_5_percent_of_orientations(fx, name):
    pairs = pairs_of(fx[name])
    old_max = 0.0
    for t in V.TRIGGERS:
        new, old = alarm_rates(pairs, t, len(pairs))
        assert new <= 0.05, (name, t, new)
        old_max = max(old_max, old)
    # why the swap test: the tolerance alone false-alarms far past 5% on these runs (A/A click 16%; market hours 20-46%)
    assert old_max > 0.05


def slower_tail(trigger, factor=1.3, q=75):
    def edit(_n, cand):
        cut = V.pct(cand[trigger], q)
        cand[trigger] = [m * factor if m > cut else m for m in cand[trigger]]
    return edit


def test_a_tail_worse_in_every_pair_is_still_worse(fx):
    o = ab(fx, "aa", slower_tail("arrow"), key="arrow x1.3")
    assert o["verdict"] == "NO-ARM" and "arrow p90 worse" in o["why"]
    assert o["tail"]["arrow"]["decidedBy"] == "swap test" and o["tail"]["arrow"]["swapP"] < V.SWAP_ALPHA


def test_a_few_more_slow_switches_in_every_pair_are_worse(fx):
    def edit(_n, cand):
        cand["arrow"] = [m + 300 if i % 12 == 5 else m for i, m in enumerate(cand["arrow"])]
    o = ab(fx, "aa", edit, key="arrow +300 every 12th")
    assert o["verdict"] == "NO-ARM" and "arrow p90 worse" in o["why"]


def test_outliers_in_one_pair_are_unresolved_never_an_arm(fx):
    def edit(n, cand):
        if n == 1:
            cand["click"] = [m + 1500 if i % 4 == 0 else m for i, m in enumerate(cand["click"])]
    o = ab(fx, "aa", edit, key="click pair 2 +1500")
    assert o["verdictTolOnly"] == "NO-ARM" and "click p90 worse" in o["whyTolOnly"]
    assert o["tail"]["click"]["reading"] == "unresolved"
    assert o["verdict"] == "MORE"


def test_with_fewer_than_five_pairs_the_tolerance_alone_decides(fx):
    o = ab(fx, "aa", slower_tail("arrow"), key="arrow x1.3", k=4)
    assert o["tail"]["arrow"]["reading"] == "worse" and o["tail"]["arrow"]["decidedBy"].startswith("tolerance")
    assert o["verdict"] == "NO-ARM"


def test_the_swap_test_is_exact_and_counts_the_measured_orientation(fx):
    pairs = pairs_of(fx["aa"])
    obs, null, exact = V.swap_null(pairs, "arrow")
    assert exact and len(null) == 2 ** len(pairs) and null[0] == obs
    sw = V.swap_test(pairs, "arrow")
    assert sw["p"] == pytest.approx(sum(1 for v in null if v >= obs - 1e-9) / len(null))
    # flipping every pair turns the difference around exactly
    assert null[-1] == pytest.approx(-obs)
    # past SWAP_EXACT_MAX pairs it draws, and p never reaches 0
    big = pairs + pairs_of(fx["mrl"])[:3]
    sw = V.swap_test(big, "arrow")
    assert not sw["exact"] and sw["n"] == V.SWAP_DRAWS and sw["p"] > 0


def test_the_swap_rule_never_arms_what_the_tolerance_alone_did_not(fx):
    for name in NEW:
        ab(fx, name)
    ab(fx, "aa", slower_tail("arrow"), key="arrow x1.3")
    ab(fx, "tfr", slower_tail("click", 0.7), key="click tail x0.7")  # a faster tail: still no ARM without the tolerance's ARM
    for key in list(_cache):
        o = _cache[key]
        if o["verdict"] == "ARM":
            assert o["verdictTolOnly"] == "ARM", key
        if o["verdict"] == "NO-ARM":
            assert o["verdictTolOnly"] == "NO-ARM", key
    assert len(_cache) >= len(NEW)
