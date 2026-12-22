"""A DECLINE THAT OFFERS A SERVED STAND-IN BUILDS IT IN THE SAME TURN, WHEN IT DRAWS ON THIS CHART.

(2026-12-21, rig set d impossible_refuse-D002 "plot gamma exposure by strike as a horizontal histogram", and the same
shape on its sister asks.) When one part of an ask needs data UCT does not serve, the JavaScript writer answered
`unsupported` for the WHOLE ask and closed with "Want me to draw those three levels instead?". Nothing was built: the member
had to press a button and wait for a second turn to get what the first already described. In other samples the same
stand-in was built straight away for a symbol where the series it reads has no value, and the reply said what it draws
over a chart that drew nothing.

Held here, for a NEW ask on the JavaScript lane only:

1. A decline whose reply offers to build something (`offers`) is sent back ONCE, while a call is left and fits the turn,
   with `REPAIR`: build every served part and the offered stand-in now, say first which part is not possible and why,
   and call the stand-in a stand-in.
2. The build that comes back is the answer ONLY when its run on the chart's own bars is seen to draw something (`drew`:
   a value, a fired mark or a drawing, with no read left unheld). It then says it is a stand-in, in the writer's words
   or, first thing, in the door's (`labelled`).
3. A run that drew NOTHING is never shipped: the member reads the decline, with its offer replaced by the plain fact
   that the stand-in was written, run on this symbol's bars and drew nothing (`without_offer`), so no button offers an
   empty chart.
4. Anything else (the check could not run or could not hold a read, the second answer failed, asked a question, ran
   out of time or money) answers as the turn did before: the decline with its offer. A second decline stands as it is.

`DOOR_STAND_IN_SAME_TURN=off` (or 0 / false / no) switches all of it off: a decline is answered at once, as before.
"""
from __future__ import annotations

import contextvars
import functools
import logging
import os
import re
from typing import Any, Callable, Dict, Mapping, Optional

logger = logging.getLogger(__name__)

SWITCH = "DOOR_STAND_IN_SAME_TURN"
#: the repair a decline with an offer is sent back with (the lane adds "Return the whole corrected program.")
REPAIR = ("[js:stand-in] You declined the whole request and offered to build something UCT does serve. Do not ask: build "
          "it now, in this answer. Build every part of the request UCT serves, and the stand-in you offered for the part "
          "it does not. In `reply`, say FIRST which part is not possible and why, then what was built in its place, and "
          "call that a stand-in: never present it as the thing that was asked for, in its name, its labels or the reply. "
          "List the part that is not possible in `not_built` and the stand-in in `estimates`. Do not close by offering "
          "what this answer already builds. Only if what you offered cannot be written with what UCT serves, answer "
          "`unsupported` again and offer nothing you cannot build.")
#: the door's own line on a stand-in build whose reply does not call it one ({limit}: the decline's own first sentence)
LABEL_LINE = "This is a stand-in, not the exact thing you asked for. {limit}"
#: what replaces the offer of a stand-in that was written, run on the chart's bars and drew nothing
EMPTY_LINE = ("I wrote the nearest thing UCT serves and ran it on {sym}'s bars before showing it: it drew nothing there, so "
              "nothing was added to your chart.")
#: the same, for a stand-in that reads a UCT data series: every read was in hand, and none had a value on these bars
EMPTY_DATA_LINE = ("I wrote the nearest thing UCT serves and ran it on {sym}'s bars before showing it: it drew nothing, "
                   "because UCT holds no values of that data for {sym} right now. So nothing was added to your chart.")
#: what a build says when it calls itself a stand-in (`script_conversation._STAND_IN`, and the door's two lines)
_SAYS_STAND_IN = re.compile(r"\bstand(?:s|ing)?[ -]in\b|\binstead of\b|\bin place of\b|\bproxy for\b|\bNot included:", re.I)
#: an offer in the passive ("Want those four levels drawn as labelled lines?"), which `script_js_conversation.YES_NO_OFFER`
#: ("Want me to draw ...?") does not read. Only ever asked of a DECLINE's reply, where a closing question is the offer.
_OFFER_PASSIVE = re.compile(r"\b(?:want|would\s+you\s+like)\s+(?:that|those|these|this|them|it|the)\b[^?.!]*?"
                            r"\b(?:built|drawn|plotted|added|made|shown)\b[^?]*\?", re.I)
#: the output types that are a guide, never a reading: a level the member typed draws on any symbol
_GUIDE_TYPES = ("hline",)

_TURN: "contextvars.ContextVar[Optional[Dict[str, Any]]]" = contextvars.ContextVar("door_stand_in_turn", default=None)


def enabled() -> bool:
    return os.environ.get(SWITCH, "").strip().lower() not in ("off", "0", "false", "no")


def offers(reply: Any) -> bool:
    """Does this reply offer to build something ("Want me to draw those three levels instead?")? Never raises."""
    try:
        from api.services import script_js_conversation as sjs
        return sjs.offers_yes_no(reply) or (isinstance(reply, str) and bool(_OFFER_PASSIVE.search(reply)))
    except Exception:                                  # noqa: BLE001
        return False


def asks(decline: Any, reply: Any, new_ask: bool) -> bool:
    """Is this decline sent back to be built (`REPAIR`)? True at most once a turn, and the decline is kept for the
    turn's end (`settled`). False outside a turn `settles` opened, when switched off, for anything but a new ask, and
    for a decline that offers nothing to build."""
    turn = _TURN.get()
    if turn is None or turn.get("decline") is not None or not new_ask or not enabled():
        return False
    if not isinstance(decline, Mapping) or not offers(reply):
        return False
    turn["decline"] = dict(decline)
    return True


def asked() -> bool:
    """Was a stand-in build asked for in this turn?"""
    turn = _TURN.get()
    return turn is not None and turn.get("decline") is not None


def drew(verified: Any, record: Any) -> str:
    """What the stand-in's run on the chart's own bars shows: "drawn" (a value, a fired mark or a drawing, with every
    read held), "nothing" (it ran with every read held and drew none of those) or "unknown" (no run, or a read the check
    did not hold: nothing is known about the member's chart). ``verified`` is the answer's public facts
    (`door_self_verify.public_facts`: only a check that RAN has any) and ``record`` its `run_record`. Never raises."""
    try:
        if not isinstance(verified, Mapping) or not isinstance(record, Mapping) or verified.get("unread"):
            return "unknown"
        outputs = record.get("outputs")
        if not isinstance(outputs, Mapping):
            return "unknown"
        for row in outputs.values():
            if not isinstance(row, Mapping) or row.get("hidden") or row.get("type") in _GUIDE_TYPES:
                continue
            if int(row.get("fired") or 0) > 0 if "fired" in row else int(row.get("finite") or 0) > 0:
                return "drawn"
        drawings = record.get("drawings")
        if isinstance(drawings, Mapping) and (int(drawings.get("count") or 0) > 0 or int(drawings.get("live") or 0) > 0):
            return "drawn"
        return "nothing"
    except Exception:                                  # noqa: BLE001 -- unreadable: nothing is known
        return "unknown"


def holds(check: Callable[[], Any]) -> bool:
    """May this turn's build be held against a later cut (`kept_build.hold`)? Always, unless it is a stand-in build that
    is not seen to draw (``check()`` is its verdict on the chart's bars): that one is never answered by a cut turn."""
    if not asked():
        return True
    try:
        from api.services import door_self_verify as dsv
        verdict = check()
        return drew(dsv.public_facts(verdict), getattr(verdict, "record", None)) == "drawn"
    except Exception:                                  # noqa: BLE001
        return False


def _first_sentence(text: Any) -> str:
    m = re.match(r"\s*(.+?[.!?])(?:\s|$)", str(text or ""), re.S)
    return m.group(1).strip() if m else ""


def labelled(said: Any) -> str:
    """A stand-in build's reply, saying it is one: as written when it already does (its own words, or the door's "Not
    included" / "Stand-in" lines), else OPENING with `LABEL_LINE` and the decline's own first sentence (which part is
    not possible, and why), so the limit is read before what was built. Never raises."""
    text = str(said or "")
    try:
        turn = _TURN.get()
        decline = turn.get("decline") if turn else None
        if decline is None or _SAYS_STAND_IN.search(text):
            return text
        return f"{LABEL_LINE.format(limit=_first_sentence(decline.get('reason'))).strip()} {text}".strip()
    except Exception:                                  # noqa: BLE001 -- a label is never a failure
        return text


def without_offer(reply: Any, sym: Any, reads_data: bool = False) -> str:
    """The decline with each offer to build cut (the whole sentence) and `EMPTY_LINE` after it (`EMPTY_DATA_LINE` when
    the stand-in ``reads_data``). Never raises."""
    text = str(reply or "")
    try:
        from api.services import script_js_conversation as sjs
        kept, at = [], 0
        found = sorted([*sjs.YES_NO_OFFER.finditer(text), *_OFFER_PASSIVE.finditer(text)], key=lambda m: m.start())
        for m in found:
            start = max(text.rfind(c, 0, m.start()) for c in ".?!\n") + 1
            if start < at:
                continue
            kept.append(text[at:start])
            at = m.end()
        kept.append(text[at:])
        body = re.sub(r"[ \t]{2,}", " ", "".join(kept)).strip()
        name = str(sym or "").strip().upper() or "this symbol"
        return f"{body} {(EMPTY_DATA_LINE if reads_data else EMPTY_LINE).format(sym=name)}".strip()
    except Exception:                                  # noqa: BLE001
        return text


def _spend(out: Any) -> Dict[str, Any]:
    """The turn's own count of its calls, tokens and cost, from the answer it ended with."""
    return {k: out[k] for k in ("tokens", "cost_usd", "attempts", "model") if isinstance(out, Mapping) and k in out}


def settled(out: Any, decline: Optional[Mapping[str, Any]], trace: Any, chart: Any) -> Any:
    """The turn's answer once a stand-in build was asked for in place of ``decline`` (None: ``out`` as it is)."""
    if decline is None:
        return out
    js = trace.get("js") if isinstance(trace, dict) and isinstance(trace.get("js"), dict) else {}
    built = isinstance(out, Mapping) and bool(out.get("ok")) and isinstance(out.get("script"), Mapping)
    if not built:
        js["declined"] = True
        if isinstance(out, Mapping) and out.get("gate") == decline.get("gate"):
            js["stand_in"] = "declined"                # the writer's second, considered decline stands
            return out
        js["stand_in"] = "failed"
        return {**decline, **_spend(out)}
    seen = drew(out.get("verified"), trace.get("run_record") if isinstance(trace, dict) else None)
    if seen == "drawn":
        js["stand_in"] = "built"
        return out
    # the build is not the answer: what its run recorded says nothing about the words the member reads
    if isinstance(trace, dict):
        trace.pop("run_record", None)
    js["declined"] = True
    if seen == "nothing":
        js["stand_in"] = "empty"
        sym = chart.get("sym") if isinstance(chart, Mapping) else None
        return {**decline, **_spend(out),
                "reason": without_offer(decline.get("reason"), sym, bool(out["script"].get("data")))}
    js["stand_in"] = "unchecked"
    return {**decline, **_spend(out)}


def settles(turn: Callable[..., Any]) -> Callable[..., Any]:
    """`script_js_conversation.js_turn`, answered through `settled`. A failure here answers as the turn did."""
    @functools.wraps(turn)
    def run(message: Any, **kw: Any) -> Any:
        if kw.get("trace") is None:
            kw["trace"] = {}
        box: Dict[str, Any] = {}
        token = _TURN.set(box)
        try:
            out = turn(message, **kw)
        finally:
            _TURN.reset(token)
        try:
            return settled(out, box.get("decline"), kw["trace"], kw.get("chart"))
        except Exception:                              # noqa: BLE001 -- NEVER raises out
            logger.exception("[converse:js] the stand-in turn could not be settled")
            return box.get("decline") or out
    return run
