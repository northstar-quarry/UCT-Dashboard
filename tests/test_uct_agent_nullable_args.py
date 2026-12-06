"""NULL IS ABSENT: a nullable argument accepts null, whatever its type (capreg server replay finding, 2026-12-05).

`turn._value_ok` checked a value's TYPE (null allowed), then a nested object's properties, and refused a null there: a
nullable object with properties refused its own null. screener.runSaved's `compare` ({"type": ["object", "null"],
"properties": {screen, keep}}) is the only such argument in the manifest today, and the model sends it as null (or leaves
it out, which _fill_absent_nullables makes null), so on the production default path (compact ops: constant_schema() on)
every model-planned screener.runSaved came back "I couldn't read the compare, so nothing was changed."

Pinned here:
* failing-first: a scripted run_turn with screener.runSaved and compare null (and compare left out) applies;
* THE CENSUS over every action schema in the golden manifest: every nullable node (at any depth: a property, a nested
  property, an array's items, an anyOf branch), of any type, accepts null;
* controls: a non-null wrong shape is still unreadable (an object missing a required property, a value of a type the
  schema does not allow, a string outside its enum), and run_turn still refuses a compare missing `keep`;
* ADDITIVE ONLY: for every schema node and a bank of non-null values, `_value_ok` answers exactly as the pre-fix rule
  did (`_value_ok_before`, frozen below) — no previously refused non-null value becomes accepted, nor the reverse.
No market value appears here.
"""
from __future__ import annotations

import json
import types
from pathlib import Path
from typing import Any

import pytest

from api.services.uct_agent import turn

ROOT = Path(__file__).resolve().parents[1]
GOLDEN = json.loads((ROOT / "app/src/agent/contract/manifest.golden.json").read_text(encoding="utf-8"))
BY = {c["name"]: c for c in GOLDEN["capabilities"]}
CTX = {"surface": "charts", "charts": [{"ref": "c1", "label": "Chart (SPY)", "symbol": "SPY"}],
       "screener": [{"ref": "s1"}]}


def _types(spec: dict) -> list[str]:
    t = spec.get("type")
    return [t] if isinstance(t, str) else list(t or [])


def _nodes(spec: Any, path: str):
    """Every schema node under an action's args, with its path."""
    if not isinstance(spec, dict):
        return
    yield path, spec
    for k, v in (spec.get("properties") or {}).items():
        yield from _nodes(v, f"{path}.{k}")
    for i, b in enumerate(spec.get("anyOf") or []):
        yield from _nodes(b, f"{path}|{i}")
    if isinstance(spec.get("items"), dict):
        yield from _nodes(spec["items"], f"{path}[]")


ALL = [(f"{c['name']}{p}", s) for c in GOLDEN["capabilities"] for p, s in _nodes(c["args"], "") if p]
NULLABLE = [(p, s) for p, s in ALL if "null" in _types(s)]


# ── the pre-fix rule, FROZEN (the additive pin compares against it; never edit) ─────────────────────────────────────
def _value_ok_before(spec: dict, v: Any) -> bool:
    ts = _types(spec)

    def is_t(t: str) -> bool:
        if t == "number":
            return isinstance(v, (int, float)) and not isinstance(v, bool)
        if t == "integer":
            return isinstance(v, int) and not isinstance(v, bool)
        py = turn._JSON_TYPES.get(t)
        return py is not None and isinstance(v, py) and not (t != "boolean" and isinstance(v, bool))
    if ts and not any(is_t(t) for t in ts):
        return False
    if "enum" in spec and v not in spec["enum"]:
        return False
    if isinstance(v, list) and isinstance(spec.get("items"), dict):
        return all(_value_ok_before(spec["items"], x) for x in v)
    if isinstance(spec.get("anyOf"), list) and spec["anyOf"]:
        return any(isinstance(b, dict) and _value_ok_before(b, v) for b in spec["anyOf"])
    if isinstance(spec.get("properties"), dict):
        if not isinstance(v, dict) or set(v) != set(spec["properties"]):
            return False
        return all(_value_ok_before(spec["properties"][k], v[k]) for k in v)
    return True


def _resp(env: dict):
    return types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text=json.dumps(env))], stop_reason="end_turn",
                                 usage=types.SimpleNamespace(input_tokens=1, output_tokens=1))


def _run_saved(args: dict) -> dict:
    plan = {"disposition": "apply", "reply": "", "question": None, "unsupported_category": None, "research": None,
            "ops": [{"action": "screener.runSaved", "target": "s1", "args_json": json.dumps(args)}]}
    return turn.run_turn(message="run my saved screen", context=CTX, history=[], capabilities=[BY["screener.runSaved"]],
                         caller=lambda **kw: _resp(plan))["envelope"]


# ── failing-first: the production path ─────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("args", [
    {"screen": "7", "show": None, "as": None, "compare": None, "date": None},
    {"screen": "7", "show": None, "as": None, "date": None},                       # compare left out (filled as null)
], ids=["compare-null", "compare-absent"])
def test_a_model_planned_runSaved_with_no_compare_applies(args):
    assert turn.compact_ops([BY["screener.runSaved"]])              # the production default path (constant schema on)
    env = _run_saved(args)
    assert env["disposition"] == "apply", env
    assert [(o["action"], o["target"]) for o in env["ops"]] == [("screener.runSaved", "s1")]
    assert env["ops"][0]["args"]["compare"] is None


def test_control_a_compare_missing_its_required_keep_is_still_unreadable():
    with pytest.raises(turn.TurnError) as e:
        _run_saved({"screen": "7", "show": None, "as": None, "compare": {"screen": "8"}, "date": None})
    assert e.value.reason == "unreadable:args_schema"


def test_a_full_compare_still_applies():
    env = _run_saved({"screen": "7", "show": None, "as": None, "compare": {"screen": "8", "keep": "both"}, "date": None})
    assert env["disposition"] == "apply" and env["ops"][0]["args"]["compare"] == {"screen": "8", "keep": "both"}


# ── the census: every nullable node of every action accepts null ────────────────────────────────────────────────────
def test_the_census_covers_the_manifest():
    assert len(GOLDEN["capabilities"]) >= 100 and len(NULLABLE) >= 100, (len(GOLDEN["capabilities"]), len(NULLABLE))
    # it reaches the shapes this rule is about: a nullable object with properties, a nullable enum, a nullable array
    assert any(isinstance(s.get("properties"), dict) for _, s in NULLABLE)
    assert any("enum" in s for _, s in NULLABLE)
    assert any("array" in _types(s) for _, s in NULLABLE)


@pytest.mark.parametrize("path,spec", NULLABLE, ids=[p for p, _ in NULLABLE])
def test_every_nullable_node_accepts_null(path, spec):
    assert turn._value_ok(spec, None), path


# ── controls: a non-null wrong shape is still refused ────────────────────────────────────────────────────────────────
_BY_TYPE = {"string": "x", "integer": 7, "number": 2.5, "boolean": True, "object": {"zz": 1}, "array": [object()]}


def _wrong_type(spec: dict):
    """A non-null value of a type the node does not allow (an integer also satisfies "number"), or None."""
    ts = set(_types(spec))
    if not ts or spec.get("anyOf"):
        return None
    for t, v in _BY_TYPE.items():
        if t not in ts and not (t == "integer" and "number" in ts):
            return v
    return None


@pytest.mark.parametrize("path,spec", NULLABLE, ids=[p for p, _ in NULLABLE])
def test_control_a_non_null_wrong_shape_is_still_refused(path, spec):
    v = _wrong_type(spec)
    if v is not None:
        assert not turn._value_ok(spec, v), (path, v)
    if isinstance(spec.get("properties"), dict) and spec["properties"]:
        assert not turn._value_ok(spec, {}), path                            # an object missing its required properties
    if isinstance(spec.get("enum"), list) and "string" in _types(spec):
        assert not turn._value_ok(spec, "zz-not-in-enum"), path


# ── additive only: every non-null answer is the pre-fix rule's ───────────────────────────────────────────────────────
def _bank(spec: dict) -> list:
    vals: list = ["", "x", "null", 0, 1, -1, 2.5, True, False, [], ["x"], [1], [None], {}, {"zz": 1}]
    vals += [e for e in spec.get("enum") or [] if e is not None]
    props = spec.get("properties")
    if isinstance(props, dict) and props:
        vals.append({k: None for k in props})
        vals.append({k: (p.get("enum") or ["x"])[0] if isinstance(p, dict) else "x" for k, p in props.items()})
    items = spec.get("items")
    if isinstance(items, dict):
        vals.append([None])
        vals.append([(items.get("enum") or ["x"])[0]])
        if isinstance(items.get("properties"), dict):
            vals.append([{k: None for k in items["properties"]}])
    return vals


def test_additive_only_no_non_null_answer_changes():
    changed = []
    n = 0
    for path, spec in ALL:
        for v in _bank(spec):
            n += 1
            if turn._value_ok(spec, v) != _value_ok_before(spec, v):
                changed.append((path, repr(v)[:60]))
    assert n > 5000, n
    assert not changed, changed[:20]


def test_the_change_is_exactly_null_on_a_nullable_structured_node():
    """Where the two rules differ on null: only nodes whose type allows null AND that carry structure (properties /
    enum / items) — the pre-fix rule refused null there. Listed, so a future schema of that shape is seen here."""
    differ = sorted(p for p, s in ALL if turn._value_ok(s, None) != _value_ok_before(s, None))
    assert all("null" in _types(dict(ALL)[p]) for p in differ), differ
    assert "screener.runSaved.compare" in differ, differ
