"""H4 (2026-11-29) -- INDICATORS ON INDICATORS, PINNED TO A VERSION.

A member builds a new indicator on one of their saved indicators' outputs ("an EMA of my breadth thrust"). The new
definition carries a COPY of the source output's tree, taken at one version, and a pin that says where it came from:

    meta.uses = [{def_id, version, output, tree_hash, name}]

PINNED BY CONSTRUCTION. What the downstream indicator computes is the copy in its own tree, so an edit to the source
cannot reach it: the chart, the alerts and the scans all compute the downstream tree as stored, on the engine path
every formula takes (no new node, no second engine). The pin is what lets the member be TOLD:

  * ``current``      the source's newest version is the pinned one;
  * ``same-maths``   the source has a newer version whose output tree is the pinned copy (a rename, a colour): no
                     update is needed and none is offered;
  * ``changed``      the source's output maths moved since the pin: the downstream indicator shows it and OFFERS an
                     update (``update``), which re-copies the newest tree and saves a NEW VERSION of the downstream
                     indicator. ⛔ Never applied without the member asking;
  * ``source-deleted`` the source is gone; the downstream copy goes on computing the pinned version;
  * ``source-unusable`` the source's newest version cannot be copied (it became a script, say), by name.

THE COPY. A source's output tree is read from ``compute.ast`` (a single-tree document) or ``compute.trees[output]``
(a multi-tree one); every input it reads is replaced by the value the server lane reads for it
(``alert_user_series._inputs_for``, the source's defaults), so the copy computes what the source computes at its
defaults. Script, runtime and shared-graph documents are refused BY NAME: their outputs are not a tree that can be
copied.

THE UPDATE finds the pinned copy in the downstream tree by its hash and replaces it. If the member has edited the copy
away, nothing is changed and the refusal says so.
"""
from __future__ import annotations

import copy
from typing import Any, Callable, Dict, List, Mapping, Optional

USES_KEY = "uses"
MAX_USES = 8

STATE_CURRENT = "current"
STATE_SAME_MATHS = "same-maths"
STATE_CHANGED = "changed"
STATE_SOURCE_DELETED = "source-deleted"
STATE_SOURCE_UNUSABLE = "source-unusable"

#: The wraps a member picks from when building on an output (``none`` = the output itself).
WRAPS = ("none", "ema", "sma")
MAX_LENGTH = 500


class UseRefused(ValueError):
    """The source cannot be used (or the update cannot be applied); the message says why."""


# ─── the copy ────────────────────────────────────────────────────────────────

def _name_of(row: Mapping[str, Any]) -> str:
    meta = (row.get("definition") or {}).get("meta") or {}
    return str(meta.get("name") or meta.get("shortName") or row.get("def_id"))


def _substitute(tree: Any, values: Mapping[str, float]) -> Any:
    """``tree`` with every ``series`` node that reads an input replaced by that input's number."""
    if isinstance(tree, list):
        return [_substitute(t, values) for t in tree]
    if not isinstance(tree, dict):
        return tree
    if tree.get("type") == "series" and tree.get("name") in values:
        return {"type": "num", "value": values[tree["name"]]}
    return {k: _substitute(v, values) for k, v in tree.items()}


def source_tree(row: Mapping[str, Any], output: str) -> dict:
    """The canonical tree that computes ``output`` of ``row`` at its defaults. RAISES ``UseRefused``."""
    from api.services import alert_user_series as aus
    from api.services import compute_graph
    from api.services import definition_recheck as dr
    from api.services import user_definitions as svc
    definition = row.get("definition") or {}
    name = _name_of(row)
    kind = dr.lane_kind(definition)
    if kind != "ast":
        raise UseRefused(f"{name} is a {kind} indicator; only a formula's output can be used inside another "
                         "indicator")
    compute = definition.get("compute") or {}
    if compute_graph.declares_graph(compute):
        raise UseRefused(f"{name} is stored as a shared graph, whose outputs cannot be copied into another formula")
    keys = [str(p.get("key")) for p in definition.get("plots") or [] if isinstance(p, Mapping) and p.get("key")]
    if output not in keys:
        raise UseRefused(f"{name} has no output {output!r} (its outputs: {', '.join(keys) or 'none'})")
    if svc.declares_v2(compute):
        tree = (compute.get("trees") or {}).get(output)
    else:
        tree = compute.get("ast")
    if not isinstance(tree, dict):
        raise UseRefused(f"{name}'s output {output!r} has no formula tree")
    out = _substitute(copy.deepcopy(tree), aus._inputs_for(definition, None))
    svc.assert_canonical(out)
    return out


def pin_of(row: Mapping[str, Any], output: str, tree: Mapping[str, Any]) -> dict:
    from api.services import user_definitions as svc
    return {"def_id": str(row.get("def_id")), "version": int(row.get("version")), "output": output,
            "tree_hash": svc.ast_hash(tree), "name": _name_of(row)}


def wrap(tree: dict, how: str, length: Optional[int]) -> dict:
    if how == "none":
        return tree
    if how not in WRAPS:
        raise UseRefused(f"unknown wrap {how!r} (one of: {', '.join(WRAPS)})")
    if not isinstance(length, int) or isinstance(length, bool) or not 1 <= length <= MAX_LENGTH:
        raise UseRefused(f"the length must be a whole number from 1 to {MAX_LENGTH}")
    return {"type": "call", "name": how, "args": [tree, {"type": "num", "value": length}]}


_WRAP_WORDS = {"none": "", "ema": "EMA", "sma": "SMA"}


def compose(user_id: Any, source_def_id: str, output: str, how: str = "none", length: Optional[int] = None, *,
            load: Optional[Callable] = None, save: Optional[Callable] = None) -> dict:
    """Save a NEW indicator computing ``how(source.output, length)``, pinned to the source's newest version."""
    from api.services import user_definitions as svc
    load = load or svc.get
    save = save or svc.save
    src = load(user_id, source_def_id)
    if src is None:
        raise UseRefused("that indicator is not one of your saved indicators")
    tree = source_tree(src, output)
    pin = pin_of(src, output, tree)
    body = wrap(tree, how, length)
    src_name = _name_of(src)
    name = f"{_WRAP_WORDS[how]}({length}) of {src_name}" if how != "none" else f"{src_name} (pinned copy)"
    placement = (src.get("definition") or {}).get("placement") or {"target": "pane"}
    doc = {"schemaVersion": 1, "version": 1,
           "meta": {"name": name[:80], "shortName": name[:24], USES_KEY: [pin]},
           "compute": {"kind": "ast", "ast": body}, "placement": copy.deepcopy(placement),
           "plots": [{"key": "value", "style": "line", "role": "primary"}], "inputs": []}
    def_id = svc.new_def_id()
    doc["id"] = def_id
    save(user_id, def_id, doc)
    return load(user_id, def_id)


# ─── what the member is told ─────────────────────────────────────────────────

def uses_of(definition: Mapping[str, Any]) -> list:
    meta = definition.get("meta") if isinstance(definition, Mapping) else None
    uses = meta.get(USES_KEY) if isinstance(meta, Mapping) else None
    return [u for u in uses if isinstance(u, Mapping) and u.get("def_id")][:MAX_USES] if isinstance(uses, list) \
        else []


def status_for(user_id: Any, row: Mapping[str, Any], *, load: Optional[Callable] = None) -> list:
    """One entry per pin: ``{def_id, name, output, pinned, latest, state, sentence, offer_update}``."""
    from api.services import user_definitions as svc
    load = load or svc.get
    out = []
    for pin in uses_of(row.get("definition") or {}):
        name = str(pin.get("name") or pin.get("def_id"))
        entry = {"def_id": pin.get("def_id"), "name": name, "output": pin.get("output"),
                 "pinned": pin.get("version"), "latest": None, "offer_update": False}
        try:
            src = load(user_id, str(pin.get("def_id")))
        except ValueError:
            src = None
        if src is None:
            out.append(dict(entry, state=STATE_SOURCE_DELETED,
                            sentence=f"{name} was deleted; this indicator goes on computing its pinned copy of "
                                     f"version {pin.get('version')}."))
            continue
        entry["latest"] = src.get("version")
        if src.get("version") == pin.get("version"):
            out.append(dict(entry, state=STATE_CURRENT,
                            sentence=f"Uses {name} version {pin.get('version')}, its newest."))
            continue
        try:
            tree = source_tree(src, str(pin.get("output")))
        except UseRefused as exc:
            out.append(dict(entry, state=STATE_SOURCE_UNUSABLE,
                            sentence=f"{name} changed (version {pin.get('version')} to {src.get('version')}) and "
                                     f"its new version cannot be used here: {exc}. This indicator goes on "
                                     f"computing version {pin.get('version')}."))
            continue
        if svc.ast_hash(tree) == pin.get("tree_hash"):
            out.append(dict(entry, state=STATE_SAME_MATHS,
                            sentence=f"{name} has a newer version ({src.get('version')}) with the same maths for "
                                     f"{pin.get('output')}; nothing to update."))
            continue
        out.append(dict(entry, state=STATE_CHANGED, offer_update=True,
                        sentence=f"{name} changed since this indicator was built on it (version "
                                 f"{pin.get('version')} to {src.get('version')}). This indicator still computes "
                                 f"version {pin.get('version')}; update to use version {src.get('version')}."))
    return out


# ─── the update (the member asked) ───────────────────────────────────────────

def _replace(tree: Any, old_hash: str, new: dict, hits: List[int]) -> Any:
    from api.services import user_definitions as svc
    if isinstance(tree, dict) and tree.get("type"):
        try:
            if svc.ast_hash(tree) == old_hash:
                hits.append(1)
                return copy.deepcopy(new)
        except ValueError:
            pass
        return {k: _replace(v, old_hash, new, hits) for k, v in tree.items()}
    if isinstance(tree, list):
        return [_replace(t, old_hash, new, hits) for t in tree]
    return tree


def update(user_id: Any, def_id: str, source_def_id: Optional[str] = None, *,
           load: Optional[Callable] = None, save: Optional[Callable] = None) -> dict:
    """Re-copy every CHANGED pin (or the one naming ``source_def_id``) and save a new version. RAISES ``UseRefused``."""
    from api.services import user_definitions as svc
    load = load or svc.get
    save = save or svc.save
    row = load(user_id, def_id)
    if row is None:
        raise UseRefused("that indicator is not one of your saved indicators")
    doc = copy.deepcopy(row.get("definition") or {})
    states = {s["def_id"]: s for s in status_for(user_id, row, load=load)}
    pins = uses_of(doc)
    todo = [p for p in pins if states.get(p.get("def_id"), {}).get("state") == STATE_CHANGED
            and (source_def_id is None or p.get("def_id") == source_def_id)]
    if not todo:
        raise UseRefused("nothing to update: every indicator this one uses is at the version it was built on, or "
                         "has the same maths")
    compute = doc.get("compute") or {}
    if svc.declares_v2(compute):
        raise UseRefused("this indicator now has several outputs, so its formula text and its trees cannot be "
                         "updated together here; nothing was changed")
    new_pins = []
    for pin in pins:
        if pin not in todo:
            new_pins.append(pin)
            continue
        src = load(user_id, str(pin["def_id"]))
        tree = source_tree(src, str(pin["output"]))
        hits: List[int] = []
        if isinstance(compute.get("ast"), dict):
            compute["ast"] = _replace(compute["ast"], pin["tree_hash"], tree, hits)
        if not hits:
            raise UseRefused(f"the pinned copy of {pin.get('name') or pin['def_id']} is no longer in this formula "
                             "(it was edited), so nothing was changed")
        new_pins.append(pin_of(src, str(pin["output"]), tree))
    # ⛔ the stored formula TEXT spells the old copy; kept, the Builder would reopen the old maths and a re-save would
    # silently undo the update. Dropped, the Builder prints the tree that is stored.
    compute.pop("source", None)
    doc["compute"] = compute
    doc.setdefault("meta", {})[USES_KEY] = new_pins
    save(user_id, def_id, doc, expected_version=row.get("version"))
    return load(user_id, def_id)
