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
    assert P.MIX_DESIGN == V.DESIGN == {"core": 1, "all": 3}
    src = (RIG / "pair.py").read_text(encoding="utf-8")
    assert '"design": MIX_DESIGN[a.mix]' in src, "pair.json must record the design"
    assert '"box", "turns")' in src, "pair.json must carry the sweep's turn facts (rig-meta turns)"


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
    assert "writeResult(row.trigger === 'date' ? { ...row, turn: turnStamp(t) } : row)" in body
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


def test_the_share_rule_flags_past_ten_points():
    assert V.share_why([_p3(1, notq=(0, 5), cand_notq=(0, 5, 10))]) is None          # 10% vs 15%: 5 points
    assert V.share_why([_p3(1, notq=(), cand_notq=(0, 5, 10))]) is not None          # 0% vs 15%
    assert V.share_why([_p3(1, notq=(), cand_notq=(0, 5))]) is None                  # 0% vs 10%: not past 10
    assert V.TURN_SHARE_POINTS == 10.0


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


def test_the_settle_of_a_side_and_its_cap_share():
    p = _p3(1, settle=lambda s, j: (8000 if j % 4 == 0 else 900, 1500 + 10 * j))
    st = V.settle_of(p["base"])
    assert st["n"] == 20 and st["capped"] == 12.5 and st["p50"] == pytest.approx(1595.0)
    assert V.settle_of(_p3(1, settle=lambda s, j: None)["base"]) is None


@pytest.mark.parametrize("cand_settle, why", [
    (lambda j: (1000, 2700), "settle done p50"),                         # the candidate's tail 1500 ms longer
    (lambda j: (8000 if j % 4 == 0 else 1000, 1200), "at the 8 s cap"),  # 12.5 points of capped settles over base's 0
    (lambda j: None, "no settle recorded on cand"),
])
def test_the_settle_is_unresolved_when_the_candidate_is_worse(cand_settle, why):
    pairs = [_p3(i + 1, settle=lambda s, j, i=i: (1000 + 7 * i, 1200 + 5 * i) if s == "base" else cand_settle(j)) for i in range(8)]
    _r, w = V.settle_reading(pairs, None, 8)
    assert any(why in x for x in w), w
    assert V.settle_reading([_p3(i + 1) for i in range(8)], None, 8)[1] == []


def test_the_settle_reads_the_aa_noise_and_never_a_gain():
    pairs = [_p3(i + 1, settle=lambda s, j: (1000, 1200 + (300 if s == "cand" else 0))) for i in range(8)]
    r, w = V.settle_reading(pairs, {"sd": {("settle", "p50"): 2000.0}}, 8)   # an A/A this noisy: 300 ms is within it
    assert r["p50"]["from"] == "aa" and r["p50"]["reading"] == "within noise" and not any("done p50" in x for x in w)
    r, w = V.settle_reading(pairs, {"sd": {("settle", "p50"): 100.0}}, 8)
    assert r["p50"]["reading"] == "worse"
    better = [_p3(i + 1, settle=lambda s, j: (1000, 1200 - (300 if s == "cand" else 0))) for i in range(8)]
    assert V.settle_reading(better, None, 8)[1] == []


def test_the_timeouts_one_side_waiting_out_the_other_more_often():
    to = lambda side, every: (lambda s, j: "the other side did not answer in 45 s" if s == side and j % every == 0 else None)  # noqa: E731
    assert V.timeouts_why([_p3(1, why=to("base", 10))]) is not None                # 2 vs 0: past 1
    assert V.timeouts_why([_p3(1, why=to("base", 20))]) is None                    # 1 vs 0: not past 1
    assert V.timeouts_why([_p3(1, why=to("base", 7))]) is not None                 # 3 vs 0
    assert V.timeouts_why([_p3(1, why=to("cand", 7))]) is not None                 # the reverse too
    lost = lambda s, j: "the other side did not answer in 0 s" if s == "base" else None  # noqa: E731
    assert V.timeouts_why([_p3(1, why=lost)]) is None, "a lost side's one look is not a timeout"
    assert V.TIMEOUT_EXCESS == 1


def test_the_share_rule_counts_alone_and_the_peers_stopped_turns():
    assert V.share_why([_p3(1, alone=lambda s, j: s == "cand" and j % 5 == 0)]) is not None   # 4 of 20 alone = 20 points
    assert V.share_why([_p3(1, stopped={"base": 3})]) is not None                             # 3 of 20 at a turn base was stopped at
    assert V.share_why([_p3(1, stopped={"base": 3, "cand": 3})]) is None
    assert V.not_quiet_share(_p3(1, stopped={"base": 30}), "cand") == (20, 20), "capped at the jumps"
    assert V.not_quiet_share(_p3(1, stopped={"base": 3}), "cand") == (3, 20), "the PEER's stopped turns are this side's stage-end jumps"
    assert V.not_quiet_share(_p3(1, stopped={"base": 3}), "base") == (0, 20)


def test_the_per_pair_cap_rule_alone():
    # one pair's candidate at the cap on a quarter of its settles, the A/A this noisy that the mean rule cannot see it
    pairs = [_p3(i + 1, settle=lambda s, j, i=i: (8000 if (i == 0 and s == "cand" and j % 2 == 0) else 1000, 1200)) for i in range(8)]
    r, w = V.settle_reading(pairs, {"sd": {("settle", m): 1e6 for m in V.SETTLE_METRICS}}, 8)
    assert r["capped"]["reading"] == "within noise" and any("at the 8 s cap" in x and "1 cand 25% vs base 0%" in x for x in w), w


def test_the_order_check_is_described_as_a_tripwire():
    doc = V.__doc__
    assert "A TRIPWIRE, NOT A GUARANTEE" in doc and "THE SETTLE, VETO-ONLY" in doc and "THE TIMEOUTS" in doc
    src = (RIG / "verdict.py").read_text(encoding="utf-8")
    assert "date ORDER (a TRIPWIRE, not a guarantee" in src, "the table says so too"


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_the_lib_self_check_of_the_turn_passes():
    r = subprocess.run(["node", str(RIG / "lib.mjs"), "--self-check"], capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stdout + r.stderr
    assert "the quiet date turn" in r.stdout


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
