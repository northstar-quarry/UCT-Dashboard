"""SETTINGS PARITY (2a) - a folded Pine parameter is a chart setting, per instance. Server twin.

The Python twin of ``app/src/components/chart/engine/paramInputs.js``, held equal by
``tests/fixtures/ast/param_inputs_parity.json`` (written by the JS suite, read by both).

A Pine translation folds a window length into its tree as a literal and records every
literal it became (``compute.paramManifest``: per parameter, ``{treeIndex, astPath}``). The
member's chart now declares each ATTACHED parameter as an ``int`` / ``float`` setting keyed
``param<N>`` and computes the tree with the instance's value written into those literals.
An alert armed from that chart stores the instance's settings in ``params_json``; this
module lets the alert lane evaluate the SAME specialised tree, so the alert and the chart
answer one question. A value the bounds refuse is refused by name, never evaluated.
"""
from __future__ import annotations

import copy
import math
from typing import Any, Mapping, Optional

from api.services import param_derived
from api.services.param_manifest import _literal_value, _walk

PARAM_ID_PREFIX = "__uct_param_"
PARAM_INPUT_PREFIX = "param"
#: The guard a refused parameter setting carries (the JS lane's ``PARAM_SETTING_GUARD``).
PARAM_SETTING_GUARD = "setting:param-refused"


def param_input_key(param_id: Any) -> Optional[str]:
    """``__uct_param_1003`` -> ``param1003``; anything else -> None."""
    s = str(param_id)
    return PARAM_INPUT_PREFIX + s[len(PARAM_ID_PREFIX):] if s.startswith(PARAM_ID_PREFIX) else None


def _tree(definition: Mapping, tree_index: Any) -> Any:
    compute = definition.get("compute") or {}
    if tree_index is None:
        return compute.get("ast")
    trees = compute.get("trees") or {}
    if isinstance(trees, list):
        return trees[tree_index] if isinstance(tree_index, int) and 0 <= tree_index < len(trees) else None
    return trees.get(tree_index) if isinstance(trees, Mapping) else None


def attached_value(definition: Mapping, entry: Mapping) -> Optional[float]:
    """The one value every locator reads, or None (detached, not a number, or disagreeing)."""
    locators = entry.get("locators") if isinstance(entry, Mapping) else None
    if not isinstance(locators, list) or not locators:
        return None
    value = None
    for loc in locators:
        tree = _tree(definition, loc.get("treeIndex"))
        node = _walk(tree, list(loc.get("astPath") or [])) if tree is not None else None
        v = _literal_value(node)
        if v is None or not isinstance(v, (int, float)) or isinstance(v, bool) or not math.isfinite(float(v)):
            return None
        if value is None:
            value = v
        elif value != v:
            return None
    return value


def _held_at(definition: Mapping, loc: Mapping) -> Any:
    tree = _tree(definition, loc.get("treeIndex"))
    return _literal_value(_walk(tree, param_derived.path_of(loc))) if tree is not None else None


def _stored_values(definition: Mapping):
    """``id -> value`` in the stored document: what the parameter's literals hold, or the author's own where every use of
    it is worked out (``param_derived``)."""
    entries = param_derived.param_entries(definition)

    def read(pid: str) -> Any:
        entry = entries.get(pid)
        if not isinstance(entry, Mapping):
            return None
        if isinstance(entry.get("locators"), list):
            return attached_value(definition, entry)
        v = entry.get("default")
        return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None
    return read


def as_trees(definition: Any) -> Any:
    """A document stored as a shared graph with its settings addressed in its trees, as the browser reads it back
    (``graphDocument.js::hydrateGraphDocument``); any other document is returned unchanged.

    ⚰️ (2027-01-01) A graph document keeps its settings at ``compute.graph.parameters``, which nothing here read: a saved
    copy large enough to be stored that way was scanned and alerted at the author's own settings whatever the chart's were."""
    compute = definition.get("compute") if isinstance(definition, Mapping) else None
    graph = compute.get("graph") if isinstance(compute, Mapping) else None
    if not isinstance(graph, Mapping) or not isinstance(compute.get("trees"), Mapping) or "paramManifest" in compute:
        return definition
    nodes, roots, scan = graph.get("nodes"), graph.get("outputRoots"), compute.get("scanPlot")
    params = graph.get("parameters")
    params = params if isinstance(params, Mapping) else {}
    worked = param_derived.derived_of(definition)
    if not isinstance(nodes, list) or not isinstance(roots, Mapping) or not (params or worked):
        return definition
    sinks: dict = {}
    for pid, entry in params.items():
        for loc in (entry.get("locators") if isinstance(entry, Mapping) else None) or []:
            sinks.setdefault(loc.get("node"), []).append((pid, None))
    for place in (worked["places"] if worked else []):
        if isinstance(place, Mapping):
            sinks.setdefault(place.get("node"), []).append((None, place))
    # (references run strictly backwards, `compute_graph.assert_graph`: one pass says which steps lead to a setting)
    leads = []
    for i, node in enumerate(nodes):
        leads.append(i in sinks or any(leads[r] for r in node.get("args") or ()))
    found: dict = {pid: [] for pid in params}
    places: list = []
    for key in roots:
        named = None if key == scan else key
        stack = [(roots[key], ())]
        while stack:
            i, at = stack.pop()
            if not leads[i]:
                continue
            node = nodes[i]
            for pid, place in sinks.get(i, ()):
                steps = (*at, "v") if node.get("type") == "offset" else at
                packed = ".".join(str(s) for s in steps)
                if pid is not None:
                    found[pid].append({"treeIndex": named, "astPath": param_derived.path_of({"at": packed})})
                else:
                    places.append({**{k: v for k, v in place.items() if k != "node"}, "treeIndex": named, "at": packed})
            for k, r in enumerate(node.get("args") or ()):
                stack.append((r, (*at, k)))
    out = {k: v for k, v in compute.items() if k != "graph"}
    out["paramManifest"] = {pid: {**entry, "locators": found[pid]} for pid, entry in params.items() if isinstance(entry, Mapping)}
    if worked:
        out["paramDerived"] = {**worked, "places": places}
    return {**definition, "compute": out}


def param_input_specs(definition: Mapping) -> list:
    """The settings a document's attached parameters become, in manifest order."""
    definition = as_trees(definition)
    compute = definition.get("compute") if isinstance(definition, Mapping) else None
    if not isinstance(compute, Mapping) or compute.get("kind") != "ast":
        return []
    manifest = param_derived.param_entries(definition)
    if not manifest:
        return []
    stored = _stored_values(definition)
    broken = param_derived.broken(definition, lambda loc: _held_at(definition, loc), stored)
    taken = {str(i.get("key")) for i in (definition.get("inputs") or [])
             if isinstance(i, Mapping) and not i.get("fromParam")}
    out = []
    for pid, entry in manifest.items():
        if (not isinstance(entry, Mapping) or entry.get("fixed") is True or pid in broken
                or entry.get("type") not in ("int", "float")):
            continue
        key = param_input_key(pid)
        if not key or key in taken:
            continue
        value = stored(pid)
        if value is None or (entry.get("type") == "int" and not float(value).is_integer()):
            continue
        title = entry.get("title")
        spec = {"key": key, "label": title if isinstance(title, str) and title else key,
                "type": entry.get("type"), "default": value, "fromParam": pid}
        for k in ("min", "max", "step"):
            v = entry.get(k)
            if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(float(v)):
                spec[k] = v
        out.append(spec)
    return out


def param_value_refusal(spec: Mapping, value: Any) -> Optional[str]:
    """Why ``value`` cannot be computed for ``spec``, or None (the instance validator's rules)."""
    label = spec.get("label")
    if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(float(value)):
        return f"{label} must be a number"
    if spec.get("type") == "int" and not float(value).is_integer():
        return f"{label} must be a whole number"
    if isinstance(spec.get("min"), (int, float)) and value < spec["min"]:
        return f"{label} must be at least {spec['min']}"
    if isinstance(spec.get("max"), (int, float)) and value > spec["max"]:
        return f"{label} must be at most {spec['max']}"
    return None


def _write(node: Any, path: list, value: Any) -> None:
    """In-place write of ``value`` at ``path`` (the caller passes a deep copy)."""
    if not path:    # the whole formula is the literal (``plot(level)``)
        node["value"] = value
        return
    for step in path[:-1]:
        node = node[step]
    last = path[-1]
    leaf = node[last]
    if isinstance(node, dict) and node.get("type") == "offset" and last == "value" and isinstance(leaf, (int, float)):
        node[last] = value
    else:
        leaf["value"] = value


def specialize(definition: Mapping, params: Optional[Mapping]) -> tuple:
    """``(definition, None)`` with the instance's moved parameter settings written into their
    literals (the same object when nothing moved), or ``(None, sentence)`` for a value the
    bounds refuse. Values compare as numbers (an alert row's JSON holds ``30`` or ``30.0``)."""
    stored_as, definition = definition, as_trees(definition)
    specs = param_input_specs(definition)
    if not specs or not isinstance(params, Mapping):
        return stored_as, None
    moved = []
    for spec in specs:
        if spec["key"] not in params:
            continue
        v = params[spec["key"]]
        if v is None:
            continue
        why = param_value_refusal(spec, v)
        if why:
            return None, why
        if float(v) == float(spec["default"]):
            continue
        moved.append((spec, int(v) if spec["type"] == "int" else float(v)))
    if not moved:
        return stored_as, None
    out = copy.deepcopy(dict(definition))
    compute = out["compute"]
    # ⭐⭐ A NULL `treeIndex` NAMES THE SCAN PLOT'S TREE, and a multi-tree document runs that plot from
    # `trees[scanPlot]` — mirrors `paramInputs.js::specializeParams`. Written there too wherever it holds
    # the same literal at that path (never blind), whether or not it is the very object `ast` is (a
    # materialised graph aliases them; a JSON-loaded document does not).
    trees = compute.get("trees")
    scan = compute.get("scanPlot")
    scan_tree = trees.get(scan) if isinstance(trees, dict) and isinstance(scan, str) else None

    def put(loc: Mapping, v: Any) -> None:
        ti = loc.get("treeIndex")
        path = list(loc.get("astPath") or [])
        if ti is None:
            if scan_tree is not None and scan_tree is not compute["ast"] and _same_literal_at(scan_tree, compute["ast"], path):
                _write(scan_tree, path, v)
            _write(compute["ast"], path, v)
        else:
            # (the scan plot's own tree by name moves ``ast`` with it)
            if ti == scan and scan_tree is not None and scan_tree is not compute["ast"] and _same_literal_at(compute["ast"], scan_tree, path):
                _write(compute["ast"], path, v)
            _write(compute["trees"][ti], path, v)

    now = {spec["fromParam"]: v for spec, v in moved}
    stored = _stored_values(definition)
    worked, why = param_derived.writes(definition, now, lambda loc: _held_at(definition, loc),
                                       lambda pid: now[pid] if pid in now else stored(pid))
    if why:
        said = " and ".join(f"{s['label']} at {v}" for s, v in moved)
        return None, f"{said} does not fit this script: {why}"
    entries = param_derived.param_entries(definition)
    for spec, v in moved:
        for loc in entries[spec["fromParam"]].get("locators") or []:
            put(loc, v)
    for loc, v in worked:
        put(loc, v)
    return out, None


def _same_literal_at(a: Any, b: Any, path: list) -> bool:
    """Do two trees hold the same literal at ``path`` (both a plain number there, equal)?"""
    x = _literal_value(_walk(a, path))
    y = _literal_value(_walk(b, path))
    return x is not None and y is not None and x == y
