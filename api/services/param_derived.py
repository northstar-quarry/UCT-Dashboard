"""A length worked out from a setting moves with the setting: the server twin of
``app/src/components/chart/engine/paramDerived.js`` (held equal by ``tests/fixtures/ast/param_derived_parity.json``).

``compute.paramDerived`` stands beside ``compute.paramManifest``: ``exprs`` (the arithmetic a folded literal came from,
in the formula's own node shapes, a parameter standing as ``{"type": "series", "name": "<parameter id>"}``), ``places``
(``{treeIndex, astPath, e, whole?}``: the literal at that address is ``exprs[e]``, ``whole`` where it counts bars) and
``params`` (every parameter an expression reads). Plain JSON arithmetic: never a parser, never a per-bar value.
"""
from __future__ import annotations

import math
from typing import Any, Callable, Mapping, Optional

MAX_EXPR_NODES = 200


def _fin(v: Any) -> Optional[float]:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        return None
    return v


def _flag(v: bool) -> int:
    return 1 if v else 0


def _trunc(v: float) -> float:
    return float(math.trunc(v)) if math.isfinite(v) else v


def _sign(x: float) -> int:
    return 1 if x > 0 else (-1 if x < 0 else 0)


_OPS = {
    "+": lambda a, b: a + b,
    "-": lambda a, b: a - b,
    "*": lambda a, b: a * b,
    "/": lambda a, b: a / b if b != 0 else math.nan,
    ">": lambda a, b: _flag(a > b),
    "<": lambda a, b: _flag(a < b),
    ">=": lambda a, b: _flag(a >= b),
    "<=": lambda a, b: _flag(a <= b),
    "==": lambda a, b: _flag(a == b),
    "!=": lambda a, b: _flag(a != b),
}
#: the engine's own rounding: a half goes away from zero
_CALLS = {
    "abs": (1, abs),
    "sign": (1, _sign),
    "round": (1, lambda x: _sign(x) * math.floor(abs(x) + 0.5)),
    "floor": (1, math.floor),
    "ceil": (1, math.ceil),
    "sqrt": (1, lambda x: math.sqrt(x) if x >= 0 else math.nan),
    "max": (2, max),
    "min": (2, min),
    "mod": (2, lambda x, y: math.fmod(x, y) if y != 0 else math.nan),
    "idiv": (2, lambda x, y: _trunc(x / y) if y != 0 else math.nan),
}


def eval_derived(expr: Any, value_of: Callable[[str], Any], budget: Optional[list] = None) -> Optional[float]:
    """One expression's number with each parameter's value from ``value_of(id)``, or None where it is not one."""
    left = budget if budget is not None else [MAX_EXPR_NODES]
    if not isinstance(expr, Mapping) or left[0] <= 0:
        return None
    left[0] -= 1
    kind, name = expr.get("type"), expr.get("name")
    if kind == "num":
        return _fin(expr.get("value"))
    if kind == "series":
        return _fin(value_of(name))
    args = expr.get("args") if isinstance(expr.get("args"), list) else []
    if kind == "op":
        if name == "?:" and len(args) == 3:
            test = eval_derived(args[0], value_of, left)
            return None if test is None else eval_derived(args[1 if test != 0 else 2], value_of, left)
        if name == "u-" and len(args) == 1:
            v = eval_derived(args[0], value_of, left)
            return None if v is None else 0 - v
        if len(args) != 2 or name not in _OPS:
            return None
        fn = _OPS[name]
    elif kind == "call" and name in _CALLS and len(args) == _CALLS[name][0]:
        fn = _CALLS[name][1]
    else:
        return None
    vals = []
    for a in args:
        v = eval_derived(a, value_of, left)
        if v is None:
            return None
        vals.append(v)
    try:
        return _fin(fn(*vals))
    except (OverflowError, ValueError, ZeroDivisionError):
        return None


def names_in(expr: Any, out: Optional[set] = None) -> set:
    """The parameters an expression reads."""
    out = set() if out is None else out
    if isinstance(expr, Mapping):
        if expr.get("type") == "series":
            out.add(expr.get("name"))
        for a in (expr.get("args") if isinstance(expr.get("args"), list) else []):
            names_in(a, out)
    return out


def derived_of(definition: Any) -> Optional[Mapping]:
    compute = definition.get("compute") if isinstance(definition, Mapping) else None
    d = compute.get("paramDerived") if isinstance(compute, Mapping) else None
    ok = (isinstance(d, Mapping) and isinstance(d.get("params"), Mapping)
          and isinstance(d.get("exprs"), list) and isinstance(d.get("places"), list))
    return d if ok else None


def param_entries(definition: Mapping) -> dict:
    """Every parameter of a document: the ones only worked-out lengths read, then the manifest's own."""
    compute = definition.get("compute") or {}
    manifest = compute.get("paramManifest")
    manifest = manifest if isinstance(manifest, Mapping) else {}
    d = derived_of(definition)
    if d is None:
        return dict(manifest)
    # (the browser's key order: the derived block's, each overwritten in place, then the manifest's others)
    return {**d["params"], **manifest}


def _expr_of(d: Mapping, loc: Any) -> Any:
    e = loc.get("e") if isinstance(loc, Mapping) else None
    ok = isinstance(e, int) and not isinstance(e, bool) and 0 <= e < len(d["exprs"])
    return d["exprs"][e] if ok else None


def path_of(loc: Any) -> list:
    """A place's tree path (``paramMarks.js::unpackPath``): ``0.1.v`` -> ``["args", 0, "args", 1, "value"]``."""
    at = loc.get("at") if isinstance(loc, Mapping) else None
    out: list = []
    for s in (at.split(".") if isinstance(at, str) and at else []):
        if s == "v":
            out.append("value")
        elif s.isdigit():
            out += ["args", int(s)]
        else:
            return ["value", "value"]                       # no such place: nothing is held there
    return out


def broken(definition: Mapping, held_at: Callable[[Mapping], Any], value_of: Callable[[str], Any]) -> set:
    """The parameters whose worked-out places no longer hold what their arithmetic says: none is offered as a setting."""
    out: set = set()
    d = derived_of(definition)
    for loc in (d["places"] if d else []):
        expr = _expr_of(d, loc)
        now = held_at(loc) if isinstance(loc, Mapping) else None
        if now is None or eval_derived(expr, value_of) != now:
            names_in(expr, out)
    return out


def writes(definition: Mapping, moved: Mapping, held_at: Callable[[Mapping], Any],
           value_of: Callable[[str], Any]) -> tuple:
    """``([(place, value)], None)`` for every worked-out place that reads a moved parameter, or ``(None, why)``."""
    d = derived_of(definition)
    out: list = []
    for loc in (d["places"] if d else []):
        expr = _expr_of(d, loc)
        if not any(n in moved for n in names_in(expr)):
            continue
        v = eval_derived(expr, value_of)
        if v is None or not _fits(loc, v, held_at(loc)):
            return None, "a length worked out from it would not be a whole number of bars"
        out.append(({"treeIndex": loc.get("treeIndex"), "astPath": path_of(loc)}, int(v) if float(v).is_integer() else v))
    return out, None


def _fits(loc: Mapping, v: float, was: Any) -> bool:
    if loc.get("whole") is not True:
        return True
    path = path_of(loc)
    least = 0 if was == 0 or (path and path[-1] == "value") else 1
    return float(v).is_integer() and v >= least
