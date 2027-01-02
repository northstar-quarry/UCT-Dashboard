"""(2026-12-24, rig grades on a breadth build) A NAME THAT STILL NAMES A FIXED THING THE EDIT MADE A SETTING.

A follow-up turned a fixed exchange into a choice ("let me change the two symbols in settings": a new setting
``{ type: 'choice', options: ['NYSE', 'Nasdaq'], default: 'NYSE' }``) and the build kept its name "NYSE Advance-Decline":
right for the default, wrong for every other pick. In the saved drives the writer dropped the word in most builds and
kept it in others; the grades named the kept word each time.

`found` reads the program before and after the edit, with no model call. It reports a word when ALL of these hold:

* the edited program has a selectable setting the old one did not have: a ``choice`` with two or more options, or a
  ``symbol``. (2027-01-02: a symbol is left out. The chart writes the ticker the member picked into the name itself,
  `numberSettings.js::nameAtSettings`.) Its WORD is what the default picks: for a choice, the one word of the default's text
  that no other option's text holds ('NYSE' of 'NYSE' / 'Nasdaq', of 'NYSE advancing issues' / 'Nasdaq advancing
  issues'), else the default's whole text. An option that is a UCT data read ('ADVN.NY') is read by its catalog name
  ("NYSE advancing issues", `data_registry.vocabulary`), never by guessing at its code;
* the word has two letters or more, is no look or place word ('Histogram', 'Dashed', 'Top right'), and no setting of the
  old program had it as a default or an option (it was fixed);
* the old program's name or an output's label held that word (the build was named for the fixed thing), and the edited
  program's name or an output's label still holds it (a setting's own label is not read: "NYSE" may name its choice);
* that name holds no other option's word (a name naming the choices, "NYSE / Nasdaq A-D", holds for each);
* the member did not give that name: this message asks for no name, and no earlier member message asked for it (the
  door's one naming-ask reader, the same one `reply_claims.title_keeps_name` uses).

`note` is ONE repair note for the turn's existing edit repair (the slot `stale_names` uses, after it, within the same
one-repair budget); the door never renames by itself, so the writer's reply says the new name.

With `reply_claims.title_keeps_name` (``title_kept``): no conflict, and the member's name wins in both. That step runs
when the build ships and only holds back a JOIN of output labels over a name the member gave (or one that named no gone
output); this one runs before, and never names a member's name. When the writer renames on this note, `synced_title_js`
reads the program as retitled and its title stands.

``DOOR_LITERAL_NAMES=off`` turns it off. Never raises ([] on any failure)."""
from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Optional

ENV = "DOOR_LITERAL_NAMES"

_KEY = re.compile(r"([A-Za-z_$][\w$]*)\s*:\s*\{")
_TYPE = re.compile(r"""\btype\s*:\s*['"](\w+)['"]""")
_STR_DEFAULT = re.compile(r"""\bdefault\s*:\s*(['"])((?:(?!\1).){1,40})\1""")
_OPTIONS = re.compile(r"\boptions\s*:\s*\[([^\]]*)\]")
_STRING = re.compile(r"""(['"])((?:(?!\1).){1,40})\1""")
_LABEL = re.compile(r"""\blabel\s*:\s*(['"`])((?:(?!\1).){1,200})\1""")
_WORD = re.compile(r"[A-Za-z0-9&]+")

#: words that pick how or where a part is drawn, never what it reads: a style choice leaves a name true
_LOOK = frozenset({"line", "lines", "histogram", "columns", "column", "area", "step", "dots", "dot", "circles", "circle",
                   "cross", "crosses", "bars", "bar", "candles", "solid", "dashed", "dotted", "top", "bottom", "left",
                   "right", "middle", "center", "centre", "above", "below", "small", "normal", "large", "tiny", "huge",
                   "auto", "none", "on", "off", "show", "hide", "all", "both", "fill", "background", "label", "labels",
                   "text", "table", "arrow", "arrows", "triangle", "triangles", "square", "squares", "diamond"})
_FILLER = frozenset({"a", "an", "the", "and", "or", "of", "on", "in", "with", "for", "to", "vs", "by"})


def on() -> bool:
    return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def _settings(source: str) -> List[Dict[str, Any]]:
    """Every setting with a string default or options: ``[{key, type, default, options, label}]``."""
    from api.services.script_js_conversation import _block         # noqa: PLC0415 -- the one brace reader
    m = re.search(r"\binputs\s*:\s*\{", source)
    if not m:
        return []
    body = _block(source, m.end() - 1)
    out: List[Dict[str, Any]] = []
    i = 0
    for e in _KEY.finditer(body):
        if e.start() < i:
            continue
        inner = _block(body, e.end() - 1)
        i = e.end() + len(inner)
        t, d, o, lab = _TYPE.search(inner), _STR_DEFAULT.search(inner), _OPTIONS.search(inner), _LABEL.search(inner)
        options = [s.group(2).strip() for s in _STRING.finditer(o.group(1))] if o else []
        out.append({"key": e.group(1), "type": t.group(1).lower() if t else "", "default": d.group(2).strip() if d else "",
                    "options": options, "label": lab.group(2).strip() if lab else ""})
    return out


def _names(source: str) -> List[str]:
    """What the member reads as the build's name: the program's name and each output's label (legend, pane)."""
    from api.services import reply_claims, script_js_conversation as sjc   # noqa: PLC0415
    out: List[str] = []
    m = reply_claims._JS_TITLE.search(source)
    if m and m.group(2).strip():
        out.append(m.group(2).strip())
    out += [o["label"].strip() for o in sjc.declared_outputs(source) if (o.get("label") or "").strip()]
    return out


def _text(option: str) -> str:
    """An option as the member reads it: a UCT data read by its catalog name ("NYSE advancing issues"), else itself."""
    try:
        from api.services import data_registry                     # noqa: PLC0415
        rec = data_registry.vocabulary().get(option.strip().upper()) or {}
        words = str(rec.get("words") or "").split(" (")[0].split(", ")[0].strip()
        return words or option
    except Exception:                                   # noqa: BLE001 -- read as written
        return option


def _words(text: str) -> List[str]:
    return [w for w in _WORD.findall(text) if w.lower() not in _FILLER]


def _picked(setting: Dict[str, Any]) -> "tuple[Optional[str], List[str]]":
    """``(the word the default picks, the other options' words)``, or ``(None, [])`` when it picks no one word."""
    if setting["type"] == "symbol":
        return None, []            # (2027-01-02) the chart writes the picked ticker into the name itself
    texts = {o.lower(): _text(o) for o in setting["options"]}
    if setting["type"] != "choice" or len(texts) < 2 or setting["default"].lower() not in texts:
        return None, []
    own = texts.pop(setting["default"].lower())
    others = {w.lower() for t in texts.values() for w in _words(t)}
    mine = [w for w in _words(own) if w.lower() not in others]
    word = mine[0] if len(mine) == 1 else (own if len(_words(own)) == 1 else None)
    distinct = [w for t in texts.values() for w in _words(t) if w.lower() not in {x.lower() for x in _words(own)}]
    return word, list(dict.fromkeys(distinct))


def _holds(text: str, word: str) -> bool:
    return bool(re.search(r"(?<![A-Za-z0-9])" + re.escape(word) + r"(?![A-Za-z0-9])", text, re.I))


def found(prior_source: Any, source: Any, message: Any = None, earlier: Any = None) -> List[Dict[str, Any]]:
    """``[{word, setting, names}]``: each word a name still holds though the edit made it a setting's default."""
    try:
        if not on() or not isinstance(prior_source, str) or not isinstance(source, str):
            return []
        from api.services import reply_claims                     # noqa: PLC0415
        if reply_claims._asks_a_name(message):
            return []
        had = set()
        for s in _settings(prior_source):
            for v in [s["default"], *s["options"]]:
                if v:
                    had |= {v.lower(), _text(v).lower()} | {w.lower() for w in _words(_text(v))}
        old_names, now_names = _names(prior_source), _names(source)
        out: List[Dict[str, Any]] = []
        for s in _settings(source):
            word, others = _picked(s)
            if not word or len(re.findall(r"[A-Za-z]", word)) < 2 or word.lower() in had:
                continue
            if all(w.lower() in _LOOK for w in _words(word)):
                continue
            if not any(_holds(n, word) for n in old_names):
                continue
            stale = [n for n in now_names if _holds(n, word) and not any(_holds(n, o) for o in others)
                     and not reply_claims._member_named_it(n, earlier)]
            stale = list(dict.fromkeys(stale))
            if stale and not any(f["word"].lower() == word.lower() for f in out):
                out.append({"word": word, "setting": s["label"] or s["key"], "names": stale})
        return out
    except Exception:                                   # noqa: BLE001 -- nothing found
        return []


def note(items: List[Dict[str, Any]]) -> str:
    """The one repair note: which names still say a word that is now only a setting's default."""
    parts = [f"{', '.join(f'`{n}`' for n in f['names'])} still name {f['word']}, which is now only the default of the "
             f"setting `{f['setting']}`" for f in items]
    return ("[js:edit-names] This edit made a fixed part a setting, but " + "; ".join(parts) + ". A name is wrong when "
            "the member picks another choice: rename them so they hold for every choice (without that word), say the "
            "new name in `reply`, and change nothing else.")
