"""The numbers written inside a formula, changed on one chart (2026-12-12, fix lane U). Server twin.

The twin of ``app/src/components/chart/engine/numberSettings.js``, held equal by
``tests/fixtures/ast/number_settings_parity.json``. A chart instance keeps its changes as one entry per literal,
``{"n:rsi#1=14": 21}`` (output ``rsi``, the node at args index 1, was 14, is 21); an alert armed on that chart carries
them in ``params_json``, so the alert lane evaluates the tree the chart draws. The stored definition is never written.
The old value is part of the key: a definition edited since keeps its own numbers, never half of each."""
from __future__ import annotations

import copy
import math
import re
from typing import Any, List, Mapping, Optional, Tuple

_NUM = r"-?\d+(?:\.\d+)?(?:e[+-]?\d+)?"
_KEY = re.compile(rf"^n:([A-Za-z][A-Za-z0-9_]*)#(root|(?:\d+|n)(?:\.(?:\d+|n))*)=({_NUM})$")


def _number(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(float(v))


def edits_of(params: Optional[Mapping]) -> List[Tuple[str, list, float, Any]]:
    """``[(output, path, from, to)]`` for every entry of ``params`` that changes a literal."""
    out = []
    for k, v in (params or {}).items() if isinstance(params, Mapping) else ():
        m = _KEY.match(k) if isinstance(k, str) else None
        if m and _number(v):
            path = [] if m.group(2) == "root" else ["n" if s == "n" else int(s) for s in m.group(2).split(".")]
            out.append((m.group(1), path, float(m.group(3)), int(v) if float(v).is_integer() else float(v)))
    return out


def _holder(tree: Any, path: list) -> Optional[dict]:
    """The node whose ``value`` the path names, or None."""
    node = tree
    for i, step in enumerate(path):
        if step == "n":
            return node if isinstance(node, dict) and node.get("type") == "offset" and _number(node.get("value")) \
                and i == len(path) - 1 else None
        args = node.get("args") if isinstance(node, dict) else None
        if not isinstance(args, list) or step >= len(args):
            return None
        node = args[step]
    return node if isinstance(node, dict) and node.get("type") == "num" and _number(node.get("value")) else None


def specialize(definition: Mapping, params: Optional[Mapping]) -> Mapping:
    """``definition`` with the changed numbers written into a copy of its trees; ``definition`` itself when there are
    none, or when any place no longer reads the value it was changed from."""
    edits = edits_of(params)
    compute = definition.get("compute") if isinstance(definition, Mapping) else None
    if not edits or not isinstance(compute, Mapping) or compute.get("kind") != "ast":
        return definition
    out = {**definition, "compute": copy.deepcopy(dict(compute))}
    new = out["compute"]
    trees = new.get("trees") if isinstance(new.get("trees"), dict) else None
    places = [(_holder(trees.get(o) if trees is not None else new.get("ast"), p), f, t, o, p) for o, p, f, t in edits]
    if any(h is None or float(h["value"]) != f for h, f, _t, _o, _p in places):
        return definition
    for holder, f, t, output, path in places:
        if trees is not None and new.get("scanPlot") == output:         # the scan plot's tree is stored twice
            twin = _holder(new.get("ast"), path)
            if twin is not None and twin is not holder and float(twin["value"]) == f:
                twin["value"] = t
        holder["value"] = t
    return out


def name_at(name: Any, params: Optional[Mapping]) -> Any:
    """``name`` with a changed number written as the new one ("RSI 14" drawn at 21 is "RSI 21"); unchanged where two
    changed numbers started out the same."""
    moved: dict = {}
    for _o, _p, f, t in edits_of(params):
        moved[f] = t if f not in moved or moved[f] == t else None
    if not isinstance(name, str) or not moved:
        return name

    def put(m: "re.Match") -> str:
        to = moved.get(float(m.group(2)))
        return m.group(0) if to is None else f"{m.group(1)}{to}"
    return re.sub(r"(^|[^\d.])(\d+(?:\.\d+)?)(?![\d.]*\d)", put, name)
