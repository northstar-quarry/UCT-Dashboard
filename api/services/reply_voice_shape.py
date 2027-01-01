# -*- coding: utf-8 -*-
"""⭐⭐ (2026-12-11, REPORT-1200 set A: communication 56.9/100, "poor reply" 37 FAIL) THE SHAPE OF A REPLY.

Read over the twenty PASS items with the lowest communication score, a weak reply was weak in the same few ways:
repair talk and "correction" sentences (`reply_voice_truth`, earlier), a raw self-check line, the SAME sentence twice
(strategy-014's marker note, picture-014's omissions listed as "Not included" and again as "Not drawn yet from the
picture"), code words (`plotshape`, `bar.alert()`), and no word on WHAT TO TWEAK (volatility_regime-017: a threshold line
never named, nor its value, nor that it is a setting). The shape every lane is asked for (`REPLY_SHAPE_RULE`): two to
four plain sentences, what it draws, how to read it, which settings to change, and what is not included.

`shape_of` is the CHECK (the four parts, the sentence count, code words, repeats), read on any reply; `shaped` makes the
deterministic part of it true at the door's last step: a repeated sentence and a repeated omission list go, code words
become a trader's, and a build whose reply names no setting gets one sentence naming its settings, read off the build.
Pure functions; ⛔ NEVER RAISES.
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Mapping, Optional, Tuple

#: the shape every lane's reply is asked for (prompt text)
REPLY_SHAPE_RULE = (
    "Write `reply` as two to four plain sentences, in this order: what it draws (each line, marker, fill or table, "
    "with its colour and where it sits); how to read it (what a reading or a mark means for a trade); which numbers "
    "can be changed in the settings, named with their values; and, only if something was, what is not included or "
    "approximated. Say each thing once.")

#: code words a trader should not read, and the words for them (a word the member used is theirs)
CODE_WORDS: Tuple[Tuple["re.Pattern[str]", str], ...] = (
    (re.compile(r"\bthe\s+plotshape\s+markers?\b", re.I), "the markers"),
    (re.compile(r"\bplotshape\s+markers?\b", re.I), "markers"),
    (re.compile(r"\bplotshape\b", re.I), "marker"),
    (re.compile(r"\bplotchar\b", re.I), "marker"),
    (re.compile(r"`?\bbar\.alert\(\)`?\s+messages?\b", re.I), "alert messages"),
    (re.compile(r"\ba\s+`?bar\.alert`?\s+message\b", re.I), "an alert message"),
    (re.compile(r"`?\bbar\.alert(?:\(\))?`?", re.I), "the alert"),
    (re.compile(r"\ban?\s+`?alertcondition(?:\(\))?`?", re.I), "an alert condition"),
    (re.compile(r"`?\balertcondition(?:\(\))?`?", re.I), "alert condition"),
    (re.compile(r"`?\brequest\.security(?:\(\))?`?", re.I), "a read of another timeframe"),
    (re.compile(r"`?\bbarstate\.islast\b`?", re.I), "the last bar"),
)
_CODE_LEFT = re.compile(r"\b(?:plotshape|plotchar|bar\.\w+\(|alertcondition|request\.security|barstate\.|ta\.\w+|"
                        r"var\s+\w+|na\b|series\s+float)", re.I)

_DRAWS = re.compile(r"\b(?:lines?|histogram|columns|bars?|markers?|triangles?|arrows?|dots?|labels?|tables?|boxes|box|"
                    r"fill|shad\w+|background|band|cloud|level|guide|step\s+line|pane|candles?)\b", re.I)
_READS = re.compile(r"\b(?:means?|marks?|signals?|when|while|above|below|turns?|reads?|shows?|so\s+you|tells?)\b", re.I)
_SETTINGS = re.compile(r"\b(?:settings?|adjustable|changeable|editable|can\s+be\s+changed|you\s+can\s+change)\b", re.I)
_OMITTED = re.compile(r"\bnot\s+included\b|\bleft\s+out\b|\bapproximat\w*\b|\bnot\s+(?:built|drawn)\b", re.I)


def _own(text: str) -> List[str]:
    """The reply's own sentences: not UCT's lines, not the closing offer."""
    from api.services import reply_claims, reply_voice
    return [s.strip() for s in reply_voice.sentences(text)
            if s.strip() and not reply_claims.DOOR_LINE.search(s.strip()) and not s.strip().endswith("?")]


def _words(s: str) -> set:
    return set(re.findall(r"[a-z0-9%$]+", s.lower()))


def _same(a: str, b: str) -> bool:
    wa, wb = _words(a), _words(b)
    return bool(wa) and bool(wb) and len(wa & wb) / len(wa | wb) >= 0.8


def shape_of(reply: Any, *, has_settings: bool = False, omitted: bool = False) -> Dict[str, Any]:
    """The CHECK: ``{sentences, draws, reads, settings, omitted, code, repeats, ok}`` for a reply. ``has_settings`` is
    whether the build has numbers a member can change (then the reply must name them); ``omitted`` whether something
    was left out (then it must say so)."""
    text = reply if isinstance(reply, str) else ""
    own = _own(text)
    joined = " ".join(own)
    repeats = sum(1 for i, s in enumerate(own) for t in own[:i] if _same(s, t))
    out = {"sentences": len(own), "draws": bool(_DRAWS.search(joined)), "reads": bool(_READS.search(joined)),
           "settings": bool(_SETTINGS.search(text)) or not has_settings,
           "omitted": bool(_OMITTED.search(text)) or not omitted,
           "code": bool(_CODE_LEFT.search(joined)), "repeats": repeats}
    out["ok"] = (2 <= out["sentences"] <= 4 and out["draws"] and out["reads"] and out["settings"] and out["omitted"]
                 and not out["code"] and not repeats)
    return out


# ── the deterministic part of the shape ─────────────────────────────────────────────────────────────────────────────

def without_repeats(text: Any) -> Any:
    """``text`` without a sentence that repeats an earlier one (80% of its words the same), and without a "Not drawn
    yet from the picture" list whose every item the reply already lists as not included."""
    if not isinstance(text, str) or not text.strip():
        return text
    from api.services import reply_voice
    kept: List[str] = []
    for s in (x.strip() for x in reply_voice.sentences(text)):
        if not s:
            continue
        if any(_same(s, k) for k in kept):
            continue
        m = re.match(r"^Not\s+drawn\s+yet\s+from\s+the\s+picture:\s*(.+?)\.?$", s, re.I)
        if m:
            said = " ".join(kept).lower()
            items = [i.strip().lower() for i in re.split(r";\s*", m.group(1)) if i.strip()]
            if items and all(_words(i) <= _words(said) for i in items):
                continue
        kept.append(s)
    return " ".join(kept)


_CODE_TOKEN = re.compile(r"plotshape|plotchar|bar\.alert|alertcondition|request\.security|barstate\.islast", re.I)


def plain_code_words(text: Any, message: Any = "") -> Any:
    """``text`` with the code words of `CODE_WORDS` in a trader's words. A code word the member's own message used is
    theirs, in every form ("bar.alert" asked keeps "a bar.alert message")."""
    if not isinstance(text, str) or not text:
        return text
    asked = {m.group(0).lower() for m in _CODE_TOKEN.finditer(str(message or ""))}
    out = text
    for rx, word in CODE_WORDS:
        token = _CODE_TOKEN.search(rx.pattern.replace("\\", ""))
        if token and token.group(0).lower() in asked:
            continue
        out = rx.sub(lambda m, w=word: (w[:1].upper() + w[1:]) if m.group(0)[:1].isupper() else w, out)
    return out


#: (2027-01-01, alerts-020: "SUM length 25" for a count over 25 bars) a short name that is a word, not an acronym
_PLAIN_CALLS = {"sum": "window", "max": "highest", "min": "lowest", "avg": "average", "rma": "smoothing", "rank": "rank", "roc": "ROC"}


def _call_words(name: str) -> str:
    """A call as a setting is named: an acronym upper-cased ("EMA"), a word as words ("percent rank")."""
    if name in _PLAIN_CALLS:
        return _PLAIN_CALLS[name]
    if len(name) <= 4:
        return name.upper()
    return re.sub(r"([a-z])([A-Z])", r"\1 \2", name).lower()


#: calls whose own number is an engine bound, not a member setting (see `_formula_settings`)
_ENGINE_BOUND_CALLS = frozenset({"valuewhen", "accum", "accum2", "accum3", "accum4"})


def _formula_settings(ops: Any) -> List[str]:
    """A formula build's own settings, read off its CREATE: each window a named call takes, and each level."""
    found: List[str] = []

    def walk(n: Any) -> None:
        if isinstance(n, dict):
            # (2026-12-11, lane U) a running value's warm-up and valuewhen's search bound are the engine's, never a
            # setting the member tunes ("accum length 900", "valuewhen length 300"): the settings never list them
            # (`derivedSettings.runningValueOwns` / `searchBound`), so neither does the reply
            if n.get("type") == "call" and isinstance(n.get("name"), str) and n["name"] not in _ENGINE_BOUND_CALLS:
                nums = [a.get("value") for a in n.get("args") or [] if isinstance(a, dict) and a.get("type") == "num"]
                if nums and isinstance(nums[0], (int, float)) and not isinstance(nums[0], bool) and nums[0] > 1:
                    found.append(f"{_call_words(n['name'])} length {nums[0]:g}")
            for v in n.values():
                walk(v)
        elif isinstance(n, list):
            for v in n:
                walk(v)

    for op in ops or []:
        if not isinstance(op, Mapping):
            continue
        if op.get("op") == "create":
            walk(op.get("outputs"))
        elif op.get("op") == "set_levels":
            vals = [v.get("value") if isinstance(v, Mapping) else v for v in op.get("values") or []]
            vals = [v for v in vals if isinstance(v, (int, float)) and not isinstance(v, bool)]
            vals = [v for v in vals if v != 0]             # a zero line is a reference, not a number to tune
            if vals:
                found.append(("level " if len(vals) == 1 else "levels ") + ", ".join(f"{v:g}" for v in vals))
    grouped: Dict[str, List[str]] = {}
    for item in dict.fromkeys(found):                      # "average lengths 10, 21, 50", never the name three times
        name, _, value = item.rpartition(" ")
        grouped.setdefault(name, []).append(value)
    return [(f"{n}s {', '.join(v)}" if len(v) > 1 and not n.endswith("s") else f"{n} {', '.join(v)}")
            for n, v in grouped.items()][:4]


def settings_items(lane: Optional[str], built: Any, message: Any = "", reply: Any = "") -> List[str]:
    """The settings a build has, as "<name> <value>" (at most four), for a FIRST build: a script's declared number
    inputs (`reply_voice.unstated_settings`), a formula's windows and levels (`_formula_settings`)."""
    from api.services import reply_voice
    if lane in ("pine", "js") and isinstance(built, str):
        # (2026-12-12, event_memory-004) where a number was left unsaid, the line names them ALL: the one the member GAVE is one
        # they will want to change, and a list without it read as "that one is fixed"
        return (reply_voice.unstated_settings(built, "", "", lane)
                if reply_voice.unstated_settings(built, message, "", lane) else [])
    if lane == "formula" and isinstance(built, Mapping):
        if not any(isinstance(o, Mapping) and o.get("op") == "create" for o in built.get("ops") or []):
            return []
        return _formula_settings(built.get("ops"))
    return []


def settings_place(lane: Optional[str]) -> str:
    """WHERE the numbers of a build are changed. ⭐⭐ (2026-12-12, lane U and the audit) a script's inputs are in the chart's own
    settings panel; a number written INSIDE a formula is listed only in the Create Indicator window, and members looked for
    it in the chart's panel because UCT's sentence sent them there."""
    return ("You can change these in Create Indicator" if lane == "formula"
            else "You can change these in the indicator's settings")


#: the reply already says how a number is changed: by asking (volatility_regime-012: "to change it, just tell me the number",
#: followed by UCT's "You can change these in ... settings")
_ASKS_TO_BE_TOLD = re.compile(r"\bto change\b(?:[^.?!]|\.\d){0,60}\b(?:tell|ask) me\b|"
                              r"\b(?:tell|ask) me\b(?:[^.?!]|\.\d){0,60}\b(?:change|different|another)\b", re.I)

def with_settings_named(said: Any, lane: Optional[str], built: Any, message: Any = "") -> Any:
    """``said`` with one sentence naming the build's settings when it names no setting at all (volatility_regime-017:
    a threshold line whose value and setting were never said)."""
    if not isinstance(said, str) or not said.strip() or _SETTINGS.search(said) or _ASKS_TO_BE_TOLD.search(said):
        return said
    items = settings_items(lane, built, message, said)
    if not items:
        return said
    line = settings_place(lane) + ": " + ", ".join(items) + "."
    from api.services import reply_claims, reply_voice
    parts = [x.strip() for x in reply_voice.sentences(said) if x.strip()]
    own = [i for i, x in enumerate(parts) if not reply_claims.DOOR_LINE.search(x) and not x.endswith("?")]
    if not own:
        return reply_voice.with_line(said, line, 10_000)
    at = own[-1] + 1                                     # after the reply's own words: before UCT's lines and the offer
    return " ".join(parts[:at] + [line] + parts[at:])


def shaped(said: Any, message: Any, *, lane: Optional[str], built: Any, first: bool) -> Any:
    """The deterministic part of the shape (see the module). Never raises (``said`` as it came)."""
    try:
        out = without_repeats(said)
        out = plain_code_words(out, message)
        from api.services import reply_brief           # (2026-12-25) a script reply: no settings inventory, and
        if first and lane is not None and not (lane in ("js", "pine") and reply_brief.on()):
            out = with_settings_named(out, lane, built, message)
        if lane in ("js", "pine"):                     # no closing offer on a follow-up (`reply_brief`)
            out = reply_brief.without_followup_offer(out, first)
        return out
    except Exception:                                  # noqa: BLE001
        return said


# ── ⭐⭐ (2026-12-11, gallery best-of-5, anchored-vwap-earnings: "Since that is when the figure becomes known.") WHOLE ───
# SENTENCES ONLY. A clause left alone (cut from its sentence by a pass, or written so) is an orphan: a subordinate opening
# with no main clause ("Since …", "Because …", "Which …", "So that …"). It is joined
# back to the sentence before it when that is the reply's own, else dropped.

_ORPHAN = re.compile(r"^(?:since|because|which|so\s+that|whereas|although|though|and|but|or|nor)\b", re.I)


def is_orphan(sentence: str) -> bool:
    """A sentence that is not whole: it opens with a subordinating or joining word and has no comma to hang a main
    clause on ("Since that is when the figure becomes known.")."""
    s = sentence.strip()
    if not s or not s[0].isalpha() or s[0].islower() or s.endswith("?"):   # "Which one do you mean?" is whole
        return False                                   # (a lower-case start is most often a split inside a name)
    return bool(_ORPHAN.match(s)) and "," not in s and len(s) < 120


def whole_sentences(text: Any) -> Any:
    """``text`` with every orphan joined to the reply's own sentence before it (", since …"), or dropped when there is
    none. UCT's own lines are left as they are. Never raises."""
    if not isinstance(text, str) or not text.strip():
        return text
    try:
        from api.services import reply_claims, reply_voice
        out: List[str] = []
        for s in (x.strip() for x in reply_voice.sentences(text)):
            if not s:
                continue
            if reply_claims.DOOR_LINE.search(s) or not is_orphan(s):
                out.append(s)
                continue
            prev = out[-1] if out else ""
            if prev and prev.endswith(".") and not prev.endswith("?") and not reply_claims.DOOR_LINE.search(prev):
                out[-1] = prev[:-1] + ", " + s[:1].lower() + s[1:]
            # an orphan with nothing of the reply's own before it says nothing: dropped
        return " ".join(out)
    except Exception:                                  # noqa: BLE001
        return text
