# -*- coding: utf-8 -*-
"""⭐⭐ (2026-12-12) AN EDIT CHANGES WHAT IT DECLARES, AND NOTHING ELSE: a diff of the revision before and after.

An edit changed logic nobody asked for (edit_followup-005 "make the squares bigger" also added a condition: 217 marks
became 4; multi_part-004 "switch the base to the 21 EMA" also moved the levels). On every lane the model now DECLARES
its changes (`CHANGED_FIELD`: each part, what kind of change, and the member's words that ask for it) and UCT diffs the
two revisions itself:

  * a Pine or JavaScript program is read as its parts (`parts_of`): each setting, variable, output, draw call and
    block; a formula patch is the parts its ops change (`formula_changes`);
  * a part that differs and is not declared is a finding. A NEW helper is not: only what existed, or what is drawn or
    set, has to be named;
  * a part declared as a change of LOOK whose computation differs is a finding;
  * a declaration whose quoted words are not in the member's message is a finding.

The edit goes back once with the findings; the last attempt ships and the member is told, from the diff, what else
changed (`SHIPPED_LINE`). An answer that carries no declaration at all is not judged (``declared`` is None): the lane
counts it in its trace. Pure functions; ⛔ NEVER RAISES."""
from __future__ import annotations

import hashlib
import json
import logging
import re
from typing import Any, Dict, List, Mapping, Optional, Tuple

logger = logging.getLogger(__name__)

LOOK, LOGIC, ADDED, REMOVED = "look", "logic", "add", "remove"
KINDS = (LOOK, LOGIC, ADDED, REMOVED)

CHANGED_FIELD = {
    "type": "array", "maxItems": 24,
    "items": {"type": "object", "additionalProperties": False, "required": ["part", "kind", "asked"],
              "properties": {
                  "part": {"type": "string", "maxLength": 80},
                  "kind": {"type": "string", "enum": list(KINDS)},
                  "asked": {"type": "string", "maxLength": 160}}},
    "description": ("[] on a first build. On an EDIT: everything the member can see that this answer changes, nothing left "
                    "out. `part` is the name the build already uses for it (an output's key or title, a setting's key, "
                    "`labels`, `lines`, `boxes`, `table`, `levels`), never an internal variable. `kind`: look (only colour, size, shape, width, style or text), logic (what it computes, "
                    "when it fires or how many show), add, remove. `asked` is the member's own words for that change, "
                    "copied from this message, or `UCT's check` for a change a check sent back this turn required. UCT compares "
                    "the two versions: a part that differs and is not listed here comes back.")}

#: what ``asked`` says of a change one of UCT's own checks required: held only once a check has sent the answer back
CHECK_ASKED = "UCT's check"

UNDECLARED = "differs from the version before and is not in `changed`"
LOOK_IS_LOGIC = "is declared a change of look, but what it computes differs"
NOT_ASKED = "quotes words that are not in the member's message"
SHIPPED_LINE = "This change also altered {what}. Say \"undo\" to go back to the version before."
MAX_SAID = 4

# ------------------------------------------------------------------------------------------------ reading a program
_STRING = re.compile(r"\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`")
_IDENT = re.compile(r"[A-Za-z_$][\w$]*")
_DRAWS = ("plotshape", "plotchar", "plotarrow", "plotcandle", "plotbar", "plot", "hline", "fill", "bgcolor", "barcolor",
          "alertcondition")
_OBJECTS = {"label": "labels", "line": "lines", "box": "boxes", "table": "table", "polyline": "polylines",
            "linefill": "fills"}
#: what makes a token part of a LOOK, in the two languages' own constants (a colour, a size, a shape, a style, text)
_LOOK_TOKEN = re.compile(r"^(?:color\.\w+|size\.\w+|shape\.\w+|location\.\w+|position\.\w+|text\.\w+|"
                         r"(?:plot|line|label|hline|extend|font|display)\.(?:style_)?\w+|#[0-9a-fA-F]{3,8}|"
                         r"\"[^\"]*\"|'[^']*'|`[^`]*`)$")
_LOOK_ARG = ("color", "textcolor", "bgcolor", "border_color", "size", "style", "linewidth", "width", "linestyle", "shape",
             "location", "position", "text", "title", "char", "text_size", "border_width", "transp", "lineStyle", "label",
             "textColor", "bg", "opacity", "line_style", "textalign", "text_halign", "text_valign")
_TOKEN = re.compile(_STRING.pattern + r"|#[0-9a-fA-F]{3,8}\b|[A-Za-z_$][\w$]*(?:\.[A-Za-z_]\w*)*|\d+(?:\.\d+)?|\S")


def _without_comments(source: str) -> str:
    out, i = [], 0
    rx = re.compile(_STRING.pattern + r"|//[^\n]*|/\*.*?\*/", re.S)
    for m in rx.finditer(source):
        out.append(source[i:m.start()])
        out.append(m.group(0) if m.group(0)[0] in "\"'`" else " ")
        i = m.end()
    return "".join(out) + source[i:]


def _norm(text: str) -> str:
    return " ".join(_TOKEN.findall(text))


def _block(text: str, at: int) -> int:
    """The index just past the bracket that closes the one at ``at``."""
    depth, i = 0, at
    while i < len(text):
        s = _STRING.match(text, i)
        if s:
            i = s.end()
            continue
        if text[i] in "([{":
            depth += 1
        elif text[i] in ")]}":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return len(text)


def _entries(body: str) -> List[Tuple[str, str]]:
    """``key: value`` entries at the top of an object literal's body."""
    out, i, start, depth = [], 0, 0, 0
    pieces: List[str] = []
    while i < len(body):
        s = _STRING.match(body, i)
        if s:
            i = s.end()
            continue
        c = body[i]
        if c in "([{":
            depth += 1
        elif c in ")]}":
            depth -= 1
        elif c == "," and depth == 0:
            pieces.append(body[start:i])
            start = i + 1
        i += 1
    pieces.append(body[start:])
    for p in pieces:
        m = re.match(r"\s*['\"]?([\w$]+)['\"]?\s*:\s*(.*)$", p, re.S)
        if m:
            out.append((m.group(1), m.group(2)))
    return out


Parts = Dict[str, Dict[str, Any]]


def _put(parts: Parts, name: str, text: str, role: str, title: str = "") -> None:
    p = parts.setdefault(name, {"text": "", "role": role, "names": {name.lower()}})
    p["text"] = (p["text"] + " ; " + _norm(text)).strip(" ;")
    if role != "var":
        p["role"] = role
    if title:
        p["names"].add(title.lower())


def _statements(code: str) -> List[str]:
    """A Pine script's top-level statements, each with the indented lines (a block, a continuation) under it."""
    out: List[str] = []
    for line in code.replace("\r\n", "\n").split("\n"):
        if not line.strip():
            continue
        joins = out and (line[0] in " \t" or line.strip()[0] in ")]," or re.match(r"else\b", line))
        if joins:
            out[-1] += "\n" + line
        else:
            out.append(line)
    return out


def _title(call: str) -> str:
    named = re.search(r"\btitle\s*=\s*([\"'])(.*?)\1", call)
    if named:
        return named.group(2)
    s = _STRING.search(call)
    return s.group(0)[1:-1] if s else ""


def _pine_parts(source: str) -> Parts:
    parts: Parts = {}
    seen: Dict[str, int] = {}
    for st in _statements(_without_comments(source)):
        head = st.strip()
        if re.match(r"(?:indicator|study|strategy|library)\s*\(", head):
            _put(parts, "declaration", head, "look")
            continue
        if re.match(r"import\b|export\b", head):
            continue
        assign = re.match(r"(?:(?:var|varip|const|series|simple|int|float|bool|string|color|label|line|box|table|"
                          r"array<\w+>)\s+)*([A-Za-z_]\w*)\s*(:?=)(?!=)\s*(.*)$", head, re.S)
        body = assign.group(3) if assign else head
        draw = re.match(r"(" + "|".join(_DRAWS) + r")\s*\(", body)
        if draw:
            title = _title(body)
            base = title or draw.group(1)
            seen[base] = seen.get(base, 0) + 1
            name = base if seen[base] == 1 else f"{base} {seen[base]}"
            _put(parts, name, body, "drawn", title)
            if assign:
                parts[name]["names"].add(assign.group(1).lower())
            continue
        if assign:
            is_input = re.match(r"input(?:\.\w+)?\s*\(", body) is not None
            _put(parts, assign.group(1), body, "setting" if is_input else "var", _title(body) if is_input else "")
            made = _objects(body)
        else:
            made = _objects(head)
            owners = set(re.findall(r"(?m)([A-Za-z_]\w*)\s*:=", head))
            if not made:
                for n in owners or {"statements"}:
                    _put(parts, n, head, "var")
        for obj in made:
            _put(parts, obj, st, "drawn")
    return parts


def _objects(text: str) -> List[str]:
    return [plural for ns, plural in _OBJECTS.items() if re.search(rf"\b{ns}\s*\.\s*(?:new|cell)\b", text)] + (
        ["alerts"] if re.search(r"(?<![\w.])alert\s*\(", text) else [])


def _js_parts(source: str) -> Parts:
    parts: Parts = {}
    code = _without_comments(source)
    for field, role in (("inputs", "setting"), ("outputs", "drawn")):
        m = re.search(rf"\b{field}\s*:\s*\{{", code)
        if not m:
            continue
        end = _block(code, m.end() - 1)
        for key, value in _entries(code[m.end():end - 1]):
            label = re.search(r"\blabel\s*:\s*([\"'`])(.*?)\1", value)
            _put(parts, key, value, role, label.group(2) if label else "")
        code = code[:m.start()] + code[end:]
    c = re.search(r"\bcompute\s*\([^)]*\)\s*\{|\bcompute\s*:\s*[^{]*\{", code)
    if c:
        end = _block(code, c.end() - 1)
        for st in _js_statements(code[c.end():end - 1]):
            _js_statement(parts, st)
        code = code[:c.start()] + code[end:]
    _put(parts, "declaration", code, "look")
    return parts


def _js_statements(body: str) -> List[str]:
    out, i, start = [], 0, 0
    while i < len(body):
        s = _STRING.match(body, i)
        if s:
            i = s.end()
            continue
        c = body[i]
        if c in "([{":
            close = _block(body, i)
            i = close
            if c == "{" and not re.match(r"\s*(?:else\b|[)\].,;?:&|+*/=<>-])", body[i:]) and not re.match(
                    r"\s*(?:const|let|var|return)\b", body[start:]):
                out.append(body[start:i])
                start = i
            continue
        if c in ";\n" and body[start:i].strip():
            rest = body[i + 1:].lstrip()
            if c == ";" or not (re.match(r"[.?:&|+*/)\],=<>-]", rest)
                                or re.search(r"[?:&|+*/(\[,=<>-]\s*$", body[start:i])):
                out.append(body[start:i])
                start = i + 1
        i += 1
    out.append(body[start:])
    return [s.strip().strip(";").strip() for s in out if s.strip().strip(";").strip()]


def _js_statement(parts: Parts, st: str) -> None:
    ret = re.match(r"return\s*\{", st)
    if ret:
        for key, value in _entries(st[ret.end():_block(st, ret.end() - 1) - 1]):
            _put(parts, key, value, parts.get(key, {}).get("role", "drawn"))
        for key in re.findall(r"(?<![\w$.:])([A-Za-z_$][\w$]*)\s*(?=[,}])", st[ret.end():]):
            if key in parts and parts[key]["role"] == "drawn":
                _put(parts, key, key, "drawn")                  # `return { hist }`: the output is the variable
        return
    made = [plural for call, plural in (("label", "labels"), ("line", "lines"), ("box", "boxes"), ("table", "table"),
                                        ("cell", "table"), ("alert", "alerts"))
            if re.search(rf"\bbar\s*\.\s*{call}\s*\(", st)]
    for name in made:
        _put(parts, name, st, "drawn")
    if made:
        return
    stored = re.match(r"bar\s*\.\s*set\s*\(\s*['\"]([\w$]+)['\"]", st)
    assign = re.match(r"(?:const|let|var)?\s*([A-Za-z_$][\w$]*)\s*[-+*/]?=(?!=)", st)
    names = [stored.group(1)] if stored else [assign.group(1)] if assign else (
        re.findall(r"([A-Za-z_$][\w$]*)\s*[-+*/]?=(?![=>])", st) or ["statements"])
    for n in dict.fromkeys(names):
        _put(parts, n, st, "var")


def parts_of(source: Any, lane: str) -> Parts:
    """The program's parts, by name. {} for nothing to read."""
    if not isinstance(source, str) or not source.strip():
        return {}
    return _js_parts(source) if lane == "js" else _pine_parts(source)


# ------------------------------------------------------------------------------------------------------- the two diffs
def _look_free(text: str) -> List[str]:
    """``text``'s tokens without those that say only how it looks: a look argument with its value, a look constant."""
    toks, out, i = text.split(" ") if text else [], [], 0
    toks = _TOKEN.findall(text)
    while i < len(toks):
        if toks[i] in _LOOK_ARG and i + 1 < len(toks) and toks[i + 1] in "=:" and (i == 0 or toks[i - 1] in "(,{"):
            i += 2
            depth = 0
            while i < len(toks) and not (depth == 0 and toks[i] in ",)}"):
                depth += (toks[i] in "([{") - (toks[i] in ")]}")
                i += 1
            if i < len(toks) and toks[i] == ",":
                i += 1
            continue
        if not _LOOK_TOKEN.match(toks[i]):
            out.append(toks[i])
        i += 1
    while len(out) > 1 and out[-1] in ",)}" and out[-2] == ",":          # the comma a removed last argument leaves
        del out[-2]
    return out


def _bare(tokens: List[str]) -> str:
    return re.sub(r"(?: ,)+(?= [)}])", "", " ".join(tokens))


def _refs(token: str, parts: Parts) -> Optional[str]:
    """The internal variable a token reads: its name, the head of a dotted one, or a stored series named in quotes."""
    name = token[1:-1] if token[:1] in "\"'`" else token.split(".")[0]
    return name if name in parts and parts[name]["role"] == "var" else None


#: passes over a program's variables: how many helpers deep two programs are told apart
_PASSES = 16


def _works(parts: Parts, look: bool) -> Tuple[Dict[str, str], Dict[str, set]]:
    """``({part: what it computes, as a digest}, {part: the internal variables it is worked out from})``. A helper is
    replaced by the digest of what IT computes, in `_PASSES` passes over the program, so its name never matters, only
    its work; running values that read each other settle the same way, and the cost is the program's size. ``look``:
    colours, sizes and texts count too."""
    tokens: Dict[str, List[Tuple[str, Optional[str]]]] = {}
    for name, p in parts.items():
        # a stored series is read by its name in quotes (`bar.ta.sma('mid', 20)`): a name, not a text
        text = _STRING.sub(lambda m: _refs(m.group(0), parts) or m.group(0), p["text"])
        tokens[name] = [(t, name if t == name and p["role"] == "var" else _refs(t, parts))
                        for t in (_TOKEN.findall(text) if look else _look_free(text))]
    digest = {n: "" for n, p in parts.items() if p["role"] == "var"}
    for _pass in range(_PASSES):
        digest = {n: _digest(tokens[n], digest) for n in digest}
    reads: Dict[str, set] = {}
    for name in parts:
        seen: set = set()
        todo = [name]
        while todo:
            for _t, ref in tokens[todo.pop()]:
                if ref is not None and ref not in seen:
                    seen.add(ref)
                    todo.append(ref)
        reads[name] = seen
    return {n: _digest(tokens[n], digest) for n in parts}, reads


def _digest(tokens: List[Tuple[str, Optional[str]]], known: Mapping[str, str]) -> str:
    text = " ".join(t if ref is None else f"<{known[ref]}>{t[len(ref):]}" for t, ref in tokens)
    return hashlib.sha1(text.encode("utf-8")).hexdigest()


def script_changes(before: Any, after: Any, lane: str) -> List[Dict[str, Any]]:
    """Each thing the MEMBER CAN SEE that differs between the revisions (an output, a drawing, a setting, the
    declaration): ``{"part", "kind", "names", "role"}``.

    ⭐⭐ (2026-12-12, measured on the 12 script edits of canary A2m: up to 13 names differed, 2 to 5 of them visible) AN
    INTERNAL VARIABLE COUNTS ONLY THROUGH WHAT IT FEEDS. Two outputs are compared by what they compute, with every helper
    counted as its work (`_works`): a helper renamed, split or moved changes nothing, one that computes something else
    changes the outputs worked out from it, and such an output answers to the helper's name as well as its own."""
    a, b = parts_of(before, lane), parts_of(after, lane)
    inner = {c["part"]: c["names"] for c in _all_changes(before, after, lane) if c["role"] == "var"}
    if not a or not b:
        return []
    (was, _r), (now, reads) = _works(a, True), _works(b, True)
    plain_was, plain_now = _works(a, False)[0], _works(b, False)[0]
    out = []
    for c in ([c for c in _all_changes(before, after, lane) if c["role"] != "var"]
              + [{"part": n, "kind": LOGIC, "names": set(p["names"]), "role": "drawn"} for n, p in b.items()
                 if p["role"] == "drawn" and n in a and a[n]["text"] == p["text"]]):
        n = c["part"]
        if c["role"] == "drawn" and n in a and n in b:
            if was[n] == now[n]:
                continue
            c["kind"] = LOOK if plain_was[n] == plain_now[n] else LOGIC
            by = {v for v in reads[n] if v in inner}
            c["names"] = c["names"] | set().union(*(inner[v] for v in by), set())
            c["reads"], c["through"] = by, (by if a[n]["text"] == b[n]["text"] else None)   # changed only by its helpers
        out.append(c)
    order = list(a) + list(b)
    return sorted(out, key=lambda c: order.index(c["part"]))


def _all_changes(before: Any, after: Any, lane: str) -> List[Dict[str, Any]]:
    """Every named part of the program that differs, the internal ones too. A new variable is a helper, not a change."""
    a, b = parts_of(before, lane), parts_of(after, lane)
    if not a or not b:
        return []
    out = []
    for name in list(a) + [n for n in b if n not in a]:
        old, new = a.get(name), b.get(name)
        if old and new and old["text"] == new["text"]:
            continue
        part = new or old
        if not old and part["role"] == "var":
            continue
        if not old or not new:
            kind = ADDED if not old else REMOVED
        else:
            kind = LOOK if _bare(_look_free(old["text"])) == _bare(_look_free(new["text"])) else LOGIC
        names = (old or {"names": set()})["names"] | (new or {"names": set()})["names"]
        out.append({"part": name, "kind": kind, "names": names, "role": part["role"]})
    return out


#: a drawing taken back off the chart, in the two languages
_TAKES_BACK = re.compile(r"\bbar\.remove \(|\b(?:label|line|box|table)\.delete \(|\w\.delete \( \)")
#: the number a list of kept drawings is held to: `ids.length > bar.input.maxLab`, `array.size(ids) > keep`
_KEPT_COUNT = re.compile(r"(?:\.length|\barray\.size \( [\w$.]+ \)|\w\.size \( \)) >=? ([\w$.]+)")


def _kept_counts(parts: Parts) -> set:
    """What each program that takes old drawings back holds their number to."""
    if not any(_TAKES_BACK.search(p["text"]) for p in parts.values()):
        return set()
    return {m for p in parts.values() for m in _KEPT_COUNT.findall(p["text"])}


#: an output that marks an event bar by bar, so nothing takes an old one back
_PER_BAR_MARK = {"js": re.compile(r"\btype : ['\"]marker['\"]"), "pine": re.compile(r"^plot(?:shape|char|arrow) \(")}


def marks_past_the_cap(before: Any, after: Any, lane: str) -> List[str]:
    """⭐⭐ (2026-12-12, canary multi_part-027, both reps: "only show the last 4 earnings" capped the labels, and every
    older earnings bar kept its diamond) THE EDIT CHANGED HOW MANY DRAWINGS ARE KEPT, AND A MARK THE BUILD ALSO DRAWS
    IS NOT IN THAT COUNT: the names of the per-bar marks an edit to the drawings' own limit leaves as they were.
    Read off the two programs; [] when the limit did not change or nothing else marks. Never raises."""
    try:
        a, b = parts_of(before, lane), parts_of(after, lane)
        changed = {c["part"] for c in _all_changes(before, after, lane) if c["kind"] == LOGIC}
        was, now = _kept_counts(a), _kept_counts(b)
        if not was or not now or not (was != now or any(n.split(".")[-1] in changed for n in now)):
            return []
        return [n for n, p in b.items() if p["role"] == "drawn" and n in a and n not in changed
                and _PER_BAR_MARK[lane].search(p["text"])]
    except Exception:                                   # noqa: BLE001
        return []


def unlimited_marks_line(marks: List[str], after: Any, lane: str) -> str:
    """What the member is told when the edit ships with `marks_past_the_cap`: by each mark's own label."""
    parts, names = parts_of(after, lane), []
    for m in marks[:MAX_SAID]:
        label = re.search(r"\blabel : ([\"'`])(.*?)\1", (parts.get(m) or {}).get("text") or "")
        names.append(f"\"{label.group(2) if label else m}\"")
    return f"The limit does not reach {' and '.join(names)}: every older one is still marked."


def cap_repair_text(marks: List[str], message: Any) -> str:
    """What the one repair call is told of `marks_past_the_cap`."""
    names = ", ".join(f"`{m}`" for m in marks[:4])
    return (f"[edit:scope] The member asked: {str(message)[:200]!r}. This edit changes how many drawings are kept, but "
            f"{names} still marks every one of them back through history: a per-bar output cannot be taken back. If it "
            "marks the same thing, limit it too: draw it with the drawings that are kept and removed together, in the "
            "same look, and take the per-bar output out. If it marks something else, leave it exactly as it is.")


#: what each formula op changes of the part it names
OP_KIND = {
    "add_clause": LOGIC, "remove_clause": LOGIC, "set_output_tree": LOGIC, "set_slot": LOGIC,
    "set_calculation_timeframe": LOGIC, "set_levels": LOGIC, "set_input": LOGIC, "remove_input": REMOVED,
    "add_output": ADDED, "remove_output": REMOVED, "remove_paint": REMOVED, "remove_marker": REMOVED,
    "remove_fill": REMOVED, "remove_table": REMOVED, "set_style": LOOK, "set_style_preset": LOOK, "set_paint": LOOK,
    "set_color_rule": LOOK, "set_color_states": LOOK, "set_fill": LOOK, "set_marker": LOOK, "set_placement": LOOK,
    "rename_output": LOOK, "rename_definition": LOOK, "set_table": LOOK,
}


def _value(v: Any) -> Any:
    return v.get("value") if isinstance(v, Mapping) else v


def formula_changes(ops: Any, view: Any) -> List[Dict[str, Any]]:
    """Each part of the built formula the patch's ops change. An op that writes what is already there changes nothing;
    a patch that creates a new indicator edits nothing."""
    d = view.get("definition") if isinstance(view, Mapping) else None
    if not isinstance(d, Mapping) or not isinstance(ops, list) or any(
            isinstance(o, Mapping) and o.get("op") == "create" for o in ops):
        return []
    outputs = {o.get("key"): o for o in d.get("outputs") or [] if isinstance(o, Mapping)}
    if not outputs:
        return []
    out: List[Dict[str, Any]] = []
    for at, op in enumerate(ops):
        if not isinstance(op, Mapping) or op.get("op") not in OP_KIND:
            continue
        name = op["op"]
        inp = op.get("input")
        key = op.get("output") or op.get("key") or (inp.get("key") if isinstance(inp, Mapping) else inp)
        have = outputs.get(op.get("output")) or {}
        if name == "set_levels":
            key = "levels"
            if sorted(map(str, map(_num, map(_value, op.get("values") or [])))) == sorted(
                    map(str, map(_num, map(_value, d.get("levels") or [])))):
                continue
        elif name == "set_output_tree" and json.dumps(op.get("tree"), sort_keys=True) == json.dumps(
                have.get("tree"), sort_keys=True):
            continue
        elif name in ("set_slot", "set_calculation_timeframe"):
            key = "timeframe or symbol"
        elif name in ("rename_definition", "set_placement", "set_style_preset"):
            key = key or "declaration"
        key = str(key or name.split("_", 1)[-1])
        label = have.get("label")                         # the view carries it as {"untrusted_text": ...}
        label = label.get("untrusted_text") if isinstance(label, Mapping) else label
        names = {key.lower()} | ({str(label).lower()} if label else set())
        out.append({"part": key, "kind": OP_KIND[name], "names": names, "role": "drawn", "at": at})
    return out


#: the ops that only change a part already there, so a patch without one leaves that part exactly as it was
_PUT_BACK = frozenset(OP_KIND) - {"add_output", "set_input", "remove_input", "set_table"}
PUT_BACK_LINE = "I left {what} as {was}."


def put_back(ops: Any, view: Any, declared: Optional[List[Dict[str, str]]], message: Any,
             repaired: bool = False) -> Tuple[Any, List[str]]:
    """⭐⭐ (2026-12-12) ``(ops, parts put back)``: the patch without each op that changes a part the answer never
    declared. A patch is applied to the version before, so leaving the op out IS that version's part, byte for byte.
    Only a part already there, only when a declared change stays in the patch, and never a part the answer declares (the
    requested one): those keep their finding. ``(ops, [])`` otherwise. Never raises."""
    try:
        d = view.get("definition") if isinstance(view, Mapping) else None
        had = {o.get("key") for o in (d or {}).get("outputs") or [] if isinstance(o, Mapping)}
        changes = formula_changes(ops, view)
        past = {f["part"] for f in findings(changes, declared, message, repaired) if f["why"] == UNDECLARED}
        drop = {c["at"]: c["part"] for c in changes if c["part"] in past and ops[c["at"]]["op"] in _PUT_BACK
                and (ops[c["at"]].get("output") is None or ops[c["at"]]["output"] in had)}
        if not drop or not [c for c in changes if c["part"] not in past]:
            return ops, []
        return [op for i, op in enumerate(ops) if i not in drop], list(dict.fromkeys(drop.values()))
    except Exception:                                   # noqa: BLE001
        return ops, []


def put_back_line(parts: List[str]) -> str:
    names = [("the " + p) if p == "levels" else f"\"{p}\"" for p in parts[:MAX_SAID]]
    return PUT_BACK_LINE.format(what=" and ".join(names), was="it was" if names == [f"\"{parts[0]}\""] else "they were")


def _num(v: Any) -> Any:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else v


def _label_of(output: Mapping[str, Any]) -> str:
    label = output.get("label")
    return str((label.get("untrusted_text") if isinstance(label, Mapping) else label) or output.get("key") or "")


def _hex(text: Any) -> Optional[str]:
    m = re.search(r"#[0-9a-fA-F]{6}", str(text or ""))
    return m.group(0).lower() if m else None


def line_drawn_twice(view: Any, source: Any, lane: str) -> Optional[Dict[str, Any]]:
    """⭐⭐ (2026-12-12, canary A2m multi_part-008, both reps: "put the slope on its own scale" drew the slope as a new
    indicator of its own and left the old one where it was) THE SAME LINE IN TWO INDICATORS: the built formula's output
    that a NEW script draws again as its only line, as ``{"key", "label", "of", "removable"}``, or None. The same line is
    the same label, or the same colour with two words of the label in common. ``removable``: the formula keeps another
    line, and nothing else it draws hangs on this one. Read off the two builds; never raises."""
    try:
        d = view.get("definition") if isinstance(view, Mapping) else None
        outputs = [o for o in (d or {}).get("outputs") or [] if isinstance(o, Mapping)]
        seen = [o for o in outputs if not o.get("role") and (o.get("presentation") or {}).get("hidden") is not True]
        level = re.compile(r"\btype : ['\"]h(?:line)?['\"]|^hline \(")
        drawn = [(n, p) for n, p in parts_of(source, lane).items() if p["role"] == "drawn" and not level.search(p["text"])]
        if len(drawn) != 1 or not seen:
            return None
        name, part = drawn[0]
        label = re.search(r"\blabel : ([\"'`])(.*?)\1", part["text"])
        new = _plain(label.group(2) if label else name)
        for o in seen:
            old = _plain(_label_of(o))
            same = old == new or (_hex((o.get("presentation") or {}).get("color")) == _hex(part["text"]) is not None
                                  and len(set(old.split()) & set(new.split())) >= 2)
            if same:
                key = o.get("key")
                hangs = any((x.get("presentation") or {}).get("fill", {}).get("with") == key or x.get("of") == key
                            for x in outputs)
                return {"key": key, "label": _label_of(o), "of": _name_of(d), "removable": bool(
                    len(seen) > 1 and not hangs and o.get("primary") is not True)}
        return None
    except Exception:                                   # noqa: BLE001
        return None


def drawn_labels(source: Any, lane: str) -> List[str]:
    """The title of each thing a program draws."""
    out = []
    for name, p in parts_of(source, lane).items():
        if p["role"] == "drawn":
            label = re.search(r"\blabel : ([\"'`])(.*?)\1", p["text"])
            out.append(label.group(2) if label else name)
    return out


def _name_of(d: Mapping[str, Any]) -> str:
    name = d.get("name")
    return str((name.get("untrusted_text") if isinstance(name, Mapping) else name) or "your indicator")


# ------------------------------------------------------------------------------------------- declared against found
def _plain(text: Any) -> str:
    return re.sub(r"[^a-z0-9%$.]+", " ", str(text or "").lower()).strip()


def _names_it(declared: str, change: Mapping[str, Any]) -> bool:
    want = _plain(declared)
    return bool(want) and any(want == _plain(n) or (len(_plain(n)) > 2 and re.search(
        rf"(?:^| ){re.escape(_plain(n))}(?: |$)", want)) for n in change["names"])


def declared_of(answer: Any) -> Optional[List[Dict[str, str]]]:
    """The answer's declared changes, or None when it carries none to read."""
    got = answer.get("changed") if isinstance(answer, Mapping) else None
    if not isinstance(got, list):
        return None
    limits = CHANGED_FIELD["items"]["properties"]           # held here too: a strict tool schema carries no size limits
    return [{"part": str(c.get("part") or "")[:limits["part"]["maxLength"]], "kind": str(c.get("kind") or ""),
             "asked": str(c.get("asked") or "")[:limits["asked"]["maxLength"]]}
            for c in got[:CHANGED_FIELD["maxItems"]] if isinstance(c, Mapping)]


def findings(changes: List[Dict[str, Any]], declared: Optional[List[Dict[str, str]]], message: Any,
             repaired: bool = False) -> List[Dict[str, str]]:
    """What the diff shows that the declaration does not cover: ``{"part", "why", "said"}`` each. [] when the answer
    declared nothing readable (None), or everything is covered. ``repaired``: a check of UCT's sent this turn's answer
    back before, so a change may name that as its reason (`CHECK_ASKED`)."""
    try:
        if declared is None or not isinstance(message, str):
            return []
        words = f" {_plain(message)} "
        out: List[Dict[str, str]] = []
        # a declaration that IS one part's name covers that part alone ("Squeeze off" never covers the variable `off`)
        exact = {id(d) for d in declared if any(_plain(d["part"]) == _plain(n) for c in changes for n in c["names"])}
        # ONE CHANGE THAT FLOWS INTO SEVERAL OUTPUTS IS DECLARED ONCE: an output whose own text stands is covered when every
        # helper it changed through also feeds an output declared as a change of logic ("take it only on 2x volume" moves
        # the buy mark, the sell mark after it and the table)
        owned = set()
        for c in changes:
            if c["kind"] == LOGIC and any(d["kind"] in (LOGIC, ADDED) and _names_it(d["part"], c) for d in declared):
                owned |= set(c.get("through") or ()) | set(c.get("reads") or ())
        for c in changes:
            if c.get("through") and set(c["through"]) <= owned:
                continue
            mine = [d for d in declared if (any(_plain(d["part"]) == _plain(n) for n in c["names"]) if id(d) in exact
                                            else _names_it(d["part"], c))]
            if not mine:
                out.append({"part": c["part"], "kind": c["kind"], "why": UNDECLARED})
            elif c["kind"] == LOGIC and all(d["kind"] == LOOK for d in mine):
                out.append({"part": c["part"], "kind": c["kind"],
                            "why": LOOK_IS_LOGIC})
            elif not any((repaired and _plain(d["asked"]) == _plain(CHECK_ASKED))
                         or (_plain(d["asked"]) and f" {_plain(d['asked'])} " in words) for d in mine):
                out.append({"part": c["part"], "kind": c["kind"], "why": NOT_ASKED})
        return out
    except Exception:                                   # noqa: BLE001
        return []


def log_judgement(lane: str, at: str, changes: List[Dict[str, Any]], declared: Any, found: List[Dict[str, str]]) -> None:
    """One line of counts for each edit judged, and for each one that could not be (no declaration): codes only, never a
    name or a word of the member's. ``at``: `first` before the repair, `ship` for the answer that goes out."""
    try:
        if changes:
            why = [f["why"] for f in found]
            logger.info("[converse:scope] lane=%s at=%s changes=%d judged=%d undeclared=%d look_logic=%d quote=%d", lane, at,
                        len(changes), int(declared is not None), why.count(UNDECLARED), why.count(LOOK_IS_LOGIC),
                        why.count(NOT_ASKED))
    except Exception:                                   # noqa: BLE001
        pass


def repair_text(found: List[Dict[str, str]], message: Any) -> str:
    """What the one repair call is told."""
    return (f"[edit:scope] The member asked: {str(message)[:200]!r}. Compared with the version before, "
            + "; ".join(f"`{f['part']}` {f['why']}" for f in found[:8])
            + ". Put back, exactly as it was, every part those words do not ask to change. List in `changed` each part that "
              "must change for them, with the member's own words for it.")


_SAID = {LOOK: "the look of {}", LOGIC: "the rule behind {}", ADDED: "{} (added)", REMOVED: "{} (removed)"}
_PLURAL = ("labels", "lines", "boxes", "levels", "table", "alerts", "fills", "polylines")


def shipped_line(found: List[Dict[str, str]]) -> str:
    """What the member is told, from the diff, when the last attempt still reaches past the ask."""
    what = [_SAID[f["kind"]].format(f"the {f['part']}" if f["part"] in _PLURAL else f"\"{f['part']}\"") for f in found[:MAX_SAID]]
    more = len(found) - len(what)
    return SHIPPED_LINE.format(what=", ".join(what) + (f" and {more} more" if more > 0 else ""))
