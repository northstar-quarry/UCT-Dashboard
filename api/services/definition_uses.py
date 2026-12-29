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

⭐⭐ (2026-12-29) A PROGRAM USES A SAVED INDICATOR THE SAME WAY. A JavaScript indicator declares the saved indicators it
reads (``uses: ['Gap from average']``, read with ``bar.use('Gap from average')``); its stored document carries the same
pinned copy, one per name, beside its source:

    compute.uses = [{alias, def_id, version, output, name, tree_hash, tree}]

Every value a program reads is already a formula document the formula lane computes (``scriptColumns.js``,
``alert_user_series._script_data_fns``), so the copy is supplied as one more such read, under ``use:<alias>``: the
chart, the alerts, the scans and the tables compute it on the path every formula takes. The names are resolved HERE,
once, when the program is checked (``resolve_for_script``), so the browser never copies a tree itself; the store
re-checks each copy's shape and hash on save (``script_definitions.validate``). The pin states above are told of a
program exactly as of a formula, and the update re-copies into ``compute.uses``.
"""
from __future__ import annotations

import copy
from typing import Any, Callable, Dict, List, Mapping, Optional

USES_KEY = "uses"
MAX_USES = 8
#: (2026-12-29) a program's pins (``compute.uses``), the key a run is handed one under, and the longest name it reads by
SCRIPT_USES_KEY = "uses"
USE_DATA_PREFIX = "use:"
MAX_ALIAS = 64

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

def use_key(alias: Any) -> str:
    """The key a run is handed one used indicator's column under (``scriptUses.js::useKey``)."""
    return f"{USE_DATA_PREFIX}{alias}"


def script_uses_of(definition: Any) -> list:
    """A PROGRAM's pinned copies (``compute.uses``), each with its tree; ``[]`` for any other document."""
    compute = definition.get("compute") if isinstance(definition, Mapping) else None
    if not isinstance(compute, Mapping) or compute.get("kind") != "script":
        return []
    uses = compute.get(SCRIPT_USES_KEY)
    return [u for u in uses if isinstance(u, Mapping) and u.get("alias") and isinstance(u.get("tree"), Mapping)
            ][:MAX_USES] if isinstance(uses, list) else []


def _primary_output(row: Mapping[str, Any]) -> Optional[str]:
    plots = [p for p in (row.get("definition") or {}).get("plots") or [] if isinstance(p, Mapping) and p.get("key")]
    for p in plots:
        if p.get("role") == "primary":
            return str(p["key"])
    return str(plots[0]["key"]) if plots else None


def _names_like(rows: List[Mapping[str, Any]], limit: int = 6) -> str:
    names = sorted({_name_of(r) for r in rows if _usable(r)}, key=str.casefold)
    if not names:
        return "you have no saved formula indicator yet"
    more = f" and {len(names) - limit} more" if len(names) > limit else ""
    return "your saved formula indicators: " + ", ".join(names[:limit]) + more


def _usable(row: Mapping[str, Any]) -> bool:
    from api.services import definition_recheck as dr
    try:
        return dr.lane_kind(row.get("definition") or {}) == "ast"
    except Exception:  # noqa: BLE001 - a row the lane reader cannot read is not offered
        return False


#: the node types of a tree computed from the chart's own bars alone (`closedTable.json::_canonical`: the other types
#: read another symbol, another timeframe or a symbol's text)
_OWN_BAR_NODES = ("num", "series", "op", "call", "offset")
_BEYOND_WORDS = {"sym": "another symbol or a UCT data series", "tf": "a higher timeframe", "tf_live": "a higher timeframe",
                 "ltf": "a lower timeframe", "tf_merge": "a higher timeframe"}


def beyond_bars(tree: Any) -> Optional[str]:
    """⭐⭐ (2026-12-29) What a tree reads BEYOND THE CHART'S OWN BARS, in the member's words, or None.

    A program computes a used indicator on the bars its chart draws, as one more of its reads. The chart fetches a
    program's other symbols and timeframes from the program's OWN declaration (``symbols`` / ``timeframes`` / ``data``,
    `scriptReads.js`), which a copied tree is not part of, so a copy that reads beyond the bars would be computed on
    the server and wait on the chart for bars nobody fetched. Such a source is refused when the program is checked, by
    what it reads. Own bars: the price fields and the bar's own calendar (`closedTable.json` ``series`` / ``clock``),
    numbers, operators, functions and offsets. Iterative: a persisted tree is never walked by recursion."""
    from api.services import ast_lint
    own = set(ast_lint.TABLE.get("series") or {}) | set(ast_lint.TABLE.get("clock") or {})
    stack = [tree]
    while stack:
        node = stack.pop()
        if isinstance(node, list):
            stack.extend(node)
            continue
        if not isinstance(node, Mapping):
            continue
        kind = node.get("type")
        if kind not in _OWN_BAR_NODES:
            if kind == "sym" and isinstance(node.get("value"), str):
                return f"{node['value']}, {_BEYOND_WORDS['sym']}"
            return _BEYOND_WORDS.get(str(kind), "something beyond the chart's own bars")
        if kind == "series" and node.get("name") not in own:
            return f"{node.get('name')}, which is not one of the chart's own bar fields"
        stack.extend(v for v in node.values() if isinstance(v, (list, Mapping)))
    return None


def resolve_for_script(user_id: Any, asked: Any, *, rows: Optional[List[Mapping[str, Any]]] = None) -> dict:
    """⭐⭐ (2026-12-29) THE SAVED INDICATORS A PROGRAM DECLARES, AS PINNED COPIES.

    ``asked``: ``[{alias, name, output?}]`` (the program's ``uses``, as its run declared them). Each ``name`` is one
    of the member's saved indicators, by its name (case and outer spaces aside) or its id; ``output`` one of its
    outputs, its main one when not given. ``{"uses": [pin + tree, ...], "refused": [{alias, name, sentence}]}``.
    Nothing is saved here. A name that is not theirs, a name two of their indicators share, a source that is not a
    formula, an output it does not have: each refused in a sentence that says what to do.
    """
    from api.services import user_definitions as svc
    rows = list(rows if rows is not None else svc.list_for_user(user_id))
    by_id = {str(r.get("def_id")): r for r in rows}
    by_name: Dict[str, List[Mapping[str, Any]]] = {}
    for r in rows:
        by_name.setdefault(_name_of(r).strip().casefold(), []).append(r)
    uses: List[dict] = []
    refused: List[dict] = []
    seen: set = set()
    items = asked if isinstance(asked, list) else []

    def refuse(alias: str, name: str, sentence: str) -> None:
        refused.append({"alias": alias, "name": name, "sentence": sentence})

    if len(items) > MAX_USES:
        refuse("", "", f"a program uses at most {MAX_USES} saved indicators; this one declares {len(items)}")
        return {"uses": [], "refused": refused}
    for item in items:
        if not isinstance(item, Mapping):
            refuse("", "", "each entry of uses names one of your saved indicators")
            continue
        name = str(item.get("name") or "").strip()
        alias = str(item.get("alias") or name).strip()
        output = item.get("output")
        if not name or not alias or len(alias) > MAX_ALIAS:
            refuse(alias, name, f"each entry of uses names one of your saved indicators (a name of at most {MAX_ALIAS} "
                                "characters)")
            continue
        if alias in seen:
            refuse(alias, name, f"uses names {alias!r} twice; each name is read once")
            continue
        seen.add(alias)
        found = [by_id[name]] if name in by_id else by_name.get(name.casefold(), [])
        if not found:
            refuse(alias, name, f"you have no saved indicator named {name!r} ({_names_like(rows)})")
            continue
        if len(found) > 1:
            refuse(alias, name, f"{len(found)} of your saved indicators are named {name!r}; rename one so the name "
                                "says which is meant")
            continue
        src = found[0]
        out_key = str(output).strip() if isinstance(output, str) and output.strip() else _primary_output(src)
        try:
            tree = source_tree(src, str(out_key))
        except UseRefused as exc:
            refuse(alias, name, str(exc))
            continue
        beyond = beyond_bars(tree)
        if beyond:
            refuse(alias, name, f"{_name_of(src)} reads {beyond}; a program uses a saved indicator that is computed "
                                "from the chart's own bars. Read that in the program itself (its symbols, timeframes "
                                "or data list) and do the rest of the maths there")
            continue
        uses.append({"alias": alias, **pin_of(src, str(out_key), tree), "tree": tree})
    return {"uses": [] if refused else uses, "refused": refused}


def usable_for_script(user_id: Any, *, rows: Optional[List[Mapping[str, Any]]] = None) -> List[dict]:
    """⭐⭐ (2026-12-29) EVERY SAVED INDICATOR OF THE MEMBER, WITH WHETHER A PROGRAM CAN USE IT, for the Code tab's list.

    ``[{def_id, name, version, usable, why}]``, the usable ones first, by name. ⛔ ONE AUTHORITY: each answer IS
    `resolve_for_script`'s for that name alone, so the list can never offer an indicator the check then refuses, nor
    withhold one it would take; ``why`` is the check's own sentence. Nothing is saved and no tree leaves here."""
    from api.services import user_definitions as svc
    rows = list(rows if rows is not None else svc.list_for_user(user_id))
    out: List[dict] = []
    for row in rows:
        name = _name_of(row).strip()
        try:
            got = resolve_for_script(user_id, [{"alias": "a", "name": name}], rows=rows)
            why = got["refused"][0]["sentence"] if got["refused"] else None
            usable = bool(got["uses"]) and not got["refused"]
        except Exception:  # noqa: BLE001 - a row that cannot be read is listed as not usable, never a failed list
            usable, why = False, f"{name} could not be read"
        try:
            version = int(row.get("version"))
        except (TypeError, ValueError):
            version = 0
        out.append({"def_id": str(row.get("def_id")), "name": name, "version": version, "usable": usable,
                    "why": None if usable else (why or f"{name} cannot be used inside a program")})
    out.sort(key=lambda e: (not e["usable"], e["name"].casefold(), e["def_id"]))
    return out


def check_script_uses(definition: Mapping[str, Any]) -> None:
    """A program's ``compute.uses`` is well formed: RAISES ``ValueError`` by name (the store's check, on every save).

    The copy is what the program computes, so its SHAPE and its HASH are checked here whoever sent it: a canonical
    tree (``assert_canonical``, the check every stored formula passes) whose hash is the pin's."""
    from api.services import user_definitions as svc
    compute = definition.get("compute") if isinstance(definition, Mapping) else None
    uses = compute.get(SCRIPT_USES_KEY) if isinstance(compute, Mapping) else None
    if uses is None:
        return
    if not isinstance(uses, list) or len(uses) > MAX_USES:
        raise ValueError(f"compute.uses: a list of at most {MAX_USES} saved indicators this program uses")
    seen: set = set()
    for u in uses:
        if not isinstance(u, Mapping):
            raise ValueError("compute.uses: each entry is one pinned saved indicator")
        alias = u.get("alias")
        if not isinstance(alias, str) or not alias.strip() or len(alias) > MAX_ALIAS or alias in seen:
            raise ValueError(f"compute.uses: each entry has its own name (at most {MAX_ALIAS} characters)")
        seen.add(alias)
        if (not isinstance(u.get("def_id"), str) or not isinstance(u.get("output"), str)
                or isinstance(u.get("version"), bool) or not isinstance(u.get("version"), int)):
            raise ValueError(f"compute.uses: {alias!r} does not say which saved indicator, version and output it copies")
        tree = u.get("tree")
        if not isinstance(tree, Mapping):
            raise ValueError(f"compute.uses: {alias!r} carries no formula tree")
        try:
            held = svc.ast_hash(tree)
        except ValueError as exc:
            raise ValueError(f"compute.uses: {alias!r} carries a tree the engine cannot run ({exc})") from exc
        if held != u.get("tree_hash"):
            raise ValueError(f"compute.uses: {alias!r}'s tree is not the one its pin names; check the program again "
                             "so its saved indicators are copied afresh")


def uses_of(definition: Mapping[str, Any]) -> list:
    # (2026-12-29) a program's pins are its ``compute.uses`` (told and updated as a formula's are)
    script = script_uses_of(definition)
    if script:
        return [{k: v for k, v in u.items() if k != "tree"} for u in script if u.get("def_id")]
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
    if script_uses_of(doc):
        # ⭐⭐ (2026-12-29) a program: each changed pin's copy is replaced where it is held, by its name
        fresh = []
        for use in compute.get(SCRIPT_USES_KEY) or []:
            pin = {k: v for k, v in use.items() if k != "tree"} if isinstance(use, Mapping) else None
            if pin not in todo:
                fresh.append(use)
                continue
            src = load(user_id, str(use["def_id"]))
            tree = source_tree(src, str(use["output"]))
            fresh.append({"alias": use["alias"], **pin_of(src, str(use["output"]), tree), "tree": tree})
        compute[SCRIPT_USES_KEY] = fresh
        doc["compute"] = compute
        save(user_id, def_id, doc, expected_version=row.get("version"))
        return load(user_id, def_id)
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
