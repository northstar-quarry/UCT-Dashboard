"""SERVER-GATE SWEEP in CI (tools/agent_server_gate_sweep.py): no VALID plan is refused, asked about, or altered by the server.

The capreg server replay (#4014) found two deterministic server rejections of valid corpus plans (#4008 dict-section refs,
#4011 nullable object args) and the sweep found a third on its way in (#3997: an array `as` alias the server does not read).
Corpus cases only cover the plans someone recorded; this sweeps EVERY capability of the golden manifest, so a manifest
change of that kind (a new argument shape, a new alias form) fails here the day it lands:

* every capability × schema-valid args variants (explicit nulls, optional keys absent, filled, each enum value, each anyOf
  branch, empty arrays, nested nulls; validity by an independent validator) × both op paths (compact: the production
  default; embedded) → run_turn → the plan acts, on its target, args as sent;
* a target in a single-object context section (the shape #4008 fixes);
* the #4014 recorded corpus plans on BOTH paths (the replay test runs the compact gate functions only);
* an alias one op declares (`as`) targeted by the next op of the same plan — for every capability that declares one, and
  the array form #3997 adds to chartGrid.set.

KNOWN: today's failures, STRICT expected failures naming the PR that fixes each — when it lands the xfail becomes an
error and the entry is removed. No model call; no market value. Runs in the server test job (tests/test_uct_agent_*.py).
"""
from __future__ import annotations

import copy
import importlib.util
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from tools import agent_server_gate_sweep as sw  # noqa: E402

CAPS = sw.load_manifest()
BY = {c["name"]: c for c in CAPS}
FIX_4008 = "#4008: a ref in a single-object context section is not a valid target"
FIX_3997 = "#3997: an array `as` alias (chartGrid.set) is not read by the server's target check"
# capability → the fix PR (strict xfail). #4011 (screener.runSaved's nullable `compare`) landed 2026-12-06: its entry is gone.
KNOWN_CAPS: dict[str, str] = {}
# a KNOWN fix whose defect is only on the COMPACT path (expand_compact_ops → args_match); the embedded path never raises there
COMPACT_ONLY: set[str] = set()


def _strict(reason: str):
    return pytest.mark.xfail(strict=True, reason=f"KNOWN, fixed by {reason}; remove the entry when it lands")


def _replay_known() -> dict:
    """The replay test's KNOWN rows (one list, never two): tests/test_uct_agent_capreg_server_replay.py."""
    spec = importlib.util.spec_from_file_location("capreg_server_replay", ROOT / "tests/test_uct_agent_capreg_server_replay.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m.KNOWN


# ── coverage and the control ─────────────────────────────────────────────────────────────────────────────────────────
def test_the_sweep_covers_the_manifest():
    assert len(CAPS) >= 200, len(CAPS)
    counts = {c["name"]: len(sw.variants(c)) for c in CAPS}
    assert all(n >= 1 for n in counts.values()), [k for k, n in counts.items() if not n]
    assert sum(counts.values()) >= 1300, sum(counts.values())


def test_control_the_sweep_sees_a_refusal():
    """Not vacuous: a valid plan on a target the context never published comes back as a finding."""
    cap = BY["chart.setTimeframe"]
    args = sw.variants(cap)["nulls"]
    assert sw.run_plan([cap], [{"action": cap["name"], "target": "r1", "args": args}], sw.context("list"), "compact") is None
    r = sw.run_plan([cap], [{"action": cap["name"], "target": "zz", "args": args}], sw.context("list"), "compact")
    assert r and r[0] == "disposition", r


def test_control_the_validator_is_independent():
    """`ok` accepts a null for a nullable object with properties (the shape #4011 found the server refusing)."""
    assert sw.ok({"type": ["object", "null"], "properties": {"a": {"type": "string"}}}, None)
    assert not sw.ok({"type": ["object", "null"], "properties": {"a": {"type": "string"}}}, {})


# ── every capability, both paths ─────────────────────────────────────────────────────────────────────────────────────
def _cap_params():
    for c in CAPS:
        yield pytest.param(c, id=c["name"], marks=[_strict(KNOWN_CAPS[c["name"]])] if c["name"] in KNOWN_CAPS else [])


@pytest.mark.parametrize("cap", list(_cap_params()))
def test_every_valid_variant_acts_on_both_paths(cap):
    bad = sw.sweep_capability(cap)
    assert not bad, bad[:5]


@pytest.mark.parametrize("path", sw.PATHS)
@_strict(FIX_4008)
def test_a_target_in_a_single_object_section_acts(path):
    bad = []
    for c in CAPS:
        args = sw.variants(c).get("nulls")
        if args is None:
            continue
        r = sw.run_plan([c], [{"action": c["name"], "target": "r1", "args": copy.deepcopy(args)}], sw.context("dict"), path)
        if r:
            bad.append((c["name"], r))
    assert not bad, (len(bad), bad[:3])


# ── the recorded corpus plans (#4014), both paths ────────────────────────────────────────────────────────────────────
ROWS = list(sw.replay_rows())


@pytest.mark.parametrize("path", sw.PATHS)
def test_every_recorded_corpus_plan_acts_on_both_paths(path):
    known = _replay_known()
    assert len(ROWS) >= 200, len(ROWS)
    bad, still_known = [], set()
    for rid, caps, ops, ctx in ROWS:
        r = sw.run_plan(caps, copy.deepcopy(ops), ctx, path)
        if r and rid in known:
            still_known.add(rid)
        elif r:
            bad.append((rid, r))
    assert not bad, bad[:5]
    # strict, like the replay's xfails: a KNOWN row that acts now means its fix landed — remove the entry there
    landed = sorted(k for k in known if k in {rid for rid, *_ in ROWS} and k not in still_known
                    and (path == "compact" or not k.startswith("intent screener.runSaved")))   # #4011: compact path only
    assert not landed, f"KNOWN rows that act now (remove them from the replay test's KNOWN): {landed}"


# ── an alias declared by one op, targeted by the next ────────────────────────────────────────────────────────────────
ALIASING = [c for c in CAPS if "as" in (c["args"].get("properties") or {})]
FOLLOW = BY["chart.setTimeframe"]
FOLLOW_ARGS = sw.variants(FOLLOW)["nulls"]


def _alias_value(cap: dict, name: str):
    return [name] if "array" in sw.tlist(cap["args"]["properties"]["as"]) else name


def _alias_plan(cap: dict) -> list[dict]:
    args = {**sw.variants(cap)["nulls"], "as": _alias_value(cap, "n1")}
    assert sw.valid(cap, args), cap["name"]
    return [{"action": cap["name"], "target": "r1", "args": args},
            {"action": FOLLOW["name"], "target": "n1", "args": copy.deepcopy(FOLLOW_ARGS)}]


def test_the_alias_sweep_has_declarers():
    assert len(ALIASING) >= 5, [c["name"] for c in ALIASING]


def _alias_params():
    for c in ALIASING:
        for path in sw.PATHS:
            why = KNOWN_CAPS.get(c["name"])
            known = why and (path == "compact" or why not in COMPACT_ONLY)
            yield pytest.param(c, path, id=f"{c['name']}-{path}", marks=[_strict(why)] if known else [])


@pytest.mark.parametrize("cap,path", list(_alias_params()))
def test_an_alias_one_op_declares_is_a_target_for_the_next(cap, path):
    r = sw.run_plan([cap, FOLLOW], _alias_plan(cap), sw.context("list"), path)
    assert r is None, r


def _grid_with_array_alias() -> dict:
    """chartGrid.set as #3997 ships it (its manifest.golden.json): `as` = an array of names, one per ticker."""
    cap = copy.deepcopy(BY["chartGrid.set"])
    props = cap["args"]["properties"]
    props.setdefault("timeframes", {"type": ["array", "null"], "items": {"type": ["string", "null"],
                                    "enum": ["1", "5", "15", "30", "60", "D", "W", "M", None]}})
    props["as"] = {"type": ["array", "null"], "items": {"type": "string"}}
    cap["args"]["required"] = sorted(set(cap["args"].get("required") or []) | {"timeframes", "as"})
    return cap


@pytest.mark.parametrize("path", sw.PATHS)
@_strict(FIX_3997)
def test_an_array_alias_names_a_target_for_the_next_op(path):
    cap = _grid_with_array_alias()
    r = sw.run_plan([cap, FOLLOW], _alias_plan(cap), sw.context("list"), path)
    assert r is None, r
