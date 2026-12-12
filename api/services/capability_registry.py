"""⭐⭐ THE CAPABILITY REGISTRY: WHAT CREATE INDICATOR CAN DO, READ FROM ONE GENERATED FILE (plan "capable of anything",
2026-12-10, Phase 1).

The frontier runs graded replies that said UCT cannot do what it does: "candles take at most four colours here" (the
JavaScript and Pine lanes colour each candle with any colour), "the colour-by-value gradient can only follow a line's
own value" (a formula's ramp does; a script's gradient follows any series), "UCT serves no new-lows count" (UCTNL and
UCTNL20 are served). Each limit was the model's guess, or one lane's limit said as the product's.

``api/data/capabilities.json`` is GENERATED (``tools/capability_registry/build.py``) from the sources of truth the door
already runs on, and railed equal to them (``tests/test_capability_registry.py``). This module reads it for two
consumers:

  * ``prompt_text(lane)``: ONE compact rendering of what every lane draws and what data is and is not served, which
    each lane's instructions carry (formula, Pine, JavaScript);
  * ``claims(text, lane)``: every sentence of a reply that says UCT cannot do / draw / serve something, judged against
    the registry: ``true-limit`` (a NOT-served entry, or no lane draws it), ``lane-limit`` (this lane's own limit that
    another lane does not have: the formula lane hands the turn to the script lanes), or ``false-limit`` (this lane
    draws it, or UCT serves the data): the repair loop is asked to build it (``repair_note``).

Never raises out of a check: a registry that cannot be read judges nothing (every claim stands as written).
"""
from __future__ import annotations

import functools
import json
import logging
import pathlib
import re
from typing import Any, Dict, List, Mapping, Optional, Tuple

logger = logging.getLogger(__name__)

REGISTRY_PATH = pathlib.Path(__file__).resolve().parents[1] / "data" / "capabilities.json"
LANES = ("formula", "pine", "js")
LANE_WORDS = {"formula": "a formula", "pine": "a Pine script", "js": "a JavaScript indicator"}
YES, LIMITED, NO = "yes", "limited", "no"
TRUE_LIMIT, LANE_LIMIT, FALSE_LIMIT = "true-limit", "lane-limit", "false-limit"
#: the gate a formula attempt's false limit is refused under (`definition_conversation.check_capability_claims`)
GATE = "envelope:false-limit"


@functools.lru_cache(maxsize=1)
def registry() -> Dict[str, Any]:
    """The generated registry, read once. {} when it cannot be read (nothing is judged)."""
    try:
        doc = json.loads(REGISTRY_PATH.read_text(encoding="utf-8"))
        return doc if isinstance(doc, dict) else {}
    except (OSError, ValueError):
        logger.exception("[capability_registry] %s unreadable", REGISTRY_PATH)
        return {}


@functools.lru_cache(maxsize=1)
def _compiled() -> Dict[str, Any]:
    doc = registry()
    data = doc.get("data") or {}
    return {
        "drawing": [(t, re.compile(t["words"], re.I)) for t in doc.get("drawing") or []],
        "served": [(t, re.compile(t["words"], re.I)) for t in data.get("served_topics") or []],
        "not_served": [(t, re.compile(t["words"], re.I)) for t in data.get("not_served") or []],
    }


# ── the prompt ───────────────────────────────────────────────────────────────────────────────────────────────────────
def _status_words(cell: Mapping[str, Any]) -> str:
    st = cell.get("status")
    return {"yes": "draws it", "limited": "within a limit", "no": "does not draw it"}.get(st, str(st))


@functools.lru_cache(maxsize=4)
def prompt_text(lane: str) -> str:
    """The registry as one compact block for ``lane``'s instructions ('' when the registry cannot be read)."""
    doc = registry()
    if not doc:
        return ""
    data = doc.get("data") or {}
    lines = ["WHAT UCT CAN DRAW AND READ (the capability registry, generated from the engines and the data store; it "
             "outranks any limit you remember). This turn is written as " + LANE_WORDS.get(lane, lane) + "."]
    lines.append("DRAWING (formula | JavaScript | Pine):")
    for t in doc.get("drawing") or []:
        cells = " | ".join(("yes" if t[k]["status"] == YES else f"{t[k]['status']}: {t[k]['detail']}")
                           for k in ("formula", "js", "pine"))
        lines.append(f"  - {t['feature']}: {cells}")
    served = "; ".join(f"{s['what']} ({', '.join(s['reads'])})" for s in data.get("served_topics") or [])
    lines.append(f"DATA SERVED: {data.get('reads_total', 0)} series (listed under UCT DATA), among them {served}.")
    lines.append("NOT SERVED by any lane: " + "; ".join(str(n["what"]).split(" (")[0]
                                                         for n in data.get("not_served") or []) + ".")
    rule = ("A LIMIT IS SAID ONLY WHERE THIS REGISTRY SAYS IT. Something your lane draws, or data UCT serves, is built, "
            "never called impossible. Something only another lane draws is said as YOUR lane's limit, never the "
            "chart's or UCT's (never \"candles take at most N colours\", \"a gradient can only follow the line's own "
            "value\" or \"UCT has no <served series>\"). Only what no lane draws, or the NOT SERVED list, is said as "
            "a limit of UCT, with the nearest thing that can be built.")
    if lane == "formula":
        rule += (" For a part a formula draws only within a limit that a script lane draws without it (more colours "
                 "than the states allow, a smooth gradient on the candles, the background or by another series, a "
                 "text label at each event, a box, a segment between two bars), answer `unsupported` naming the "
                 "formula's limit: the door then has it written as a script.")
    if lane == "pine":
        rule += (" A Pine script here reads only the data its document lists: a served series it cannot read is said "
                 "as read by a formula or a JavaScript indicator, never as one UCT does not have.")
    lines.append(rule)
    return "\n".join(lines)


def readable_not_served(not_served: Any = None, vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None
                        ) -> List[Dict[str, str]]:
    """``[{entry, ticker}]``: each NOT-served entry that a served read in fact matches (by its words or its id). The
    registry may list as not served only what no code path provides: anything here is a false NOT entry."""
    if vocabulary is None:
        from api.services import definition_conversation as dc
        vocabulary = dc.formula_data_reads()
    if not_served is None:
        not_served = (registry().get("data") or {}).get("not_served") or []
    out: List[Dict[str, str]] = []
    for n in not_served:
        rx = re.compile(n["words"], re.I)
        for ticker, r in vocabulary.items():
            if rx.search(str(r.get("words") or "")) or rx.search(str(ticker)):
                out.append({"entry": str(n["id"]), "ticker": str(ticker)})
    return out


# ── the reply checker ────────────────────────────────────────────────────────────────────────────────────────────────
#: A sentence that says something cannot be done, drawn or served: the cue words. A sentence without one claims no
#: limit, whatever it names.
_LIMIT_CUE = re.compile(
    r"\b(?:can(?:'|’)?t|cannot|can\s+not|unable|impossible|unsupported|no\s+way|"
    r"not\s+(?:possible|supported|available|served|something|able|offered|drawable)|"
    r"(?:does|do|will)(?:\s+not|n['’]t)\s+(?:support|serve|draw|allow|offer|have|hold|provide|let|carry|read|take)|"
    r"(?:is|are)(?:\s+not|n['’]t)\s+(?:possible|supported|available|served|something|drawable|offered)|"
    r"can\s+only|only\s+(?:take|takes|follow|follows|draw|draws|show|shows|support|supports|hold|holds|allow|allows|"
    r"use|uses|carry|carries)|limited\s+to|at\s+most\s+(?:\d+|two|three|four|five|six)|no\s+more\s+than|"
    r"has\s+no|serves?\s+no|holds?\s+no|there\s+is\s+no|there\s+are\s+no)\b", re.I)
#: A lane the sentence itself names as the one limited ("a formula can only ..."): the claim is judged for THAT lane.
_LANE_NAMED = (("formula", re.compile(r"\bformulas?\b|\bformula\s+lane\b", re.I)),
               ("pine", re.compile(r"\bpine\b", re.I)),
               ("js", re.compile(r"\bjava\s?script\b|\bjs\b", re.I)))
_SENTENCE = re.compile(r"(?<=[.!?])\s+|\s+[–—]\s+(?=[A-Z])|\n+")


def sentences(text: Any) -> List[str]:
    return [s.strip() for s in _SENTENCE.split(str(text or "").strip()) if s and s.strip()]


def _named_lane(sentence: str, lane: str) -> str:
    """The lane the limit is said OF: the one named in the clause that says the limit ("a formula can only ..., so it
    is written as a JavaScript indicator" is the formula's), else the one the sentence names, else ``lane``."""
    cue = _LIMIT_CUE.search(sentence)
    if cue:
        start = max([0] + [m.end() for m in re.finditer(r"[,;:]|\bso\b|\bbut\b", sentence[:cue.start()])])
        end = next((m.start() for m in re.finditer(r"[,;:]|\bso\b|\bbut\b", sentence[cue.end():])), None)
        clause = sentence[start:cue.end() + end if end is not None else len(sentence)]
        named = [name for name, rx in _LANE_NAMED if rx.search(clause)]
        if len(named) == 1:
            return named[0]
    named = [name for name, rx in _LANE_NAMED if rx.search(sentence)]
    return named[0] if len(named) == 1 else lane


def _data_claim(sentence: str) -> Optional[Dict[str, Any]]:
    """The served family this sentence says is not there, or None."""
    from api.services import data_catalogue
    if not data_catalogue._ABOUT_UCT.search(sentence):
        return None
    for topic, rx in _compiled()["served"]:
        for m in rx.finditer(sentence):
            if data_catalogue._claims_absence(sentence, m):
                return topic
    return None


def judge(sentence: str, lane: str) -> Optional[Dict[str, Any]]:
    """One sentence's verdict for a reply written by ``lane``: None when it claims no limit the registry knows."""
    if not isinstance(sentence, str) or not _LIMIT_CUE.search(sentence):
        return None
    comp = _compiled()
    true = next((t for t, rx in comp["not_served"] if rx.search(sentence)), None)
    if true is not None:
        return {"sentence": sentence, "kind": "data", "topic": true["id"], "lane": lane, "verdict": TRUE_LIMIT,
                "detail": f"not served: {true['what']}"}
    data = _data_claim(sentence)
    if data is not None:
        return {"sentence": sentence, "kind": "data", "topic": data["id"], "lane": lane, "verdict": FALSE_LIMIT,
                "reads": list(data["reads"]),
                "detail": f"UCT serves {data['what']} ({', '.join(data['reads'])})"}
    said_of = _named_lane(sentence, lane)
    hits = [t for t, rx in comp["drawing"] if rx.search(sentence)]
    if not hits:
        return None
    verdicts = []
    for t in hits:
        cell = t.get(said_of) or {}
        drawn_elsewhere = [k for k in LANES if k != said_of and (t.get(k) or {}).get("status") == YES]
        if cell.get("status") == YES:
            verdicts.append((FALSE_LIMIT, t, f"{LANE_WORDS.get(said_of, said_of)} draws {t['feature']}: {cell['detail']}"))
        elif drawn_elsewhere:
            other = drawn_elsewhere[0]
            verdicts.append((LANE_LIMIT, t, f"{t['feature']}: {LANE_WORDS[other]} draws it ({t[other]['detail']})"))
        else:
            verdicts.append((TRUE_LIMIT, t, f"no lane draws {t['feature']}"))
    order = {FALSE_LIMIT: 0, LANE_LIMIT: 1, TRUE_LIMIT: 2}
    verdict, topic, detail = sorted(verdicts, key=lambda v: order[v[0]])[0]
    return {"sentence": sentence, "kind": "drawing", "topic": topic["id"], "lane": said_of, "verdict": verdict,
            "detail": detail}


def claims(text: Any, lane: str) -> List[Dict[str, Any]]:
    """Every limit claim in ``text`` (a reply, its not-built items) with its verdict. [] on any failure."""
    try:
        out = []
        for s in sentences(text):
            j = judge(s, lane)
            if j is not None:
                out.append(j)
        return out
    except Exception:                              # noqa: BLE001 -- a checker never fails a turn
        logger.exception("[capability_registry] claims failed")
        return []


def false_limits(text: Any, lane: str) -> List[Dict[str, Any]]:
    """The claims of ``text`` the registry proves false for ``lane`` (it draws it, or UCT serves it)."""
    return [c for c in claims(text, lane) if c["verdict"] == FALSE_LIMIT]


def lane_limits(text: Any, lane: str) -> List[Dict[str, Any]]:
    """The claims of ``text`` that are ``lane``'s own limit and another lane draws (a hand-off, never a refusal)."""
    return [c for c in claims(text, lane) if c["verdict"] == LANE_LIMIT and c["lane"] == lane]


# ── what a request NEEDS of its lane (2026-12-11) ────────────────────────────────────────────────────────────────────
def needs() -> List[Dict[str, Any]]:
    """The registry's declared needs, each with the lanes that hold it ([] when the registry cannot be read)."""
    return [n for n in (registry() or {}).get("needs") or [] if isinstance(n, Mapping) and n.get("id")]


def capable_lanes(need_id: Any) -> Tuple[str, ...]:
    """The lanes that hold the need, () for an id the registry does not know."""
    need = next((n for n in needs() if n["id"] == need_id), None)
    return tuple(k for k in LANES if need is not None and (need.get(k) or {}).get("status") == YES)


def beyond(lane: str, need_id: Any) -> bool:
    """Is this a declared need ``lane`` does not hold and another lane does?"""
    able = capable_lanes(need_id)
    return bool(able) and lane not in able


def need_gates(lane: str) -> frozenset:
    """The door's gates that say a request needs something ``lane`` does not hold and another lane does."""
    return frozenset(g for n in needs() if beyond(lane, n["id"]) for g in n.get("gates") or ())


def needs_text(lane: str) -> str:
    """The needs ``lane`` does not hold, as "`id` (what it is)", for its instructions and its repairs."""
    return "; ".join(f"`{n['id']}` ({n['what']})" for n in needs() if beyond(lane, n["id"]))


def trace_entry(items: List[Mapping[str, Any]]) -> List[Dict[str, str]]:
    """What the trace keeps of claims: short, no member text beyond the sentence's first 160 characters."""
    return [{"verdict": str(c["verdict"]), "topic": str(c["topic"]), "lane": str(c["lane"]),
             "sentence": str(c["sentence"])[:160]} for c in items]


def repair_note(items: List[Mapping[str, Any]], lane: str) -> str:
    """The repair turn's detail for false limits: each sentence, why it is false, and the order to build it."""
    parts = [f"\"{str(c['sentence'])[:160]}\" is false: {c['detail']}" for c in items]
    if lane == "pine" and all(c.get("kind") == "data" for c in items):
        return ("THE CAPABILITY REGISTRY SAYS THIS IS NOT A LIMIT: " + "; ".join(parts) + ". Where this Pine script "
                "cannot read it, say that a formula or a JavaScript indicator reads it; never tell the member UCT does "
                "not have it. Build the rest as asked.")
    how = {"formula": "write the ops that build it",
           "js": "write the program that builds it (list any read in data: [...] and read it with bar.data)",
           "pine": "write the script that builds it"}.get(lane, "build it")
    return ("THE CAPABILITY REGISTRY SAYS THIS IS NOT A LIMIT: " + "; ".join(parts) + f". Build what the member asked: "
            f"{how}, and never tell the member UCT cannot do it.")


def held_note(items: List[Mapping[str, Any]]) -> str:
    """The honest line a reply carries when a false data limit is cut on the last attempt."""
    said = [c for c in items if c.get("kind") == "data"]
    if said:
        return "UCT does serve " + "; ".join(str(c["detail"])[len("UCT serves "):] for c in said) + "."
    return ""
