"""A DECLINE THAT OFFERS A SERVED STAND-IN BUILDS IT IN THE SAME TURN, WHEN IT DRAWS ON THIS CHART.

(2026-12-21, rig set d impossible_refuse-D002 "plot gamma exposure by strike as a horizontal histogram", and the same
shape on its sister asks.) When one part of an ask needs data UCT does not serve, the JavaScript writer answered
`unsupported` for the WHOLE ask and closed with "Want me to draw those three levels instead?". Nothing was built: the member
had to press a button and wait for a second turn to get what the first already described. In other samples the same
stand-in was built straight away for a symbol where the series it reads has no value, and the reply said what it draws
over a chart that drew nothing.

Held here, for a NEW ask on the JavaScript lane only:

0. (2026-12-22, the rig drive of this module: the same decline went from 8 s to 25-33 s where the door did not hold the
   stand-in's data, and two first-call stand-ins shipped drawing nothing) BEFORE any second call the door decides, from
   what it already holds, whether the stand-in can draw on this chart (`standing`): the series the decline's reply names
   are read in the symbol's own document by the self-check's rules (`door_chart_reads.column`: held with values, the
   symbol's own none, or not supplied). Only "held with values" goes on to step 1. A true none answers at once with the
   offer cut and the plain fact (`NO_DATA_LINE`); anything else answers at once with the decline as written. And a
   stand-in the writer builds on its FIRST call, all of whose reads are the symbol's own none and whose run drew nothing,
   is answered as a decline that says so (`empty_build`): one call, nothing empty on the chart.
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
#: what replaces the offer of a stand-in whose named series the symbol's document answers with nothing ({what}: the
#: reads' own names). Said with no second call: the build would be an empty chart
NO_DATA_LINE = ("For {sym}, though, UCT holds no value of {what} right now, so drawing that would leave the chart empty.")
#: what a first-call stand-in build is answered with when every series it reads is the symbol's own none and its run on
#: the chart's bars drew nothing ({limit}: the writer's own `not_built` items)
EMPTY_BUILD_LINE = ("This can't be built as asked: {limit}. The closest thing UCT serves is {what}, and it holds none of "
                    "that for {sym} right now, so nothing was added to your chart: it would be empty.")
#: words a read's name opens with that a reply does not repeat ("the current GEX call wall" is written "the call wall")
_NAME_LEAD = ("the", "latest", "daily", "current")
_NAME_TAIL = ("level", "strike")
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


def _tokens(text: Any) -> list:
    return re.findall(r"[a-z0-9]+", str(text or "").lower())


def _name_of(words: Any) -> str:
    """A read's own name: its words up to the first bracket ("the current GEX call wall")."""
    return str(words or "").split(" (")[0].strip()


@functools.lru_cache(maxsize=1)
def _names() -> Dict[str, Any]:
    """``{ticker: (name, [token runs a reply may write it as])}`` for every latest-value read of the symbol's own document
    that the self-check answers (`door_chart_reads.read_of`). A run is the name without its opening words (`_NAME_LEAD`)
    and its ", as recorded"; "GEX" may be left off and so may a closing "level" / "strike", while two words remain."""
    from api.services import data_catalogue
    from api.services import door_chart_reads as der
    out: Dict[str, Any] = {}
    for ticker, read in data_catalogue.reads().items():
        if not str(ticker).endswith("-D0") or not der.read_of(ticker):
            continue
        name = _name_of(read.get("words"))
        core = _tokens(name.split(", as recorded")[0])
        while core and core[0] in _NAME_LEAD:
            core = core[1:]
        runs = {tuple(core)}
        if core[:1] == ["gex"]:
            runs.add(tuple(core[1:]))
        runs |= {r[:-1] for r in list(runs) if r[-1:] and r[-1] in _NAME_TAIL}
        runs = {r for r in runs if len(r) >= 2}
        if runs:
            out[str(ticker)] = (name, sorted(runs, key=len, reverse=True))
    return out


def named(reply: Any) -> Dict[str, str]:
    """``{ticker: name}`` of the document reads this reply writes by name ("the call wall, the put wall and the zero gamma
    level" names the current and the recorded GEX levels). {} when it names none. Never raises."""
    try:
        words = _tokens(reply)
        found: Dict[str, str] = {}
        for ticker, (name, runs) in _names().items():
            for run in runs:
                n = len(run)
                if any(tuple(words[i:i + n]) == run for i in range(len(words) - n + 1)):
                    found[ticker] = name
                    break
        return found
    except Exception:                                  # noqa: BLE001 -- a name we could not read is no name
        return {}


def _document(sym: str) -> Any:
    """The symbol's document, waited for only while it is on its way (the self-check's own wait: `door_selfcheck_data`)."""
    import time
    from api.services import ast_data_supply as ads
    from api.services import door_selfcheck_data as dsd
    ends = time.monotonic() + dsd.DATA_WAIT_S
    doc = ads.financial_document(sym)
    while isinstance(doc, Mapping) and doc.get("state") == "pending" and time.monotonic() < ends:
        time.sleep(dsd.DATA_WAIT_STEP_S)
        doc = ads.financial_document(sym)
    return doc


def states(tickers: Any, chart: Any) -> Dict[str, str]:
    """``{ticker: "held" | "none" | "unknown"}`` on this chart, by the self-check's own reading of the symbol's document
    (`door_chart_reads.column`): "held" has a value on a bar of the member's daily window; "none" is the symbol's own
    none (`HeldNone`); "unknown" is everything else (not supplied, another timeframe, no bars, held with no value in the
    window, a read this module does not answer). No model call. Never raises (all "unknown")."""
    out = {str(t): "unknown" for t in tickers}
    try:
        from api.services import door_chart_reads as der
        from api.services import door_self_verify as dsv
        where = dsv.chart_of(chart)
        if not out or where is None or where[1] != "D":
            return out
        sym = where[0]
        bars = dsv.read_bars(sym, "D")
        if not bars:
            return out
        doc = _document(sym)
        for t in out:
            read = der.read_of(t)
            if not read:
                continue
            try:
                col = der.column(read, bars, doc, sym)
            except der.NotSupplied:
                continue
            if isinstance(col, der.HeldNone):
                out[t] = "none"
            elif any(isinstance(v, (int, float)) and not isinstance(v, bool) for v in col):
                out[t] = "held"
        return out
    except Exception:                                  # noqa: BLE001 -- unreadable: nothing is known
        return {t: "unknown" for t in out}


def standing(reply: Any, chart: Any) -> tuple:
    """``(state, names)`` of the stand-in a decline offers, on this chart: "held" when a series its reply names has
    values in the member's window; "none" when none has and at least one is the symbol's own none (``names``: those
    reads' names, for `NO_DATA_LINE`); "unknown" when the reply names no document read or nothing settles it."""
    reads = named(reply)
    if not reads:
        return "unknown", []
    seen = states(reads, chart)
    if "held" in seen.values():
        return "held", []
    none = [reads[t] for t in reads if seen.get(t) == "none"]
    return ("none", none) if none else ("unknown", [])


def _listed(names: Any) -> str:
    names = list(dict.fromkeys(names))
    return names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"


def _symbol(chart: Any) -> str:
    sym = chart.get("sym") if isinstance(chart, Mapping) else None
    return str(sym or "").strip().upper() or "this symbol"


def decided(decline: Any, reply: Any, chart: Any, new_ask: bool, room: bool, note: Optional[Dict[str, Any]] = None) -> Any:
    """What a decline is answered with: None when it is sent back ONCE to be built (`REPAIR`; the decline is kept for
    the turn's end, `settled`), else the decline to answer NOW. That is the decline as written, except where its reply
    offers a stand-in whose named series are the symbol's own none: then the offer is cut and `NO_DATA_LINE` says why.
    It is sent back only for a new ask, inside a turn `settles` opened, switched on, once, whose reply offers a build of
    a series held with values on this chart (`standing`), and with ``room`` for the call. ``note``: the lane's trace."""
    turn = _TURN.get()
    if (turn is None or turn.get("decline") is not None or not new_ask or not enabled()
            or not isinstance(decline, Mapping) or not offers(reply)):
        return decline
    state, names = standing(reply, chart)
    if isinstance(note, dict):
        note["stand_in_data"] = state
    if state == "none":
        said = f"{_without_offers(reply)} {NO_DATA_LINE.format(what=_listed(names), sym=_symbol(chart))}".strip()
        return {**decline, "reason": said}
    if state != "held" or not room:
        return decline
    turn["decline"] = dict(decline)
    return None


def empty_build(answer: Any, source: Any, chart: Any, check: Callable[[], Any], new_ask: bool) -> Optional[str]:
    """What a stand-in the writer built on its FIRST call is answered with in place of the build (`EMPTY_BUILD_LINE`),
    or None (the build ships). Only when ALL of this holds: a new ask, switched on, not this module's own second call;
    the writer itself named a part it could not build (`not_built`); the program declares data reads and EVERY one is
    the symbol's own none on this chart (`states`); and its run on the chart's bars drew nothing (`drew`). Never raises."""
    try:
        if not new_ask or not enabled() or _TURN.get() is None or asked():
            return None
        from api.services import data_catalogue
        from api.services import door_self_verify as dsv
        from api.services import reply_voice
        from api.services import script_conversation as sc
        from api.services import script_js_conversation as sjs
        left_out = [p for p in (reply_voice.not_included_item(x) for x in sc.not_built_of(answer)) if p]
        reads = sjs.declared_data(source) if isinstance(source, str) else []
        if not left_out or not reads or set(states(reads, chart).values()) != {"none"}:
            return None
        verdict = check()
        if drew(dsv.public_facts(verdict), getattr(verdict, "record", None)) != "nothing":
            return None
        catalogue = data_catalogue.reads()
        names = [_name_of((catalogue.get(t) or {}).get("words")) or t for t in reads]
        return EMPTY_BUILD_LINE.format(limit="; ".join(left_out), what=_listed(names), sym=_symbol(chart))
    except Exception:                                  # noqa: BLE001 -- unreadable: the build ships as it would have
        return None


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


def _without_offers(reply: Any) -> str:
    """The reply with each offer to build cut, the whole sentence. Never raises (as written)."""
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
        return re.sub(r"[ \t]{2,}", " ", "".join(kept)).strip()
    except Exception:                                  # noqa: BLE001
        return text.strip()


def without_offer(reply: Any, sym: Any, reads_data: bool = False) -> str:
    """The decline with each offer to build cut (the whole sentence) and `EMPTY_LINE` after it (`EMPTY_DATA_LINE` when
    the stand-in ``reads_data``). Never raises."""
    name = str(sym or "").strip().upper() or "this symbol"
    return f"{_without_offers(reply)} {(EMPTY_DATA_LINE if reads_data else EMPTY_LINE).format(sym=name)}".strip()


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
