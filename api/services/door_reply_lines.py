"""(2026-12-23, low-pass study class 2) AT MOST ONE PLAIN DOOR LINE PER TURN, AND ONLY ONE THAT CHANGES WHAT THE MEMBER DOES.

The self-check stage of both script lanes adds UCT's own sentences after the writer's reply: a count of how often each
mark fired, the newest date of each, a results table's numbers, a finding, a "could not test" line, where the data
starts, what the engine did not reproduce, a difference from the member's picture, a look offer ("A choice for you").
On 111 saved low and mid passing rig replies, 56 carried one or more such lines; the replies that scored highest
carried none, and the graders' commonest note on these lines was that they read as machine text that tells the member
nothing they act on.

`composed` is the one step where those lines are put together (`script_js_conversation.js_turn` and
`script_conversation`'s script turn call it after the self-check stage). Every line of that stage is of one kind:

* ``MUST``: a fact the member cannot use the build without: the chart cannot draw it, a part is not reproduced, where
  the data starts or that the symbol has none of it. NEVER dropped: two or more are JOINED into one sentence.
* ``KNOW``: a fact the member needs to trust or use what is on screen, ranked (`RANKS`): a finding, a part that shows
  nothing, a withheld value, a difference from their picture, history the chart cuts, where to look, a test that could
  not be made. A FINDING (what the build does on this chart: never fires, fires on nearly every bar, a level out of
  view) is NEVER cut: it is said beside the ``MUST`` lines, joined with them into one sentence, and a finding the check
  holds as advice (`FINDING_ADVICE`) is a finding, never an offer. Else the first by rank is said, and only when no
  ``MUST`` line stands.
* ``ROUTINE``: a confirmation that nothing is wrong (how often a mark fired, the newest date of a mark the chart shows,
  what a results table reads). NEVER said in the reply: the chart shows the marks and the table, and the run's whole
  line still rides on the answer as ``verified.line`` (`door_self_verify.public_facts`).
* ``OFFER``: an offer about the look. Said only when nothing of the kinds above is said and the writer's reply makes no
  closing offer of its own (one offer per reply).

The line said is in plain words: no code-style backticks around a name, and a count sentence keeps only its clauses
that are the point (a mark that has not fired), under `MAX_CHARS` where its clauses allow. Its opening is the one its
producer wrote, so `reply_claims.DOOR_LINE` still knows it as UCT's own words; a finding opens "UCT's check" and says no
bar count of the check's own run (`finding_plain`). A sentence this module does not know is kept as it was, outside the
budget: a fact is never hidden because its kind is unknown. Only the stage's own lines are in scope: the writer's
sentences are never moved, cut or reworded here.

Trace (closed names only, never the words): ``door_lines_cut`` (kinds of the lines left out of the reply),
``door_line_said`` (the kind said). Kill switch: ``DOOR_ONE_LINE=off`` keeps every line as before. Never raises.
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

ENV = "DOOR_ONE_LINE"
#: the most characters a said KNOW line is shortened to, where its clauses allow it
MAX_CHARS = 160

MUST, KNOW, ROUTINE, OFFER, UNKNOWN = "must", "know", "routine", "offer", "unknown"
#: ⭐ THE PRIORITY OF A KNOW LINE (lower first), written once: what the member needs most to use what they see
RANKS = ("finding", "silent", "withheld", "picture", "cut", "where", "untested")

#: the opening of a count sentence (`door_self_verify._checked_on`): "On the last 1500 daily bars, ending 11 Dec, "
_COUNT_LEAD = re.compile(r"^(On the last \d[\d,]* \S+(?: \S+)? bars, (?:ending \d{1,2} [A-Z][a-z]{2}, )?)(.*)$", re.S)
_NOT_FIRED = re.compile(r"\b(?:has not fired|never showed|did nothing|did not fire)\b")
_TICKS = re.compile(r"`([^`\n]{1,80})`")


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def _sentences(text: Any) -> List[str]:
    from api.services import reply_voice
    return [s.strip() for s in reply_voice.sentences(text) if s.strip()]


#: ⭐⭐ (2026-12-23, rig drive of this module, ask N041: the member's own 9 million share level held on nearly every bar of
#: the chart, the check said so under "A choice for you:", and the writer's closing offer then cut it as a second offer)
#: A FINDING SAID UNDER THE LOOK OFFER'S OPENING IS A FINDING. The check holds these as advice (`Verdict.advice`) only so
#: no repair rewrites the member's number or level; what they say is what the build does on this chart.
FINDING_ADVICE = ("level-every-bar", "level-off-view")
#: the same, read off the text alone (a saved reply, or a turn whose verdict is not at hand): the producers' own words
_FINDING_ADVICE_RX = re.compile(r"\bnearly every bar\b|\bso it is off the chart\b")


def kind_of(sentence: str, must_said: Sequence[str] = (), found_said: Sequence[str] = ()) -> Tuple[str, str]:
    """``(kind, rank)`` of one sentence the self-check stage wrote, by its producer's own opening (rank '' unless KNOW).
    ``must_said``: the member sentences of the verdict's findings the chart cannot draw past (`door_self_verify`);
    ``found_said``: those of its advice that is a finding (`FINDING_ADVICE`)."""
    s = sentence.strip()
    if s.startswith("A choice for you:"):
        if any(m and m in s for m in found_said) or _FINDING_ADVICE_RX.search(s):
            return KNOW, "finding"
        return OFFER, ""
    if s.startswith("Not reproduced on this chart:") or s.startswith("UCT's data for this starts"):
        return MUST, ""
    if s.startswith("I couldn't test this one on your chart's bars"):
        # (`door_reply_facts.NONE_LINE`) the symbol has none of what it reads: a data limit, never dropped
        return (MUST, "") if "stays empty on this chart" in s else (KNOW, "untested")
    if s.startswith("UCT's check"):
        if any(m and m in s for m in must_said):
            return MUST, ""
        if s.startswith(("UCT's check did not test", "UCT's check ran this on sample bars", "UCT's check ran this on your chart's bars with sample")):
            return KNOW, "untested"
        if s.startswith(("UCT's check turned on", "UCT's check filled in", "UCT's check: this alert will not fire")):
            return KNOW, "where"
        if s.startswith("UCT's check: since"):
            return KNOW, "cut"                         # (`door_chart_depth.HELD_SAID`) silenced by long-ago history
        if s.startswith("UCT's check on") or _NOT_FIRED.search(s):
            return KNOW, "finding" if s.startswith("UCT's check on") else "silent"
        return KNOW, "where"
    if s.startswith("On the newest bar,") or s.startswith("On this chart, at its default settings,"):
        return KNOW, "withheld"                       # a blank cell; a table that mostly reads n/a
    if s.startswith("On the chart: the table gives"):
        return ROUTINE, ""                             # the chart's own table reads its numbers
    if re.match(r"(?:The alert conditions?|That alert is|Both alerts are|Those alerts are)\b", s):
        return KNOW, "where"
    if s.startswith(("Your picture", "Against your picture", "This change also altered", "This change also removed")):
        return KNOW, "picture" if "picture" in s.split(":", 1)[0] else "silent"
    lead = _COUNT_LEAD.match(s)
    if lead:
        body = lead.group(2)
        if "than the chart keeps" in body:
            return KNOW, "cut"
        if body.startswith("from this change:") or "never showed" in body:
            return KNOW, "silent"
        if "scroll back" in body:
            return KNOW, "where"
        if "has not fired" in body:
            return KNOW, "silent"
        return ROUTINE, ""                             # fired counts, the newest date, the table reads
    return UNKNOWN, ""


def plain(line: str) -> str:
    """``line`` in the member's words: names without code-style backticks, and a count sentence cut to its clauses
    that are the point (a mark that has not fired), then to `MAX_CHARS` where its clauses allow."""
    text = _TICKS.sub(r"\1", line.strip())
    lead = _COUNT_LEAD.match(text)
    if not lead or "scroll back" in text or "than the chart keeps" in text:
        return text
    body = lead.group(2).rstrip(".").strip()
    clauses = [c.strip() for c in body.split("; ") if c.strip()]
    point = [c for c in clauses if _NOT_FIRED.search(c)] or clauses
    while len(point) > 1 and len(lead.group(1)) + len("; ".join(point)) + 1 > MAX_CHARS:
        point = point[:-1]
    return lead.group(1) + "; ".join(point) + "."


#: the opening of the check's finding line (`door_self_verify.off_line`): "UCT's check on 1500 AAPL daily bars:"
_CHECK_WINDOW = re.compile(r"^UCT's check on \d[\d,]* (\S+) (.+?) bars:")
#: "marks 260 bars, nearly every bar" / "fires on 241 of 241 bars, nearly every bar": the check's own bar count
_EVERY_BAR_COUNT = re.compile(r"\b(marks|fires on) \d[\d,]*(?: of \d[\d,]*)? bars, nearly every bar\b")
#: "... (184.2 to 236.9), so it is off the chart": the bars' range in view, in the check's own numbers
_VIEW_RANGE = re.compile(r" \([-\d.,eE+]+ to [-\d.,eE+]+\)(?=, so it is off the chart)")
_ADVICE_LEAD = "A choice for you: "


def finding_plain(line: str) -> str:
    """A finding in the member's words: under UCT's own opening ("UCT's check"), never "A choice for you" (no choice is
    offered: it says what the build does), with no bar count of the check's own run window and no backticks."""
    text = _TICKS.sub(r"\1", str(line).strip())
    if text.startswith(_ADVICE_LEAD):
        text = "UCT's check: " + text[len(_ADVICE_LEAD):]
    text = _CHECK_WINDOW.sub(r"UCT's check on the \1 \2 chart:", text)
    text = _EVERY_BAR_COUNT.sub(r"\1 nearly every bar", text)
    text = text.replace(" you named on nearly every bar;", " you named on almost all of them;")
    text = text.replace("a level further up would mark fewer", "a higher level would mark fewer")
    text = text.replace("a level further down would mark fewer", "a lower level would mark fewer")
    return _VIEW_RANGE.sub("", text)


def joined(lines: Sequence[str]) -> str:
    """Two or more must-say facts as ONE sentence: each kept whole, after the first with its opening in lower case
    unless that opening is a name ("UCT's"). A second "UCT's check:" after a first line of the check drops its opening."""
    parts = [ln.strip().rstrip(".") for ln in lines if ln and ln.strip()]
    if not parts:
        return ""
    out = [parts[0]]
    for p in parts[1:]:
        if parts[0].startswith("UCT's check") and p.startswith("UCT's check: "):
            out.append(p[len("UCT's check: "):])           # (what follows is a name or a fact, as its producer cased it)
            continue
        out.append(p[0].lower() + p[1:] if len(p) > 1 and p[1].islower() else p)
    return "; ".join(out) + "."


def candidates(lines: Sequence[Tuple[str, Any]], must_said: Sequence[str] = (),
               found_said: Sequence[str] = ()) -> List[Dict[str, Any]]:
    """Each line of the self-check stage as ``{text, kind, rank, at}``. ``lines``: ``(producer, text)``; the
    producers ``check`` and ``dropped`` write several sentences of different kinds and are read sentence by sentence;
    every other is one fact of a known kind (`PRODUCER_KINDS`)."""
    out: List[Dict[str, Any]] = []
    for producer, text in lines:
        if not isinstance(text, str) or not text.strip():
            continue
        fixed = PRODUCER_KINDS.get(producer)
        pieces = [(text.strip(), fixed)] if fixed else [(s, kind_of(s, must_said, found_said)) for s in _sentences(text)]
        for piece, (kind, rank) in pieces:
            out.append({"text": piece, "kind": kind, "rank": rank, "at": len(out)})
    return out


#: the producers whose text is one fact of one kind
PRODUCER_KINDS = {"data": (MUST, ""), "moved": (KNOW, "silent"), "blanks": (KNOW, "withheld"),
                  "picture": (KNOW, "picture")}


def choose(cands: Sequence[Mapping[str, Any]], writer_offers: bool) -> Tuple[List[str], List[Mapping[str, Any]]]:
    """(the lines said, in order; the candidates left out). The rules, in order:
    1. every MUST line and every finding (a KNOW line of rank ``finding``) is said, in plain words, joined into one
       sentence when there are two or more: a finding says what the build does on this chart, and is never cut;
    2. else the first KNOW line by `RANKS` (then by place) is said, in plain words; the other KNOW lines are left out;
    3. ROUTINE lines are never said;
    4. one OFFER, only when nothing above is said and the writer's reply makes no closing offer;
    5. an UNKNOWN sentence is kept as written."""
    must = [c for c in cands if c["kind"] == MUST or (c["kind"] == KNOW and c["rank"] == "finding")]
    know = sorted((c for c in cands if c["kind"] == KNOW), key=lambda c: (RANKS.index(c["rank"]), c["at"]))
    offers = [c for c in cands if c["kind"] == OFFER]
    kept: List[Mapping[str, Any]] = []
    said: List[str] = []
    if must:
        said.append(joined([finding_plain(c["text"]) for c in must]))
        kept += must
    elif know:
        said.append(plain(know[0]["text"]))
        kept.append(know[0])
    elif offers and not writer_offers:
        said.append(_TICKS.sub(r"\1", offers[0]["text"]))
        kept.append(offers[0])
    for c in cands:
        if c["kind"] == UNKNOWN:
            said.append(c["text"])
            kept.append(c)
    left = [c for c in cands if c not in kept]
    return said, left


def _without(text: str, piece: str) -> str:
    at = text.rfind(piece)
    if at < 0:
        return text
    return text[:at].rstrip() + " " + text[at + len(piece):].lstrip()


def composed(said: Any, before: Any, lines: Sequence[Tuple[str, Any]], cap: int, verdict: Any = None,
             trace: Optional[Dict[str, Any]] = None) -> str:
    """``said`` with the self-check stage's lines (``lines``: ``(producer, text)``, each added to ``before``, the reply
    as it stood before that stage) put together by `choose`, placed before the writer's closing offer. ``cap``: the
    lane's reply limit (`reply_voice.with_line`). Off, or on any error: ``said`` as it is."""
    text = str(said or "")
    if not on():
        return text
    try:
        from api.services import reply_voice
        prior = str(before or "")
        # (only what this stage added: a line the reply already held, or one a later step took out, is not its to move)
        cands = [c for c in candidates(lines, _must_said(verdict), _found_said(verdict))
                 if c["text"] in text and c["text"] not in prior
                 # (2026-12-24) a line the door put FIRST stays first and as written: a build that draws nothing in
                 # view opens with that fact (`door_in_view_repair`), and it is not this stage's to move to the end
                 and not text.startswith(c["text"])]
        if not cands or all(c["kind"] == UNKNOWN for c in cands):
            return text
        out = text
        for c in cands:
            out = _without(out, c["text"])
        out = re.sub(r"[ \t]{2,}", " ", out).strip()
        lines_said, left = choose(cands, writer_offers=bool(reply_voice.closing_offer(prior)))
        for line in lines_said:
            out = reply_voice.with_line(out, line, cap)
        if trace is not None:
            if left:
                trace["door_lines_cut"] = sorted({f"{c['kind']}:{c['rank']}" if c["rank"] else c["kind"] for c in left})
            known = [c for c in cands if c not in left and c["kind"] != UNKNOWN]
            if known:
                trace["door_line_said"] = known[0]["rank"] or known[0]["kind"]
        return out
    except Exception:                                  # noqa: BLE001 -- the reply as the stage wrote it
        return text


def _must_said(verdict: Any) -> List[str]:
    """The member sentences of the verdict's findings the chart cannot draw past (a refusal, an error, drawings lost)."""
    try:
        from api.services import door_self_verify as dsv
        return [dsv.member_sentence(f) for f in getattr(verdict, "findings", None) or []
                if f.code in dsv.CANNOT_DRAW_CODES]
    except Exception:                                  # noqa: BLE001
        return []


def _found_said(verdict: Any) -> List[str]:
    """The member sentences of the verdict's advice that is a finding (`FINDING_ADVICE`)."""
    try:
        from api.services import door_self_verify as dsv
        return [dsv.member_sentence(f) for f in getattr(verdict, "advice", None) or [] if f.code in FINDING_ADVICE]
    except Exception:                                  # noqa: BLE001
        return []


def door_lines_of(reply: Any) -> List[Tuple[str, str]]:
    """(LOCAL measurement, and a rail) every sentence of a shipped reply this module knows as the self-check stage's,
    with its kind. Read off the text alone, so it serves saved replies too."""
    return [(s, kind_of(s)[0]) for s in _sentences(reply) if kind_of(s)[0] != UNKNOWN]
