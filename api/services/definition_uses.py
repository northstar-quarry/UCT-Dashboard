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
import json
import math
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence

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
#: the largest formula one copy may hold: half of what the document that takes it may be (`MAX_DEFINITION_BYTES`)
MAX_COPY_BYTES = 32 * 1024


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
    from api.services import definition_recheck as dr
    from api.services import user_definitions as svc
    # ⭐ (2026-12-30) a large indicator is stored as one graph its outputs share (`user_definitions.materialize`): each
    # output is still one formula, and that formula is what a copy takes. It was refused, for how it was stored.
    definition = row.get("definition") or {}
    if not (definition.get("compute") or {}).get("trees"):
        definition = svc.materialize(definition)
    name = _name_of(row)
    kind = dr.lane_kind(definition)
    if kind != "ast":
        raise UseRefused(f"{name} is a {kind} indicator; only a formula's output can be used inside another "
                         "indicator")
    compute = definition.get("compute") or {}
    keys = [str(p.get("key")) for p in definition.get("plots") or [] if isinstance(p, Mapping) and p.get("key")]
    if output not in keys:
        raise UseRefused(f"{name} has no output {output!r} (its outputs: {', '.join(keys) or 'none'})")
    if svc.declares_v2(compute):
        tree = (compute.get("trees") or {}).get(output)
    else:
        tree = compute.get("ast")
    if not isinstance(tree, dict):
        raise UseRefused(f"{name}'s output {output!r} has no formula tree")
    held_back = _not_carried(row, output)
    if held_back:
        raise UseRefused(f"{name} {held_back}, which a copy of its formula does not keep, so its values here would be "
                         "different numbers under the same name")
    out = _substitute(copy.deepcopy(tree), aus._inputs_for(definition, None))
    svc.assert_canonical(out)
    size = len(json.dumps(out, separators=(",", ":")).encode("utf-8"))
    if size > MAX_COPY_BYTES:
        raise UseRefused(f"{name}'s output {output!r} is a formula of {size // 1024} KB, and a copy may hold at most "
                         f"{MAX_COPY_BYTES // 1024} KB; use one of its smaller outputs")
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


def _nodes_in(tree: Any):
    stack = [tree]
    while stack:
        n = stack.pop()
        if isinstance(n, Mapping):
            yield n
            stack.extend(n.values())
        elif isinstance(n, list):
            stack.extend(n)


def _symbols_in(tree: Any) -> set:
    return {str(n.get("value")).strip().upper() for n in _nodes_in(tree) if n.get("type") == "sym"}


def _reads_lower(tree: Any) -> bool:
    return any(n.get("type") == "ltf" for n in _nodes_in(tree))


def _keep_pine(doc: dict, src: Mapping[str, Any], tree: Mapping[str, Any]) -> None:
    """⭐⭐ (2026-12-30) A formula that IS a copy of one saved formula, or its average, is computed as that one is: it says
    its Pine origin as the source does (``pine_facts``), or not at all. One written around the copy is left as it is."""
    body = (doc.get("compute") or {}).get("ast")
    if body != tree and not (isinstance(body, Mapping) and body.get("name") in WRAPS and (body.get("args") or [None])[0] == tree):
        return
    held = {*(pine_facts(doc) or ()), "otherSymbols", "lowerTf"}
    facts = pine_facts(src.get("definition") or {}) or {}
    if "recurrenceOrigin" in facts:
        # what it reads is decided as its source's is: how the script spelled each symbol, and its lower timeframes
        said, names, lower = src["definition"]["meta"], _symbols_in(tree), _reads_lower(tree)
        rows = [r for r in said.get("otherSymbols") or [] if isinstance(r, Mapping)
                and str(r.get("ticker")).strip().upper() in names]
        facts = {**facts, **({"otherSymbols": copy.deepcopy(rows)} if rows else {}),
                 **({"lowerTf": copy.deepcopy(said["lowerTf"])} if lower and said.get("lowerTf") else {})}
    doc["meta"] = {**{k: v for k, v in (doc.get("meta") or {}).items() if k not in held}, **facts}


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
    _keep_pine(doc, src, tree)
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
    return [u for u in uses if isinstance(u, Mapping) and u.get("alias")
            and (isinstance(u.get(COPY_TREE), Mapping) or isinstance(u.get(COPY_SOURCE), str))
            ][:MAX_USES] if isinstance(uses, list) else []


#: (2026-12-29) what a pin of a program carries beside its address: a formula's tree, or a PROGRAM's source text
# with the settings it is saved with (``settings``, what its own run is handed at its defaults)
# and the other symbols, timeframes and UCT data it declares (``reads``, only when it declares any)
COPY_TREE, COPY_SOURCE, COPY_SETTINGS, COPY_READS = "tree", "source", "settings", "reads"
#: (2026-12-29) and the pinned copies that program was itself saved with (``uses``, only when it uses any): the copy
#: computes the saved indicator, so it carries what that one computes from, as it stood when it was saved
COPY_USES = "uses"
#: ⭐⭐ (2026-12-29) and, on a FORMULA's copy, the comparison rule its source is computed under (``semantics``: 1 or 2,
#: `ast_interpret.semantics_for`): a comparison with a bar that has no value is unknown under 2 and false under 1.
#: The copy is computed as its source is, on the chart and here alike. ⚰️ Before it, the server computed every copy
#: under 2 and the chart under 1: on a bar where a used ``close > sma(close, 50)`` had no average yet the chart handed
#: the program 0 and an alert handed it nothing. A copy stored before this carries none and is computed under 2 by
#: both (what the server always did, and what a formula saved from the builder is).
COPY_SEMANTICS = "semantics"
#: ⭐⭐ (2026-12-30) and, on the copy of a formula that came from a Pine script, what its document says about that
#: (``pine``): the facts of ``meta`` its values are computed under. Its `bar_index` counts from the symbol's first bar and
#: its `var` began there, so a value that depends on bars nobody loaded is withheld, on the chart and here alike.
#: ⚰️ Without it a copy was computed as a formula typed here: `bar_index` through a program read 55 on 56 bars and 35 on
#: 36, and armed an alert, where an alert on the saved formula itself is refused.
COPY_PINE = "pine"
_COPY_KEYS = (COPY_TREE, COPY_SOURCE, COPY_SETTINGS, COPY_READS, COPY_USES, COPY_SEMANTICS, COPY_PINE)


def used_ahead(uses: Sequence[Mapping[str, Any]]) -> Optional[tuple]:
    """``(name, how far)`` of the first used formula that reads bars after its own (`ast_lint.later_bars`), the copies
    inside a program's copy included; None when none does. ⭐⭐ (2026-12-30) A program sees no bar after its own, but a
    used formula's column is computed whole and handed to it: one that marks a pivot tells it that many bars early. The
    chart's twin is ``proofBadges.usedAhead``."""
    from api.services.ast_lint import later_bars
    for use in uses:
        tree = use.get(COPY_TREE)
        reach = later_bars(tree) if isinstance(tree, Mapping) else None
        found = (str(use.get("name") or use.get("alias")), reach) if reach \
            else used_ahead([u for u in use.get(COPY_USES) or [] if isinstance(u, Mapping)])
        if found:
            return found
    return None


def pine_facts(definition: Any) -> Optional[dict]:
    """What a copy carries of its source's Pine origin, or None for a formula written here. The facts the evaluators
    read (`ast_interpret.lane_opts_for`; the chart's `astColumns.listingOptsFor`), and nothing else of ``meta``."""
    from api.services import ast_interpret
    from api.services import user_definitions as svc
    if not svc.is_pine_import(definition):
        return None
    if ast_interpret.semantics_for(definition) != ast_interpret.LEGACY_SEMANTICS:
        return None    # its maths were rewritten here since: it compares as a formula written here does
    if not ast_interpret.is_pine_origin(definition):
        return {"importedFrom": {"dialect": svc.PINE_IMPORT_DIALECT}}
    meta = definition["meta"]
    whole = lambda v: isinstance(v, int) and not isinstance(v, bool)  # noqa: E731
    return {"recurrenceOrigin": ast_interpret.PINE_RECURRENCE_ORIGIN,
            **({"pineVersion": meta["pineVersion"]} if "pineVersion" in meta
               and (meta["pineVersion"] is None or whole(meta["pineVersion"])) else {}),
            **({"doorVersion": meta["doorVersion"]} if whole(meta.get("doorVersion")) else {}),
            **({"naConditionFalse": True} if meta.get("naConditionFalse") is True else {})}


def mark_of(use: Mapping[str, Any]) -> str:
    """What one copy COMPUTES, as the handles of the program that holds it say it: its hash and, for a formula that came
    from a Pine script, the facts it is computed under. ⛔ The hash alone is the tree's: a copy updated to keep its Pine
    facts would find the results filed for the copy that had none."""
    import json
    pine = use.get(COPY_PINE)
    return str(use.get("tree_hash")) + (f"~{json.dumps(pine, sort_keys=True)}" if pine else "")


def _pine_ok(facts: Any) -> bool:
    """Is this a set of Pine facts a copy can hold (exactly what ``pine_facts`` answers for a document saying them)?"""
    return isinstance(facts, Mapping) and pine_facts({"meta": facts}) == facts


def _not_carried(row: Mapping[str, Any], output: str) -> Optional[str]:
    """What a Pine formula's own document holds back that a copy of its tree could not, or None."""
    from api.services import block_runs
    definition = row.get("definition") or {}
    if "calcBarsCount" in (definition.get("meta") or {}):
        return "is a Pine script computed on the chart's last bars only (`calc_bars_count`)"
    if block_runs.block_runs_for(definition, output):
        return f"has code behind its output {output!r} that runs only on some bars"
    return None


def semantics_of_copy(use: Mapping[str, Any]) -> int:
    """The comparison rule one FORMULA copy is computed under: what it carries (1 or 2), else 2."""
    from api.services import ast_interpret
    held = use.get(COPY_SEMANTICS) if isinstance(use, Mapping) else None
    return (ast_interpret.LEGACY_SEMANTICS if held == ast_interpret.LEGACY_SEMANTICS and not isinstance(held, bool)
            else ast_interpret.SEMANTICS_UNKNOWN_PROPAGATES)
#: how deep saved indicators are used: a program's own copies are layer 1, the copies inside one of them layer 2, ...
MAX_USE_DEPTH = 3
#: the lists of a program document that say what it reads beyond the chart's bars (`script_server_lane.script_reads`)
READ_KINDS = ("symbols", "timeframes", "data")
MAX_COPY_READS = 64
MAX_COPY_SETTINGS = 64
MAX_SETTING_TEXT = 400
#: the stored plot styles of a program's output that is a number on each bar (`scriptDrawings.js::plotsFromScriptMeta`:
#: line and value, histogram, area, step). A dotted line is stored as ``markers`` WITHOUT a ``marker`` glyph.
_NUMBER_STYLES = ("line", "histogram", "area", "stepline")
PROGRAM_NEEDS_OWN_BARS = ("a program uses a saved formula that reads the chart's own bars, other symbols, UCT data and "
                          "the last closed bar of a higher timeframe. Read that in the program itself and do the rest of "
                          "the maths there")


def number_outputs(definition: Mapping[str, Any]) -> List[str]:
    """The outputs of a PROGRAM that hold a number on each bar, in its own order. A key with ``__`` is a colour, an
    edge or an OHLC column of another output; a marker, a fill, candles or a table is not a number to read."""
    keys: List[str] = []
    for p in (definition.get("plots") or []) if isinstance(definition, Mapping) else []:
        if not isinstance(p, Mapping) or not p.get("key") or "__" in str(p["key"]):
            continue
        style = p.get("style")
        if style in _NUMBER_STYLES or (style == "markers" and "marker" not in p):
            keys.append(str(p["key"]))
    return keys


def copies_depth(uses: Any) -> int:
    """How many layers of pinned copies a ``uses`` list holds: 0 for none, 1 for copies that use nothing themselves."""
    held = [u for u in uses if isinstance(u, Mapping)] if isinstance(uses, list) else []
    return 1 + max(copies_depth(u.get(COPY_USES)) for u in held) if held else 0


def program_copy_hash(source: str, output: str, settings: Mapping[str, Any],
                      reads: Optional[Mapping[str, Any]] = None, uses: Optional[list] = None) -> str:
    """What a copy of a PROGRAM computes: its source, its settings AND the output read from it (two outputs of one
    source are two different columns, so two different hashes), the reads it declares when it declares any, and the
    copies it was saved with when it uses any (each by the name it is read by, its output and its own hash). A copy
    without reads or copies hashes as it did before they were carried."""
    import hashlib
    import json
    from api.services import script_definitions
    parts: list = [output, source, dict(settings or {})]
    if reads:
        parts.append({k: list(v) for k, v in dict(reads).items()})
    if uses:
        parts.append({COPY_USES: [[str(u.get("alias")), str(u.get("output")), mark_of(u)]
                                  for u in uses if isinstance(u, Mapping)]})
    said = json.dumps(parts, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return script_definitions.HASH_PREFIX + hashlib.sha256(said.encode("utf-8")).hexdigest()


def _settings_ok(settings: Any) -> bool:
    if not isinstance(settings, Mapping) or len(settings) > MAX_COPY_SETTINGS:
        return False
    for k, v in settings.items():
        if not isinstance(k, str) or not k or len(k) > MAX_ALIAS:
            return False
        if isinstance(v, bool) or (isinstance(v, str) and len(v) <= MAX_SETTING_TEXT):
            continue
        if not isinstance(v, (int, float)) or not math.isfinite(v):
            return False
    return True


def reads_of(compute: Any) -> dict:
    """What a program document declares it reads beyond the chart's bars: ``{symbols, timeframes, data}``, each as the
    document lists it, only the kinds it has."""
    out: dict = {}
    for kind in READ_KINDS:
        held = compute.get(kind) if isinstance(compute, Mapping) else None
        names = [v for v in held if isinstance(v, str) and v.strip()] if isinstance(held, list) else []
        if names:
            out[kind] = names
    return out


def _reads_ok(reads: Any) -> bool:
    if not isinstance(reads, Mapping) or not reads or any(k not in READ_KINDS for k in reads):
        return False
    return all(isinstance(v, list) and 0 < len(v) <= MAX_COPY_READS
               and all(isinstance(n, str) and n.strip() and len(n) <= MAX_ALIAS for n in v) for v in reads.values())


def _held(names: Any) -> set:
    return {n.strip().upper() for n in names if isinstance(n, str)} if isinstance(names, list) else set()


def reads_not_listed(compute: Mapping[str, Any], reads: Mapping[str, Any]) -> List[str]:
    """The reads of one copy that the program's OWN lists do not hold. The chart and the server fetch what a program's
    document lists (`scriptReads.js::scriptReadsOf`, `script_server_lane.script_reads`), so a copy's reads are listed
    there too, or its run is handed nothing for them."""
    return [n for kind in READ_KINDS for n in (reads.get(kind) or [])
            if isinstance(n, str) and n.strip().upper() not in _held(compute.get(kind))]


def program_source(row: Mapping[str, Any], output: Optional[str]) -> tuple:
    """``(output, source, settings, reads, uses)`` of a saved PROGRAM another program may use. RAISES ``UseRefused``,
    in a sentence.

    ``uses``: the pinned copies it was itself saved with (its own ``compute.uses``, as stored), so the copy computes
    what the saved indicator computes; at most ``MAX_USE_DEPTH`` layers of copies in the program that takes it.

    ``reads``: the other symbols, timeframes and UCT data it declares (`reads_of`), carried with the copy and listed
    in the document of the program that uses it, so they are fetched and supplied as its own are.

    ``settings``: what the program's own run is handed at the settings it is saved with
    (`alert_user_series.script_inputs_for`, the one reader), so the copy computes the saved indicator, as a formula's
    copy binds its settings at their defaults.

    ⭐ (2026-12-29) A SYMBOL OR TIMEFRAME SETTING IS A READ TOO, AT THE CHOICE THE PROGRAM IS SAVED WITH: the reads are
    those of the document as its own run makes it at its saved settings (`alert_user_series.script_document_at`, the
    one rule), and ``settings`` hands the run that same choice. A copy has no settings panel, so it is the saved
    indicator, as saved; a new choice saved there reaches the program that uses it through its update."""
    definition = row.get("definition") or {}
    name = _name_of(row)
    compute = definition.get("compute") or {}
    source = compute.get("source")
    if not isinstance(source, str) or not source.strip():
        raise UseRefused(f"{name} holds no program text")
    from api.services import alert_user_series as aus
    at = aus.script_document_at(definition, None)
    reads = reads_of(at.get("compute") or {})
    if reads:
        if not _reads_ok(reads):
            raise UseRefused(f"{name} declares more reads than a copy can hold (at most {MAX_COPY_READS} of a kind)")
        # a declaration no lane can supply at all (a spelling the store cannot hold, too many symbols, an unknown
        # data id) is said now, in the lane's own sentence, never copied to stop every run of the program using it
        from api.services import script_server_lane as ssl
        why = ssl.read_refusal(at)
        if why is not None:
            raise UseRefused(f"{name} cannot be read here: {why.sentence}")
    held = compute.get(SCRIPT_USES_KEY)
    nested = script_uses_of(definition)
    if held is not None and (not isinstance(held, list) or len(nested) != len(held)):
        raise UseRefused(f"{name} holds a list of used indicators a copy cannot take; save {name} again")
    deep = copies_depth(nested)
    if deep + 1 > MAX_USE_DEPTH:
        inner = ", ".join(str(u.get("name") or u.get("alias")) for u in nested)
        raise UseRefused(f"{name} already uses saved indicators {deep} layers deep ({inner}), and a program reads "
                         f"saved indicators at most {MAX_USE_DEPTH} layers deep; use {inner} in this program directly")
    uses = copy.deepcopy(nested)
    settings = aus.script_inputs_for(definition, None)
    if not _settings_ok(settings):
        raise UseRefused(f"{name} has a setting a copy cannot hold (more than {MAX_COPY_SETTINGS} settings, or a text "
                         f"longer than {MAX_SETTING_TEXT} characters)")
    numbers = number_outputs(definition)
    if output is None:
        if not numbers:
            raise UseRefused(f"{name} has no output that is a number on each bar (a line, step, area, histogram or "
                             "value), so there is nothing in it for another program to read")
        return numbers[0], source, settings, reads, uses
    if output not in numbers:
        every = [str(p.get("key")) for p in definition.get("plots") or [] if isinstance(p, Mapping) and p.get("key")]
        said = "is not a number on each bar" if output in every else "is not one of its outputs"
        raise UseRefused(f"{name}'s {output!r} {said} (its number outputs: {', '.join(numbers) or 'none'})")
    return output, source, settings, reads, uses


def copy_for_script(row: Mapping[str, Any], output: Optional[str]) -> dict:
    """⭐⭐ (2026-12-29) THE PINNED COPY A PROGRAM TAKES OF ONE SAVED INDICATOR: the pin (``def_id, version, output,
    tree_hash, name``) with a formula's ``tree`` or a program's ``source``. The ONE place a copy is made for a
    program (the check, the state of a pin and its update all ask here). RAISES ``UseRefused``."""
    from api.services import definition_recheck as dr
    kind = dr.lane_kind(row.get("definition") or {})
    if kind == "script":
        out_key, source, settings, reads, uses = program_source(row, output)
        return {"def_id": str(row.get("def_id")), "version": int(row.get("version")), "output": out_key,
                "tree_hash": program_copy_hash(source, out_key, settings, reads, uses), "name": _name_of(row),
                COPY_SOURCE: source, COPY_SETTINGS: settings, **({COPY_READS: reads} if reads else {}),
                **({COPY_USES: uses} if uses else {})}
    if kind != "ast":
        raise UseRefused(f"{_name_of(row)} is a pasted Pine script; a program can use a formula indicator or a "
                         "JavaScript indicator")
    out_key = str(output if output else _primary_output(row))
    tree = source_tree(row, out_key)
    beyond = beyond_bars(tree)
    if beyond:
        raise UseRefused(f"{_name_of(row)} reads {beyond}; {PROGRAM_NEEDS_OWN_BARS}")
    # ⭐⭐ (2026-12-29) what it reads is carried with the copy and listed in the program that uses it
    # (`check_script_uses`), so the chart and the server fetch it as they fetch the program's own
    reads = tree_reads(tree)
    from api.services import ast_interpret
    pine = pine_facts(row.get("definition") or {})
    return {**pin_of(row, out_key, tree), COPY_TREE: tree, **({COPY_READS: reads} if reads else {}),
            COPY_SEMANTICS: ast_interpret.semantics_for(row.get("definition") or {}),
            **({COPY_PINE: pine} if pine else {})}


def _primary_output(row: Mapping[str, Any]) -> Optional[str]:
    plots = [p for p in (row.get("definition") or {}).get("plots") or [] if isinstance(p, Mapping) and p.get("key")]
    for p in plots:
        if p.get("role") == "primary":
            return str(p["key"])
    return str(plots[0]["key"]) if plots else None


def _names_like(rows: List[Mapping[str, Any]], limit: int = 6) -> str:
    names = sorted({_name_of(r) for r in rows if _usable(r)}, key=str.casefold)
    if not names:
        return "you have no saved formula or JavaScript indicator yet"
    more = f" and {len(names) - limit} more" if len(names) > limit else ""
    return "your saved indicators: " + ", ".join(names[:limit]) + more


def _usable(row: Mapping[str, Any]) -> bool:
    from api.services import definition_recheck as dr
    try:
        return dr.lane_kind(row.get("definition") or {}) in ("ast", "script")
    except Exception:  # noqa: BLE001 - a row the lane reader cannot read is not offered
        return False


#: the node types of a tree computed from the chart's own bars alone (`closedTable.json::_canonical`: the other types
#: read another symbol, another timeframe or a symbol's text)
_OWN_BAR_NODES = ("num", "series", "op", "call", "offset")
_BEYOND_WORDS = {"sym": "another symbol or a UCT data series", "tf": "a higher timeframe",
                 "tf_live": "the forming bar of a higher timeframe", "ltf": "a lower timeframe",
                 "tf_merge": "the forming bar of a higher timeframe"}


def _symbol_beyond(ticker: str) -> Optional[str]:
    """Why a copy cannot carry a read of ``ticker`` (as a formula's ``sym`` names it), in the member's words, or None
    when it is a symbol the bar store may hold (`data_registry.check_symbol`, the answer a program's own ``symbols``
    list is given). A UCT data series no program may declare (``data``) is said as one."""
    from api.services import data_registry
    if data_registry.data_source(ticker) is not None:
        return f"{ticker}, a UCT data series a program cannot read"
    verdict = data_registry.check_symbol(ticker)
    if verdict.code:
        return f"{ticker}, which cannot be read as another symbol ({str(verdict.sentence).rstrip('. ')})"
    return None


def _walk_reads(tree: Any) -> tuple:
    """``(why, reads)`` of one tree, in ONE walk: what it reads that a copy cannot carry (the first found, in the
    member's words, else None), and what it reads that one can: ``{symbols, timeframes, data}``, only the kinds it has,
    each name once, upper-cased (the formula lane upper-cases a ``sym`` before it looks it up) and sorted. Iterative: a
    persisted tree is never walked by recursion."""
    from api.services import ast_lint, data_registry, definition_conversation as dc
    codes = {str(c) for c in data_registry.cross_context()["scriptTimeframes"]}
    own = set(ast_lint.TABLE.get("series") or {}) | set(ast_lint.TABLE.get("clock") or {})
    why: Optional[str] = None
    symbols: set = set()
    timeframes: set = set()
    data: set = set()
    stack = [tree]
    while stack:
        node = stack.pop()
        if isinstance(node, list):
            stack.extend(node)
            continue
        if not isinstance(node, Mapping):
            continue
        kind = node.get("type")
        if kind == "sym" and isinstance(node.get("value"), str) and node["value"].strip():
            ticker = node["value"].strip().upper()
            if dc.script_data_read_known(ticker):
                data.add(ticker)
            else:
                bad = _symbol_beyond(ticker)
                if bad is None:
                    symbols.add(ticker)
                why = why or bad
        elif kind == "tf" and str(node.get("value")) in codes:
            timeframes.add(str(node["value"]))
        elif kind not in _OWN_BAR_NODES:
            why = why or _BEYOND_WORDS.get(str(kind), "something beyond the chart's own bars")
            continue
        elif kind == "series" and node.get("name") not in own:
            why = why or f"{node.get('name')}, which is not one of the chart's own bar fields"
        stack.extend(v for v in node.values() if isinstance(v, (list, Mapping)))
    if why is None:
        most = int(data_registry.cross_context()["maxOtherSymbols"])
        if len({data_registry.store_key(t) for t in symbols}) > most:
            why = f"{len(symbols)} other symbols ({', '.join(sorted(symbols))}), and one indicator may read at most {most}"
    return why, {k: sorted(v) for k, v in zip(READ_KINDS, (symbols, timeframes, data)) if v}


def beyond_bars(tree: Any) -> Optional[str]:
    """⭐⭐ (2026-12-29) What a tree reads that A COPY CANNOT CARRY, in the member's words, or None.

    A program computes a used indicator on the bars its chart draws, as one more of its reads. The chart and the
    server fetch what the program's OWN document lists (``symbols`` / ``timeframes`` / ``data``, `scriptReads.js`).

    ⭐⭐ (2026-12-29) ANOTHER SYMBOL ON THE CHART'S TIMEFRAME IS CARRIED (``sym('QQQ', close)``): the copy lists it
    (`tree_reads`, ``reads.symbols``), the program that uses it lists it in its own ``symbols``
    (`check_script_uses` holds it to that), and the formula lane finds its bars where it finds a program's own.
    ⭐⭐ (2026-12-30) SO ARE UCT DATA AND THE LAST CLOSED BAR OF A HIGHER TIMEFRAME (``sym('CBOE:VVIX', close)``,
    ``tf(close, 'W')``), listed as ``reads.data`` and ``reads.timeframes``: exactly what a program may declare itself
    (`script_data_read_known`, ``crossContext.scriptTimeframes``), supplied by the lane that supplies the program's own.
    Still refused, by what it reads: a forming or a lower timeframe (``tf_live`` / ``tf_merge`` / ``ltf``), a field
    that is not one of the chart's own bar fields, a spelling the bar store cannot hold, and more other symbols than
    one indicator may read. Own bars: the price fields and the bar's own calendar (`closedTable.json` ``series`` /
    ``clock``), numbers, operators, functions and offsets."""
    return _walk_reads(tree)[0]


def tree_reads(tree: Any) -> Dict[str, List[str]]:
    """What a formula's copy reads beyond the chart's bars (``{symbols, timeframes, data}``, only the kinds it has):
    what the copy carries as ``reads`` and the program that uses it lists in its own document."""
    return _walk_reads(tree)[1]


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
        try:
            taken = copy_for_script(found[0], str(output).strip() if isinstance(output, str) and output.strip() else None)
        except UseRefused as exc:
            refuse(alias, name, str(exc))
            continue
        uses.append({"alias": alias, **taken})
    return {"uses": [] if refused else uses, "refused": refused}


def usable_for_script(user_id: Any, *, rows: Optional[List[Mapping[str, Any]]] = None) -> List[dict]:
    """⭐⭐ (2026-12-29) EVERY SAVED INDICATOR OF THE MEMBER, WITH WHETHER A PROGRAM CAN USE IT, for the Code tab's list.

    ``[{def_id, name, version, usable, why}]``, the usable ones first, by name. ⛔ ONE AUTHORITY: each answer IS
    `resolve_for_script`'s for that name alone, so the list can never offer an indicator the check then refuses, nor
    withhold one it would take; ``why`` is the check's own sentence. Nothing is saved and no tree leaves here.
    (2026-12-29) A usable one also says the ``output`` a bare name reads and every one that can be asked by name
    (``outputs``, each the copier's own yes: `outputs_for_script`)."""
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
        entry = {"def_id": str(row.get("def_id")), "name": name, "version": version, "usable": usable,
                 "why": None if usable else (why or f"{name} cannot be used inside a program")}
        if usable:
            entry["output"] = str(got["uses"][0]["output"])
            entry["outputs"] = outputs_for_script(row)
        out.append(entry)
    out.sort(key=lambda e: (not e["usable"], e["name"].casefold(), e["def_id"]))
    return out


def outputs_for_script(row: Mapping[str, Any]) -> List[str]:
    """Every output of one saved indicator a program can read by name, in the indicator's own order: the ones
    `copy_for_script` takes (asked, never restated)."""
    keys = [str(p["key"]) for p in (row.get("definition") or {}).get("plots") or []
            if isinstance(p, Mapping) and p.get("key")]
    out: List[str] = []
    for key in keys:
        try:
            copy_for_script(row, key)
        except Exception:  # noqa: BLE001 - an output the copier will not take is not offered
            continue
        out.append(key)
    return out


def check_script_uses(definition: Mapping[str, Any]) -> None:
    """A program's ``compute.uses`` is well formed: RAISES ``ValueError`` by name (the store's check, on every save).

    The copy is what the program computes, so its SHAPE and its HASH are checked here whoever sent it: a canonical
    tree (``assert_canonical``, the check every stored formula passes) whose hash is the pin's."""
    compute = definition.get("compute") if isinstance(definition, Mapping) else None
    uses = compute.get(SCRIPT_USES_KEY) if isinstance(compute, Mapping) else None
    if uses is None:
        return
    # (2026-12-29) an indicator's own saved version is not something it uses: the copy would be the version BEFORE
    # the one being saved, a stale twin of itself that grows a layer with every save
    own = definition.get("id")
    for u in uses if isinstance(uses, list) else []:
        if isinstance(u, Mapping) and isinstance(own, str) and own and u.get("def_id") == own:
            raise ValueError(f"compute.uses: {u.get('alias')!r} is this indicator itself; an indicator cannot use its "
                             "own saved version. Take that name out of uses, or save the part you want to reuse as "
                             "its own indicator")
    _check_copies(uses, compute, 1, "")


def _check_copies(uses: Any, holder: Mapping[str, Any], depth: int, inside: str) -> None:
    """One list of pinned copies: the program's own (``depth`` 1, ``holder`` its ``compute``) or the ones inside the
    copy named ``inside`` (``holder`` that copy's ``reads``). Each is checked whole, the copies it carries included."""
    from api.services import user_definitions as svc
    if not isinstance(uses, list) or len(uses) > MAX_USES or (depth > 1 and not uses):
        raise ValueError(f"compute.uses: {inside}a list of at most {MAX_USES} saved indicators this program uses")
    if depth > MAX_USE_DEPTH:
        raise ValueError(f"compute.uses: {inside}saved indicators are used at most {MAX_USE_DEPTH} layers deep")
    seen: set = set()
    for u in uses:
        if not isinstance(u, Mapping):
            raise ValueError(f"compute.uses: {inside}each entry is one pinned saved indicator")
        alias = u.get("alias")
        if not isinstance(alias, str) or not alias.strip() or len(alias) > MAX_ALIAS or alias in seen:
            raise ValueError(f"compute.uses: {inside}each entry has its own name (at most {MAX_ALIAS} characters)")
        seen.add(alias)
        alias = f"{inside}{alias}"
        if (not isinstance(u.get("def_id"), str) or not isinstance(u.get("output"), str)
                or isinstance(u.get("version"), bool) or not isinstance(u.get("version"), int)):
            raise ValueError(f"compute.uses: {alias!r} does not say which saved indicator, version and output it copies")
        tree = u.get(COPY_TREE)
        if COPY_SEMANTICS in u and (COPY_SOURCE in u or isinstance(u[COPY_SEMANTICS], bool) or u[COPY_SEMANTICS] not in (1, 2)):
            raise ValueError(f"compute.uses: {alias!r} carries a comparison rule a copy cannot hold (a formula's copy "
                             "says 1 or 2); check the program again so its saved indicators are copied afresh")
        if COPY_PINE in u and (COPY_SOURCE in u or not _pine_ok(u[COPY_PINE]) or u.get(COPY_SEMANTICS) != 1):
            raise ValueError(f"compute.uses: {alias!r} carries Pine facts a copy cannot hold; check the program again "
                             "so its saved indicators are copied afresh")
        if COPY_SOURCE in u:
            # a PROGRAM's copy: its text, within a program's own size, hashed with the output read from it
            from api.services import script_definitions
            text = u.get(COPY_SOURCE)
            if tree is not None or not isinstance(text, str) or not text.strip() \
                    or len(text) > script_definitions.MAX_SOURCE_CHARS:
                raise ValueError(f"compute.uses: {alias!r} carries no program text a copy can hold")
            if not _settings_ok(u.get(COPY_SETTINGS)):
                raise ValueError(f"compute.uses: {alias!r} carries no settings a copy can hold")
            reads = u.get(COPY_READS)
            if reads is not None and not _reads_ok(reads):
                raise ValueError(f"compute.uses: {alias!r} carries no list of reads a copy can hold")
            unlisted = reads_not_listed(holder, reads) if reads else []
            if unlisted:
                raise ValueError(f"compute.uses: {alias!r} reads {', '.join(unlisted[:5])}, which this program's own "
                                 "symbols, timeframes or data lists do not hold; check the program again so what it "
                                 "uses is listed")
            nested = u.get(COPY_USES)
            if nested is not None:
                # the copies it was saved with: checked as its own list is, their reads held by ITS reads
                _check_copies(nested, reads or {}, depth + 1, f"{alias} > ")
            if program_copy_hash(text, u["output"], u[COPY_SETTINGS], reads, nested) != u.get("tree_hash"):
                raise ValueError(f"compute.uses: {alias!r}'s program is not the one its pin names; check the program "
                                 "again so its saved indicators are copied afresh")
            continue
        if COPY_USES in u:
            raise ValueError(f"compute.uses: {alias!r} carries a list of used indicators a formula's copy cannot hold")
        if not isinstance(tree, Mapping):
            raise ValueError(f"compute.uses: {alias!r} carries no formula tree")
        try:
            held = svc.ast_hash(tree)
        except ValueError as exc:
            raise ValueError(f"compute.uses: {alias!r} carries a tree the engine cannot run ({exc})") from exc
        if held != u.get("tree_hash"):
            raise ValueError(f"compute.uses: {alias!r}'s tree is not the one its pin names; check the program again "
                             "so its saved indicators are copied afresh")
        # ⭐⭐ (2026-12-29) what its tree reads is the copy's ``reads``, exactly (derived, never trusted), and it is held
        # by the lists of the document that holds the copy, or nothing fetches it
        want = tree_reads(tree)
        if u.get(COPY_READS) != (want or None):
            raise ValueError(f"compute.uses: {alias!r} does not list what its formula reads "
                             f"({', '.join(n for names in want.values() for n in names) or 'none'}); check the program "
                             "again so its saved indicators are copied afresh")
        unlisted = reads_not_listed(holder, want)
        if unlisted:
            raise ValueError(f"compute.uses: {alias!r} reads {', '.join(unlisted[:5])}, which this program's own "
                             "symbols, timeframes or data lists do not hold; check the program again so what it "
                             "uses is listed")


def uses_of(definition: Mapping[str, Any]) -> list:
    # (2026-12-29) a program's pins are its ``compute.uses`` (told and updated as a formula's are)
    script = script_uses_of(definition)
    if script:
        return [{k: v for k, v in u.items() if k not in _COPY_KEYS} for u in script if u.get("def_id")]
    meta = definition.get("meta") if isinstance(definition, Mapping) else None
    uses = meta.get(USES_KEY) if isinstance(meta, Mapping) else None
    return [u for u in uses if isinstance(u, Mapping) and u.get("def_id")][:MAX_USES] if isinstance(uses, list) \
        else []


def status_for(user_id: Any, row: Mapping[str, Any], *, load: Optional[Callable] = None) -> list:
    """One entry per pin: ``{def_id, name, output, pinned, latest, state, sentence, offer_update}``."""
    from api.services import user_definitions as svc
    load = load or svc.get
    out = []
    of_program = bool(script_uses_of(row.get("definition") or {}))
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
        copied = next((u for u in script_uses_of(row.get("definition") or {}) if u.get("def_id") == pin.get("def_id")
                       and u.get("alias") == pin.get("alias")), None)
        if copied is not None and COPY_TREE in copied and COPY_PINE not in copied and pine_facts(src.get("definition")):
            out.append(dict(entry, state=STATE_CHANGED, offer_update=True,
                            sentence=f"{name} came from a Pine script, and this copy of it was taken before copies "
                                     "kept that: a value that counts bars from the symbol's first one can be wrong "
                                     "here. Update to copy it again."))
            continue
        if src.get("version") == pin.get("version"):
            out.append(dict(entry, state=STATE_CURRENT,
                            sentence=f"Uses {name} version {pin.get('version')}, its newest."))
            continue
        try:
            # (2026-12-29) a PROGRAM's pin is of the copy a program takes (a formula's tree or a program's source)
            now_hash = (copy_for_script(src, str(pin.get("output")))["tree_hash"] if of_program
                        else svc.ast_hash(source_tree(src, str(pin.get("output")))))
        except UseRefused as exc:
            out.append(dict(entry, state=STATE_SOURCE_UNUSABLE,
                            sentence=f"{name} changed (version {pin.get('version')} to {src.get('version')}) and "
                                     f"its new version cannot be used here: {exc}. This indicator goes on "
                                     f"computing version {pin.get('version')}."))
            continue
        if now_hash == pin.get("tree_hash"):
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
            pin = {k: v for k, v in use.items() if k not in _COPY_KEYS} if isinstance(use, Mapping) else None
            if pin not in todo:
                fresh.append(use)
                continue
            src = load(user_id, str(use["def_id"]))
            taken = copy_for_script(src, str(use["output"]))
            fresh.append({"alias": use["alias"], **taken})
            # what the new copy reads is listed in this program's own lists (added, never taken away: a read the
            # old copy alone needed is fetched for nothing until the program is next checked in its editor)
            for kind, names in (taken.get(COPY_READS) or {}).items():
                have = list(compute.get(kind) or [])
                compute[kind] = have + [n for n in names if n.strip().upper() not in _held(have)]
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
        _keep_pine(doc, src, tree)
        new_pins.append(pin_of(src, str(pin["output"]), tree))
    # ⛔ the stored formula TEXT spells the old copy; kept, the Builder would reopen the old maths and a re-save would
    # silently undo the update. Dropped, the Builder prints the tree that is stored.
    compute.pop("source", None)
    doc["compute"] = compute
    doc.setdefault("meta", {})[USES_KEY] = new_pins
    save(user_id, def_id, doc, expected_version=row.get("version"))
    return load(user_id, def_id)
