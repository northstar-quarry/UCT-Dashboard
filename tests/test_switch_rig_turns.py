"""RAIL: THE QUIET DATE TURN and THE RIG DESIGN of the cloud A/B's all mix (scripts/proofs/switch-rig, 2026-12-26).

The mix=all A/A of 2026-12-25 had slot 2 faster on the date p50 of every pair on both devices (-40 ms normal, -55 slow; slow
p90 -545). The cause was the OTHER BROWSER on the runner (its own date jump), not production warmed by one side for the other
(lib.mjs THE QUIET DATE TURN has the numbers). Design 3 of the all mix takes the two sides' date jumps in TURNS, each side's
page SETTLED before it hands over, each row stamped quiet AFTER the jump from what the peer really did; noise is kept per design.
What this rail holds:

  * pair.py records the design of each mix in pair.json, and it is verdict.py's own (DESIGN, all = 3);
  * noise.json is read per design, by its key AND its `design` field; a folder of two designs is refused; no design = 1;
  * (design >= 2) date is graded on QUIET jumps alone (MIN_EXTRA counts them); a side with too many not quiet is not graded;
    base's and the candidate's not-quiet shares 10 points apart, or a moved date ORDER (second - first gap), is UNRESOLVED;
  * sweep.mjs takes every timed date jump inside lib's dateTurn (only with --sync), its steps per box window, a failed loop's
    step skipped out loud, the rows held and written with the stamp the turn RETURNED, its page settled through the probe;
  * lib.mjs's own self-check of the turn (two simulated sides: settle before the hand-over, a truthful stamp, lost and back,
    gone / departed / stopped / skipped peers, steps per window) passes.

Standard library + pytest (node for the lib self-check, skipped without it).
"""
from __future__ import annotations

import json
import math
import pathlib
import re
import shutil
import subprocess
import sys

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
RIG = ROOT / "scripts" / "proofs" / "switch-rig"
sys.path.insert(0, str(RIG))
import pair as P  # noqa: E402
import verdict as V  # noqa: E402


def _pair(n, design=None, quiet=None, n_date=20):
    """one pair of rows: date rows on both sides stamped by `quiet(j)` (None: unstamped)"""
    meta = {"mix": "all", "triggers": ["tf", "date", "range"], **({"design": design} if design is not None else {})}
    side = lambda: [{"surface": "charts", "trigger": "date", "board": "range", "ms": 100 + j, "sym": f"S{j}", "status": "shown", "charts": [],
                     **({"quiet": quiet(j)} if quiet else {})} for j in range(n_date)]
    return {"n": str(n), "base": side(), "cand": side(), "meta": meta, "ok": True, "why": []}


def test_pair_records_the_design_of_its_mix_and_it_is_the_verdicts():
    assert P.MIX_DESIGN == V.DESIGN == {"core": 2, "all": 7}
    src = (RIG / "pair.py").read_text(encoding="utf-8")
    assert '"design": MIX_DESIGN[a.mix]' in src, "pair.json must record the design"
    assert '"box", "turns", "rangePlan", "bootCheck",' in src, "pair.json must carry the sweep's turn facts (rig-meta turns) and its range plan"


def test_noise_is_keyed_per_design_and_core_stays_the_bare_device():
    assert V.noise_key("slow", "core") == "slow"
    assert V.noise_key("normal", "all") == "normal/all"
    assert V.noise_key("normal", "all", 2) == "normal/all@2"
    assert len({V.noise_key("slow", "all", d) for d in (1, 2, 3)}) == 3


def test_a_design_one_entry_is_never_applied_to_a_design_two_ab(tmp_path):
    f = tmp_path / "noise.json"
    f.write_text(json.dumps({"device": {
        "normal/all": {"sd": {"date|p50": 47.8}, "pairs": 8, "mix": "all"},                     # the 2026-12-25 A/A: design 1
        "slow/all@2": {"sd": {"date|p50": 9.0}, "pairs": 8, "mix": "all", "design": 2},
        "normal/all@2": {"sd": {"date|p50": 9.0}, "pairs": 8, "mix": "all"},                    # right key, no design field
        "slow/all": {"sd": {"date|p50": 77.0}, "pairs": 8, "mix": "all", "design": 2}}}))       # design-2 numbers at the old key
    assert V.load_noise(str(f), "normal", "all", 1)["sd"][("date", "p50")] == 47.8
    assert V.load_noise(str(f), "normal", "all", 2) is None
    assert V.load_noise(str(f), "slow", "all", 2)["sd"][("date", "p50")] == 9.0
    assert V.load_noise(str(f), "slow", "all", 1) is None
    assert V.load_noise(str(f), "slow", "all", 2)["design"] == 2


def test_a_folder_of_two_designs_is_refused_and_no_design_is_one():
    assert V.design_of([_pair(1), _pair(2)]) == 1
    assert V.design_of([_pair(1, 2), _pair(2, 2)]) == 2
    assert V.design_of([_pair(1), _pair(2, 2)]) is None
    assert V.design_of([{**_pair(1), "noMeta": True}, _pair(2, 2)]) == 2


@pytest.mark.parametrize("quiet, graded", [
    (lambda j: {"design": 2, "alone": False}, True),
    (lambda j: {"design": 2, "alone": j % 5 == 0}, True),     # 4 of 20 alone: 20%, under TURN_ALONE_MAX
    (lambda j: {"design": 2, "alone": j % 3 == 0}, False),    # 7 of 20: 35%
    (None, False),                                            # no turn stamped at all
])
def test_a_side_not_taken_in_turns_is_not_graded_on_date(quiet, graded):
    pairs = [_pair(1, 2, quiet), _pair(2, 2, lambda j: {"design": 2, "alone": False})]
    why = V.turns_why(pairs)
    assert (why is None) == graded, why
    if not graded:
        assert "1 base" in why and "2 base" not in why


def test_design_one_pairs_are_never_asked_for_turns():
    assert V.turns_why([_pair(1), _pair(2, 1)]) is None


def test_the_sweep_takes_every_timed_date_jump_in_a_turn():
    src = (RIG / "sweep.mjs").read_text(encoding="utf-8")
    calls = [m.start() for m in re.finditer(r"await dateJump\(", src)]
    assert len(calls) == 1, "one timed date jump in the sweep (the range board's): a second one would be timed outside the turn"
    i = calls[0]
    body = src[i - 2000:i + 2600]
    assert "const jump = async () => { if (await dateJump(" in body, "the jump is handed to the turn"
    call = re.search(r"t = await dateTurn\(\{([^}]*)\}\)", body)
    assert call, "the jump runs inside lib's dateTurn"
    args = call.group(1)
    for want in ("step: turnStep", "round: roundNow", "state: turnState", "settle: settlePage", "jump", "waitMs: TURN_WAIT_MS", "stop: ending"):
        assert want in args, f"dateTurn without {want!r}: {args}"
    assert "first" not in args, "who goes first is lib's (turnFirst of the round and step), never the sweep's"
    assert "if (SYNC) {" in body and "} else await jump()" in body, "a turn only with --sync"
    # the rows held during the turn, written after it with the stamp it RETURNED
    assert "rowHold = held" in body and "rowHold = null" in body
    assert "writeResult(row.trigger === 'date' ? { ...markPeerFirst(row, t), turn: turnStamp(t), ...(RANGE_PLAN ? { plan: kk, scrolled } : {}) } : row)" in body
    stamp = re.search(r"const turnStamp = \(t\) => t \? \{([^}]*)\}", src)
    assert stamp and "quiet: t.quiet" in stamp.group(1) and "first: t.first" in stamp.group(1) and "overlapMs: t.overlapMs" in stamp.group(1), "the stamp is the turn's own result"
    assert re.search(r"quiet: false, why: 'the turn did not finish'", src), "a turn that threw is never stamped quiet"
    assert "emitRow(net ? { ...full, net } : full)" in src and "const emitRow = (o) => { if (rowHold) rowHold.push(o); else writeResult(o) }" in src
    # the steps: per box window, one per loop, a loop that never reached its turn skipped out loud
    assert "scope = `w${windowNow ?? roundNow}`" in src and "windowNow = w.start" in src
    assert "const turnStep = SYNC ? STEPS.take(scope) : null" in body
    assert re.search(r"finally \{\s*if \(SYNC && !took\) \{ skipTurn\(\{ dir: SYNC, slot: SLOT, scope, step: turnStep \}\)", body), "a failed loop's step is skipped out loud"
    assert "took = true" in body
    assert re.search(r"\} finally \{ if \(SYNC\) leaveTurns\(SYNC, SLOT, scope\) \}", src) and "if (SYNC) rejoinTurns(SYNC, SLOT, scope)" in src
    assert "turns: meta.turns" in src, "rig-meta.json carries the turn facts"


def test_the_settle_waits_for_a_quiet_page_bounded():
    src = (RIG / "sweep.mjs").read_text(encoding="utf-8")
    m = re.search(r"async function settlePage\(\) \{(.*?)\n\}", src, re.S)
    assert m, "settlePage"
    body = m.group(1)
    assert "SETTLE_QUIET_MS = 1000, SETTLE_CAP_MS = 8000" in src
    assert "!inFlight.size && now - barsActiveAt >= SETTLE_QUIET_MS && q >= SETTLE_QUIET_MS" in body, "quiet = no bars request and no long frame for 1 s"
    assert "now - t0 >= SETTLE_CAP_MS" in body, "capped"
    assert "__sweep.quietMs()" in body
    assert src.count("barsActiveAt = Date.now()") == 2, "a bars request's start and end both move the settle"
    probe = (RIG / "page-probe.js").read_text(encoding="utf-8")
    assert re.search(r"api\.quietMs = \(\) => Math\.round\(performance\.now\(\) - longFrames\.reduce", probe)
    assert "settleSec" in src and "settleCapped" in src, "the settle is recorded in rig-meta"


def _p3(n, notq=(), first=lambda j: j % 2 == 0, ms=lambda s, j: 100, n_date=20, cand_notq=None, settle=lambda s, j: (1000, 1200), why=lambda s, j: None,
        alone=lambda s, j: False, stopped=None):
    meta = {"mix": "all", "triggers": ["tf", "date", "range"], "design": 3}
    if stopped:
        meta["sides"] = {s: {"meta": {"turns": {"stopped": n_}}} for s, n_ in stopped.items()}
    def side(s):
        nq = cand_notq if (s == "cand" and cand_notq is not None) else notq
        out = []
        for j in range(n_date):
            t = {"design": 3, "first": first(j), "quiet": j not in nq, "alone": alone(s, j)}
            if settle(s, j) is not None:
                t["settleMs"] = dict(zip(("arrive", "done"), settle(s, j)))
            if why(s, j):
                t["why"] = why(s, j)
            out.append({"surface": "charts", "trigger": "date", "board": "range", "ms": ms(s, j), "sym": f"S{j}", "status": "shown", "charts": [], "turn": t})
        return out
    return {"n": str(n), "base": side("base"), "cand": side("cand"), "meta": meta, "ok": True, "why": []}


def test_design_three_grades_quiet_jumps_only_and_counts_them_for_min_extra():
    p = _p3(1, notq=(3, 7), ms=lambda s, j: 5000 if j in (3, 7) else 100)
    V.mark_quiet([p])
    assert [r["ms"] for r in p["base"] if V.scored(r)] == [100] * 18, "not-quiet jumps are never graded"
    assert V.n_of(p["base"], "date") == 18
    assert sum(1 for r in p["base"] if V.scored_any(r)) == 20, "the counts still see every jump"
    V.mark_quiet([p])   # idempotent
    assert V.n_of(p["base"], "date") == 18
    # design 2: the stamp before the jump (`quiet.alone`)
    q = {"n": "1", "meta": {"design": 2}, "base": [{"surface": "charts", "trigger": "date", "ms": 1, "quiet": {"alone": a}} for a in (False, True, False)], "cand": []}
    V.mark_quiet([q])
    assert V.n_of(q["base"], "date") == 2


def test_min_extra_is_counted_on_quiet_jumps():
    good = [_p3(i + 1, notq=(0, 5), n_date=9) for i in range(2)]   # 2 of 9 not quiet (22%: under the gate), 7 quiet
    V.mark_quiet(good)
    assert "fewer than" in (V.gradable(good).get("date") or "")
    good = [_p3(i + 1, notq=(0, 5), n_date=10) for i in range(2)]  # 8 quiet
    V.mark_quiet(good)
    assert V.gradable(good).get("date") is None


def test_the_share_rule_is_pooled_over_the_pairs_never_one_pair():
    # round 4: one pair 3 jumps apart (15 points: round 3 fired) is no rule; the swap test needs the pairs to agree
    assert V.share_why([_p3(1, cand_notq=(0, 5, 10))] + [_p3(i + 2) for i in range(7)]) is None
    # every pair's candidate 1 jump more: 8 of 8 agree (swap p 1/256), the sum 8 >= SHARE_MIN_EXCESS
    assert V.share_why([_p3(i + 1, cand_notq=(0,)) for i in range(8)]) is not None
    # one-sided: base the more contended favours base, never MORE
    assert V.share_why([_p3(i + 1, notq=(0,), cand_notq=()) for i in range(8)]) is None
    # the sum must reach SHARE_MIN_EXCESS: 2 pairs of 1 each (swap p 1/4 too) is not enough
    assert V.share_why([_p3(i + 1, cand_notq=(0,)) for i in range(2)]) is None
    assert V.SHARE_MIN_EXCESS == 3 and V.ALPHA["share"] == 0.0125


def test_the_date_order_gap_is_cand_minus_base_of_the_second_vs_first_log_shift():
    # base: second-position jumps 40% slower than first; the candidate: no gap. d = 0 - log(1.4)
    p = _p3(1, ms=lambda s, j: (100 + 3 * ((j // 2) % 5)) * (1.4 if s == "base" and j % 2 == 1 else 1.0))
    V.mark_quiet([p])
    (d,) = V.order_gaps([p])
    assert abs(d - (-math.log(1.4))) < 0.02, d
    # robust: one 30 s jump among the second-position ones moves the shift no more than any jump above the median
    q = _p3(1, ms=lambda s, j: 30000 if (s == "base" and j == 19) else 100 + j)
    V.mark_quiet([q])
    assert abs(V.order_gaps([q])[0]) < 0.05
    p2 = _p3(2, notq=tuple(range(1, 20, 2))[:7])   # only 3 second-position quiet jumps a side: under ORDER_MIN
    V.mark_quiet([p2])
    assert V.order_gaps([p2]) == []


def _ab3(pairs, noise=None):
    _c, lines, out = V.run_ab(pairs, "normal", noise, 4)
    return out, lines


def test_the_rigs_cap_and_wait_are_the_verdicts():
    src = (RIG / "sweep.mjs").read_text(encoding="utf-8")
    assert re.search(r"SETTLE_CAP_MS = %d\b" % V.SETTLE_CAP_MS, src), "verdict.py SETTLE_CAP_MS must be sweep.mjs's"
    assert re.search(r"const TURN_WAIT_MS = %d\b" % V.TURN_WAIT_MS, src), "verdict.py TURN_WAIT_MS must be sweep.mjs's"
    lib = (RIG / "lib.mjs").read_text(encoding="utf-8")
    assert "the other side did not answer in ${Math.round(waitMs / 1000)} s" in lib, "timed_out() reads this sentence"


def test_the_settle_of_a_side_its_cap_share_and_times_under_the_cap():
    p = _p3(1, settle=lambda s, j: (8000 if j % 4 == 0 else 900 + j, 1500 + 10 * j))
    st = V.settle_of(p["base"])
    assert st["n"] == 20 and st["capped"] == 12.5 and st["p50"] == pytest.approx(1595.0)
    assert st["arrive90"] < 8000, "the times are read under the cap: a capped settle is counted by `capped` alone"
    assert V.settle_of(_p3(1, settle=lambda s, j: None)["base"]) is None
    every = V.settle_of(_p3(1, settle=lambda s, j: (8000, 8000))["base"])
    assert every["capped"] == 100.0 and every["p90"] is None and every["arrive90"] is None


@pytest.mark.parametrize("cand_settle, why", [
    (lambda j: (1000, 2700), "settle done p50"),                         # the candidate's tail 1500 ms longer
    (lambda j: (2600, 1200), "settle arrive p90"),                       # (round 4, R3-4) its range presses' tail before the hand-over
    (lambda j: (8000 if j % 4 == 0 else 1000, 1200), "settle capped share"),  # 12.5 points of capped settles over base's 0, every pair
    (lambda j: None, "no settle recorded"),
])
def test_the_settle_is_unresolved_when_the_candidate_is_worse(cand_settle, why):
    pairs = [_p3(i + 1, settle=lambda s, j, i=i: (1000 + 7 * i, 1200 + 5 * i) if s == "base" else cand_settle(j)) for i in range(8)]
    _r, w = V.settle_reading(pairs, None, 8)
    assert any(why in x for x in w), w
    assert V.settle_reading([_p3(i + 1) for i in range(8)], None, 8)[1] == []


def test_the_settle_reads_the_aa_noise_and_never_a_gain():
    pairs = [_p3(i + 1, settle=lambda s, j: (1000, 1200 + (300 if s == "cand" else 0))) for i in range(8)]
    r, w = V.settle_reading(pairs, {"pairs": 8, "sd": {("settle", "p50"): 2000.0}}, 8)   # an A/A this noisy: 300 ms is within it
    assert r["p50"]["from"] == "aa" and r["p50"]["reading"] == "within noise" and not any("done p50" in x for x in w)
    r, w = V.settle_reading(pairs, {"pairs": 8, "sd": {("settle", "p50"): 100.0}}, 8)
    assert r["p50"]["reading"] == "worse"
    better = [_p3(i + 1, settle=lambda s, j: (1000, 1200 - (300 if s == "cand" else 0))) for i in range(8)]
    assert V.settle_reading(better, None, 8)[1] == []


def test_one_pairs_caps_are_no_rule_the_mean_reads_them():
    # round 4: round 3's per-pair +10-point capped rule is gone (it fired on 14-89% of same builds); one pair at 25%, an A/A this
    # noisy, is within noise
    pairs = [_p3(i + 1, settle=lambda s, j, i=i: (8000 if (i == 0 and s == "cand" and j % 2 == 0) else 1000, 1200)) for i in range(8)]
    r, w = V.settle_reading(pairs, {"pairs": 8, "sd": {("settle", m): 1e6 for m in V.SETTLE_METRICS}}, 8)
    assert r["capped"]["reading"] == "within noise" and w == [], w


def test_the_settle_test_spends_its_budget_split_over_its_metrics():
    assert V.SETTLE_METRICS == ("p50", "p90", "arrive90", "capped")
    assert sum(V.ALPHA.values()) == pytest.approx(V.ALPHA_TOTAL) and V.ALPHA_TOTAL == 0.10
    # a mean move just past t(0.99, 7) * sd / sqrt(8) fires, just under does not (one-sided ALPHA["settle"] / 4)
    q = V.t_q(1 - V.ALPHA["settle"] / 4, 7)
    for shift, fired in ((q * 400 / 8 ** 0.5 * 1.02, True), (q * 400 / 8 ** 0.5 * 0.98, False)):
        pairs = [_p3(i + 1, settle=lambda s, j: (1000, 1200 + (shift if s == "cand" else 0))) for i in range(8)]
        r, _w = V.settle_reading(pairs, {"pairs": 8, "sd": {("settle", "p50"): 400.0}}, 8)
        assert (r["p50"]["reading"] == "worse") is fired, (shift, r["p50"])


def test_t_quantiles():
    for p, df, want in ((0.975, 7, 2.365), (0.99, 11, 2.718), (0.995, 30, 2.750), (0.975, 1, 12.706), (0.99, 7, 2.998), (0.995, 7, 3.499)):
        assert V.t_q(p, df) == pytest.approx(want, abs=2e-3), (p, df)


def test_the_timeouts_pooled_one_sided_and_counted_from_rig_meta():
    to = lambda side, js: (lambda s, j: "the other side did not answer in 45 s" if s == side and j in js else None)  # noqa: E731
    assert V.timeouts_why([_p3(1, why=to("base", (0, 5, 10)))] + [_p3(i + 2) for i in range(7)]) is None, "one pair's run is no rule"
    assert V.timeouts_why([_p3(i + 1, why=to("base", (0,))) for i in range(8)]) is not None        # 8 of 8 pairs, sum 8
    assert V.timeouts_why([_p3(i + 1, why=to("cand", (0,))) for i in range(8)]) is None, "the reverse censors base's slowest: one-sided"
    lost = lambda s, j: "the other side did not answer in 0 s" if s == "base" else None  # noqa: E731
    assert V.timeouts_why([_p3(i + 1, why=lost) for i in range(8)]) is None, "a lost side's one look is not a timeout"
    # (R3-3) a turn whose jump wrote no row: counted from rig-meta turns.why, the larger of the two
    meta = [_p3(i + 1) for i in range(8)]
    for p in meta:
        p["meta"]["sides"] = {"base": {"meta": {"turns": {"why": {"the other side did not answer in 45 s": 2, "the other side has gone": 4}}}}}
    assert V.timeouts_side(meta[0], "base") == 2 and V.timeouts_side(meta[0], "cand") == 0
    assert V.timeouts_why(meta) is not None
    assert V.TIMEOUT_MIN_EXCESS == 3 and V.ALPHA["timeouts"] == 0.0125


def test_the_share_counts_alone_never_the_peers_stopped_turns():
    assert V.not_quiet_share(_p3(1, alone=lambda s, j: s == "cand" and j % 5 == 0), "cand") == (4, 20)
    assert V.share_why([_p3(i + 1, alone=lambda s, j: s == "cand" and j % 5 == 0) for i in range(8)]) is not None
    assert V.not_quiet_share(_p3(1, stopped={"base": 3}), "cand") == (0, 20), "which side is stopped at a window's end is a coin flip"
    assert V.share_why([_p3(i + 1, stopped={"base": 3}) for i in range(8)]) is None


def test_the_budget_holds_on_seeded_same_build_abs_and_a_regression_is_caught():
    assert V.budget_self_check(120) == 0


def test_pseudo_ab_reads_an_aa_as_same_build_abs(tmp_path):
    import random
    pairs = V.sim_pairs(random.Random(3), 8, 20)
    got = V.pseudo_ab(pairs, None, n=40, seed=2)
    assert got["runs"] == 40 and 0 <= got["falseMore"] <= 1 and got["budget"] == V.ALPHA_TOTAL
    sw = V.swap_pair(pairs[0])
    assert sw["base"] is pairs[0]["cand"] and sw["meta"]["sides"]["base"] == pairs[0]["meta"]["sides"]["cand"]
    # the run each pseudo-A/B reads is the tripwires' own: a candidate's settle 1500 ms longer trips it, the same pairs turned round do not
    bad = V.sim_pairs(random.Random(4), 8, 20, cand_done=1500.0)
    assert "settle" in V.tripwire_run(bad, None)
    assert "settle" not in V.tripwire_run([V.swap_pair(p) for p in bad], None), "one-sided: a faster candidate settle is never MORE"
    # and the pseudo-A/Bs turn pairs round by coin flips: the effect cancels, where unswapped it would trip every run
    assert V.pseudo_ab(bad, None, n=40, seed=2)["perRule"].get("settle", 0) < 0.5


def test_the_order_check_is_described_as_a_tripwire():
    doc = V.__doc__
    assert "A TRIPWIRE, NOT A GUARANTEE" in doc and "THE SETTLE, VETO-ONLY" in doc and "THE TIMEOUTS" in doc
    assert "THE TRIPWIRES' ONE BUDGET" in doc and "--pseudo-ab" in doc
    src = (RIG / "verdict.py").read_text(encoding="utf-8")
    assert "date ORDER (a TRIPWIRE, not a guarantee" in src, "the table says so too"


def test_design_five_drives_one_sequence_from_the_range_plan():
    """THE RANGE PLAN (design 5): drawn from the rig's own universe by (seed, pair); the range board's tickers, clicks, panes, presses
    and dates are the plan's, keyed by (round, step), never the build's packs, the ledger or the account's list as shown"""
    src = (RIG / "sweep.mjs").read_text(encoding="utf-8")
    lib = (RIG / "lib.mjs").read_text(encoding="utf-8")
    assert "export const TURN_DESIGN = 7" in lib   # (designs 6 and 7 keep design 5's plan: THE TYPED GAP below, the range press's first paint)
    i = src.index("THE RANGE PLAN (rig design 5): drawn once")
    plan = src[i:src.index("\n  universe = queue.map", i)]
    assert "const src = shuffle([...RANGE_UNIVERSE], rng(planSeed(SEED, PAIR_N)))" in plan, "the plan's source: the rig's universe, (seed, pair) only"
    assert "heldL" not in plan and "queue.map" not in plan and "used" not in plan.split("RANGE_PLAN = rangePlan", 1)[0], "never the packs, the queue or the ledger"
    assert "queue = queue.filter((p) => !planned.has(p.sym))" in plan, "the /charts stage never times a planned ticker"
    assert "hash: planHash(RANGE_PLAN)" in plan and "pair: PAIR_N" in plan
    assert "JSON.parse(readFileSync(join(RIG_DIR, 'range-universe.json'), 'utf8')).tickers" in src
    r = src.index("async range(n) {")
    body = src[r:r + 9000]
    assert "const ps = RANGE_PLAN ? planBlock(RANGE_PLAN, roundNow).map(" in body
    assert "const want = k == null ? null : planAt(RANGE_PLAN, roundNow, k)" in body and "rows.find((r) => r.sym === want)" in body, "the click is the plan's ticker, by name"
    planned = body.split("if (RANGE_PLAN) {", 1)[1].split("return miss(seen ? 'covered' : 'not hittable')", 1)[0]
    assert "keyedRnd('range-row'" not in planned and "pool" not in planned, "the plan's click never picks a row by its place on screen"
    assert "used.has(" not in planned and "planUsed.has(want)" in planned, "plan mode never reads the ledger (review R5-1c)"
    for why in ("'not in the list'", "'clicked already'", "'no list rows'"):
        assert why in planned, why
    assert "return miss(seen ? 'covered' : 'not hittable')" in body, "a row on the page never hit-testable is COVERED (an overlay)"
    assert "if (got === PLAN_MISS) { i++; continue }" in body and "if (!got) break" in body, "a miss skips its step, never ends the stage"
    assert "const kk = RANGE_PLAN && turnStep != null ? planKey(roundNow, turnStep) : i" in body
    for x in ("if (bit) await tfSwitch(ctx, null)", "const at = bit ? B : A", "const bit = (kk >> 1) % 2", "RANGES[kk % RANGES.length], RANGES[(kk + 3) % RANGES.length]",
              "keyedRnd(RANGE_PLAN ? `range-date-p${PAIR_N}` : 'range-date', kk)", "extra: { plan: planKey(roundNow, k), scrolled }", "plan: kk, scrolled"):
        assert x in body, x
    assert "rangePlan: meta.rangePlan ?? null" in src, "rig-meta records the plan"
    assert '"turns", "rangePlan", "bootCheck",' in (RIG / "pair.py").read_text(encoding="utf-8"), "pair.json carries it"
    assert '"--pair", str(a.pair)' in (RIG / "pair.py").read_text(encoding="utf-8") and "'pair', 'account-state'," in src, "pair.py passes the pair; the sweep knows the flag"


def test_the_range_universe_is_fixed_sorted_and_big_enough():
    u = json.loads((RIG / "range-universe.json").read_text(encoding="utf-8"))["tickers"]
    assert u == sorted(set(u)), "sorted, once each"
    assert len(u) >= 3 * 60 + 100, "a 20-minute side's 3 box rounds of 60, with room"
    assert all(re.fullmatch(r"[A-Z]{1,5}", t) for t in u), "plain tickers the list and the search take"
    assert "SQ" not in u, "a renamed ticker (SQ -> XYZ, 2025) is never in it"


def _p4(n, hb="h1", hc="h1", cand_state="fresh", cand_plan=lambda j: j, cand_date=lambda j: f"2020-01-{j % 28 + 1:02d}"):
    p = _p3(n)
    p["meta"]["design"] = 4
    p["meta"]["sides"] = {"base": {"meta": {"rangePlan": {"hash": hb} if hb else None, "isolation": {"accountState": "fresh"}}},
                          "cand": {"meta": {"rangePlan": {"hash": hc} if hc else None, "isolation": {"accountState": cand_state}}}}
    for s in V.SIDES:
        for j, r in enumerate(p[s]):
            r["plan"] = j if s == "base" else cand_plan(j)
            r["date"] = f"2020-01-{j % 28 + 1:02d}" if s == "base" else cand_date(j)
    return p


def test_design_four_dates_are_graded_only_on_one_sequence():
    assert V.plan_why([_p4(1)]) is None and V.plan_match(_p4(1)) == (1.0, 1.0)
    assert "plans h1 vs h2" in V.plan_why([_p4(1, hc="h2")])
    assert "none" in V.plan_why([_p4(1, hc=None)])
    assert "matched" in V.plan_why([_p4(1, cand_date=lambda j: "2019-05-05" if j % 3 == 0 else f"2020-01-{j % 28 + 1:02d}")])   # 7 of 20 off: 65%
    assert V.plan_why([_p4(1, cand_date=lambda j: "2019-05-05" if j == 0 else f"2020-01-{j % 28 + 1:02d}")]) is None             # 1 of 20 off: 95%
    assert "account states fresh vs account" in V.plan_why([_p4(1, cand_state="account")])
    assert "account states fresh vs none" in V.plan_why([_p4(1, cand_state=None)])
    p3 = _p3(1)
    assert V.plan_why([p3]) is None, "design 3 is read as it was"
    good = [_p4(i + 1, hc="h2") for i in range(2)]
    V.mark_quiet(good)
    assert "range plan" in (V.gradable(good).get("date") or "")
    assert V.PLAN_MATCH_MIN == 0.8


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_the_lib_self_check_of_the_turn_passes():
    r = subprocess.run(["node", str(RIG / "lib.mjs"), "--self-check"], capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stdout + r.stderr
    assert "the quiet date turn" in r.stdout
    # (design 7) the real page-probe in a simulated page: a pending Origin press paints once at its view's move, real two-paints stay staged
    assert "the range press (design 7, the real page-probe in a simulated page)" in r.stdout


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_the_offline_reclassifier_self_check_passes():
    """(design 7) reclassify.mjs reads design-6 rows the design-7 way: a pending Origin press cleared, a real two-paint kept"""
    r = subprocess.run(["node", str(RIG / "reclassify.mjs"), "--self-check"], capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stdout + r.stderr
    assert "a fill or a reversal after the re-base and a 3M press stay staged" in r.stdout


def test_design_7_a_range_press_paints_when_its_view_moves_or_the_member_sees_its_rows():
    """(design 7) page-probe viewThere: a range press is the view's move, or rows the member sees under the old view (design 6 took the store's row count under the old view
    as the press's paint: Origin@60 staged 44 of 115 slow presses of master's own design-6 rows); a date jump keeps the row count, the
    sweep stamps the design it runs, and the grader never reads another design's noise for design 7 (verdict.py OWN_AA_FROM)"""
    probe = (RIG / "page-probe.js").read_text(encoding="utf-8")
    assert "if (view.kind === 'range') return viewMoved(b, s) || seenUnderOldView(b, s)\n" in probe.replace("\r\n", "\n")
    # (review of #6608) rows the member sees under the old view: a blank left edge filled, or bars appended (a prepend inside the rows is not)
    assert "(b.fr != null && b.ni != null && b.fr > b.ni + 1) || (o0 === o1 && Number(n1) > Number(n0))" in probe
    assert "stamp_why = design_stamp_why(pairs)" in (RIG / "verdict.py").read_text(encoding="utf-8"), "pair.json's design is held to the sweep's stamp"

    assert "const moved = viewMoved(b, s) || s.hk !== b.hk" in probe
    assert "at: Math.round(now() - c.first.t)" in probe, "the late first read is stamped with its time (lib.mjs viewSteps orders the log by it)"
    lib = (RIG / "lib.mjs").read_text(encoding="utf-8")
    assert "export const TURN_DESIGN = 7" in lib and "'range-moved-view'" in lib
    assert V.OWN_AA_FROM == 7 == V.DESIGN["all"]


def test_verdict_refuses_a_folder_of_two_designs(tmp_path):
    for n, design in ((1, None), (2, 2)):
        d = tmp_path / f"pair-{n}"
        for side in ("base", "cand"):
            (d / side).mkdir(parents=True)
            (d / side / "results.jsonl").write_text("", encoding="utf-8")
        (d / "pair.json").write_text(json.dumps({"mix": "all", **({"design": design} if design else {})}), encoding="utf-8")
    for extra in ([], ["--aa"]):
        r = subprocess.run([sys.executable, str(RIG / "verdict.py"), str(tmp_path), "--device", "normal", *extra], capture_output=True, text=True, timeout=120)
        assert r.returncode == 2 and "two rig designs" in r.stdout, (extra, r.returncode, r.stdout[-400:])


def test_the_event_rule_fires_on_an_excess_in_two_pairs_never_one_session_alone():
    """(round 5, R4-2) round 4's swap of the pairs' signs could not fire below 7 of 8 pairs: [5,5,5,0,0,0,0,0] passed (p 0.125)"""
    to = lambda side, js: (lambda s, j: "the other side did not answer in 45 s" if s == side and j in js else None)  # noqa: E731
    two = [_p3(1, why=to("base", range(5))), _p3(2, why=to("base", range(5)))] + [_p3(i + 3) for i in range(6)]
    assert V.timeouts_why(two) is not None, "the excess concentrated in 2 pairs must fire (10 vs 0: p 1/1024)"
    three = [_p3(i + 1, why=to("base", range(5))) for i in range(3)] + [_p3(i + 4) for i in range(5)]
    assert V.timeouts_why(three) is not None, "the review's [5,5,5,0,0,0,0,0]"
    one = [_p3(1, why=to("base", range(15)))] + [_p3(i + 2) for i in range(7)]
    assert V.timeouts_why(one) is None, "one session's run is capped at EVENT_CAP (6 vs 0: p 1/64)"
    assert V.share_why([_p3(1, cand_notq=range(5)), _p3(2, cand_notq=range(5))] + [_p3(i + 3) for i in range(6)]) is not None
    assert V.share_why([_p3(1, cand_notq=range(5), notq=range(4)), _p3(2, cand_notq=range(5), notq=range(4))]) is None, "against base's own"
    # the exact rule
    assert V.event_excess([(5, 0), (5, 0)], 0.0125, 3)[0] and not V.event_excess([(15, 0)], 0.0125, 3)[0]
    assert V.event_excess([(15, 0)], 0.0125, 3)[1] == V.EVENT_CAP == 6
    assert not V.event_excess([(4, 1), (4, 1)], 0.0125, 3)[0], "8 vs 2: P = 0.055"
    assert V.binom_tail(7, 7) == 1 / 128 and V.binom_tail(0, 5) == 1.0
    assert V.event_detectable(0.0125, 3) == (7, 2), "fires from 7 events over at least 2 pairs"
    assert sum(V.ALPHA.values()) == pytest.approx(V.ALPHA_TOTAL) and set(V.ALPHA) == {"settle", "order", "share", "timeouts", "warm"}


def _p4w(n, warm_cand=lambda j: False, warm_base=lambda j: False):
    p = _p3(n)
    p["meta"]["design"] = 4
    for s, f in (("base", warm_base), ("cand", warm_cand)):
        for j, r in enumerate(p[s]):
            r["turn"]["design"] = 4
            r["turn"]["windows"] = {"asked": 2, "peerFirst": 1 if f(j) else 0}
    return p


def test_the_cross_warm_share_is_held_equal_between_the_sides_one_sided():
    even = [_p4w(i + 1, warm_cand=lambda j: not j % 2, warm_base=lambda j: j % 2 == 1) for i in range(8)]   # each side warmed when second
    V.mark_quiet(even)
    rd, why = V.warm_reading(even)
    assert why is None and rd["excess"] == 0 and rd["pairs"] == 8
    more = [_p4w(i + 1, warm_cand=lambda j: j < 14, warm_base=lambda j: j < 6) for i in range(8)]
    V.mark_quiet(more)
    rd, why = V.warm_reading(more)
    assert why is not None and "base had asked the server for first" in why, why
    assert rd["excess"] > 0 and rd["p"] < V.ALPHA["warm"]
    less = [_p4w(i + 1, warm_cand=lambda j: j < 6, warm_base=lambda j: j < 14) for i in range(8)]
    V.mark_quiet(less)
    assert V.warm_reading(less)[1] is None, "base warmed by the candidate more often is base's favour: never MORE"
    assert V.warm_reading([_p3(1)])[0] is None, "design 3 has no cross-warm stamp"
    g = V.tripwires(more, None, 4, ["date"], ["date"])
    assert "warm" in g["tripped"] and any("CROSS-WARM" in x for x in g["lines"]) and any("by position" in x for x in g["lines"])
    assert V.WARM_MIN_EXCESS == 3 and V.ALPHA["warm"] == 0.015


def test_every_tripwire_prints_its_detectable_effect():
    pairs = [_p3(i + 1, settle=lambda s, j, i=i: (1000 + 7 * i, 1200 + 5 * i + (8000 if j % 3 == 0 and s == "cand" and i % 2 else 0))) for i in range(8)]
    for p in pairs:
        p["meta"]["design"] = 3
    V.mark_quiet(pairs)
    g = V.tripwires(pairs, None, 3, ["date"], ["date"])
    text = "\n".join(g["lines"])
    assert "detectable at 80% about" in text and "per-SIDE regime" in text and "passes unseen" in text
    assert "THE SHARE (events" in text and "THE TIMEOUTS (events" in text
    assert all("detectable" in x for x in g["settle"].values())
    src = (RIG / "verdict.py").read_text(encoding="utf-8")
    assert "MODEL power (the simulation's own spreads" in src, "the self-check's power is labelled the model's"


def test_the_cross_warm_stamp_is_written_by_the_sweep():
    src = (RIG / "sweep.mjs").read_text(encoding="utf-8")
    assert "asked: RANGE_PLAN ? (start) => windowsAsked(held, start) : null" in src
    assert "...(t.windows ? { windows: t.windows } : {})" in src
    assert "(e.source === 'lake' || e.source === 'origin')" in src, "a window the server answered, never the device's own"
    lib = (RIG / "lib.mjs").read_text(encoding="utf-8")
    assert "pj && pj.start < start && Array.isArray(pj.asked)" in lib, "only the peer's EARLIER jump warms this one"


def test_both_accounts_start_from_one_member_snapshot_without_a_write():
    iso = (RIG / "isolate.mjs").read_text(encoding="utf-8")
    i = iso.index("if (snapshot) {")
    blk = iso[i:i + 500]
    assert "for (const k of Object.keys(prefs)) { iso.dropped.add(k); delete prefs[k] }" in blk, "none of the account's keys"
    assert "for (const [k, v] of Object.entries(snapshot)) if (!want || want.has(k)) prefs[k] = v" in blk
    assert iso.index("for (const [k, v] of Object.entries(iso.store))", i) > i, "this browser's own writes still answer over the snapshot"
    assert "version: snapshot ? SNAPSHOT_VERSION :" in iso, "one board revision on both sides, never the account's"
    assert "accountState: iso.accountState, snapshotHash: iso.snapshotHash, accountVersion: iso.accountVersion, dropped: { n: iso.dropped.size, keys:" in iso, "names and a count, never a value"
    src = (RIG / "sweep.mjs").read_text(encoding="utf-8")
    assert "const SNAPSHOT_ON = ISOLATE === 'browser' && opt['account-state'] !== 'account'" in src, "every mix, not only the range runs"
    assert "snapshot: SNAPSHOT_ON ? MEMBER_SNAPSHOT : null, snapshotHash: SNAPSHOT_ON ? SNAPSHOT_HASH : null, say })" in src


def test_the_member_snapshot_is_synthetic_and_parses_as_the_app_reads_it():
    snap = json.loads((RIG / "member-snapshot.json").read_text(encoding="utf-8"))
    prefs = snap["prefs"]
    assert "SYNTHETIC" in snap["about"]
    auth = (ROOT / "api/routers/auth.py").read_text(encoding="utf-8")
    for k, v in prefs.items():
        assert isinstance(v, str), f"{k}: the server answers preferences as strings"
        # (an opaque key, or one with its own named schema: `"notebook_tips": "notebook_tips"`, checked by its validator)
        assert re.search(r'^\s+"%s": (_PREF_|"%s")' % (re.escape(k), re.escape(k)), auth, re.M), f"{k} is a key the server allows"
    text = json.dumps(prefs)
    for bad in ("@", "bench", "token", "secret", "password", "Bearer"):
        assert bad.lower() not in text.lower(), f"no {bad!r} in a synthetic snapshot"
    lay = json.loads(prefs["charts_workspace_layout"])
    assert lay["cols"] == 24 and {w["type"] for w in lay["widgets"]} <= {"chart", "tradeExchangeNews", "themes", "notebook", "optionsflow"}
    tr = json.loads(prefs["tracings_doc"])   # (drawingsStore.importTracings: tracings non-empty, byTracing an object of sym -> [drawing])
    assert tr["tracings"] and isinstance(tr["byTracing"], dict) and tr["activeId"] in {t["id"] for t in tr["tracings"]}
    drawings = [d for m in tr["byTracing"].values() for lst in m.values() for d in lst]
    assert 5 <= len(drawings) <= 20 and all(d["id"] and d["type"] in ("trendline", "horizontal") and d["points"] for d in drawings)
    assert set(json.loads(prefs["charts_workspace_groups"])) == {"A", "B", "C", "D"}


def test_the_paired_date_estimator():
    """(design 5, review R5-4) position-stratified Hodges-Lehmann of matched steps; a stratum under 4 is not read"""
    assert V.hl1([1.0]) == 1.0 and V.hl1([0.0, 1.0, 2.0]) == pytest.approx(1.0) and V.hl1([0.0, 1.0, 10.0]) == pytest.approx(3.0)
    def pair(n, k=12, cand=lambda j: 100.0, base=lambda j: 100.0, slot_cand=2, steps=None):
        p = _p3(n, n_date=k, ms=lambda s, j: cand(j) if s == "cand" else base(j))
        p["meta"]["design"] = 5
        p["meta"]["slots"] = {"cand": slot_cand, "base": 3 - slot_cand}
        for s in V.SIDES:
            for j, r in enumerate(p[s]):
                r["turn"]["design"] = 5
                r["turn"]["first"] = (j % 2 == 0) == (s == "base")
                r.update(plan=j, date=f"2020-01-{j + 1:02d}")
        V.mark_quiet([p])
        return p
    p = pair(1, cand=lambda j: 110.0)
    e = V.phl_pair(p)
    assert e == pytest.approx(math.log(1.1), abs=1e-9)
    # a position effect on both sides (second 30% slower) cancels exactly
    q = pair(2, cand=lambda j: 100.0 * (1.3 if j % 2 == 0 else 1.0), base=lambda j: 100.0 * (1.3 if j % 2 == 1 else 1.0))
    assert V.phl_pair(q) == pytest.approx(0.0, abs=1e-9)
    assert V.phl_pair(pair(3, k=7)) is None, "3 steps in a stratum: not read"
    rd = V.phl_reading([pair(i + 1, cand=lambda j, i=i: 100.0 * (1.0 + 0.01 * i)) for i in range(4)], None, 100.0)
    assert rd["pairs"] == 4 and rd["vetoOnly"] and rd["from"] == "pairs" and rd["tol"] >= V.PHL_FLOOR and rd["slotTerm"] is not None
    aa = lambda sd_, n_e=8: {"pairs": 12, "sd": {("date", "phl"): sd_}, "paired": {("date", "phl"): {"sd": sd_, "n": n_e}}}  # noqa: E731
    rd = V.phl_reading([pair(i + 1, cand=lambda j: 140.0) for i in range(4)], aa(0.05), 100.0)
    assert rd["reading"] == "worse" and not rd["vetoOnly"] and rd["from"] == "aa" and rd["ms"] == pytest.approx(40.0, abs=0.5)
    # (round 7, R6-4a) df = n_e - 1, the A/A pairs that YIELDED an e_p, never the A/A's pair count; no n_e: not read
    assert rd["df"] == 7 and V.phl_reading([pair(i + 1) for i in range(4)], aa(0.05, n_e=3), 100.0)["df"] == 2
    assert V.phl_reading([pair(i + 1) for i in range(4)], {"pairs": 12, "sd": {("date", "phl"): 0.05}, "paired": {("date", "phl"): {"sd": 0.05}}}, 100.0)["vetoOnly"]
    # (R6-4b) THE SLOT BOUND for any k: |slot| * imbalance / k past tol / 2 is flagged (never an ARM)
    odd = [pair(i + 1, cand=lambda j, i=i: 100.0 * (1.2 if i % 2 == 0 else 1.0), slot_cand=2 if i % 2 == 0 else 1) for i in range(3)]
    r3 = V.phl_reading(odd, aa(0.01), 100.0)
    assert r3["slotImbalance"] == 1 and r3["slotUnbalanced"]
    even = [pair(i + 1, cand=lambda j, i=i: 100.0 * (1.2 if i < 3 else 1.0), slot_cand=2 if i < 3 else 1) for i in range(4)]
    r4 = V.phl_reading(even, aa(0.01), 100.0)
    assert r4["pairs"] == 4 and r4["slotImbalance"] == 2 and r4["slotUnbalanced"], "an EVEN k can be slot-unbalanced too"
    bal = [pair(i + 1, cand=lambda j, i=i: 100.0 * (1.2 if i % 2 == 0 else 1.0), slot_cand=2 if i % 2 == 0 else 1) for i in range(4)]
    assert V.phl_reading(bal, aa(0.01), 100.0)["slotImbalance"] == 0 and not V.phl_reading(bal, aa(0.01), 100.0)["slotUnbalanced"], "balanced: the slot cancels"
    # unmatched rows are excluded: the candidate's dates moved
    m = pair(5)
    for r in m["cand"]:
        r["date"] = "1999-01-01"
    assert V.phl_steps(m) == []
    assert V.PHL_MIN_STRATUM == 4 and V.PHL_FLOOR == 0.02


def test_a_jump_whose_asked_threw_is_counted_apart():
    p = _p4w(1, warm_cand=lambda j: False)
    p["cand"][0]["turn"]["windows"] = {"asked": 0, "peerFirst": 0, "askedError": True}
    V.mark_quiet([p])
    assert V.asked_errors(p, "cand") == 1 and V.warm_counts(p)["cand"][1] == 19, "never read as a cold jump"
    tc = V.touch_cells(p, "base")
    assert tc["first"]["n"] + tc["second"]["n"] == 20 and tc["first"]["touched"] == tc["first"]["n"]
    lib = (RIG / "lib.mjs").read_text(encoding="utf-8")
    assert "catch { mine = []; askedError = true }" in lib

def test_the_paired_estimators_self_check_passes():
    """(design 5, review R5-4 item 9) a same build at its level, +10% caught, a position effect cancelled, an asymmetric warm the MH's"""
    assert V.phl_self_check(200) == 0


def test_the_boot_check_records_overlays_without_a_screenshot_or_text():
    """(design 5, review R5-2) after the first board: open dialogs and covered list rows, named by tag / test id / class only"""
    src = (RIG / "sweep.mjs").read_text(encoding="utf-8")
    i = src.index("THE BOOT CHECK")
    blk = src[i:i + 3200]
    for x in ("[role=\"dialog\"],[role=\"alertdialog\"],[aria-modal=\"true\"],dialog[open]", "document.elementFromPoint", "(${bootRows})("):
        assert x in blk, x
    assert "innerText" not in blk and "textContent" not in blk, "never a page's text"
    assert "captureScreenshot" not in src, "the rig still takes no screenshot (sweep.mjs header)"
    assert "bootCheck: meta.bootCheck ?? null" in src and '"rangePlan", "bootCheck",' in (RIG / "pair.py").read_text(encoding="utf-8")


def test_the_paired_decision_veto_only_the_slot_bound_and_its_aa():
    base = {"reading": "better", "vetoOnly": True, "slotUnbalanced": False, "pairs": 8, "slotTerm": 0.0, "slotImbalance": 0, "slotBias": 0.0, "tol": 0.03}
    d = V.paired_decision(base)
    assert d["gain"] and not d["gainCounts"] and "not counted" in d["gain"][0], "no A/A of date|phl yet: a gain is printed, never counted"
    d = V.paired_decision({**base, "vetoOnly": False})
    assert d["gain"] and d["gainCounts"]
    d = V.paired_decision({**base, "reading": "worse"})
    assert d["worse"] == ["paired worse"], "a WORSE counts even veto-only"
    d = V.paired_decision({**base, "reading": "within noise", "slotUnbalanced": True, "pairs": 6, "slotTerm": 0.08, "slotImbalance": 2, "slotBias": 0.027})
    assert d["unresolved"] and "slot term" in d["unresolved"][0] and "a bound" in d["unresolved"][0], "a slot bias past tol / 2: never an ARM"
    assert V.paired_decision(None)["unresolved"], "not read: never an ARM"
    # (round 7, R6-3) design 5 is never an ARM until a design-5 A/A holding date|phl AND date|pos is on file
    d = V.paired_decision({**base, "vetoOnly": False, "reading": "within noise"}, ("date|pos",))
    assert any("needs its A/A" in u and "date|pos" in u for u in d["unresolved"]) and "needs its A/A" in d["marks"]
    assert V.paired_decision(None, ("date|phl", "date|pos"))["unresolved"][-1].startswith("date: design 5 needs its A/A")
    assert not V.paired_decision({**base, "vetoOnly": False, "reading": "within noise"})["unresolved"], "the control: with both on file, nothing"
    src = (RIG / "verdict.py").read_text(encoding="utf-8")
    assert 'elif g and not (paired and not pd["gainCounts"]):' in src and "unresolved += pd[\"unresolved\"]" in src, "run_ab applies it"


def _p5(n, k=12, cand=lambda j, first: 100.0, base=lambda j, first: 100.0, slot_cand=2):
    p = _p3(n, n_date=k, ms=lambda s, j: 100.0)
    p["meta"]["design"] = 5
    p["meta"]["slots"] = {"cand": slot_cand, "base": 3 - slot_cand}
    for s in V.SIDES:
        for j, r in enumerate(p[s]):
            r["turn"]["design"] = 5
            r["turn"]["first"] = first = (j % 2 == 0) == (s == "base")
            r.update(plan=j, date=f"2020-01-{j + 1:02d}", ms=(cand if s == "cand" else base)(j, first))
    V.mark_quiet([p])
    return p


def test_the_position_rule_reads_both_sides_second_jump_penalties_on_the_matched_steps():
    """(round 7, review R6-3) d_p = (HL(base first) - HL(cand first)) / 2 = (pi_c + pi_b) / 2; e_p = delta + (pi_c - pi_b) / 2"""
    pen = lambda m: (lambda j, first: 100.0 * (1.0 if first else m))  # noqa: E731
    p = _p5(1, cand=pen(1.2), base=pen(1.2))
    assert V.pos_pair(p) == pytest.approx(math.log(1.2), abs=1e-9) and V.phl_pair(p) == pytest.approx(0.0, abs=1e-9)
    q = _p5(2, cand=pen(1.0), base=pen(1.4))   # cross-billing: only base's second jumps slower
    assert V.pos_pair(q) == pytest.approx(math.log(1.4) / 2, abs=1e-9) and V.phl_pair(q) == pytest.approx(-math.log(1.4) / 2, abs=1e-9)
    aa = {"paired": {("date", "pos"): {"mean": 0.0, "sd": 0.02, "n": 8}}}
    rd, why = V.pos_reading([_p5(i + 1, cand=pen(1.0), base=pen(1.4)) for i in range(4)], aa)
    assert why and "position" in why and rd["d"] == pytest.approx(math.log(1.4) / 2, abs=1e-4) and rd["alpha"] == V.ALPHA["order"]
    rd, why = V.pos_reading([_p5(i + 1, cand=pen(1.4), base=pen(1.0)) for i in range(4)], aa)
    assert why, "the candidate's second jumps billed too"
    rd, why = V.pos_reading([_p5(i + 1) for i in range(4)], {"paired": {("date", "pos"): {"mean": math.log(1.3), "sd": 0.02, "n": 8}}})
    assert why and rd["d"] < 0, "two-sided: a penalty that FELL off the A/A's (one side's second jumps billed less) fires too"
    rd, why = V.pos_reading([_p5(i + 1, cand=pen(1.2), base=pen(1.2)) for i in range(4)], {"paired": {("date", "pos"): {"mean": math.log(1.2), "sd": 0.02, "n": 8}}})
    assert rd and why is None, "the control: the same penalty as its A/A's MEAN (a real penalty, not 0) is no reading"
    assert V.pos_reading([_p5(i + 1) for i in range(4)], None) == (None, None), "no A/A of date|pos: not read (and design 5 is never an ARM)"
    src = (RIG / "verdict.py").read_text(encoding="utf-8")
    assert 'tol = q * aa["sd"] * math.sqrt(1.0 / k + 1.0 / n_aa)' in src and "t_q(1 - ALPHA[\"order\"] / 2, max(1, n_aa - 1))" in src
    assert "if design >= 5:   # (round 7, R6-3: the position rule holds the order's slice" in src, "the order's slice, never a new one"


def test_an_aa_of_design_five_keeps_phl_with_n_e_and_pos_with_its_mean():
    good = [_p5(i + 1, cand=lambda j, first: 100.0 * (1.0 if first else 1.1), base=lambda j, first: 100.0 * (1.0 if first else 1.1 + 0.01 * i)) for i in range(4)]
    for p in good:
        p["meta"].update(mix="all", triggers=["date"])
    src = (RIG / "verdict.py").read_text(encoding="utf-8")
    assert 'paired["date|phl"] = {"sd": round(rms(es), 4), "n": len(es)}' in src
    assert 'paired["date|pos"] = {"mean": round(sum(ds) / len(ds), 4), "sd": round(sd(ds), 4), "n": len(ds)}' in src
    n = V.noise_of_entry({"sd": {"date|phl": 0.03}, "pairs": 10, "paired": {"date|phl": {"sd": 0.03, "n": 7}, "date|pos": {"mean": 0.05, "sd": 0.02, "n": 7}}}, "all", 5)
    assert V.aa_phl(n) == (0.03, 7) and V.aa_pos(n)["mean"] == 0.05
    assert V.aa_pos({"paired": {("date", "pos"): {"sd": 0.02, "n": 8}}}) is None, "an sd without its MEAN: the rule cannot be read"
    assert V.aa_pos({"paired": {("date", "pos"): {"mean": 0.0, "sd": 0.02, "n": 1}}}) is None and V.aa_phl({"paired": {("date", "phl"): {"sd": 0.02, "n": 1}}}) == (None, None)


@pytest.mark.parametrize("boot,miss,why_cand,want", [
    ({"dialogs": 0, "rows": 20, "covered": 0}, (0, 0), {}, None),
    ({"dialogs": 1, "dialogNames": ["div.tour"], "rows": 20, "covered": 0}, (0, 0), {}, "1 dialog(s) open"),
    ({"dialogs": 0, "rows": 20, "covered": 2}, (0, 0), {}, "2 of 20 list rows covered"),
    ({"err": "x"}, (0, 0), {}, "boot check failed"),
    (None, (0, 0), {}, "no boot check"),
    ({"dialogs": 0, "rows": 20, "covered": 0}, (0, 1), {"not hittable": 1}, "plan misses not hittable 1"),
    ({"dialogs": 0, "rows": 20, "covered": 0}, (0, 1), {"no list rows": 1}, "plan misses no list rows 1"),
    ({"dialogs": 0, "rows": 20, "covered": 0}, (1, 4), {"not in the list": 4}, "more than 2 apart"),
    ({"dialogs": 0, "rows": 20, "covered": 0}, (0, 2), {"clicked already": 2}, None),
])
def test_the_boot_and_the_plans_misses_gate_date_and_range(boot, miss, why_cand, want):
    """(round 7, review R6-1) a dialog, covered rows, a failed or missing boot check, a covered / not hittable / empty-list miss, or
    miss counts more than 2 apart: date AND range not graded (MORE)"""
    p = _p5(1)
    clean = {"dialogs": 0, "rows": 20, "covered": 0}
    for s in V.SIDES:
        m = p["meta"].setdefault("sides", {}).setdefault(s, {}).setdefault("meta", {})
        m["bootCheck"] = (boot if s == "cand" else clean)
        m["rangePlan"] = {"hash": "h", "miss": miss[0] if s == "base" else miss[1], "missWhy": why_cand if s == "cand" else ({"not in the list": miss[0]} if miss[0] else {})}
    got = V.boot_why([p])
    assert (got is None) if want is None else (want in got), got
    src = (RIG / "verdict.py").read_text(encoding="utf-8")
    assert '(boot_why(good) if t in ("date", "range") else None)' in src, "both the date and the range rows"
    assert V.BAD_MISSES == ("covered", "not hittable", "no list rows") and V.MISS_GAP_MAX == 2


def test_the_member_snapshot_marks_every_first_run_offer_done_and_carries_indicators():
    """(round 7, review R6-2) an ORDINARY member: every first-run / seen key the app reads, in the value its reader takes as done"""
    prefs = json.loads((RIG / "member-snapshot.json").read_text(encoding="utf-8"))["prefs"]
    assert prefs["app_onboarding"] == "done" and prefs["whats_new_seen"] == "2099-12-31"
    for k in ("journal_onboarding_dismissed", "terminal_orientation_seen", "screener_rs_note_seen"):
        assert prefs[k] == "1", k
    assert json.loads(prefs["notebook_tour"])["state"] == "done" and json.loads(prefs["notebook_getting_started"])["state"] == "done"
    assert json.loads(prefs["notebook_starter_pack"])["state"] == "dismissed" and prefs["notebook_kind_mapping"] == "dismissed"
    assert "rsLine" in json.loads(prefs["indicator_tours_seen"])
    # every registered notebook tour beyond the base one, read from the tour files (asking the module, not a list kept here)
    tours = ROOT / "app" / "src" / "pages" / "journal-2-0" / "components" / "notebook" / "onboarding" / "tours"
    ids = {m for f in tours.glob("*.js") if not f.name.endswith((".steps.js", ".test.js")) and f.name != "index.js"
           for m in re.findall(r"^    id: '([a-z0-9-]+)'", f.read_text(encoding="utf-8"), re.M)}
    seen = json.loads(prefs["notebook_tours"])
    assert len(ids) >= 20 and ids <= set(seen) and all(v["state"] == "done" for v in seen.values()), sorted(ids - set(seen))
    tips = json.loads(prefs["notebook_tips"])
    auth = (ROOT / "api" / "routers" / "auth.py").read_text(encoding="utf-8")
    tip_ids = set(re.findall(r'"([a-z-]+)"', auth[auth.index("NOTEBOOK_TIP_IDS = ("):auth.index("_NOTEBOOK_TIPS_MAX_BYTES")]))
    assert set(tips["seen"]) == tip_ids and tips["v"] == 1
    cs = json.loads(prefs["chart_settings"])
    assert cs["settingsVersion"] == 2, "never re-run the v1 -> v2 fold"
    assert [o["type"] + str(o["period"]) for o in cs["overlays"] if o.get("enabled")] == ["EMA21", "SMA50"] and len(cs["overlays"]) == 4
    assert cs["volume"]["visible"] and [i["defId"] for i in cs["indicatorInstances"]] == ["rsi"]
    iso = (RIG / "isolate.mjs").read_text(encoding="utf-8")
    assert "INVISIBLE to core and to all" in iso and "--account-state account" in iso, "the trade-off is documented"


def test_a_smoke_is_never_graded_and_never_noise(tmp_path):
    """(round 7) rig-ab.yml `smoke`: 1-2 pairs, any mix; pair.py stamps it; verdict.py reads SMOKE whatever is asked"""
    assert V.smoke_self_check() == 0
    import plan_ab as PA
    ok = {"tag": "T", "base_sha": "a" * 40, "pairs": "1", "mix": "all", "minutes": "8", "smoke": "true"}
    assert PA.plan(ok)["smoke"] and not PA.plan({**ok, "smoke": "false", "pairs": "8", "minutes": "20"})["smoke"]
    for bad in ({"pairs": "3"}, {"smoke": "false"}, {"smoke": "perhaps"}):
        with pytest.raises(PA.Refused):
            PA.plan({**ok, **bad})
    wf = (ROOT / ".github" / "workflows" / "rig-ab.yml").read_text(encoding="utf-8")
    assert '[ "$SMOKE" = "true" ] && extra+=(--smoke)' in wf, "every smoke pair.json says so"
    i = wf.index('if [ "$SMOKE" = "true" ]; then')
    assert wf.index("verdict.py", i) > wf.index("else", i), "under a smoke the verdict job runs no verdict"
    assert '"smoke": bool(a.smoke)' in (RIG / "pair.py").read_text(encoding="utf-8")


def test_a_smokes_stamp_reads_no_verdict_even_one_left_in_the_folder(tmp_path, monkeypatch):
    """(round 7) plan_ab.py --stamp under a smoke: SMOKE, whatever verdict.json says; the control without the smoke reads it"""
    import plan_ab as PA
    ev = tmp_path / "event.json"
    d = tmp_path / "v"
    d.mkdir()
    monkeypatch.setenv("GITHUB_EVENT_PATH", str(ev))
    for smoke, want in ((True, "SMOKE"), (False, "ARM")):
        ev.write_text(json.dumps({"inputs": {"tag": "T", "base_sha": "a" * 40, "pairs": "1" if smoke else "8", "mix": "all", "minutes": "8" if smoke else "20", "smoke": smoke}}), encoding="utf-8")
        (d / "verdict.json").write_text(json.dumps({"verdict": "ARM"}), encoding="utf-8")
        (d / "table.md").write_text("| x |\n", encoding="utf-8")
        PA.cmd_stamp(str(d), 0)
        v = json.loads((d / "verdict.json").read_text(encoding="utf-8"))
        assert v["verdict"] == want and v["smoke"] is smoke, v
        assert (v["exit"] == PA.SMOKE_EXIT == V.SMOKE_EXIT == 5) if smoke else v["exit"] == 0, "a smoke's stamped exit is never ARM's 0"
        assert ("SMOKE" in (d / "summary.md").read_text(encoding="utf-8")) is smoke


def test_the_pane_and_who_goes_first_are_two_bits_and_the_date_is_jumped_where_its_box_is():
    """(round 8, review B1) on `kk % 2` every odd step was pane B AND base-first (lib turnFirst = (round + step) % 2), and pane B
    (the narrow 60m pane, its Time Navigator folded away) never had a date box: c-d5s matched 10 cand-first steps and 0 base-first"""
    src = (RIG / "sweep.mjs").read_text(encoding="utf-8")
    assert "const bit = (kk >> 1) % 2" in src and "if (bit) await tfSwitch(ctx, null)" in src and "const at = bit ? B : A" in src
    assert "if (kk % 2) await tfSwitch" not in src and "const at = kk % 2 ? B : A" not in src
    assert "if (await dateJump(ctx, A, ymd)) await toPresent(ctx)" in src, "the date on pane A, the pane whose date box is there"
    # the two bits are independent over a block: each (pane, first) cell is filled
    first = lambda rnd, step: (rnd + step) % 2   # noqa: E731  (lib.mjs turnFirst - 1)
    cells = {(((r - 1) * 60 + st) >> 1) % 2 == 1 for r in (1,) for st in range(60)}
    both = {((((1 - 1) * 60 + st) >> 1) % 2, first(1, st)) for st in range(60)}
    assert cells == {True, False} and both == {(0, 0), (0, 1), (1, 0), (1, 1)}


def test_the_strata_gate_refuses_a_pair_with_one_stratum_empty():
    """(round 8, review B1c) a pattern that fills one stratum of who went first and not the other: date not graded"""
    full = _p5(1)
    assert V.strata_counts(full) == (6, 6) and V.strata_why([full]) is None, "the control: both strata filled"
    one = _p5(2)
    for s_ in V.SIDES:
        one[s_] = [r for r in one[s_] if r["plan"] % 2 == 0]   # (the c-d5s pattern: only every other step jumped)
    c, b = V.strata_counts(one)
    assert min(c, b) == 0 and max(c, b) == 6 and "one stratum" in V.strata_why([one])
    src = (RIG / "verdict.py").read_text(encoding="utf-8")
    assert '(strata_why(good) if t == "date" else None)' in src


def test_the_smoke_reads_its_facts_over_every_pair_and_never_a_vacuous_clear():
    """(round 8, review B3) a smoke's pair is usually not valid: its facts are read all the same; "clear" only once evaluated"""
    p = _p5(1)
    p["ok"], p["why"] = False, ["base: 125 rows, too few scored switches"]
    p["meta"]["smoke"] = True
    for s_ in V.SIDES:
        p["meta"].setdefault("sides", {}).setdefault(s_, {})["meta"] = {"bootCheck": {"dialogs": 0, "rows": 7, "covered": 3}, "rangePlan": {"hash": "h", "miss": 0, "missWhy": {}}}
    _c, L, o = V.run_smoke([p], "normal")
    assert o["gatesEvaluatedOn"] == 1 and o["bootGate"] and "3 of 7 list rows covered" in o["bootGate"], "an invalid pair is still read"
    assert any("matched date steps: cand first 6, base first 6" in x for x in L)
    q = {**_p5(2), "ok": False, "why": ["x"]}
    q["meta"] = {**q["meta"], "design": 3, "smoke": True}
    _c, L, o = V.run_smoke([q], "normal")
    assert o["gatesEvaluatedOn"] == 0 and any("NOT EVALUATED" in x for x in L) and not any(": clear" in x for x in L)


def test_the_boot_check_clips_rows_to_the_list_viewport_and_the_list_is_no_cover():
    """(round 8, review B2) lib.mjs bootRows, embedded in the page: the c-d5s board reads clear (its self-check), a tour still covers"""
    src = (RIG / "sweep.mjs").read_text(encoding="utf-8")
    i = src.index("THE BOOT CHECK")
    blk = src[i:i + 3200]
    assert "(${bootRows})(" in blk and "els[i].contains(h)?'self':w.contains(h)?'list':name(h)" in blk
    assert "innerText" not in blk and "textContent" not in blk
    lib = (RIG / "lib.mjs").read_text(encoding="utf-8")
    assert "...planSelfCheck(), ...bootRowsSelfCheck()" in lib
    assert "if (h === 'self' || h === 'list' || h == null) continue" in lib


def test_the_rig_doc_says_what_still_follows_the_slot():
    iso = (RIG / "isolate.mjs").read_text(encoding="utf-8")
    assert "WHAT STILL FOLLOWS THE SLOT" in iso and "accountVersion" in iso and "watchlists" in iso


def _wrongp(n, cand_wrong_ms=150.0, wrong=lambda j: j % 4 < 2, clean=lambda j: 100.0):
    """a design-5 pair whose candidate drew wrong bars (checks.c false) on the steps `wrong` picks, `cand_wrong_ms` there and `clean(j)`
    on its other steps (base 100 ms everywhere); a range row beside every date step, the same"""
    ms = lambda j: cand_wrong_ms if wrong(j) else clean(j)  # noqa: E731
    p = _p5(n, k=16, cand=lambda j, first: ms(j))
    for j, r in enumerate(p["cand"]):
        r["checks"] = {"c": not wrong(j)}
    for s_ in V.SIDES:
        p[s_] += [{"surface": "charts", "trigger": "range", "board": "range", "plan": j, "sym": f"S{j}", "range": "1Y", "status": "shown",
                   "ms": (ms(j) if s_ == "cand" else 100.0), "charts": [], "checks": {"c": not (s_ == "cand" and wrong(j))}} for j in range(16)]
    return p


T_GUARD = {("date", "p90"): 20.0, ("range", "p90"): 20.0}
K_GUARD = V.GUARD_MIN_PAIRS + 1   # (round 11: a clean reading stands on GUARD_MIN_PAIRS pairs)


def test_wrong_bars_that_hide_a_loss_are_more_and_slow_wrong_bars_keep_their_class():
    """(round 9, review guard a; round 10, G1 ONE-DIRECTIONAL) the paired date estimate and the date / range p90 on matched steps, read
    again without the steps where either side drew wrong bars. MORE only where the clean reading is WORSE for the candidate; where it
    is better (slow wrong-bar switches: what members get) the class with them stands"""
    slow = [_wrongp(i + 1) for i in range(K_GUARD)]   # the candidate 50% slower on its wrong-bar steps only
    phl = V.phl_reading(slow, None)
    assert phl["reading"] == "worse" and V.phl_reading(slow, None, drop_wrong=True)["reading"] == "within noise"
    assert V.matched_tail(slow, "date") == (50.0, 16 * K_GUARD) and V.matched_tail(slow, "date", drop_wrong=True) == (0.0, 8 * K_GUARD)
    assert V.matched_tail(slow, "range") == (50.0, 16 * K_GUARD) and V.matched_tail(slow, "range", drop_wrong=True) == (0.0, 8 * K_GUARD)
    lines, un = V.wrong_bar_guard(slow, None, phl, T_GUARD, ("date", "range"))
    assert un == [], "the clean reading is BETTER: the class with the wrong bars (worse) stands, never MORE"
    assert any("the class with them stands (worse)" in x for x in lines), lines
    # hidden by fast wrong bars: the paired estimate with them reads better, clean it reads worse -> MORE
    fast = [_wrongp(i + 1, cand_wrong_ms=50.0, clean=lambda j: 150.0) for i in range(K_GUARD)]
    ph2 = V.phl_reading(fast, None)
    assert ph2["reading"] != "worse" and V.phl_reading(fast, None, drop_wrong=True)["reading"] == "worse"
    un2 = V.wrong_bar_guard(fast, None, ph2, T_GUARD, ("date", "range"))[1]
    assert len(un2) == 1 and un2[0].startswith(f"date paired estimate reads {ph2['reading']} with the wrong-bar steps and worse without them"), un2
    # a GAIN the wrong bars carry: fast only where they are wrong reads better with them and within noise without -> MORE
    gain = [_wrongp(i + 1, cand_wrong_ms=50.0) for i in range(K_GUARD)]
    assert V.phl_reading(gain, None)["reading"] == "better" and V.phl_reading(gain, None, drop_wrong=True)["reading"] == "within noise"
    assert V.wrong_bar_guard(gain, None, V.phl_reading(gain, None), T_GUARD, ("date", "range"))[1] == [
        "date paired estimate reads better with the wrong-bar steps and within noise without them: the wrong bars carry the reading"]
    # a tail the wrong bars dilute: one slow clean step a pair is under the p90 with them, past it without -> MORE, date and range
    tail = [_wrongp(i + 1, cand_wrong_ms=100.0, clean=lambda j: 300.0 if j == 2 else 100.0) for i in range(K_GUARD)]
    assert V.matched_tail(tail, "date")[0] <= 20.0 < V.matched_tail(tail, "date", drop_wrong=True)[0]
    un3 = V.wrong_bar_guard(tail, None, V.phl_reading(tail, None), T_GUARD, ("date", "range"))[1]
    assert [x.split(" p90")[0] for x in un3] == ["date", "range"] and all("reads within with the wrong-bar steps and worse without them" in x for x in un3), un3
    # the control: the same wrong bars at the same speed carry nothing; a trigger not graded is not read
    ctl = [_wrongp(i + 1, cand_wrong_ms=100.0) for i in range(K_GUARD)]
    assert V.wrong_bar_guard(ctl, None, V.phl_reading(ctl, None), T_GUARD, ("date", "range"))[1] == []
    assert V.wrong_bar_guard(tail, None, V.phl_reading(tail, None), T_GUARD, ("range",))[1] == [un3[1]]
    src = (RIG / "verdict.py").read_text(encoding="utf-8")
    assert "gl, gu = wrong_bar_guard(good, noise, phl, T, ext," in src and "unresolved.extend(gu)" in src, "the grade reads the guard and counts it"


def test_the_guards_same_build_rate_is_read_in_pseudo_ab_and_the_budget(monkeypatch):
    """(round 10, review G1) guard (a) is outside the tripwires' budget, so its same-build MORE rate is printed beside it: --pseudo-ab
    (guardA, falseMoreWithGuard) and the budget self-check (GUARD_MAX alone, ALPHA_TOTAL with the tripwires; a hidden loss the clean
    reading sees is always MORE; slow wrong bars never)"""
    import random as _r
    aa = V.sim_pairs(_r.Random(5), 8, 20, wrong_rate=0.3)
    res = V.pseudo_ab(aa, None, n=20, seed=3)
    assert 0.0 <= res["guardA"] <= res["falseMoreWithGuard"] <= 1.0 and res["falseMoreWithGuard"] >= res["falseMore"]
    monkeypatch.setattr(V, "guard_run", lambda pairs, noise: ["guard"])   # (every run's guard fires: each is counted)
    hot = V.pseudo_ab(aa, None, n=20, seed=3)
    assert hot["guardA"] == 1.0 and hot["falseMoreWithGuard"] == 1.0 and hot["falseMore"] == res["falseMore"], "the guard is counted apart from the tripwires"
    monkeypatch.undo()
    hid = V.sim_pairs(_r.Random(9), 10, 20, wrong_rate=0.4, cand_wrong=0.5, cand_clean=1.5)
    ratio = lambda keep: sorted(c["ms"] / b["ms"] for p in hid for b, c in zip(p["base"], p["cand"]) if keep(c))  # noqa: E731
    cl, wr = ratio(lambda c: c["checks"]["c"]), ratio(lambda c: not c["checks"]["c"])
    assert cl[len(cl) // 2] > 1.25 and wr[len(wr) // 2] < 0.6, "the simulation's hidden loss: the candidate's clean steps slower, its wrong-bar ones faster"
    assert V.guard_run(hid, None) == [] or V.guard_run(hid, None)[0].startswith("date paired estimate reads")
    assert all("checks" not in r for p in V.sim_pairs(_r.Random(1), 2, 4) for s_ in V.SIDES for r in p[s_]), "the other simulations draw as before"
    # guard_run reads the GRADE's tolerances (an A/A's p90 sd of 20 ms here: about 15 ms at k = 5): a diluted tail is MORE through it
    tail = [_wrongp(i + 1, cand_wrong_ms=100.0, clean=lambda j: 300.0 if j == 2 else 100.0) for i in range(K_GUARD)]
    for p in tail:
        p["meta"]["sides"] = {s_: {"meta": {"bootCheck": {"dialogs": 0, "rows": 7, "covered": 0}, "rangePlan": {"hash": "h" + p["n"], "miss": 0, "missWhy": {}},
                                             "isolation": {"accountState": "snapshot", "snapshotHash": "x"}}} for s_ in V.SIDES}
    noise = {"sd": {("date", "p90"): 20.0, ("range", "p90"): 20.0}, "mix": "all", "design": 5}
    assert [x.split(" p90")[0] for x in V.guard_run(tail, noise)] == ["date", "range"]
    src = (RIG / "verdict.py").read_text(encoding="utf-8")
    assert "if ga < 0.5:" in src and "if gh > GUARD_MAX:" in src and "if either > GUARD_EITHER_MAX:" in src and "GUARD_SEEDS = 600" in src and "GUARD_EITHER_MAX = 0.09" in src and "if missed or gp < 0.75:" in src and "if gr > GUARD_MAX:" in src
    assert "guard (a) (wrong bars, outside the budget) same-build MORE" in src and "; date paired (its own level " in src
    assert "T, src, own_ext, floored = tolerance_table(good, ext, other, noise, k, mix, design)" in src, "guard_run reads the grade's own tolerances"


def _spreadp(cfg):
    """(round 11) K_GUARD _wrongp pairs whose candidate's clean steps 2 and 3 are +300 ms on the pairs `cfg` marks: the clean tail differs a
    lot pair to pair while the pooled one moves a little"""
    return [_wrongp(i + 1, cand_wrong_ms=100.0, clean=(lambda on: (lambda j: 400.0 if on and j in (2, 3) else 100.0))(on)) for i, on in enumerate(cfg)]


def test_guard_a_reads_the_clean_stratum_on_its_own_spread_and_says_when_it_is_too_thin():
    """(round 11, the design-5 A/A) without the wrong-bar steps a tail stands on about half its steps: judged on the FULL reading's
    tolerance it flipped to worse in a quarter of same-build runs (24.2% normal, 26.8% slow on c-d5n / c-d5w). The clean class is read
    on the larger of the grade's tolerance (at the guard's own quantile) and the clean per-pair spread; with fewer than GUARD_MIN_PAIRS
    pairs it is NOT READ (clean strata too thin), printed, never MORE"""
    import math as _m
    T1 = {("date", "p90"): 1.0, ("range", "p90"): 1.0}
    sp = _spreadp([False, False, False, True, True])
    d, _n = V.matched_tail(sp, "date")
    d0, _n0 = V.matched_tail(sp, "date", drop_wrong=True)
    ds0 = [V.matched_tail([p], "date", drop_wrong=True)[0] for p in sp]
    own0 = V.t_q(1 - V.GUARD_ALPHA / V.GUARD_TESTS, len(ds0) - 1) * V.sd(ds0) / _m.sqrt(len(ds0))
    assert d <= 1.0 and 1.0 * 3 < d0 < own0, (d, d0, own0)
    lines, un = V.wrong_bar_guard(sp, None, None, T1, ("date",))
    assert un == [], "the clean tail moved less than its own pair-to-pair spread: no MORE"
    assert any(f"its own tolerance {own0:.0f} ms" in x and f"{d0:+.0f} ms over" in x and "(within, its own" in x for x in lines), lines
    # the control: the same pooled move with NO spread between the pairs is MORE (the K_GUARD 'tail' pairs of the test above)
    tail = [_wrongp(i + 1, cand_wrong_ms=100.0, clean=lambda j: 300.0 if j == 2 else 100.0) for i in range(K_GUARD)]
    assert [x.split(" p90")[0] for x in V.wrong_bar_guard(tail, None, None, T1, ("date",))[1]] == ["date"]
    # too thin: GUARD_MIN_PAIRS - 1 pairs: the guard is not read, says so for each reading, and is never MORE (even on a hidden loss)
    thin = [_wrongp(i + 1, cand_wrong_ms=50.0, clean=lambda j: 150.0) for i in range(V.GUARD_MIN_PAIRS - 1)]
    lines, un = V.wrong_bar_guard(thin, None, V.phl_reading(thin, None), T_GUARD, ("date", "range"))
    assert un == [] and sum("guard (a) not read (clean strata too thin" in x for x in lines) == 3, lines
    assert any(x.startswith("- date paired: guard (a) not read (clean strata too thin: 3 pair(s)") for x in lines)
    assert any(x.startswith("- range p90 on matched steps:") and f"3 pair(s) with {V.GUARD_MIN_STEPS} clean matched steps, {V.GUARD_MIN_PAIRS} needed" in x for x in lines)
    # the paired estimate's clean class is read at the guard's own quantile: a clean E past its 95% tolerance but inside the guard's
    # (1 - GUARD_ALPHA / GUARD_TESTS) one stands, a clean E past both is MORE
    mid = [_wrongp(i + 1, cand_wrong_ms=100.0, clean=(lambda c: (lambda j: c))(c)) for i, c in enumerate((90.0, 115.0, 130.0, 130.0, 130.0))]
    c95 = V.phl_reading(mid, None, drop_wrong=True)
    q_g = 1 - V.GUARD_ALPHA / V.GUARD_TESTS
    assert c95["reading"] == "worse" and c95["tol"] < c95["E"] < c95["tol"] * V.t_q(q_g, c95["df"]) / V.t_q(V.PHL_Q, c95["df"]), c95
    within = {"reading": "within noise"}
    lines, un = V.wrong_bar_guard(mid, None, within, {("date", "p90"): 1000.0}, ("date",))
    assert un == [] and "within noise (with them: within noise)" in lines[0], lines
    far = [_wrongp(i + 1, cand_wrong_ms=100.0, clean=(lambda c: (lambda j: c))(c)) for i, c in enumerate((150.0, 160.0, 170.0, 170.0, 170.0))]
    assert V.wrong_bar_guard(far, None, within, {("date", "p90"): 1000.0}, ("date",))[1] == [
        "date paired estimate reads within noise with the wrong-bar steps and worse without them: the wrong bars carry the reading"]
    # the same hidden loss on GUARD_MIN_PAIRS + 1 pairs is read, and MORE
    fast = [_wrongp(i + 1, cand_wrong_ms=50.0, clean=lambda j: 150.0) for i in range(K_GUARD)]
    assert V.wrong_bar_guard(fast, None, V.phl_reading(fast, None), T_GUARD, ("date", "range"))[1][0].startswith("date paired estimate reads")
    src = (RIG / "verdict.py").read_text(encoding="utf-8")
    assert 'b = "worse" if clean["E"] > tol0 else "better" if clean["E"] < -tol_b else "within noise"' in src, "less resolution never moves a gain"
    assert "GUARD_ALPHA = 0.04" in src and "GUARD_TESTS = 3" in src and "GUARD_MIN_PAIRS = 4" in src


def test_guard_a_takes_the_clean_spread_from_the_aa_so_a_loss_cannot_widen_its_own_tolerance():
    """(round 12, review H2) with an A/A on file the clean tolerance comes from ITS clean spreads (date|phl_clean, date|p90clean,
    range|p90clean), never from the A/B being judged: a loss that varies across pairs no longer widens its own tolerance. The A/B's
    own spread is the fallback only without one"""
    import math as _m
    T1 = {("date", "p90"): 1.0, ("range", "p90"): 1.0}
    sp = _spreadp([False, False, False, True, True])   # (its own clean spread hides the move: no MORE, the test above)
    assert V.wrong_bar_guard(sp, None, None, T1, ("date",))[1] == []
    tight = {"paired": {("date", "p90clean"): {"sd": 5.0, "n": 8}}}
    lines, un = V.wrong_bar_guard(sp, tight, None, T1, ("date",))
    tol = V.t_q(1 - V.GUARD_ALPHA / V.GUARD_TESTS, 7) * 5.0 / _m.sqrt(K_GUARD)
    assert [x.split(" p90")[0] for x in un] == ["date"] and any(f"the A/A's clean tolerance {tol:.0f} ms" in x for x in lines), lines
    wide = {"paired": {("date", "p90clean"): {"sd": 500.0, "n": 8}}}
    assert V.wrong_bar_guard(sp, wide, None, T1, ("date",))[1] == [], "a wide A/A clean spread: within"
    # the paired estimate: its clean class on the A/A's date|phl_clean
    mid = [_wrongp(i + 1, cand_wrong_ms=100.0, clean=(lambda c: (lambda j: c))(c)) for i, c in enumerate((90.0, 115.0, 130.0, 130.0, 130.0))]
    within = {"reading": "within noise"}
    nz = lambda s_: {"paired": {("date", "phl"): {"sd": 0.2, "n": 8}, ("date", "phl_clean"): {"sd": s_, "n": 8}}}  # noqa: E731
    assert V.wrong_bar_guard(mid, nz(0.05), within, {("date", "p90"): 1000.0}, ("date",))[1][0].startswith("date paired estimate reads within noise")
    assert V.wrong_bar_guard(mid, nz(0.6), within, {("date", "p90"): 1000.0}, ("date",))[1] == []
    assert "(the A/A's clean spread)" in V.wrong_bar_guard(mid, nz(0.05), within, {("date", "p90"): 1000.0}, ("date",))[0][0]
    # the A/A keeps them: the clean e_p's rms and each tail's clean per-pair p90 difference
    ce = V.clean_aa_entries(sp)
    assert set(ce) == {("date", "phl_clean"), ("date", "p90clean"), ("range", "p90clean")} and all(v["n"] == K_GUARD for v in ce.values())
    ds0 = [V.matched_tail([p], "date", drop_wrong=True)[0] for p in sp]
    assert ce[("date", "p90clean")]["sd"] == round(V.rms(ds0), 3)
    e_c, e_f = [V.phl_pair(p, True) for p in mid], [V.phl_pair(p) for p in mid]
    assert V.clean_aa_entries(mid)[("date", "phl_clean")]["sd"] == round(V.rms(e_c), 4) != round(V.rms(e_f), 4), "the CLEAN e_p's, not the full ones"
    assert set(V.sim_noise(V.sim_pairs(__import__("random").Random(3), 8, 20, wrong_steps=0.3))["paired"]) >= {("date", "phl_clean"), ("date", "p90clean")}
    src = (RIG / "verdict.py").read_text(encoding="utf-8")
    assert 'paired.update({f"{t}|{k}": v for (t, k), v in clean_aa_entries(good).items() if t in ext})' in src, "run_aa writes them"


def test_the_simulation_draws_the_real_wrong_bar_pattern_and_the_budget_reads_it():
    """(round 11) the c-d5n / c-d5w pattern: wrong bars are a property of the STEP (both sides at once), ~10% of date steps and ~45% of
    range steps, a little slower than the clean ones. The round-10 model drew them per row and independently, with no tail tolerance:
    it read 3.5% where the real A/A read 24-27%. The budget's null loop now draws this pattern and reads it with its A/A"""
    import random as _r
    ps = V.sim_pairs(_r.Random(11), 20, 22, wrong_steps=0.12, range_n=50, range_wrong=0.45)
    for t, lo, hi in (("date", 0.05, 0.25), ("range", 0.35, 0.55)):
        rows = [r for p in ps for s_ in V.SIDES for r in p[s_] if r["trigger"] == t]
        rate = sum(V.wrong_bar(r) for r in rows) / len(rows)
        assert lo < rate < hi, (t, rate)
        both = one = 0
        for p in ps:
            B = {(r.get("plan"), r.get("sym")): r for r in p["base"] if r["trigger"] == t}
            for c in p["cand"]:
                if c["trigger"] == t:
                    w = (V.wrong_bar(B[(c.get("plan"), c.get("sym"))]), V.wrong_bar(c))
                    both += all(w)
                    one += w[0] != w[1]
        assert both > 1.5 * one, (t, both, one, "the same step on both sides, as the real A/A")
    # THE CLEAN STEPS HOLD THE TAIL (real p90 / p50: wrong-bar steps 2.2-3.5, clean 2.8-5.4)
    for t in ("date", "range"):
        ms = lambda w: sorted(r["ms"] for p in ps for s_ in V.SIDES for r in p[s_] if r["trigger"] == t and V.wrong_bar(r) == w)  # noqa: E731
        spread = lambda v: V.pct(v, 90) / V.pct(v, 50)  # noqa: E731
        assert spread(ms(False)) > spread(ms(True)), (t, spread(ms(False)), spread(ms(True)))
    nz = V.sim_noise(ps)
    assert nz["sd"].get(("date", "p90")) and nz["sd"].get(("range", "p90")), "the A/A holds the tails' sd_d the guard reads"
    assert all("checks" not in r for p in V.sim_pairs(_r.Random(1), 2, 4) for s_ in V.SIDES for r in p[s_]), "the other simulations draw as before"
    assert V.sim_pairs(_r.Random(1), 2, 4) == V.sim_pairs(_r.Random(1), 2, 4, wrong_cost=3.0, discord=0.5, spike=0.9), "the pattern's knobs touch nothing unasked"
    src = (RIG / "verdict.py").read_text(encoding="utf-8")
    assert 'real = {"wrong_steps": r.uniform(0.06, 0.15), "range_n": 50, "range_wrong": r.uniform(0.35, 0.5)}' in src
    assert "g, t_ = bool(guard_run(ps, aa_g)), bool(tripwire_run(ps, aa_g))" in src
    assert "ps = sim_pairs(random.Random(71000 + i), 10, 20, wrong_steps=0.35, cand_wrong=0.5, cand_clean=1.5)" in src


def test_a_pack_held_open_by_the_worker_grows_by_the_stores_usage():
    """(round 11, review G2) the worker holds a downloading pack open, so its size reads null and a moving download read as still:
    page-probe reads the store's usage for a held-open pack and packGrew counts its growth (lib packWaitSelfCheck holds the cases)"""
    pp = (RIG / "page-probe.js").read_text(encoding="utf-8")
    assert "catch { open = true /* held open by the worker */ }" in pp and "usage = (await navigator.storage.estimate()).usage ?? null" in pp
    assert "out[m[1]] = open ? { have, of, open, usage } : { have, of }" in pp
    lib = (RIG / "lib.mjs").read_text(encoding="utf-8")
    assert "if (x?.open && Number.isFinite(x.usage) && Number.isFinite(was?.[slot]?.usage) && x.usage > was[slot].usage) return true" in lib
    assert "packGrew: a pack held open whose store grew must read as moving" in lib and "partial D held open (store 90 MB) of 147 MB" in lib


def test_design_six_spaces_the_typed_tickers_and_drives_one_charts_sequence():
    """(design 6) THE TYPED GAP: a paired, boxed side waits out lib.mjs typedGap BEFORE anything of the typed switch is read or armed,
    and the /charts stage takes its tickers by its window's length (design 5's ceil(left / 2) split the two sides' sequences)"""
    src = (RIG / "sweep.mjs").read_text(encoding="utf-8")
    lib = (RIG / "lib.mjs").read_text(encoding="utf-8")
    assert "export const TYPED_GAP_MS = 8000" in lib and "export async function typedGap(" in lib
    i = src.index("const typedSwitch = async")
    body = src[i:src.index("let tfAt = 0", i)]
    assert "if (SYNC && BOX) { gap = await typedGap({ dir: SYNC, slot: SLOT, sym, now: Date.now, sleep, stop: ending }); if (ending()) return null }" in body
    assert body.index("typedGap(") < body.index("chartsNow(") < body.index("doSwitch("), "the wait comes before the switch is read or armed"
    assert "typedGap: gap" in body, "the row says what the gap did"
    assert "Math.ceil((end - w.start) / 1000 / BOX_TICKER_SEC[w.s])" in src and "Math.ceil(left / 1000" not in src


def _typed_pair(n, design, gaps):
    """one pair whose typed tickers T0.. were switched at base 20 s apart and the candidate gaps[j] s after base"""
    meta = {"mix": "all", "triggers": ["tf", "date", "range"], "design": design}
    row = lambda j, at: {"surface": "charts", "trigger": "typed", "sym": f"T{j}", "status": "shown", "ms": 300, "charts": [], "switchAt": at}
    return {"n": str(n), "base": [row(j, 1e9 + 20 * j) for j in range(len(gaps))], "cand": [row(j, 1e9 + 20 * j + g) for j, g in enumerate(gaps)],
            "meta": meta, "ok": True, "why": []}


@pytest.mark.parametrize("gaps,fires", [
    ([10.0] * 20, False),                    # the gap held: every typed ticker 10 s apart
    ([1.0] * 20, True),                      # design 5's normal median
    ([-1.0] * 20, True),                     # base second: either order counts
    ([1.0] + [10.0] * 19, False),            # 1 of 20 = 5%: not past TYPED_CLOSE_MAX
    ([1.0, 3.9] + [10.0] * 18, True),        # 2 of 20 = 10%
    ([4.0] * 20, False),                     # at TYPED_CLOSE_S: not close
    ([-10.0] * 20, False),                   # (review F4) the candidate 10 s BEFORE base: |gap|, not cand - base
    ([1.0] + [10.0] * 14, False),            # (review F5) 1 close of 15 (7%): under TYPED_CLOSE_MIN, a race
    ([1.0, 1.0] + [10.0] * 13, True),        # 2 of 15
])
def test_the_typed_gap_reading_counts_the_close_matched_steps(gaps, fires):
    rd, why = V.typed_gap_reading([_typed_pair(1, 6, gaps)])
    assert rd["matched"] == len(gaps) and rd["matchedShare"] == 1.0 and (why is not None) == fires, (rd, why)


def test_the_typed_gap_prints_the_matched_share_so_a_re_split_shows():
    p = _typed_pair(1, 6, [10.0] * 10)
    p["cand"] = p["cand"][:5] + [{**r, "sym": "X" + r["sym"]} for r in p["cand"][5:]]   # half the candidate's tickers are others
    rd, _why = V.typed_gap_reading([p])
    assert rd["matched"] == 5 and rd["typedRows"] == 20 and rd["matchedShare"] == 0.5
    assert "matched typed / typed rows 50% (10 of 20)" in V.typed_gap_line(rd, 6)


def test_an_aa_whose_typed_gap_failed_refuses_its_noise_and_reads_the_waits():
    """(review F1, F2) run_aa reads THE TYPED GAP at design 6: failed = NOISE-REFUSED (exit 2) and main writes nothing"""
    src = (RIG / "verdict.py").read_text(encoding="utf-8").replace("\r\n", "\n")
    assert 'and out.get("noise") and not out.get("noiseRefused") and "--device" in a:' in src, "--write-noise never writes a refused entry"
    i = src.index("def run_aa(")
    aa = src[i:src.index("\ndef tolerance_table(", i)]
    assert "typed_gap_reading(good)" in aa and "return (2 if refused else 0), lines, out" in aa
    p = _typed_pair(1, 6, [10.0] * 4)
    for j, r in enumerate(p["base"]):
        r["typedGap"] = {"waitedMs": 7000 if j < 2 else 0}
        r["ms"] = 400 if j < 2 else 300
    w = V.typed_wait_cells([p])
    assert w["base"] == (2, 400, 2, 300) and w["cand"] == (0, None, 4, 300)


def test_the_typed_gap_is_a_gate_from_design_six_and_printed_at_five():
    src = (RIG / "verdict.py").read_text(encoding="utf-8")
    assert "if design >= 6 and tg_why:\n        unresolved.append(tg_why)" in src.replace("\r\n", "\n")
    assert "typed_gap_reading(good) if design >= 5 else (None, None)" in src


def test_the_design_5_noise_is_on_file_for_both_devices():
    """(round 11) noise.json holds the design-5 A/A of each device (c-d5n run 51951080060, c-d5w run 51951655370), regenerated with
    this verdict.py --aa --write-noise: the paired date estimate's and the position rule's spreads, 8 pairs each"""
    import json as _j
    dev = _j.loads((RIG / "noise.json").read_text(encoding="utf-8"))["device"]
    for key, run, phl in (("normal/all@5", "51951080060", 0.201), ("slow/all@5", "51951655370", 0.1679)):
        e = dev[key]
        assert e["design"] == 5 and e["mix"] == "all" and e["run"] == run and e["pairs"] == 8, key
        assert e["paired"]["date|phl"] == {"n": 8, "sd": phl} and e["paired"]["date|pos"]["n"] == 8, key
        # (round 12, H2) guard (a)'s clean spreads, from the same runs
        assert all(e["paired"][c]["n"] == 8 and e["paired"][c]["sd"] > 0 for c in ("date|phl_clean", "date|p90clean", "range|p90clean")), key
        assert V.load_noise(str(RIG / "noise.json"), key.split("/")[0], "all", 5)["run"] == run


def test_a_smoke_with_no_matched_step_says_not_read_never_clear():
    """(round 9, nit) 0 / 0 matched date steps: the strata gate read nothing"""
    p = _p5(1)
    for s_ in V.SIDES:
        p[s_] = [r for r in p[s_] if s_ == "base"]   # (c-d5t: the candidate drove nothing)
    p["ok"], p["why"], p["meta"]["smoke"] = False, ["cand: no rows exported"], True
    _c, L, o = V.run_smoke([p], "normal")
    assert any(x == "- the strata gate (B1): not read: 0 matched steps" for x in L) and o["strataGate"] == "not read: 0 matched steps"
    _c, L, o = V.run_smoke([{**_p5(2), "ok": False, "why": ["x"], "meta": {**_p5(2)["meta"], "smoke": True}}], "normal")
    assert any(x == "- the strata gate (B1): clear (evaluated on 1 pair(s))" for x in L) and o["strataGate"] is None, "the control: steps read, clear"


def test_pair_facts_name_each_sides_pack_wait_and_what_was_missing():
    """(round 9) pair_facts_line prints packsWaitSec and what was still missing, read from rig-meta (pair.py carries them)"""
    assert V.packs_fact({"packsWaitSec": 824, "packsMissing": [], "packReopens": 4}) == "824 s, all held, 4 reopen(s)"
    assert V.packs_fact({"packsWaitSec": 903, "packsMissing": ["60", "D", "x60"], "packStall": "jitter WAITING"}) == "903 s, still missing 60 D x60 (jitter WAITING)"
    assert V.packs_fact({"stopWhy": "error: after 903 s the device still lacks the required packs 60 D x60"}) == "903 s, still missing 60 D x60"
    assert V.packs_fact({}) == "not read"
    p = _p5(1)
    p["meta"]["sides"] = {"base": {"meta": {"packsWaitSec": 824, "packsMissing": []}}, "cand": {"meta": {"packsWaitSec": 903, "packsMissing": ["D"]}}}
    assert "; packs wait base 824 s, all held, cand 903 s, still missing D" in V.pair_facts_line(p)
    src = (RIG / "pair.py").read_text(encoding="utf-8")
    assert '"packsMissing", "packReopens", "packStall", "stopWhy")}' in src
    sw = (RIG / "sweep.mjs").read_text(encoding="utf-8")
    assert "packsMissing: meta.packsMissing ?? null" in sw and "meta.packsMissing = left" in sw


def test_the_pack_wait_never_reopens_the_page_while_the_device_waits_its_jitter():
    """(round 9, c-d5t) a reopen draws the device's 0-10 min start jitter again: 60 / x60 (named by no chart under extended hours) came
    after 824 s on base and never on cand. The reopen is lib packReopen's call, and the stop names the device's own record"""
    sw = (RIG / "sweep.mjs").read_text(encoding="utf-8")
    body = sw[sw.index("async function waitForPacks()"):sw.index("async function main()")]
    assert "rule = packReopen(info, Date.now() - moved)" in body and "if (rule.reopen) {" in body
    assert body.count("await app.charts()") == 1, "the page is opened again in one place, under the rule"
    assert "packStallFacts(await deviceInfo(), prog)" in body and "if (left.length === was && packGrew(prog, pg)) moved = Date.now()" in body, "bytes arriving are no quiet wait"
    assert "api.packProgress = async () =>" in (RIG / "page-probe.js").read_text(encoding="utf-8")
    lib = (RIG / "lib.mjs").read_text(encoding="utf-8")
    assert "...bootRowsSelfCheck(), ...packWaitSelfCheck()," in lib, "lib's --self-check (test_the_lib_self_check_of_the_turn_passes runs it) holds the rule's cases"
    assert "if (jit && quietMs < JITTER_QUIET_MS) return { reopen: false" in lib and "JITTER_QUIET_MS = (DOWNLOAD_JITTER_MIN + 1) * 60000" in lib
