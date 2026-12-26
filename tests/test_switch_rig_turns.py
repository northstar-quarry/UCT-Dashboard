"""RAIL: THE QUIET DATE TURN and THE RIG DESIGN of the cloud A/B's all mix (scripts/proofs/switch-rig, 2026-12-26).

The mix=all A/A of 2026-12-25 had slot 2 faster on the date p50 of every pair on both devices (-40 ms normal, -55 slow; slow
p90 -545). The cause was the OTHER BROWSER on the runner, not production warmed by one side for the other (lib.mjs THE QUIET
DATE TURN has the numbers). So design 2 of the all mix takes the two sides' date jumps in TURNS, and noise is kept per design.
What this rail holds:

  * pair.py records the design of each mix in pair.json, and it is verdict.py's own (DESIGN);
  * noise.json is read per design, by its key AND its `design` field: the design-1 `<device>/all` entries are never applied to
    a design-2 A/B, nor a design-2 entry to a design-1 one; the core entry stays the bare device;
  * a folder of two designs is refused; a pair.json without a design is design 1 (every run before this one reads as it did);
  * a design-2 side whose date jumps were not taken in turns (more than TURN_ALONE_MAX alone or unstamped) is not graded on date;
  * sweep.mjs takes every timed date jump of the range board inside a turn (beginTurn before it, endTurn in a finally), only
    with --sync, and stamps the turn on the row;
  * lib.mjs's own self-check of the turn (the order of the two sides' jumps, a gone / absent / late / stopped peer) passes.

Standard library + pytest (node for the lib self-check, skipped without it).
"""
from __future__ import annotations

import json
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
    assert P.MIX_DESIGN == V.DESIGN == {"core": 1, "all": 2}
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
    before, after = src[max(0, i - 1200):i], src[i:i + 900]
    assert "const turn = SYNC ? await beginTurn(" in before, "the turn begins before the date jump, with --sync"
    assert "first: turnFirst(roundNow, i)" in before, "who goes first alternates by step"
    assert "finally {" in after and "await endTurn(" in after.split("finally {", 1)[1][:300], "the turn ends in a finally (a failed jump too)"
    assert "{ quiet }" in after[:200], "the turn is stamped on the row"
    assert "turns: meta.turns" in src, "rig-meta.json carries the turn facts"
    assert re.search(r"\} finally \{ if \(SYNC\) leaveTurns\(SYNC, SLOT, scope\) \}", src), "a range stage that ends says so (the peer never waits for it)"
    assert src.count("waitMs: lost ? 0 : TURN_WAIT_MS") == 2, "a peer that did not answer is waited for once a stage, then looked at once a turn"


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
