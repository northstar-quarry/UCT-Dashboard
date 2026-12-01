"""⭐⭐ ONE DATA CATALOGUE FOR EVERY LANE OF THE CREATE INDICATOR DOOR (capability sweep on prod, 2026-12-01).

The sweep found twelve replies saying UCT lacks data it holds: "no shares-outstanding figure" (S189, S201), "no forward
earnings calendar" (S184), "no per-stock RS percentile" (S020), "no open interest" (S194, S287), "the Cboe put/call
ratio is not a symbol this engine serves" (S195), "no 13F data" (S279, S280), "no short-interest feed" (S192), "no
estimate for the upcoming quarter" (S293), "insider filings aren't data this engine can read" (S300). Every one of
those is a read of the formula vocabulary (`formulaDataReads*.json`). The cause: a turn is handed only the reads its
own words point at (`definition_conversation.DATA_READS_PER_TURN`), so a script lane asked for short interest % of
float saw short interest and never saw shares outstanding, and said UCT has none.

Two things here, both DERIVED from the vocabulary (`definition_conversation.formula_data_reads`, itself generated and
railed): never a second list of what UCT holds.

  * ``index(code)``: every read a lane may name, one short line each, for the turn's instructions (the formula, Pine and
    JavaScript lanes all take it). The quarter-by-quarter variants (``-QB1`` .. ``-QB8``, ``-TB*``, ``-YB*``, ``-DB*``)
    are said once as a rule, and the COT positioning family (174 contracts) and the FRED list as a count: the rest are
    named one by one.
  * ``false_claims(text)``: the sentences of a reply that say UCT does not have a series it holds. Each claim phrase
    names the read that proves it false; a phrase whose read leaves the vocabulary stops matching with no edit here
    (``claim_reads`` drops it), and ``tests/test_door_data_catalogue_dec1.py`` holds every phrase to a served read.
    ``corrected(text)`` takes those sentences out and says, in UCT's words, what UCT does hold.
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Mapping, Optional, Tuple

#: A quarter-by-quarter (or report-by-report) variant of a base read: said once, as a rule, never listed.
VARIANT = re.compile(r"-(?:QB|TB|YB|DB)\d+$")
#: Families counted, never listed (too many to name one by one, and each asked for by what it is).
COUNTED_FAMILIES = {"mi_positioning": "COT positioning series (one per futures contract)",
                    "fred": "FRED economic series (by their FRED id)"}
MEANS_MAX = 80
VARIANT_RULE = ("A financial or earnings read ending in -Q0 / -T0 / -Y0 / -D0 is the latest one; -QB1 to -QB8, -TB1 to "
                "-TB8, -YB1 to -YB3 and -DB1 to -DB7 are the ones before it, as UCT knew them on each bar.")

#: ⭐ THE CLAIMS A REPLY MAY NOT MAKE: (what the member reads, a pattern for the words, the read that holds it). A
#: sentence is a false claim when it says UCT, the engine or a script does not have / serve / read the thing and the
#: thing is one of these. ⛔ Only what UCT HOLDS is here: float, a borrow fee, an options chain by strike and analysts'
#: forward growth are not held, and a reply saying so is true.
CLAIMS: Tuple[Tuple[str, str, str], ...] = (
    ("shares outstanding", r"shares?[\s-]+outstanding|share[\s-]+count|outstanding[\s-]+shares", "EV-FSO-Q0"),
    ("open interest", r"open[\s-]+interest", "EV-FOC-D0"),
    ("the Cboe put/call ratio", r"\bcboe\b[^.]{0,30}put[\s/-]*call", "UCTPC"),
    ("the put/call ratio", r"put[\s/-]*call[\s-]+(?:open[\s-]+interest[\s-]+)?ratio|\bpcr\b", "EV-FOR-D0"),
    ("implied volatility", r"implied[\s-]+volatility", "EV-FIV-D0"),
    ("short interest", r"short[\s-]+interest|days[\s-]+to[\s-]+cover", "EV-FSI-D0"),
    ("13F institutional ownership", r"\b13[\s-]?f\b|institutional[\s-]+(?:ownership|holdings?|holders?|owners?)",
     "EV-FHS-D0"),
    ("insider buying and selling (Form 4)",
     r"\binsider[\s-]+(?:buying|selling|purchases?|sales|transactions?|trades?|trading|filings?|ownership|activity)|"
     r"\bform[\s-]+4\b|insider[\s,]+(?:and|or)\s+executive", "EV-FIN-D0"),
    ("the next earnings date", r"earnings[\s-]+(?:calendar|dates?|schedule)|(?:next|upcoming|scheduled|forward)[\s-]+"
     r"earnings[\s-]+(?:dates?|reports?|calendar)", "EV-FND-D0"),
    ("the consensus estimate for the next quarter", r"estimates?\b[^.]{0,40}\b(?:next|upcoming|coming|current)\W+"
     r"(?:\(?\w+\)?\W+)?(?:fiscal\s+)?quarter|(?:next|upcoming)[\s-]+quarter'?s?\s+(?:consensus\s+)?(?:eps\s+)?"
     r"estimates?|next[\s-]+quarter[\s-]+estimates?|consensus[\s-]+(?:eps[\s-]+)?estimates?", "EV-FEN-D0"),
    ("UCT's RS Rating", r"\brs[\s-]+(?:rating|percentile|rank(?:ing)?)|relative[\s-]+strength[\s-]+(?:rating|percentile)",
     "EV-FRR-D0"),
    ("free cash flow", r"free[\s-]+cash[\s-]+flow|\bfcf\b", "EV-FFC-T0"),
    ("analyst ratings and price targets", r"analyst[\s-]+(?:ratings?|price[\s-]+targets?|upgrades?|downgrades?)|"
     r"price[\s-]+targets?", "EV-FPT-D0"),
)

#: The thing is said NOT to be there, just BEFORE its name in the same clause ("no open interest", "has no access to 13F
#: filings") ...
_ABSENT_BEFORE = re.compile(r"\b(?:no|not|never|without|nor|lacks?|lacking)\b|n['’]t\b", re.I)
_BEFORE_CHARS = 50
#: ... or just AFTER it ("the Cboe put/call ratio ... is not a symbol this engine serves", "filings aren't data").
_ABSENT_AFTER = re.compile(r"^[^.;]{0,70}?\b(?:is\s+not|isn['’]t|are\s+not|aren['’]t|is\s+unavailable|are\s+unavailable|"
                           r"not\s+available|not\s+served|cannot\s+be\s+read|can['’]t\s+be\s+read)\b", re.I)
#: A clause ends at a stop, a colon or semicolon, or a "but" (so "no hedge-fund data, but it does read 13F" is not one).
_CLAUSE_END = re.compile(r"[.;:!?]|\bbut\b|\bhowever\b|,\s*(?:so|which|instead|because|while)\b", re.I)
#: What UCT truly does not hold, said beside a name it does: by strike, per trade, the future, one fund, IBD's own.
#: (before the name, in its clause: what kind of the thing is meant; after it: which part of it)
_TRUE_BEFORE = re.compile(r"\bfuture\b|\bplanned\b|\bhedge[\s-]+funds?\b|\bfund['’]s\b|\bibd['’]s\b|\breal[\s-]?time\b|"
                          r"\bper[\s-]+fund\b|\bdealer\b", re.I)
_TRUE_AFTER = re.compile(r"\b(?:by|per)[\s-]+(?:strike|trade|contract)s?\b|\byet\b|\bfund['’]s\b|\bin\s+real[\s-]?time\b",
                         re.I)
_TRUE_AFTER_CHARS = 15
#: ... about UCT, the engine, a script or the data itself (so "bars where no figure exists yet are blank" is not one).
_ABOUT_UCT = re.compile(r"\b(?:uct|engine|here|lane|script|available|serves?|served|holds?|held|have|has|reads?|"
                        r"access|feed|feeds|publish(?:es)?|provides?|data|source)\b", re.I)
#: The join a kept clause ends with ("..., but", "...:", "... —"), taken off before its stop is put back.
_TRAILING_JOIN = re.compile(r"[\s,;:.!?—–-]*(?:\b(?:but|however)\b)?[\s,;:—–-]*$", re.I)
#: A kept clause that says nothing alone: the door's own "This does not: {what}." with its part taken out.
_DANGLING = frozenset({"this does not", "this does not do", "note", "however"})
_SENTENCE = re.compile(r"(?<=[.!?])\s+|\s+[–—-]\s+(?=[A-Z])")


def _clause_start(s: str, at: int) -> int:
    """Where the clause holding position `at` of sentence `s` begins."""
    return max([0] + [e.end() for e in _CLAUSE_END.finditer(s, 0, at)])


def _claims_absence(s: str, m: "re.Match[str]") -> bool:
    """Does sentence `s` say the thing matched at `m` is not there (in its own clause), and not a true absence?"""
    start = max(m.start() - _BEFORE_CHARS, _clause_start(s, m.start()))
    before = s[start:m.start()]
    after = s[m.end():]
    if _TRUE_BEFORE.search(before + m.group(0)) or _TRUE_AFTER.search(s[m.end():m.end() + _TRUE_AFTER_CHARS]):
        return False
    return bool(_ABSENT_BEFORE.search(before) or _ABSENT_AFTER.search(after))


def reads() -> Dict[str, Mapping[str, Any]]:
    """The formula vocabulary, read once by its owner."""
    from api.services import definition_conversation as dc
    return dc.formula_data_reads()


def short_words(words: Any) -> str:
    """A read's words up to its first bracket, at most `MEANS_MAX` characters."""
    text = str(words or "").split(" (")[0].strip()
    return text if len(text) <= MEANS_MAX else text[:MEANS_MAX - 1].rstrip() + "…"


def index(code: Optional[str], vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> Dict[str, Any]:
    """Every read served on a chart of this timeframe code (D, W or M; None: every timeframe), as
    ``{"reads": [{ticker, means}], "counted": [line], "rule": VARIANT_RULE}``."""
    vocabulary = reads() if vocabulary is None else vocabulary
    rows, counted = [], {}
    for ticker, r in sorted(vocabulary.items()):
        if code is not None and code not in (r.get("charts") or ()):
            continue
        family = r.get("family")
        if family in COUNTED_FAMILIES:
            counted[family] = counted.get(family, 0) + 1
            continue
        if VARIANT.search(ticker):
            continue
        rows.append({"ticker": ticker, "means": short_words(r.get("words"))})
    return {"reads": rows, "counted": [f"{n} {COUNTED_FAMILIES[f]}" for f, n in sorted(counted.items())],
            "rule": VARIANT_RULE}


def index_text(code: Optional[str] = None) -> str:
    """The index as one paragraph for a lane's instructions (a constant for a given vocabulary: it is cached with
    them). ``code`` None: every read, whatever chart it is served on (the turn's own notes say what this chart serves)."""
    got = index(code)
    listed = "; ".join(f"{r['ticker']}: {r['means']}" for r in got["reads"])
    more = (" Also " + ", ".join(got["counted"]) + ".") if got["counted"] else ""
    return (f"EVERY UCT DATA SERIES (id: what it is), whether or not a turn lists it for its request: {listed}.{more} "
            f"{got['rule']} Most are served on daily, weekly and monthly charts (below a day, as of the last finished "
            "day). Never say UCT does not have, hold, serve or read one of these: build with it, or say which chart "
            "serves it.")


def claim_reads(vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> List[Tuple[str, "re.Pattern[str]", str]]:
    """The claims whose proving read the vocabulary serves (a read that leaves takes its claim with it)."""
    vocabulary = reads() if vocabulary is None else vocabulary
    return [(what, re.compile(rx, re.I), ticker) for what, rx, ticker in CLAIMS if ticker in vocabulary]


def sentences(text: Any) -> List[str]:
    return [s for s in _SENTENCE.split(str(text or "").strip()) if s.strip()]


def false_claims(text: Any, vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> List[Dict[str, str]]:
    """``[{sentence, what, ticker}]``: each sentence of ``text`` that says UCT lacks a series it holds (once each)."""
    out: List[Dict[str, str]] = []
    claims = claim_reads(vocabulary)
    for s in sentences(text):
        if not _ABOUT_UCT.search(s):
            continue
        hit = next(((what, ticker, m) for what, rx, ticker in claims for m in rx.finditer(s) if _claims_absence(s, m)),
                   None)
        if hit is not None:
            # what stays of the sentence: the clauses before the false one ("Gamma exposure by strike can't be built
            # here" stays; "this engine reads no ... open interest" goes)
            keep = _TRAILING_JOIN.sub("", s[:_clause_start(s, hit[2].start())]).strip()
            keep = "" if keep.lower() in _DANGLING else keep
            out.append({"sentence": s, "what": hit[0], "ticker": hit[1], "keep": (keep + ".") if keep else ""})
    return out


def held_line(claims: List[Mapping[str, str]], vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> str:
    """UCT's own sentence for what a reply wrongly said it lacks."""
    vocabulary = reads() if vocabulary is None else vocabulary
    seen: List[str] = []
    for c in claims:
        if c["ticker"] not in seen:
            seen.append(c["ticker"])
    said = "; ".join(f"{short_words(vocabulary[t].get('words'))} ({t})" for t in seen if t in vocabulary)
    return f"UCT does hold {said}: a formula or a JavaScript indicator reads it." if said else ""


def corrected(text: Any, vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> Tuple[str, List[Dict[str, str]]]:
    """``text`` with every false claim taken out and UCT's line added, and the claims found ([] leaves it as it was)."""
    claims = false_claims(text, vocabulary)
    if not claims:
        return str(text or ""), []
    wrong = {c["sentence"]: c["keep"] for c in claims}
    kept = " ".join(wrong.get(s, s).strip() for s in sentences(text) if wrong.get(s, s).strip())
    line = held_line(claims, vocabulary)
    return (kept + " " + line).strip(), claims


def repair_note(claims: List[Mapping[str, str]], vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> str:
    """What a lane's model is told when its answer said UCT lacks a series it holds."""
    vocabulary = reads() if vocabulary is None else vocabulary
    parts = [f"\"{c['sentence'][:160]}\" is false: UCT serves {c['ticker']} ({short_words(vocabulary[c['ticker']].get('words'))})"
             for c in claims if c["ticker"] in vocabulary]
    return ("; ".join(parts) + ". Read it (list it in data: [...] and read it with bar.data), build what the member "
            "asked with it, and never say UCT does not have it.")
