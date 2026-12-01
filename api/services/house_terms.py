"""⭐⭐ G5 / G6 -- HOUSE DEFINITIONS A MEMBER CAN MAKE THEIR OWN, AND ASSUMPTIONS AS ONE-TAP CHANGES.

G6 (house definitions). "My ADR" must mean the same everywhere. ⛔ THIS MODULE OWNS NO DEFINITION. The one UCT meaning of
each common term is where it already lives: the trader words of ``api/data/trader_terms.json`` (G4), each citing the
firm artifact it restates (a house indicator, the checked library, or a Screener column's chart twin, ``chart_twins``),
held equal to it by ``tests/test_trader_terms.py``. A term that names an ``override`` there has ONE number a member may
set as theirs (the ADR % length, the undercut and rally lookback). That number, and nothing else, is kept in the
member's own account row, the one ``indicator_memory`` already keeps (key ``term_<id>``): a closed whole number in its
range, never a sentence. Per member and private: no other member's turn reads it.

When a request names such a term and does not give its own number for it, the door writes the member's number into the
request in the term's own words (``override.words``), as it does for a remembered choice
(``definition_conversation.remembered_defaults``), and the read-back says it was THEIR definition, not UCT's, with the
way back to UCT's. ``override_problem`` holds the built change to it: a change that does not use the member's number is
refused for repair, never offered with a read-back that says otherwise.

G5 (assumptions). Every choice the door made for the member without asking (UCT's standard, the member's habit, their
remembered answer, their own house definition) comes back as a FLIP: the words that re-issue the same request with that
one assumption changed. The browser shows each as a button; nothing is changed until the member presses one, and even
then the browser computes both readings on the member's own bars and asks only when they would draw differently.
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Mapping, Optional, Tuple

from api.services import trader_terms

#: The account-row key prefix of a member's own number for a house term (``indicator_memory`` ids: ``[a-z_]{1,32}``).
MEMORY_PREFIX = "term_"
#: The one reading a flip can ask for: UCT's own definition, with the member's override left out for that term.
READING_HOUSE = "house"
MAX_READINGS = 8
MAX_FLIPS = 4
MAX_FLIP_CHOICES = 3
SENTENCE_MAX = 300
LABEL_MAX = 80
#: A number the member wrote beside the term ("ADR 10", "a 14 day ADR"): theirs, so the override is not used.
_NEAR = 24


def overridable() -> List[Dict[str, Any]]:
    """The terms whose ``override`` lets a member keep their own number, in file order."""
    return [t for t in trader_terms.terms() if isinstance(t.get("override"), Mapping)]


def memory_id(term_id: str) -> str:
    return (MEMORY_PREFIX + term_id)[:32]


def term_of_memory_id(qid: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(qid, str) or not qid.startswith(MEMORY_PREFIX):
        return None
    return next((t for t in overridable() if memory_id(t["id"]) == qid), None)


def house_number(t: Mapping[str, Any]) -> Optional[int]:
    """UCT's own number for the term's overridable part, read from the cited artifact's tree (never restated here): the
    window of the first windowed call (``sma(x, 21)`` -> 21). None for a term UCT publishes no number for (asked)."""
    tree = trader_terms.firm_tree(t)

    def go(n: Any) -> Optional[int]:
        if not isinstance(n, Mapping):
            return None
        args = n.get("args") or []
        if n.get("type") == "call" and len(args) >= 2 and isinstance(args[-1], Mapping) and args[-1].get("type") == "num":
            v = args[-1].get("value")
            if isinstance(v, (int, float)) and not isinstance(v, bool) and float(v).is_integer() and v > 1:
                return int(v)
        for a in args:
            got = go(a)
            if got is not None:
                return got
        return None
    return go(tree)


def _range(t: Mapping[str, Any]) -> Tuple[int, int]:
    lo, hi = t["override"].get("range") or (2, 260)
    return int(lo), int(hi)


def _label(t: Mapping[str, Any], n: int) -> str:
    return f"{n} bars"[:LABEL_MAX]


def override_of(memory: Any, t: Mapping[str, Any]) -> Optional[int]:
    """The member's own number for this term, or None (no memory, none kept, or one outside the term's range)."""
    if memory is None:
        return None
    try:
        kept = memory.choice(memory_id(t["id"]))
    except Exception:                              # noqa: BLE001 -- a memory that cannot be read is no override
        return None
    value = (kept or {}).get("value")
    lo, hi = _range(t)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not float(value).is_integer():
        return None
    return int(value) if lo <= value <= hi else None


def set_override(memory: Any, qid: Any, value: Any) -> bool:
    """The member sets their own number for a house term (Settings). False, and nothing written, for anything that is
    not a whole number in the term's range."""
    t = term_of_memory_id(qid)
    if t is None or isinstance(value, bool) or not isinstance(value, (int, float)) or not float(value).is_integer():
        return False
    lo, hi = _range(t)
    if not lo <= value <= hi:
        return False
    return memory.remember(memory_id(t["id"]), int(value), _label(t, int(value)), source="settings")


def clean_readings(raw: Any) -> Dict[str, str]:
    """The browser's ``readings`` (``{term id: "house"}``), untrusted: known overridable ids and the one value only."""
    if not isinstance(raw, Mapping):
        return {}
    ids = {t["id"] for t in overridable()}
    out = {k: READING_HOUSE for k, v in list(raw.items())[:MAX_READINGS] if k in ids and v == READING_HOUSE}
    return out


def own_number(t: Mapping[str, Any], words: Any) -> bool:
    """Did the member give their own number for this term in this request? An asked term is settled by any number (its
    own rule, ``trader_terms.settled``); a defined one by a number written beside the term, in the same clause."""
    text = str(words or "")
    if t.get("ask"):
        return trader_terms.settled(t, text)
    for p in t["phrases"]:
        for m in re.finditer(r"(?<![A-Za-z0-9])" + re.escape(p) + r"(?![A-Za-z0-9])", text, re.I):
            before = text[max(0, m.start() - _NEAR):m.start()]
            after = text[m.end():m.end() + _NEAR]
            before = re.split(r"[.;,!?]", before)[-1]
            after = re.split(r"[.;,!?]", after)[0]
            if re.search(r"\d", before) or re.search(r"\d", after):
                return True
    return False


def apply_overrides(message: str, memory: Any, readings: Mapping[str, str],
                    max_chars: int) -> Tuple[str, List[Dict[str, Any]]]:
    """The request with the member's own house numbers written into it, where it names such a term and gives no number
    of its own for it: (the message, ``[{id, n, wrote}]``). A term the member asked to read as UCT's (``readings``) is
    left as UCT's."""
    applied: List[Dict[str, Any]] = []
    if memory is None:
        return message, applied
    for h in trader_terms.found(message):
        t = h["term"]
        if not isinstance(t.get("override"), Mapping) or readings.get(t["id"]) == READING_HOUSE:
            continue
        n = override_of(memory, t)
        if n is None or own_number(t, message):
            continue
        joined = f"{message.strip().rstrip('.')}. {t['override']['words'].format(n=n)}"
        if len(joined) > max_chars:
            continue
        message = joined
        applied.append({"id": t["id"], "n": n, "wrote": h["wrote"]})
    return message, applied


def without_applied(hits: List[Dict[str, Any]], applied: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """The term hits whose sentence is not this module's (an overridden term is said once, as the member's)."""
    ids = {a["id"] for a in applied}
    return [h for h in hits if h["id"] not in ids]


def _mine_said(t: Mapping[str, Any], n: int) -> str:
    said = t["override"].get("said") or t.get("definition") or ""
    return said.replace("{n}", str(n))


def override_notes(applied: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """What the member reads for each term built with their own number: theirs, UCT's beside it, and how to change it."""
    notes = []
    for a in applied:
        t = trader_terms.term(a["id"])
        house = house_number(t)
        ucts = f" UCT's uses {house}." if house is not None else ""
        text = (f"“{a['wrote']}” is read as your own definition: {_mine_said(t, a['n'])}.{ucts} "
                "Change yours in Settings, under What Create Indicator remembers.")
        notes.append({"text": text[:SENTENCE_MAX]})
    return notes


def _numbers(envelope: Any) -> set:
    """Every number a change builds with: a formula's literal, a setting's default, a slot's new value."""
    out: set = set()

    def go(n: Any, key: str = "") -> None:
        if isinstance(n, Mapping):
            if n.get("type") == "num" and isinstance(n.get("value"), (int, float)) and not isinstance(n.get("value"), bool):
                out.add(float(n["value"]))
            if n.get("op") == "set_slot" and isinstance(n.get("value"), (int, float)) and not isinstance(n.get("value"), bool):
                out.add(float(n["value"]))
            for k, v in n.items():
                if k == "default" and isinstance(v, (int, float)) and not isinstance(v, bool):
                    out.add(float(v))
                go(v, k)
        elif isinstance(n, list):
            for v in n:
                go(v, key)
    go(envelope.get("ops") if isinstance(envelope, Mapping) else None)
    return out


def override_problem(envelope: Mapping[str, Any], applied: List[Dict[str, Any]]) -> Optional[str]:
    """Why a CHANGE built for a member's own house number does not use it (for the repair turn), or None."""
    if not applied or envelope.get("disposition") != "change" or not envelope.get("ops"):
        return None
    have = _numbers(envelope)
    for a in applied:
        if float(a["n"]) not in have:
            t = trader_terms.term(a["id"])
            return (f"the member's own {t['override']['what']} for “{a['wrote']}” is {a['n']} (their saved definition: "
                    f"{t['override']['words'].format(n=a['n'])}), and the change does not use {a['n']}: build it with "
                    f"{a['n']}, never UCT's number")
    return None


def _flip(fid: str, about: str, choices: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    choices = [c for c in choices if c.get("label")][:MAX_FLIP_CHOICES]
    return {"id": fid[:40], "about": about[:LABEL_MAX], "choices": choices} if choices else None


def flips(base: str, *, applied: List[Dict[str, Any]], used: List[Tuple[str, ...]], registry: Mapping[str, Any],
          readings: Mapping[str, str], max_chars: int, defaulted: Any = ()) -> List[Dict[str, Any]]:
    """⭐ G5 -- each assumption the door made for this change, as the request that changes it: ``[{id, about, choices:
    [{label, message, readings?}]}]``. ``base`` is the member's request before the door added anything; ``used`` the
    door's own choices (``(question id, label[, "habit"])`` from the standard, habit and remembered defaults);
    ``registry`` the door's questions. A choice whose request would be over the size limit is left out."""
    out: List[Dict[str, Any]] = []
    stem = base.strip().rstrip(".")

    def choice(label: str, message: str, reading: Mapping[str, str]) -> Optional[Dict[str, Any]]:
        if not message or len(message) > max_chars:
            return None
        return {"label": label[:LABEL_MAX], "message": message, **({"readings": dict(reading)} if reading else {})}

    for a in applied:
        t = trader_terms.term(a["id"])
        house_reading = {**readings, t["id"]: READING_HOUSE}
        house = house_number(t)
        if house is not None:
            options = [choice(f"Use UCT's ({house} bars)", base, house_reading)]
        else:
            options = [choice(c, f"{stem}. {c}", house_reading) for c in (t.get("ask") or {}).get("choices") or []
                       if str(a["n"]) not in re.findall(r"\d+", c)]
        flip = _flip(f"term:{t['id']}", f"{t['override'].get('title') or a['wrote']}: yours, {a['n']}",
                     [o for o in options if o])
        if flip:
            out.append(flip)
    # ⭐⭐ (2026-12-01) a term built with UCT's house default (`trader_terms.apply_defaults`): its question's other choices
    for d in defaulted or ():
        t = trader_terms.term(d.get("id")) if isinstance(d, Mapping) else None
        if t is None:
            continue
        options = [choice(c, f"{stem}. {c}", readings) for c in (t.get("ask") or {}).get("choices") or []
                   if c != d.get("choice")]
        flip = _flip(f"term:{t['id']}", f"{(t.get('override') or {}).get('title') or d.get('wrote')}: UCT's, "
                     f"{d.get('choice')}", [o for o in options if o])
        if flip:
            out.append(flip)
    for entry in used:
        qid, label = entry[0], entry[1]
        q = registry.get(qid)
        if not q:
            continue
        others = [c for c in q.get("choices") or [] if c != label and not str(c).startswith(f"{label} ")]
        options = [choice(f"Use {c}", f"{stem}. {c}", readings) for c in others]
        flip = _flip(f"q:{qid}", f"{q.get('title') or qid}: {label}", [o for o in options if o])
        if flip:
            out.append(flip)
    return out[:MAX_FLIPS]


def settings_rows(memory: Any) -> List[Dict[str, Any]]:
    """What Settings shows of the house definitions a member can make their own: UCT's meaning, and theirs where kept."""
    rows = []
    kept = memory.read()["choices"] if memory is not None else {}
    for t in overridable():
        mine = kept.get(memory_id(t["id"]))
        n = override_of(memory, t) if mine else None
        lo, hi = _range(t)
        house = house_number(t)
        rows.append({
            "id": memory_id(t["id"]), "term": t["id"], "title": t["override"].get("title") or t["phrases"][0],
            "house": (trader_terms.definition_of(t, "") or "UCT has no published number: it asks each time"),
            "house_number": house, "range": [lo, hi],
            "mine": None if n is None else {"value": n, "said": _mine_said(t, n), "last": mine.get("last"),
                                            "from": mine.get("from")},
        })
    return rows
