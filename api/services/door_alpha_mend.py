"""⭐⭐ (2026-12-23, writer shortfalls 9c) A COLOUR SETTING'S OPACITY IS NO LONGER OVERWRITTEN IN CODE.

A JavaScript build that shades with ``i.col.slice(0, 7) + '33'`` cuts the alpha off the member's colour setting and
writes its own: the colour on screen is right, but the opacity the member sets in the panel does nothing (the panel
offers opacity for a JavaScript colour setting, `IndicatorSettingsDialog.jsx` ``withOpacity``). The contract's own worked
example taught this until #6196; 24 of 178 passing builds carried it.

The mend moves the alpha INTO a colour setting, with no model call:

* a colour setting read ONLY with one alpha takes that alpha in its default (``'#26a69a'`` -> ``'#26a69a33'``) and the
  expression becomes the setting itself;
* a setting also read plain, or with two alphas, keeps its own default, and each alpha gets a setting of its own
  beside it (``upColFill``, labelled "<label> fill", default ``'#RRGGBBAA'``) that the expression reads instead;
* anything else is left as written: a default that is not a six-digit literal, a setting read through a computed key
  or handed on whole, a colour held in a local variable, a setting the program this edits already declared (a member's
  saved colour would stop reaching the shade).

The look at default settings is the same by construction, and it is PROVED before the mend is kept: the original and
the mended program are each run on the door's probe bars, with the same made-up reads, and the mend stands only when
both run and every column (each colour packed) and every drawing is identical. ``DOOR_ALPHA_MEND=off`` turns it off.
Never raises: on any failure the program stands as written.
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Mapping, Optional, Tuple

from api.services import door_lints

ENV = "DOOR_ALPHA_MEND"

#: a colour cut to its six digits and given a two-digit alpha: ``.slice(0, 7) + '33'`` (or ``substring`` / ``substr``)
_CUT = r"\s*\.\s*(?:slice|substring|substr)\(\s*0\s*,\s*7\s*\)\s*\+\s*(?P<q>['\"`])(?P<aa>[0-9a-fA-F]{2})(?P=q)"
#: one colour setting's declaration in ``inputs``: ``key: { type: 'color', default: '#26a69a', label: 'Up colour' }``
_DECL = re.compile(r"(?P<key>[A-Za-z_$][\w$]*)\s*:\s*\{(?P<body>[^{}]*)\}")
_COLOUR_TYPE = re.compile(r"\btype\s*:\s*(['\"])colou?r\1")
_HEX6_DEFAULT = re.compile(r"\bdefault\s*:\s*(?P<q>['\"])(?P<hex>#[0-9a-fA-F]{6})(?P=q)")
_LABEL = re.compile(r"\blabel\s*:\s*(?P<q>['\"`])(?P<text>(?:(?!(?P=q)).){1,60})(?P=q)")


def on() -> bool:
    return os.environ.get(ENV, "").strip().lower() not in ("off", "0", "false", "no")


def _colour_settings(block: str) -> Dict[str, Dict[str, Any]]:
    """The colour settings of an ``inputs`` block with a six-digit literal default: key -> its span in the block, its
    default, the default's quote and its label."""
    out: Dict[str, Dict[str, Any]] = {}
    for m in _DECL.finditer(block):
        body = m.group("body")
        hex_ = _HEX6_DEFAULT.search(body)
        if not _COLOUR_TYPE.search(body) or not hex_ or m.group("key") in out:
            continue
        lab = _LABEL.search(body)
        out[m.group("key")] = {"start": m.start(), "end": m.end(), "default": hex_.group("hex"), "q": hex_.group("q"),
                               "default_at": m.start("body") + hex_.start("hex"),
                               "label": lab.group("text").strip() if lab else m.group("key")}
    return out


def _sites(source: str, own: str, bar: str = "bar") -> List[Dict[str, Any]]:
    """Every cut-and-append in ``source``: ``{aa, refs: [(start, end, owner text, key)], form, match}``, a setting
    read straight (``i.col.slice(0, 7) + '33'``) or a choice of two (``(up ? i.a : i.b).slice(0, 7) + '33'``)."""
    ref = rf"(?P<own{{n}}>(?:\b{bar}\s*\.\s*)?\b(?:{own}))\s*\.\s*(?P<key{{n}}>[A-Za-z_$][\w$]*)"
    pair = re.compile(r"\(\s*[^?:()]+?\?\s*" + ref.format(n=1) + r"\s*:\s*" + ref.format(n=2) + r"\s*\)" + _CUT)
    one = re.compile(ref.format(n=1) + _CUT)
    found: List[Dict[str, Any]] = []
    taken: List[Tuple[int, int]] = []
    for form, rx in (("pair", pair), ("one", one)):
        for m in rx.finditer(source):
            if any(a < m.end() and m.start() < b for a, b in taken):
                continue
            refs = [(m.start(f"own{n}"), m.end(f"key{n}"), m.group(f"own{n}"), m.group(f"key{n}"))
                    for n in ((1, 2) if form == "pair" else (1,))]
            found.append({"aa": m.group("aa"), "refs": refs, "form": form, "match": m})
            taken.append((m.start(), m.end()))
    return found


def _fresh(key: str, n: int, taken: set) -> str:
    name = key + "Fill" + (str(n) if n > 1 else "")
    while name in taken:
        name += "_"
    return name


def rewrite(source: Any, prior: Any = None) -> Optional[str]:
    """The program with each alpha moved into a colour setting, or None when nothing is mended (the rules above). Text
    only: `mended` keeps it only when the look is proved the same."""
    if not isinstance(source, str) or not re.search(_CUT, source):
        return None
    block = door_lints._inputs_block(source)
    if not block or source.count(block) != 1:
        return None
    at = source.index(block)
    code = door_lints._no_comments(source)
    rest = code.replace(door_lints._inputs_block(code), "", 1)
    readers = door_lints.js_input_readers(rest)
    if readers is None:
        return None
    own = "|".join(re.escape(o) for o in readers[1])
    settings = _colour_settings(block)
    before = set(door_lints._JS_INPUT.findall(door_lints._inputs_block(prior))) if isinstance(prior, str) else set()
    eligible = {k for k in settings if k not in before}
    sites = _sites(source[at + len(block):], own, readers[0])
    if len(sites) != len(_sites(rest, own, readers[0])):
        return None                                    # a cut inside a comment, or one the two readings disagree on
    sites = [s for s in sites if all(r[3] in eligible for r in s["refs"])]
    if not sites:
        return None
    # each setting: its alphas in order, and whether it is read anywhere but these cuts
    alphas: Dict[str, List[str]] = {}
    for s in sites:
        for r in s["refs"]:
            alphas.setdefault(r[3], [])
            if s["aa"].lower() not in [a.lower() for a in alphas[r[3]]]:
                alphas[r[3]].append(s["aa"])
    cut_reads = {k: sum(1 for s in sites for r in s["refs"] if r[3] == k) for k in alphas}
    rest_uses = {k: len(re.findall(rf"(?<![\w$]){re.escape(k)}(?![\w$])", rest)) for k in alphas}
    names = set(re.findall(r"[A-Za-z_$][\w$]*", source))
    target: Dict[Tuple[str, str], str] = {}            # (key, alpha) -> the setting the shade now reads
    edits: List[Tuple[int, int, str]] = []             # (start, end, text) in the whole source
    added: Dict[str, List[str]] = {}
    for key, aas in alphas.items():
        spec = settings[key]
        if len(aas) == 1 and rest_uses[key] == cut_reads[key]:
            target[(key, aas[0].lower())] = key
            pos = at + spec["default_at"]
            edits.append((pos, pos + 7, spec["default"] + aas[0]))
            continue
        decls = []
        for n, aa in enumerate(aas, 1):
            name = _fresh(key, n, names)
            names.add(name)
            target[(key, aa.lower())] = name
            label = spec["label"] + " fill" + (f" {n}" if n > 1 else "")
            q = spec["q"]
            safe = label.replace("\\", "").replace(q, "")
            decls.append(f"{name}: {{ type: 'color', default: {q}{spec['default']}{aa}{q}, label: {q}{safe}{q} }}")
        added[key] = decls
    for key, decls in added.items():
        spec = settings[key]
        end = at + spec["end"]
        tail = re.match(r"[ \t]*(,?)[ \t]*(?=\r?\n)", source[end:])
        if tail:                                       # one setting per line: each new one on its own line below
            line_at = source.rfind("\n", 0, at + spec["start"]) + 1
            indent = re.match(r"[ \t]*", source[line_at:]).group(0)
            stop = end + tail.end()
            text = ("" if tail.group(1) else ",") + source[end:stop] + "".join(f"\n{indent}{d}," for d in decls)
            edits.append((end, stop, text))
        else:
            edits.append((end, end, "".join(f", {d}" for d in decls)))
    base = at + len(block)
    for s in sites:
        m = s["match"]
        last = 2 if s["form"] == "pair" else 1
        text = m.string[m.start(): m.end(f"key{last}")]
        for n in range(last, 0, -1):                   # from the right, so the left one's span still holds
            ks, ke = m.start(f"key{n}") - m.start(), m.end(f"key{n}") - m.start()
            text = text[:ks] + target[(m.group(f"key{n}"), s["aa"].lower())] + text[ke:]
        edits.append((base + m.start(), base + m.end(), text + (")" if s["form"] == "pair" else "")))
    edits.sort(key=lambda e: e[0])
    if any(nxt[0] < cur[1] for cur, nxt in zip(edits, edits[1:])):
        return None                                    # two rewrites that would overlap: none is made
    out = source
    for start, end, text in reversed(edits):
        out = out[:start] + text + out[end:]
    return out if out != source else None


def _made_up_reads(source: str, bars: List[Mapping[str, Any]]) -> Optional[Dict[str, Any]]:
    """Reads for the other symbols and timeframes a program declares, made up from the probe bars (the same for both
    runs, so only the program differs); None when it declares none."""
    from api.services import script_js_conversation as sjs
    from api.services import script_server_lane as ssl
    syms, tfs = sjs.declared_symbols(source), sjs.declared_timeframes(source)
    if not (syms or tfs):
        return None

    def read(key: str) -> Dict[str, Any]:
        parsed = ssl.parse_read_key(key) or {}
        if parsed.get("intrabars"):
            return {"v": [[b["c"]] for b in bars]}
        tilt = 0.9 + 0.01 * (sum(map(ord, key)) % 7)
        return {"v": [round(float(b["c"]) * tilt, 4) for b in bars]}
    return {"symbols": syms, "timeframes": tfs, "read": read}


def _record(source: str) -> Optional[Tuple[Any, Any, Any]]:
    """The run's record at default settings on the door's probe bars: (columns, drawings, alerts), or None when it
    does not run."""
    from api.services import script_js_conversation as sjs
    from api.services import script_server_lane as ssl
    try:
        bars = sjs._probe_bars()
        kwargs: Dict[str, Any] = {"ticker": sjs.PROBE_TICKER, "raw_drawings": True}
        data = sjs._probe_data_columns(sjs.declared_data(source), len(bars))
        if data:
            kwargs["data_columns"] = data
        reads = _made_up_reads(source, bars)
        if reads is not None:
            kwargs["reads"] = reads
        run = ssl.run(source, bars, **kwargs)
        return run.get("columns"), run.get("drawings_raw"), run.get("alerts")
    except Exception:                                  # noqa: BLE001 -- a program that does not run is not mended
        return None


def same_look(source: str, mended_source: str) -> bool:
    """Both programs run, and every column and drawing of the two runs is identical."""
    from api.services import script_server_lane as ssl
    if not ssl.available():
        return False
    first = _record(source)
    return first is not None and first == _record(mended_source)


def mended(source: Any, prior: Any = None) -> Any:
    """``source`` with each overwritten alpha moved into a colour setting, when that is safe and the look is proved
    the same; otherwise ``source`` as given. Never raises."""
    try:
        if not on():
            return source
        out = rewrite(source, prior)
        return out if out is not None and same_look(source, out) else source
    except Exception:                                  # noqa: BLE001 -- a mend that fails leaves the program as written
        return source
