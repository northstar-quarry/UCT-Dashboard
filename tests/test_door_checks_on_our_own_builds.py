"""⭐⭐ (2026-12-12, coordinator) NO CHECK OF THE DOOR'S MAY FIRE ON A BUILD WE CALL GOOD.

The door's 19 worked examples and 20 verified gallery builds are answers we show members or teach the model. A check that
reads only the words, the build and the reply, and fires on one of them, is a false alarm: it would cost members a second
model call on requests we know are built right. (#4890's named-condition check was asked this before it shipped: 0 of 39.)

The checks that need bars are held by `test_house_gallery_builds.test_RAIL_each_served_build_passes_self_verify_where_it_can_run`.
"""
from __future__ import annotations

import inspect
import re

import pytest

from api.services import ask_parts, door_lints, door_self_verify as dsv
from api.services import house_gallery_builds, script_conversation, script_js_conversation, worked_examples

GALLERY = house_gallery_builds.load()


def _good_builds():
    """(name, lane, words, build, reply, timeframe)"""
    out = [(f"example:{e['id']}", "formula", e["request"], {"disposition": "change", "ops": e["ops"]}, "", "D")
           for e in worked_examples.all_examples()]
    for gid, b in GALLERY.items():
        a = b["answer"]
        script, envelope = a.get("script") or {}, a.get("envelope") or {}
        lane = "js" if script.get("source") else "pine" if script.get("pine") else "formula"
        out.append((f"gallery:{gid}", lane, b["prompt"], script.get("source") or script.get("pine") or envelope,
                    a.get("reply") or envelope.get("reply") or "", (b.get("chart") or {}).get("tf")))
    return out


#: every check that reads only text, by the name the lanes call it with
CHECKS = {
    "lints": lambda lane, words, build, reply, tf: door_lints.lints(lane, build, words),
    "offered_parts": lambda lane, words, build, reply, tf: dsv.offered_parts(reply, words),
    # (2026-12-13, rank 6) a listed part the JavaScript program names nowhere (`ask_parts.missing`, the parts checklist)
    "missing": lambda lane, words, build, reply, tf: ask_parts.missing(build, words) if lane == "js" else [],
    "missing_conditions": lambda lane, words, build, reply, tf: dsv.missing_conditions(
        build.get("ops") if isinstance(build, dict) else build, words, tf),
}


@pytest.mark.parametrize("name,lane,words,build,reply,tf", _good_builds(), ids=lambda v: v if isinstance(v, str) and ":" in v[:9] else "")
def test_RAIL_no_text_check_fires_on_a_build_we_call_good(name, lane, words, build, reply, tf):
    found = {check: run(lane, words, build, reply, tf) for check, run in CHECKS.items()}
    assert {c: [f.sentence for f in fs] for c, fs in found.items() if fs} == {}, name


def test_the_population_is_all_of_them():
    names = [b[0] for b in _good_builds()]
    assert len(names) == len(set(names)) == len(list(worked_examples.all_examples())) + len(GALLERY) >= 39
    assert {b[1] for b in _good_builds()} == {"formula", "pine", "js"}
    assert all(b[2] and b[3] for b in _good_builds())


def test_CONTROL_each_check_can_fire():
    ops = [{"op": "create", "outputs": [{"key": "a", "tree": {"type": "series", "name": "close"}}]}]
    assert CHECKS["missing_conditions"]("formula", "the 50 day average", {"ops": ops}, "", "D")
    assert CHECKS["offered_parts"]("formula", "the ATR with a table", {"ops": ops}, "Built the ATR. Want me to add a table?", "D")


def test_every_text_check_a_lane_adds_to_its_findings_is_asked_here():
    """A check joined to a lane's findings beside the run is named above, or this is red."""
    joined = set()
    for source in (inspect.getsource(script_conversation), inspect.getsource(script_js_conversation),
                   inspect.getsource(dsv.verify_formula)):
        for block in re.findall(r"(?:found = \(?list\(verdict\.findings\)|offered = \()(.*?)\n\s*(?:if|#)", source, re.S):
            joined |= set(re.findall(r"\b([a-z_]+)\(", block))
    joined -= {"get", "isinstance", "chart_of", "list"}
    # (2026-12-21) reads the RUN's record, not text: asked of the served builds by `test_door_table_blanks`' own rail
    joined -= {"mostly_blank"}
    assert {"offered_parts", "missing_conditions"} <= joined, joined
    assert joined <= set(CHECKS), f"ask these of our own builds too: {sorted(joined - set(CHECKS))}"
