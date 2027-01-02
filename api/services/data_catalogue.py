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

import functools
import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Tuple

from api.services import claim_about_build

#: A quarter-by-quarter (or report-by-report) variant of a base read: said once, as a rule, never listed.
VARIANT = re.compile(r"-(?:QB|TB|YB|DB)\d+$")
#: Families counted, never listed (too many to name one by one, and each asked for by what it is).
COUNTED_FAMILIES = {"mi_positioning": "COT positioning series (one per futures contract)",
                    "fred": "FRED economic series (by their FRED id)",
                    # ⭐⭐ (lane D2, 2026-12-01) the econ registry's series a member sees under Economic (PIT class V/U)
                    "econ": "UCT economic series (ECON:<SYMBOL>, as listed under Add indicator > Economic)",
                    "econ_fred": ("economic series members see under Economic, read from FRED's vintages "
                                  "(FRED:<ID>)"),
                    # ⭐⭐ (lane D2, 2026-12-01) the Breadth Library's US / NYSE / Nasdaq identities (US:A50 ...)
                    "breadth_library": "breadth series over US, NYSE and Nasdaq (<UNIVERSE>:<CODE>, e.g. US:A50)"}
MEANS_MAX = 80
#: ⭐⭐ (2026-12-03, frontier F023) A READ MEASURES ITS OWN WINDOW. "Shade the month when it has been up in at least 7 of
#: the last 10 years" was built on the seasonality up percent (the share of EVERY past year UCT holds), held to 70: a
#: different number whenever the older years disagree with the last ten. The catalogue says what each read measures;
#: this says that a window the member names, and the read does not, is built from the bars.
WINDOW_RULE = ("A READ MEASURES ITS OWN WINDOW: each series here is what its words say over the window its words give "
               "(\"past years\" is every past year UCT holds). When the member names a window the read does not measure "
               "(\"in at least 7 of the last 10 years\", \"over the last 3 years\", \"since 2020\"), never stand the read "
               "in for it: a price record is built from the bars over the member's window (a calendar month's record "
               "over the last 10 years is that month in each of those 10 years, from monthly closes); a financial or "
               "earnings figure over the member's periods reads its earlier-period variants (-QB1 to -QB8 the quarters "
               "before the latest, -YB1 to -YB3 the years before it). Say the window in `assumptions`.")
VARIANT_RULE = ("A financial or earnings read ending in -Q0 / -T0 / -Y0 / -D0 is the latest one; -QB1 to -QB8, -TB1 to "
                "-TB8, -YB1 to -YB3 and -DB1 to -DB7 are the ones before it, as UCT knew them on each bar.")

#: ⭐ THE CLAIMS A REPLY MAY NOT MAKE: (what the member reads, a pattern for the words, the read that holds it). A
#: sentence is a false claim when it says UCT, the engine or a script does not have / serve / read the thing and the
#: thing is one of these. ⛔ Only what UCT HOLDS is here: float, a borrow fee and analysts'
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
    # (2026-12-31) what `chart_pictures` holds
    ("trades by members of Congress", r"\bcongress(?:ional|m[ae]n|wom[ae]n)?\b[^.]{0,30}\b(?:trad(?:es?|ing)|buy(?:s|ing)?|sell(?:s|ing)?|"
     r"purchases?|sales|disclosures?|data)\b|\b(?:senators?|politicians?)'?\s+(?:stock\s+)?(?:trad(?:es?|ing)|purchases?|disclosures?)", "EV-FCB-D0"),
    ("revenue by segment", r"\b(?:revenues?|sales)\s+(?:by|per)\s+(?:product|business|region|geograph\w*|segment)s?\b|"
     r"\b(?:business|product|geographic|revenue)\s+segments?\b|\bsegment\s+(?:revenues?|data)\b", "EV-FSG-D0"),
    ("earnings call transcripts", r"\btranscripts?\b", "EV-FCL-D0"),
    ("news headlines", r"\bheadlines?\b", "EV-FHL-D0"),
    ("dark-pool blocks", r"\bdark[\s-]*pool\s+(?:prints?|blocks?|trades?)\b", "EV-FDB-D0"),
    ("options-flow prints", r"\bflow\s+prints?\b|\b(?:options?|call|put)\s+sweeps?\b|\bunusual\s+options\s+activity\b", "EV-FPR-D0"),
    ("the options chain", r"\boptions?\s+chains?\b", "EV-FCH-D0"),
    ("a stock's first trading day", r"\bipo(?:'?s|ed)?\b|\bwent\s+public\b|\b(?:listing|ipo|first\s+trading)\s+(?:date|day)\b", "EV-FID-D0"),
    ("the next earnings date", r"earnings[\s-]+(?:calendar|dates?|schedule)|(?:next|upcoming|scheduled|forward)[\s-]+"
     r"earnings[\s-]+(?:dates?|reports?|calendar)", "EV-FND-D0"),
    ("the consensus estimate for the next quarter", r"estimates?\b[^.]{0,40}\b(?:next|upcoming|coming|current)\W+"
     r"(?:\(?\w+\)?\W+)?(?:fiscal\s+)?quarter|(?:next|upcoming)[\s-]+quarter'?s?\s+(?:consensus\s+)?(?:eps\s+)?"
     r"estimates?|next[\s-]+quarter[\s-]+estimates?|consensus[\s-]+(?:eps[\s-]+)?estimates?", "EV-FEN-D0"),
    ("UCT's RS Rating", r"\brs[\s-]+(?:rating|percentile|rank(?:ing)?)|relative[\s-]+strength[\s-]+(?:rating|percentile)",
     "EV-FRR-D0"),
    ("free cash flow", r"free[\s-]+cash[\s-]+flow|\bfcf\b", "EV-FFC-T0"),
    # ⭐⭐ (2026-12-02, final sweep T211) "derived quarters need quarterly revenue (EV-FRV-Q0) which this chart's list
    # does not serve": it is served (T203 read it)
    # ⭐⭐ (2026-12-02 capability sweep, T211 again) "no per-quarter revenue or cost of goods": a quarter's revenue IS
    # held (only quarterly cost of goods and gross profit are not), however the quarter is said
    ("quarterly revenue", r"quarterly[\s-]+revenues?|revenues?[\s-]+(?:per|by|each|for\s+(?:each|a|one))[\s-]+quarter|"
     r"\b(?:per|each|single|one)[\s-]+quarter(?:['’]s)?[\s-]+(?:of[\s-]+)?revenues?|\bquarter['’]s\s+revenues?|"
     r"\bEV-FRV-Q0\b",
     "EV-FRV-Q0"),
    ("analyst ratings and price targets", r"analyst[\s-]+(?:ratings?|price[\s-]+targets?|upgrades?|downgrades?)|"
     r"price[\s-]+targets?", "EV-FPT-D0"),
    # ⭐⭐ (2026-12-01, D3-A) the screener's per-stock columns, each read on the chart's symbol from the screener history
    # archive (`screener_series.READS`): a reply saying UCT has no IV rank, no beat streak or no forward P/E is false
    ("IV rank and IV percentile", r"\biv[\s-]+(?:rank|percentile)|implied[\s-]+volatility[\s-]+(?:rank|percentile)",
     "SCR:IV_RANK"),
    ("the revenue surprise of each report", r"(?:revenue|sales)[\s-]+(?:surprises?|estimates?)", "EV-FWS-D0"),
    ("the earnings surprise", r"(?:earnings|eps)[\s-]+surprises?", "EV-FWP-D0"),
    ("the earnings beat streak", r"beat[\s-]+streaks?|consecutive[\s-]+(?:earnings[\s-]+)?beats", "SCR:EPS_BEAT_STREAK"),
    ("insider buying clusters", r"insider[\s-]+(?:buying[\s-]+)?clusters?|cluster(?:ed)?[\s-]+insider[\s-]+buy",
     "SCR:INSIDER_CLUSTER_DAYS"),
    ("fund adds (13F fund net adds)", r"fund[\s-]+(?:net[\s-]+)?adds", "SCR:FUND_NET_ADDS"),
    ("a stock's beta", r"\bbeta\b", "SCR:BETA"),
    ("Weinstein stage 2 and stage 4", r"\bstage[\s-]*(?:2|two|4|four)\b", "SCR:STAGE2"),
    ("the forward P/E", r"forward[\s-]+(?:p/?e|price[\s-]+(?:to[\s-]+)?earnings)|\bfwd[\s-]+p/?e\b", "SCR:PE_FWD"),
    ("the PEG ratio", r"\bpeg\b", "SCR:PEG"),
    ("the UCT Composite and the EPS, growth, SMR and A/D ratings", r"uct[\s-]+composite|composite[\s-]+rating|"
     r"(?:eps|smr|growth|accumulation[\s/-]+distribution)[\s-]+rating", "SCR:UCT_COMPOSITE"),
    # ⭐⭐ (lane D2, 2026-12-01) the economic series: UCT's own (ECON:, PIT class V/U) and the agencies' figures it holds
    # only as a latest-revised backfill, read from ALFRED's vintages (FRED:)
    ("the Sahm rule recession indicator", r"\bsahm\b", "FRED:SAHMREALTIME"),
    ("GDP", r"\bgdp\b|gross[\s-]+domestic[\s-]+product", "FRED:GDP"),
    ("nonfarm payrolls", r"non[\s-]?farm[\s-]+payrolls?|\bpayrolls?\b|\bnfp\b|jobs[\s-]+report", "FRED:PAYEMS"),
    ("the PCE price index", r"\bpce\b|personal[\s-]+consumption[\s-]+expenditures?", "FRED:PCEPI"),
    ("the PPI", r"\bppi\b|producer[\s-]+price", "FRED:PPIFIS"),
    ("retail sales", r"retail[\s-]+sales", "FRED:RSAFS"),
    ("JOLTS job openings", r"\bjolts\b|job[\s-]+openings", "FRED:JTSJOL"),
    ("the M2 money supply", r"\bm2\b|money[\s-]+(?:supply|stock)", "FRED:M2SL"),
    ("Treasury yields", r"treasury[\s-]+yields?|yield[\s-]+curve|bond[\s-]+yields?", "ECON:UST10Y"),
    ("the Fed's balance sheet", r"(?:fed(?:eral reserve)?['’]?s?|fed)[\s-]+balance[\s-]+sheet", "ECON:USFEDBAL"),
    ("economic data", r"economic[\s-]+(?:data|series|releases?|indicators?)|macro(?:economic)?[\s-]+data", "ECON:UST10Y"),
)

#: The thing is said NOT to be there, just BEFORE its name in the same clause ("no open interest", "has no access to 13F
#: filings") ...
_ABSENT_BEFORE = re.compile(r"\b(?:no|not|never|without|nor|lacks?|lacking)\b|n['’]t\b", re.I)
_BEFORE_CHARS = 50
#: ... or just AFTER it ("the Cboe put/call ratio ... is not a symbol this engine serves", "filings aren't data").
_ABSENT_AFTER = re.compile(r"^([^.;]{0,70}?)\b(?:is\s+not|isn['’]t|are\s+not|aren['’]t|is\s+unavailable|are\s+unavailable|"
                           r"not\s+available|not\s+served|cannot\s+be\s+read|can['’]t\s+be\s+read|"
                           r"(?:does|do)\s+not\s+serve|(?:doesn|don)['’]t\s+serve)\b", re.I)
#: ⭐⭐ (2026-12-01 re-sweep, S189) THE ABSENCE BINDS TO THE NOUN IT NAMES. "short interest as a percent of float is not
#: available" says FLOAT is absent, not short interest: a qualifier between the name and its "is not" (as a percent of,
#: of, per, by, over, relative to) hands the absence to another noun, so the sentence is no claim.
_AFTER_GAP_QUALIFIER = re.compile(r"\b(?:as\s+an?\s+(?:percent(?:age)?|share|fraction|ratio|multiple)|of|per|by|over|"
                                  r"relative\s+to|divided\s+by|versus|vs\.?|against|for\s+each|from)\b", re.I)
#: Between a "no" and the name it governs, a word that turns the absence onto something else ("no per-fund data, only
#: the aggregate 13F").
_BEFORE_GAP_TURN = re.compile(r"\b(?:only|just|instead|rather|except)\b", re.I)
#: A clause ends at a stop, a colon or semicolon, or a "but" (so "no hedge-fund data, but it does read 13F" is not one).
#: ⭐⭐ (2026-12-02 final sweep T277) A spaced dash ends a clause too: "UCT doesn't serve the Hang Seng Index — this engine
#: has no <held thing>" keeps its first clause (the refusal's why) when the second is cut.
_CLAUSE_END = re.compile(r"[.;:!?]|\s[—–]\s|\bbut\b|\bhowever\b|,\s*(?:so|which|instead|because|while)\b", re.I)
#: The boundaries after which a clause is SUBORDINATE ("..., so <clause>"): taking that clause out leaves a fragment
#: ("..., so."), so such a sentence is never cut (S189): it stays as written and UCT's line is added.
_SUBORDINATE = re.compile(r",\s*(?:so|which|instead|because|while)\s*$", re.I)
#: What UCT truly does not hold, said beside a name it does: by strike, per trade, the future, ONE fund or manager, a
#: NAMED holder, IBD's own (S280: "Renaissance Technologies' 13F holdings", "no per-manager 13F holdings"). Before the
#: name, in its own noun phrase (from the word that negates it on): what kind of the thing is meant ...
_HOLDER = r"(?:fund|manager|holder|account|investor|filer|institution)s?"
#: ⭐⭐ (2026-12-02 final sweep T277 / T287) A MARKET OUTSIDE THE US IS NOT ONE UCT SERVES: "no economic data from Hong
#: Kong", "no foreign economic data", "no non-US index levels" are TRUE, and cutting them took the refusal's only "why"
#: with it (and added UCT's 10-year Treasury line to a Hang Seng request).
_FOREIGN = (r"\bforeign\b|\bnon[\s-]?u\.?s\.?(?=[\s-])|\boverseas\b|\binternational\b|\boffshore\b|"
            r"\b(?:hong\s+kong|chinese|china|japanese|japan|european|europe|eurozone|asian|asia|british|german|"
            r"indian|emerging[\s-]+markets?)\b")
_TRUE_BEFORE = re.compile(
    r"\bfuture\b|\bplanned\b|\bhedge[\s-]+funds?\b|\bibd['’]s\b|\breal[\s-]?time\b|\bdealer\b|"
    r"\b" + _HOLDER + r"['’]s?(?=\s)|\bper[\s-]+" + _HOLDER + r"\b|"
    # (T287) "fund-level 13F data", "mutual fund 13F holdings": one fund's book, not the stock's aggregate
    r"\b" + _HOLDER + r"[\s-]+(?:level|by[\s-]+fund)\b|\bmutual[\s-]+funds?\b|" + _FOREIGN + r"|"
    r"\b(?:single|individual|specific|named|particular)[\s-]+(?:hedge[\s-]+)?" + _HOLDER + r"\b", re.I)
#: ... a named holder's possessive ("Renaissance Technologies' 13F", "Berkshire's"), never UCT's own (case kept) ...
_NAMED_HOLDER = re.compile(r"\b(?!UCT\b)[A-Z][\w&.-]*(?:['’]s|s['’])(?=\s)")
#: ... after it, in the same noun phrase (at most two words on, never across an "or" / "and"): which part of it.
_PART = r"(?:strike|trade|contract|manager|fund|holder|account|filer|investor|institution)s?"
_TRUE_AFTER = re.compile(
    r"^(?:\s+(?!(?:or|and)\b)[\w/()'’-]+){0,2}?\s+(?:"
    r"(?:by|per)[\s-]+(?:a\s+|each\s+|single\s+|individual\s+)?" + _PART + r"\b|"
    r"(?:for|of|from)\s+(?:a|an|any|each|one|individual|specific|named|single|particular)\s+"
    r"(?:single\s+|individual\s+|specific\s+|one\s+|hedge[\s-]+)?" + _PART + r"\b|"
    r"yet\b|fund['’]s\b|in\s+real[\s-]?time\b|(?:from|for|in)\s+(?:outside|beyond)\s+(?:the\s+)?u\.?s\b)", re.I)
#: ⭐⭐ (2026-12-02 final sweep T277 / T287) ... or, right after it, a place OUTSIDE THE US ("economic data from Hong
#: Kong"), or, for a 13F / institutional-holdings claim ONLY, a named FUND or filer ("13F holdings for Fidelity
#: Contrafund"): one fund's book, one foreign market. ⛔ NEVER ANY OTHER NAME (reviews of #3715): a company, an exchange
#: or the US after it is the stock's own data, which UCT holds, so "no short interest data for Tesla", "no implied
#: volatility from Cboe", "no economic data for the United States", "no short interest for Apollo Global Management",
#: "no institutional ownership for Ares Management Corp" stay false claims.
_AFTER_LEAD = r"^(?:\s+(?!(?:or|and)\b)[\w/()'’-]+){0,2}?\s+(?:for|from|of|in|on)\s+(?:the\s+)?"
_FOREIGN_AFTER = re.compile(_AFTER_LEAD + r"(?:" + _FOREIGN + r")", re.I)
#: The claims a named fund or filer makes true: one holder's 13F book is not the stock's aggregate, which UCT holds.
_HOLDINGS_CLAIMS = frozenset({"EV-FHS-D0", "SCR:FUND_NET_ADDS"})
#: The fund or filer: a capitalised name (up to four words between the claim and its "for": "13F institutional ownership
#: data for ...") ending in a WHOLE word Fund / Contrafund or a firm noun, and NOT then a company's own word (Corp, Inc,
#: stock, shares: "Ares Management Corp" is a stock, whose holders UCT holds), a possessive OF a stock word ("Ares
#: Management's shares"; a fund's own possessive, "the Magellan Fund's portfolio", "Third Point Partners' book", is
#: still the fund) or another capitalised word (the name goes on: "Capital One").
_FUND_AFTER = re.compile(
    r"^(?:\s+(?!(?:or|and)\b)[\w/()'’-]+){0,4}?\s+(?:for|of|from|by|in)\s+(?:the\s+)?(?:[A-Z][\w&.'’-]*\s+){0,5}"
    r"(?:(?=[A-Z])\w*(?i:fund)|Capital|Management|Partners|Advisors|Advisers|Investments|LLC|LP)\b"
    r"(?!\s+[A-Z])(?!['’]s?\s+(?i:stock|shares?|options|common)\b)"
    r"(?!\s+(?i:corp(?:oration)?|inc|co|ltd|plc|group|holdings|stock|shares?|options|common)\b)")
#: ... about UCT, the engine, a script or the data itself (so "bars where no figure exists yet are blank" is not one).
_ABOUT_UCT = re.compile(r"\b(?:uct|engine|here|lane|script|available|serves?|served|holds?|held|have|has|reads?|"
                        r"access|feed|feeds|publish(?:es)?|provides?|data|source)\b", re.I)
#: The join a kept clause ends with ("..., but", "...:", "... —"), taken off before its stop is put back.
_TRAILING_JOIN = re.compile(r"[\s,;:.!?—–-]*(?:\b(?:but|however)\b)?[\s,;:—–-]*$", re.I)
#: A kept clause that says nothing alone.
_DANGLING = frozenset({"note", "however"})
#: ⭐⭐ (S280) The door's own "This does not: <what>; <what>." line is NEVER dropped whole: each item is judged alone,
#: a false item goes, and every true item stays under its heading.
#: ⭐⭐ (2026-12-09, communication audit D5) the line reads "Not included: ..." now; "This does not: ..." (a model that
#: still writes it, an older reply) is the same line, read the same way everywhere
_THIS_DOES_NOT_HEAD = re.compile(r"^\s*(?:this\s+does\s+not(?:\s+do)?|not\s+included)\s*:\s*", re.I)
NOT_INCLUDED_HEAD = "Not included:"
_SENTENCE = re.compile(r"(?<=[.!?])\s+|\s+[–—-]\s+(?=[A-Z])")


def _clause_start(s: str, at: int) -> int:
    """Where the clause holding position `at` of sentence `s` begins."""
    return max([0] + [e.end() for e in _CLAUSE_END.finditer(s, 0, at)])


def _claims_absence(s: str, m: "re.Match[str]", holdings: bool = False) -> bool:
    """Does sentence `s` say the thing matched at `m` is not there (the absence bound to THAT noun, in its own clause),
    and not a true absence (one fund's, a named holder's, by strike, the future ...)? `holdings`: the claim is a 13F /
    institutional-holdings one, the only kind a named fund after it makes true."""
    start = max(m.start() - _BEFORE_CHARS, _clause_start(s, m.start()))
    before = s[start:m.start()]
    negs = list(_ABSENT_BEFORE.finditer(before))
    phrase = before[negs[-1].end():] if negs else before[-30:]           # the name's own noun phrase, before it
    if (_TRUE_BEFORE.search(phrase + m.group(0)) or _NAMED_HOLDER.search(phrase)
            or _TRUE_AFTER.search(s[m.end():]) or _FOREIGN_AFTER.search(s[m.end():])
            or (holdings and _FUND_AFTER.search(s[m.end():]))):
        return False
    if negs and not _BEFORE_GAP_TURN.search(phrase):
        return True
    after = _ABSENT_AFTER.search(s[m.end():])
    return bool(after and not _AFTER_GAP_QUALIFIER.search(after.group(1)))


# ⭐⭐ (2026-12-19, dev ask M024) A PART LEFT OUT BY CHOICE IS NOT A CLAIM THAT UCT LACKS ITS DATA. The member asked for
# "the Minervini thing"; the door built the Trend Template's seven rules and, by UCT's house position, not the eighth
# (`trader_terms.json` `trend_template`: "UCT's own RS Rating is added only when you ask for it"). The reply said so,
# the corrector read it as a denial of data UCT holds, and the member read "The RS Rating rule is not included. ...
# UCT does hold the latest daily UCT RS Rating": a reply arguing with itself. "Not included", "not built", "left out",
# "not part of", "not added" (and "no <name> rule") say what the BUILD holds; "UCT has no / does not hold / does not
# serve <name>" says what UCT holds, and stays a false claim, word for word as before.
#: A part of a build, named for the data it reads ("the RS Rating rule").
_BUILD_PART = r"(?:rule|condition|criteri(?:on|a)|filter|check|test|requirement|step)s?"
_PART_AFTER = re.compile(r"^\s+(?:(?:of|at|above|over)\s+\d+%?(?:\s+or\s+(?:more|higher|above))?\s+|[≥>]=?\s*\d+%?\s+)?("
                         + _BUILD_PART + r")\b", re.I)
#: The choice, said after the name in its clause ("... rule is not included", "... was left out") ...
_CHOICE_AFTER = re.compile(
    r"^[^.;:!?]{0,60}?(?:\b(?:is|are|was|were|stays?|been)\s+(?:left\s+out|omitted|skipped)\b|"
    r"\b(?:is|are|was|were)\s+(?:not|never)\s+(?:included|built|added|part\s+of|in\s+this\s+build)\b|"
    r"\b(?:isn|aren|wasn|weren)['’]t\s+(?:included|built|added|part\s+of|in\s+this\s+build)\b)", re.I)
#: ... or before it ("left out the RS Rating rule", "does not include the ...", "I did not add the ...") ...
_CHOICE_BEFORE = re.compile(
    r"\b(?:left\s+out|leav(?:es?|ing)\s+out|omit(?:s|ted|ting)?|skip(?:s|ped|ping)?|exclud(?:es?|ed|ing)|"
    r"(?:does|did|do)\s+not\s+(?:include|add|build)|(?:doesn|didn|don)['’]t\s+(?:include|add|build)|"
    # ⭐ (2026-12-30, "Pullback signals are now skipped when the stock's next scheduled earnings report is 7 days away or
    # less") what stands after when / if / unless is the RULE the build goes by, not a part left out of it
    r"not\s+(?:included|built|added))\b(?:(?!\b(?:when|whenever|if|unless|while|until|where)\b)[^.;:!?]){0,40}$", re.I)
#: ... or around it ("I left the RS Rating rule out").
_LEFT_BEFORE = re.compile(r"\b(?:left|leav(?:es?|ing))\b[^.;:!?]{0,30}$", re.I)
_OUT_AFTER = re.compile(r"^(?:\s+[\w%≥>=-]+){0,4}?\s+out\b", re.I)
#: A word about what UCT HOLDS in the same clause makes it a claim about the data again ("is not included: UCT has no
#: RS Rating data" is judged as before).
_HOLDING = re.compile(r"\b(?:have|has|had|holds?|held|serves?|served|reads?|access|feeds?|available|unavailable|"
                      r"provides?|publish(?:es)?|data|source|exists?|supports?|supported)\b", re.I)
#: The reply already offers to add it (UCT's line is never a second offer) ...
_CHOICE_OFFER = re.compile(r"\b(?:ask(?:s|ed|ing)?|say\s+the\s+word|want|(?:would|if)\s+you(?:['’]d|\s+would)?\s+like|"
                           r"one\s+ask\s+away|on\s+request|(?:can|could|will)\s+(?:be\s+)?(?:add|include)(?:ed)?|"
                           r"I['’]ll\s+(?:add|include))\b", re.I)
#: ... in the sentence after, speaking of it by a pronoun ("Say the word and I'll add it").
_CHOICE_OFFER_NEXT = re.compile(r"\b(?:add|include|build)(?:ed)?\s+(?:it|that|one|them)\b|"
                                r"\b(?:it|that|one|them)\s+(?:added|included|built|back|in)\b", re.I)
#: UCT's line for a part left out by choice whose data UCT holds: what the member can do about it.
CHOICE_LINE = "UCT holds {what}, so {part} can be added: ask for it."
_CHOICE_LINE_SAID = re.compile(r"\bUCT\s+holds\s+[^.]*,\s+so\s+(?:that|those)\s+\w+\s+can\s+be\s+added\b", re.I)


def _left_by_choice(s: str, m: "re.Match[str]") -> Optional[str]:
    """Does sentence `s` say the thing matched at `m` was LEFT OUT of the build (a choice), with no word in its clause
    about what UCT holds? The part's own word ("rule"; "part" when the sentence names none), else None."""
    end = _CLAUSE_END.search(s, m.end())
    before, after = s[_clause_start(s, m.start()):m.start()], s[m.end():end.start() if end else len(s)]
    if _HOLDING.search(before) or _HOLDING.search(after):
        return None
    part = _PART_AFTER.match(after)
    if not (_CHOICE_AFTER.search(after) or _CHOICE_BEFORE.search(before)
            or (_LEFT_BEFORE.search(before) and _OUT_AFTER.match(after))
            or (part and _ABSENT_BEFORE.search(before[-_BEFORE_CHARS:]))            # "no RS Rating rule"
            or claim_about_build.not_among_the_rules(after)):                        # "... is not one of the rules"
        return None
    return re.sub(r"s$", "", part.group(1).lower()) if part and part.group(1).lower() != "criteria" else "part"


def _about_the_build(s: str, m: "re.Match[str]") -> bool:
    """⭐⭐ (2026-12-22) Is the clause holding the thing matched at `m` about how the BUILD works (a number it does not
    cap, the bars where it draws nothing), with no word about what UCT holds (`claim_about_build.how_it_is_built`)?"""
    end = _CLAUSE_END.search(s, m.end())
    before, after = s[_clause_start(s, m.start()):m.start()], s[m.end():end.start() if end else len(s)]
    return claim_about_build.how_it_is_built(before, after, _HOLDING)


def reads() -> Dict[str, Mapping[str, Any]]:
    """The formula vocabulary, read once by its owner."""
    from api.services import definition_conversation as dc
    return dc.formula_data_reads()


@functools.lru_cache(maxsize=1)
def _read_names() -> Tuple[str, ...]:
    """Every read's own name (its words up to the first bracket), lower case, read once."""
    return tuple(str(r.get("words") or "").split(" (")[0].strip().lower() for r in reads().values())


@functools.lru_cache(maxsize=1)
def _bracket_labels() -> frozenset:
    """Every read's name with its first bracket when that bracket is a short LABEL, never a sentence: "high-volume
    closes (52w vol hi)", never "... (uct's own breadth calculation, each session's value ...)"."""
    out = set()
    for r in reads().values():
        m = re.match(r"\s*([^()]+?)\s+\(([^()]{1,24})\)", str(r.get("words") or ""))
        if m and "," not in m.group(2) and "'" not in m.group(2):
            out.add(f"{m.group(1)} ({m.group(2)})".lower())
    return frozenset(out)



@functools.lru_cache(maxsize=1)
def _alternate_names() -> frozenset:
    """⭐⭐ (2026-12-04, capability matrix A1351) every read's other names the catalogue writes: its name with a bracket
    INSIDE it taken out ("Primary Credit (Discount) Rate" -> "primary credit rate") and each name it is "also called"
    ("also called discount rate, primary credit rate, discount window: ..."), 2+ words each."""
    out = set()
    for r in reads().values():
        w = str(r.get("words") or "")
        m = re.match(r"\s*([^()]+?)\s+[(][^()]{1,24}[)]\s*([^(),;:]+?)\s*(?:,|[(]|$)", w)
        if m and m.group(2):
            out.add(re.sub(r"\s+", " ", f"{m.group(1)} {m.group(2)}").strip().lower())
        a = re.search(r"also called\s+([^:;()]+)", w, re.I)
        if a:
            for alias in a.group(1).split(","):
                alias = alias.strip().lower()
                if " " in alias and len(alias) >= 6:
                    out.add(alias)
    return frozenset(out)

_NAME_SEGMENT_BREAK = re.compile(r"\s*·\s*|:\s+|\s+-\s+")


@functools.lru_cache(maxsize=1)
def _name_segments() -> frozenset:
    """Every WHOLE segment of a read's own name: the parts between its separators (`·`, `: `, ` - `), each cut at its
    first comma, a leading "the" dropped ("Aluminum COT · Small Speculators" -> "aluminum cot", "small speculators").
    Never a run of words from inside a sentence ("day average" in "... above their 50-day average, as UCT recorded")."""
    out = set()
    for name in _read_names():
        for seg in _NAME_SEGMENT_BREAK.split(name):
            seg = re.sub(r"^the\s+", "", seg.split(", ")[0].strip())
            if seg:
                out.add(seg)
    return frozenset(out)


@functools.lru_cache(maxsize=1)
def _name_comma_prefixes() -> frozenset:
    """⭐⭐ (2026-12-04, capability matrix A1449) every read's own name cut at each of its commas, past the first:
    "average weekly hours, all private, hours" -> "average weekly hours, all private" and the whole name. A segment
    stops at the first comma, so "All Private" in "Average Weekly Hours, All Private" was read as an unknown indicator
    and the condition after it was lost to a clarify. Held only when the member's words hold the whole prefix."""
    out = set()
    for name in _read_names():
        for seg in _NAME_SEGMENT_BREAK.split(name):
            parts = [x.strip() for x in seg.split(",")]
            for k in range(2, len(parts) + 1):
                prefix = re.sub(r"^the\s+", "", ", ".join(parts[:k]))
                if prefix:
                    out.add(prefix)
    return frozenset(out)


def _plain(text: Any) -> str:
    return re.sub(r"\s+", " ", re.sub(r"\s*·\s*", " · ", str(text or ""))).strip().lower()


# ⭐⭐ (2026-12-05, capability matrix sealed half: 7 false refusals of the unknown-name rule; dev ID075, ID081) WHERE THE
# MEMBER'S WORDS WRITE A CATALOGUE NAME WHOLE, word by word. The unknown-name rule judged a Title-Case RUN, and a run is
# not a name: "Sugar No. 11 COT · Large Speculators If anything is unclear ..." ran the catalogue's "Large Speculators"
# into the next sentence's "If", and "% of Stocks Above two hundred-Day MA over US" wrote the catalogue's 200 as words.
# Neither run matched a name whole, so each was refused as an indicator nobody knows. `name_spans` finds every place a
# name of 2+ words is written whole, numbers written as words read as their digits; the rule takes those words off the
# run's ends (`definition_concierge._named_phrases`), and only what is left can be a name.
_TOKEN = re.compile(r"[a-z0-9%]+")
_UNITS = {w: i for i, w in enumerate("zero one two three four five six seven eight nine ten eleven twelve thirteen "
                                     "fourteen fifteen sixteen seventeen eighteen nineteen".split())}
_TENS = {w: 10 * (i + 2) for i, w in enumerate("twenty thirty forty fifty sixty seventy eighty ninety".split())}


def _number_tokens(tokens: List[Tuple[str, int, int]]) -> List[Tuple[str, int, int]]:
    """``tokens`` with each run of number words ("two hundred", "fifty two") as ONE token of its digits."""
    out: List[Tuple[str, int, int]] = []
    i = 0
    while i < len(tokens):
        w = tokens[i][0]
        if w not in _UNITS and w not in _TENS:
            out.append(tokens[i])
            i += 1
            continue
        total, part, j = 0, 0, i
        while j < len(tokens):
            t = tokens[j][0]
            if t in _UNITS:
                part += _UNITS[t]
            elif t in _TENS:
                part += _TENS[t]
            elif t == "hundred" and j > i:
                part = max(part, 1) * 100
            elif t == "thousand" and j > i:
                total, part = total + max(part, 1) * 1000, 0
            else:
                break
            j += 1
        out.append((str(total + part), tokens[i][1], tokens[j - 1][2]))
        i = j
    return out


def _tokens(text: Any) -> List[Tuple[str, int, int]]:
    """``(token, start, end)`` of ``text``: lower case, hyphens and dots as spaces, number words as digits."""
    s = str(text or "").lower()
    return _number_tokens([(m.group(0), m.start(), m.end()) for m in _TOKEN.finditer(s)])


@functools.lru_cache(maxsize=1)
def _name_token_runs() -> frozenset:
    """Every catalogue name a member may write whole (segments, comma prefixes, alternates, bracket labels, whole names),
    as a tuple of tokens, 2+ tokens each."""
    names = set(_name_segments()) | set(_name_comma_prefixes()) | set(_alternate_names()) | set(_bracket_labels())
    names |= set(_read_names())
    return frozenset(t for t in (tuple(x[0] for x in _tokens(n)) for n in names) if len(t) >= 2)


def name_spans(text: Any) -> List[Tuple[int, int]]:
    """``[(start, end)]`` in ``text`` of every catalogue name (2+ words) it writes whole, number words read as digits.
    Never raises ([])."""
    try:
        toks = _tokens(text)
        runs = _name_token_runs()
        longest = max((len(r) for r in runs), default=0)
        words = [t[0] for t in toks]
        out: List[Tuple[int, int]] = []
        for i in range(len(toks)):
            for n in range(min(longest, len(toks) - i), 1, -1):
                if tuple(words[i:i + n]) in runs:
                    out.append((toks[i][1], toks[i + n - 1][2]))
                    break
        return out
    except Exception:                              # noqa: BLE001 -- a name we could not read is no name
        return []


def holds_name(phrase: Any, text: Any = None) -> bool:
    """⭐⭐ (2026-12-04, capability matrix A0820, local rig) Is ``phrase`` data the catalogue names? "colour the background
    blue when Aluminum COT · Small Speculators is above its 10-bar average" was refused before the build landed: "Small
    Speculators" is Title Case, so the chart door's unknown-name rule read it as an indicator nobody here knows
    (`definition_concierge._named_phrases`), though it is the catalogue's own name for a series UCT serves.

    True when ``phrase`` is a WHOLE segment of a read's own name, or (``text``: the member's words) when it is part of a
    whole segment that the member's words contain ("Soybean Meal" in "Soybean Meal COT · Small Speculators", "Exposure
    Index" in "NAAIM Exposure Index"). Never a run of words from inside a read's sentence that the member did not write
    whole (review of the first cut: "Day Average" from "... above their 50-day average", and "Composite Rating" from
    "the UCT Composite Rating", which is IBD's number when the member names IBD)."""
    p = re.sub(r"^the\s+", "", _plain(phrase))
    if len(p) < 3:
        return False
    segs = _name_segments()
    if p in segs:
        return True
    if text is None:
        return False
    words = _plain(text)
    # ⭐⭐ (2026-12-04, capability matrix A2484) and a name WITH ITS BRACKETED LABEL, written whole: "plot High-Volume
    # Closes (52W Vol Hi)" was refused as an unknown indicator "Vol Hi", the label of UCT's own series UCTHVC
    if p in _alternate_names():
        return True
    for alt in _alternate_names():
        if len(alt) > len(p) and p in alt and re.search(r"(?<![a-z0-9])" + re.escape(alt) + r"(?![a-z0-9])", words):
            return True
    for label in _bracket_labels():
        if p in label and re.search(r"(?<![a-z0-9])" + re.escape(label) + r"(?![a-z0-9])", words):
            return True
    rx = re.compile(r"(?<![a-z0-9])" + re.escape(p) + r"(?![a-z0-9])")
    for prefix in _name_comma_prefixes():
        if len(prefix) > len(p) and rx.search(prefix) and re.search(r"(?<![a-z0-9])" + re.escape(prefix) + r"(?![a-z0-9])", words):
            return True
    for seg in segs:
        if len(seg) > len(p) and rx.search(seg) and re.search(r"(?<![a-z0-9])" + re.escape(seg) + r"(?![a-z0-9])", words):
            return True
    return False


def short_words(words: Any) -> str:
    """A read's words up to its first bracket, at most `MEANS_MAX` characters."""
    text = str(words or "").split(" (")[0].strip()
    return text if len(text) <= MEANS_MAX else text[:MEANS_MAX - 1].rstrip() + "…"


def index(code: Optional[str], vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> Dict[str, Any]:
    """Every read served on a chart of this timeframe code (D, W or M; None: every timeframe), as
    ``{"reads": [{ticker, means}], "counted": [line], "rule": VARIANT_RULE}``."""
    vocabulary = reads() if vocabulary is None else vocabulary
    rows, counted = [], {}
    from api.services.formula_data_reads_uct import RECORDED_FEEDS
    for ticker, r in sorted(vocabulary.items()):
        if code is not None and code not in (r.get("charts") or ()):
            continue
        # ⭐⭐ (2026-12-01, lane D1) a recorded feed whose liveness is asked per turn (UCTPC) is never in this constant
        # list ("never say UCT does not have one of these"): a turn is handed it only while it is being updated
        if ticker in RECORDED_FEEDS:
            continue
        family = r.get("family")
        if family == "breadth_library":
            # ⭐⭐ (lane D2) a Breadth Library read not served right now is never in the list of what UCT holds
            from api.services.formula_data_reads_uct import breadth_refusal
            if breadth_refusal(ticker):
                continue
        if family in COUNTED_FAMILIES:
            counted[family] = counted.get(family, 0) + 1
            continue
        if VARIANT.search(ticker):
            continue
        rows.append({"ticker": ticker, "means": short_words(r.get("words"))})
    return {"reads": rows, "counted": [f"{n} {COUNTED_FAMILIES[f]}" for f, n in sorted(counted.items())],
            "rule": VARIANT_RULE}


#: ⭐⭐ (2026-12-04, frontier F024) A DAYS-SINCE READ COUNTS UP AND RESETS. "Earnings reaction day" was built as
#: EV-FRD-D0 != EV-FRD-D0[1]: calendar days since the report changes on EVERY session, so every bar was marked. The
#: index shows a read's words up to their first bracket, so the reset is said here, for the reads the catalogue derives
#: as days since (`derive: daysSince`), never a list typed here.
#: ⭐⭐ (2026-12-12, blind table test, "How often does this stock fill its earnings gap within 10 days?") three of five builds counted
#: a report where the gap read CHANGED and found 138 gaps where the report dates give 156 to 158.
DAYS_SINCE_RULE = (
    "A DAYS-SINCE READ COUNTS UP AND RESETS: each of {tickers} (and its earlier-report variants) grows on every "
    "session and falls back to a small number on the session each report becomes known (the session after its report "
    "date, or a before-the-open report's own session where the read's words say so). That session is where the read is LOWER than on the bar before (x < x[1]), or, for the first report in "
    "the history, where the read is present, the bar before has none and the read is a few days at most (not na(x) "
    "and na(x[1]) and x <= 4: a weekend or holiday after the report); without that limit a history that starts "
    "mid-quarter marks its first bar. The read changes on EVERY bar, so x != x[1] is true on every bar and never marks "
    "a report. COUNT OR MARK EACH REPORT BY THAT RESET, never by a change in another earnings read (a gap, a surprise, an "
    "EPS figure): two reports in a row can carry the same value, and such a count misses them.")


def days_since_reads(vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> List[str]:
    """The latest-report reads whose catalogue field counts days since an event (``derive: daysSince``), asked of the
    vocabulary's owner (`definition_conversation.days_since_fields`, which reads the catalogue)."""
    vocabulary = reads() if vocabulary is None else vocabulary
    from api.services import definition_conversation as dc
    counters = dc.days_since_fields()
    return sorted(t for t, r in vocabulary.items() if r.get("field") in counters and not VARIANT.search(t))


#: ⭐⭐ (2026-12-08 h2h H12) "from THE LAST earnings" is ONE anchor: the latest report's own read, never a restart at
#: every report (said with the days-since rule whenever the vocabulary serves that read)
LATEST_REPORT_READ = "EV-FRL-D0"
#: ⭐⭐ (2026-12-11, class-slice blind grade event_memory-024: "remember the lowest low since the last earnings report and
#: plot it as a support line" was one line from the latest report only; with the EDGAR past sessions served (#4825), a
#: line read bar by bar restarts at each report, so its history shows every quarter)
LATEST_REPORT_RULE = (
    "ONE REPORT OR EACH: an ANCHORED drawing 'from / at the last (latest, most recent) earnings' (an anchored VWAP, a "
    "level or zone from the report) is anchored on ONE report, the first bar {latest} is known (nothing before it), "
    "never restarted at every report. A running value read bar by bar 'since the last earnings' (the lowest low, the "
    "highest high, the return or the volume since the report) is, on each bar, since the report latest AS OF THAT BAR: "
    "it restarts at EACH report, read from the every-report days-since read (the session where it is lower than the bar "
    "before), so its history shows every quarter; 'each / every earnings' always restarts at each report. The latest report "
    "WITH A CONDITION ('the last earnings that gapped up', 'the last beat') is the newest one that MEETS it: test every "
    "report as it comes and move the anchor only on one that does. A report made "
    "before the open is known on its own session; say which session the anchor sits on.")


def days_since_rule(vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> str:
    """`DAYS_SINCE_RULE` for the vocabulary's days-since reads ("" when it serves none), and `LATEST_REPORT_RULE` when
    the latest report's own read is among them."""
    tickers = days_since_reads(vocabulary)
    if not tickers:
        return ""
    said = DAYS_SINCE_RULE.format(tickers=", ".join(tickers))
    return f"{said} {LATEST_REPORT_RULE.format(latest=LATEST_REPORT_READ)}" if LATEST_REPORT_READ in tickers else said


def index_text(code: Optional[str] = None) -> str:
    """The index as one paragraph for a lane's instructions (a constant for a given vocabulary: it is cached with
    them). ``code`` None: every read, whatever chart it is served on (the turn's own notes say what this chart serves)."""
    got = index(code)
    listed = "; ".join(f"{r['ticker']}: {r['means']}" for r in got["reads"])
    more = (" Also " + ", ".join(got["counted"]) + ".") if got["counted"] else ""
    more += (" " + days_since_rule()) if days_since_reads() else ""     # ⭐⭐ (F024) where a days-since read resets
    return (f"EVERY UCT DATA SERIES (id: what it is), whether or not a turn lists it for its request: {listed}.{more} "
            f"{got['rule']} Most are served on daily, weekly and monthly charts (below a day, as of the last finished "
            "day). Never say UCT does not have, hold, serve or read one of these: build with it, or say which chart "
            "serves it. " + WINDOW_RULE)


def claim_reads(vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> List[Tuple[str, "re.Pattern[str]", str]]:
    """The claims whose proving read the vocabulary serves (a read that leaves takes its claim with it)."""
    vocabulary = reads() if vocabulary is None else vocabulary
    # ⭐⭐ (2026-12-01, lane D1) A RECORDED FEED THAT IS NOT BEING UPDATED IS NOT HELD. "UCT has no Cboe put/call ratio" is
    # TRUE while UCTPC is late by its own rule (`formula_data_reads_uct.stale_feed`): its claim stays in the list with no
    # proving read (ticker None), so the sentence is left as written and no later claim ("the put/call ratio") cuts it
    from api.services.formula_data_reads_uct import stale_feed
    return [(what, re.compile(rx, re.I), None if stale_feed(ticker) else ticker) for what, rx, ticker in CLAIMS
            if ticker in vocabulary]


def sentences(text: Any) -> List[str]:
    return [s for s in _SENTENCE.split(str(text or "").strip()) if s.strip()]


#: ⚰️ (2027-01-02, sfresh-036) a "Not included" line that names a scale or an axis denies the SCALE (the line itself was drawn), and
#: the member was told "UCT does hold the beta". A thing named with the place or the look it was asked in is no claim about data
_PLACED = re.compile(r"^[^;,.]{0,24}?\b(?:on|in|at|with|as)\s+(?:a|an|its|the|their)\b[^;,.]{0,40}\b(?:scales?|axis|axes|panes?|panels?|windows?|"
                     r"corners?|sides?|colou?rs?|fonts?|sizes?|styles?)\b", re.I)


def _first_claim(s: str, claims: List[Tuple[str, "re.Pattern[str]", Optional[str]]]) -> Optional[Tuple[str, str, "re.Match[str]"]]:
    hit = next(((what, ticker, m) for what, rx, ticker in claims for m in rx.finditer(s)
                if _claims_absence(s, m, ticker in _HOLDINGS_CLAIMS)
                # (2026-12-19, dev ask M024) a part left out of the build by choice is no claim about UCT's data
                and _left_by_choice(s, m) is None
                # ⭐⭐ (2026-12-22) nor is what the build does with a number, or where it draws nothing (`claim_about_build`)
                and not _about_the_build(s, m)),
               None)
    # a claim with no proving read (a feed not being updated, `claim_reads`) is a TRUE absence: no claim at all
    return hit if hit is None or hit[1] is not None else None


def false_claims(text: Any, vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> List[Dict[str, Any]]:
    """``[{sentence, what, ticker, keep, cut}]``: each sentence of ``text`` that says UCT lacks a series it holds (once
    each). ``keep`` is what the sentence becomes; ``cut`` False when it is kept AS WRITTEN (taking the false clause out
    would leave a fragment: the member's text stands and UCT's line is added beside it)."""
    out: List[Dict[str, Any]] = []
    claims = claim_reads(vocabulary)
    for s in sentences(text):
        if not _ABOUT_UCT.search(s) and not _THIS_DOES_NOT_HEAD.match(s):
            continue
        head = _THIS_DOES_NOT_HEAD.match(s)
        if head:
            # the door's "This does not: a; b." line: each item alone; a true item is never dropped
            body = s[head.end():].rstrip()
            stop = body[-1] if body[-1:] in ".!?" else "."
            items = [i.strip() for i in body.rstrip(".!? ").split(";") if i.strip()]
            # (2026-12-09, communication audit D5) the heading IS the denial: an item written without its own "no"
            # ("Not included: per-quarter revenue") claims the same absence as one with it, and is judged as one
            hits = [(i, _first_claim(i if _NEGATION.search(i) else "no " + i, claims)) for i in items]
            hits = [(i, None if h is not None and _PLACED.search(h[2].string[h[2].end():]) else h) for i, h in hits]
            false = [(i, h) for i, h in hits if h is not None]
            if not false:
                continue
            true = [i for i, h in hits if h is None]
            keep = (s[:head.end()].rstrip() + " " + "; ".join(true) + stop) if true else ""
            out.append({"sentence": s, "what": false[0][1][0], "ticker": false[0][1][1], "keep": keep, "cut": True})
            continue
        hit = _first_claim(s, claims)
        if hit is None:
            continue
        # what stays of the sentence: the clauses before the false one ("Gamma exposure by strike can't be built
        # here" stays; "this engine reads no ... open interest" goes) ...
        prefix = s[:_clause_start(s, hit[2].start())]
        if _SUBORDINATE.search(prefix):
            # ... unless the false clause hangs off it ("..., so <clause>"): cutting it would garble the sentence,
            # so it is never cut (S189)
            out.append({"sentence": s, "what": hit[0], "ticker": hit[1], "keep": s, "cut": False})
            continue
        keep = _TRAILING_JOIN.sub("", prefix).strip()
        keep = "" if keep.lower() in _DANGLING else keep
        out.append({"sentence": s, "what": hit[0], "ticker": hit[1], "keep": (keep + ".") if keep else "", "cut": True})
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


def left_out_by_choice(text: Any, vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None,
                       reads_used: Any = ()) -> List[Dict[str, Any]]:
    """⭐⭐ (2026-12-19, dev ask M024) ``[{sentence, what, ticker, part, choice}]``: each held series a sentence of
    ``text`` says was left out of the build BY CHOICE (`_left_by_choice`), once each, and only where UCT's line is owed:
    never for a read the build already reads (``reads_used``), a part the reply already offers to add, or a series the
    text also wrongly says UCT lacks (`held_line` answers that one)."""
    whole = str(text or "")
    if _CHOICE_LINE_SAID.search(whole):
        return []
    claims = claim_reads(vocabulary)
    used = {str(t) for t in (reads_used or ())} | {c["ticker"] for c in false_claims(text, vocabulary)}
    said = sentences(whole)
    out: List[Dict[str, Any]] = []
    for i, s in enumerate(said):
        head = _THIS_DOES_NOT_HEAD.match(s)
        # the door's "Not included: a; b." line: each item alone, read as `false_claims` reads it
        items = [s] if not head else [x if _NEGATION.search(x) else "no " + x
                                      for x in s[head.end():].rstrip(".!? ").split(";") if x.strip()]
        for item in items:
            for what, rx, ticker in claims:
                if ticker is None or ticker in used:
                    continue
                part = next((p for p in (_left_by_choice(item, m) for m in rx.finditer(item)) if p), None)
                if part is None:
                    continue
                used.add(ticker)
                after = said[i + 1] if i + 1 < len(said) else ""
                if _CHOICE_OFFER.search(s) or (_CHOICE_OFFER.search(after) and rx.search(after)) \
                        or _CHOICE_OFFER_NEXT.search(after):
                    continue
                out.append({"sentence": s, "what": what, "ticker": ticker, "part": part, "choice": True})
    return out


def choice_line(chosen: List[Mapping[str, Any]], vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> str:
    """UCT's one line for the parts a reply says were left out by choice (`left_out_by_choice`); "" for none."""
    vocabulary = reads() if vocabulary is None else vocabulary
    chosen = [c for c in chosen if c["ticker"] in vocabulary]
    if not chosen:
        return ""
    what = " and ".join(short_words(vocabulary[c["ticker"]].get("words")) for c in chosen)
    return CHOICE_LINE.format(what=what, part="that " + chosen[0]["part"] if len(chosen) == 1 else "those parts")


def corrected(text: Any, vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None,
              reads_used: Any = (), cut: bool = True) -> Tuple[str, List[Dict[str, Any]]]:
    """``text`` with every false claim taken out and UCT's line added, and the claims found ([] leaves it as it was).

    ⭐⭐ (2026-12-01 re-sweep, S189 / S279 / S280) Only a sentence whose absence binds to a held series is touched; a
    sentence that cutting would garble stays as written (UCT's line is added beside it); UCT's line is never added for
    a read the answer already reads (``reads_used``) or that the text already says UCT holds.

    ⭐⭐ (2026-12-03 regression re-check, T287) ``cut=False``: NO SENTENCE IS CUT. Every sentence stays as written and
    UCT's line is added after them. A DECLINE's reason is read so (`definition_conversation.with_held_data_said`): it is
    the member's only account of why nothing was built, and cutting it by its words left "Fund holdings data." as the
    whole why, twice (T277 and T287 before it: each round's narrower exemption missed the next wording). The sentences
    are put back with the separators they were written with (a spaced dash stays a dash)."""
    # ⭐⭐ (2026-12-19, dev ask M024) a part left out of the build by choice is not answered with "UCT does hold it":
    # the sentence stays as written and ONE line says the member can ask for it (`left_out_by_choice`)
    chosen = left_out_by_choice(text, vocabulary, reads_used)
    claims = false_claims(text, vocabulary)
    if not claims and chosen:
        return (str(text or "").strip() + " " + choice_line(chosen, vocabulary)).strip(), chosen
    if not claims:
        return str(text or ""), []
    wrong = {c["sentence"]: c["keep"] for c in claims} if cut else {}
    pieces = re.split("(" + _SENTENCE.pattern + ")", str(text or "").strip())
    out: List[str] = []
    for i in range(0, len(pieces), 2):
        s, sep = pieces[i], (pieces[i + 1] if i + 1 < len(pieces) else "")
        now = wrong.get(s, s).strip()
        if not now:
            continue                               # a sentence cut whole goes with the separator after it
        out.extend([now, sep if now == s.strip() else " "])
    kept = "".join(out).strip()
    used = {str(t) for t in (reads_used or ())}
    said = [c for c in claims if c["ticker"] not in used
            and not re.search(r"UCT does hold[^.]*\(" + re.escape(c["ticker"]) + r"\)", kept)]
    line = held_line(said, vocabulary)
    if chosen:
        return ((kept + " " + line).strip() + " " + choice_line(chosen, vocabulary)).strip(), claims + chosen
    return (kept + " " + line).strip(), claims


def repair_note(claims: List[Mapping[str, str]], vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> str:
    """What a lane's model is told when its answer said UCT lacks a series it holds."""
    vocabulary = reads() if vocabulary is None else vocabulary
    parts = [f"\"{c['sentence'][:160]}\" is false: UCT serves {c['ticker']} ({short_words(vocabulary[c['ticker']].get('words'))})"
             for c in claims if c["ticker"] in vocabulary]
    return ("; ".join(parts) + ". Read it (list it in data: [...] and read it with bar.data), build what the member "
            "asked with it, and never say UCT does not have it." + claim_about_build.short_history_rule())



# ── markets UCT serves no bars for (2026-12-01, capability sweep S270 / S271) ────────────────────────────────────────
#: A currency pair, written as one word or with a slash ("EURUSD", "EUR/USD"): no US listing is six letters.
_CURRENCIES = ("USD", "EUR", "GBP", "JPY", "CHF", "AUD", "CAD", "NZD", "CNY", "CNH", "HKD", "SEK", "NOK", "MXN", "SGD",
               "ZAR", "INR", "KRW")
_FOREX = re.compile(r"(?<![A-Za-z0-9])(" + "|".join(_CURRENCIES) + r")\s?/?\s?(" + "|".join(_CURRENCIES)
                    + r")(?![A-Za-z0-9])", re.I)
#: A futures contract's own price: a root with a continuation mark or the word futures ("ES futures", "/NQ", "ES1!",
#: "CL=F"), or a market named with futures ("S&P futures", "crude oil futures").
_FUTURES_ROOTS = r"(?:ES|NQ|YM|RTY|MES|MNQ|MYM|M2K|CL|GC|SI|NG|HG|ZB|ZN|ZF|ZT|ZC|ZS|ZW|6E|6J|6B|6A|6C|BTC|ETH|VX)"
_FUTURES = re.compile(
    r"(?<![A-Za-z0-9])/" + _FUTURES_ROOTS + r"\b|\b" + _FUTURES_ROOTS + r"(?:1!|=F)|\b" + _FUTURES_ROOTS
    + r"\s+(?:futures?|contracts?)\b|\b(?:e-?mini|micro)\s+(?:s&p|nasdaq|dow|russell)\b"
    r"|\b(?:s&p(?:\s*500)?|nasdaq(?:\s*100)?|dow|russell(?:\s*2000)?|crude(?:\s+oil)?|oil|gold|silver|copper|natural\s+gas|"
    r"treasury|bond|grain|corn|wheat|soybean|currency|index|bitcoin|vix|volatility)\s+futures\b"
    # ⭐⭐ (2026-12-02) VIX FUTURES stay unheld while VIX spot is a read (CBOE:VIX): "VX1", "VX2" are the continuous months
    r"|\bVX[1-9]\b"
    # ⭐⭐ (2026-12-02, final sweep T270) a futures root's overnight (Globex) session is the contract's own bars
    r"|\b" + _FUTURES_ROOTS + r"\s+(?:overnight|globex|night|electronic|eth)(?:\s+session)?\b", re.I)
#: The CFTC positioning UCT does hold for futures (`mi_positioning`): a request about IT is served, never refused.
_POSITIONING = re.compile(r"\b(?:cot|commitments?\s+of\s+traders|positioning|commercials?|large\s+spec\w*|"
                          r"small\s+spec\w*|net\s+long|net\s+short)\b", re.I)


#: ⭐⭐ (2026-12-01 re-sweep, S150) THE INDEX SYMBOLS A FORMULA CANNOT READ BY NAME: the bare spellings the cross context
#: holds as ambiguous (`crossContext.json::ambiguousBare`, "SPX", "GOLD", ...), less any the vocabulary serves as a read
#: (`CBOE:VVIX` is VVIX). ⭐⭐ (2026-12-02, owner ruling) VIX spot is a read now (`CBOE:VIX`, the VIX chart's own bars:
#: `formula_data_reads_uct.VIX_SPOT_READ`), so "the VIX index itself" is a choice a formula reads and is kept.


def _unreadable_index_symbols() -> Tuple[str, ...]:
    import json
    from pathlib import Path
    path = (Path(__file__).resolve().parents[2] / "app" / "src" / "components" / "chart" / "builder" / "authoring"
            / "crossContext.json")
    try:
        bare = json.loads(path.read_text(encoding="utf-8")).get("ambiguousBare") or []
        # ⭐⭐ (2026-12-01, lane D1) a read held under the bare spelling itself (`ADD`, NYSE advancing less declining) is
        # readable by that name: only the colon form was taken out, so ADD was reported as an index no formula reads
        held = {(t.split(":", 1)[1] if ":" in t else t).upper() for t in reads()}
    except Exception:                              # noqa: BLE001 -- no list read: nothing is taken out by it
        return ()
    return tuple(b for b in bare if isinstance(b, str) and b.upper() not in held)


def unreadable_indexes(choice: Any) -> List[Dict[str, str]]:
    """``[{what, kind}]``: each index a question's CHOICE offers to read that no formula here reads by name (S150: "the
    VIX index itself"). For choices only: a request naming one is the assistant's to answer (it may build the held
    neighbour, VVIX, or say why not)."""
    s = str(choice or "")
    if _POSITIONING.search(s):
        return []
    from api.services.formula_data_reads_uct import CASH_INDEX_SCALED
    return [{"what": sym, "kind": (f"the same index as {CASH_INDEX_SCALED[sym][0]} divided by {CASH_INDEX_SCALED[sym][1]}, "
                                   f"read as {CASH_INDEX_SCALED[sym][0]} / {CASH_INDEX_SCALED[sym][1]}"
                                   if sym in CASH_INDEX_SCALED else "an index no formula here reads")}
            for sym in _unreadable_index_symbols()
            if re.search(r"(?<![A-Za-z0-9])" + re.escape(sym.upper()) + r"(?![A-Za-z0-9])", s)]   # (as written: "add" is a word)


#: futures roots listed before the one that carries the word ("ES and NQ futures", "ES, NQ & YM futures"). As written:
#: a root is capitals, so "es" or "si" in a sentence is never one
_ROOTS_BEFORE = re.compile(r"(?:(?<![A-Za-z0-9])" + _FUTURES_ROOTS + r"\s*(?:,\s*(?:and\s+)?|and\s+|or\s+|&\s*|/\s*))+$")

#: the US-listed fund that follows the same market as a contract or a pair UCT serves no bars for: (words, fund, what it
#: follows). Said as the nearest thing UCT reads, never as the market itself.
_NEAREST_FUND = (
    (r"\b/?(?:M?ES)(?:1!|=F)?(?![A-Za-z0-9])|s&p", "SPY", "the S&P 500"),
    (r"\b/?(?:M?NQ|MNQ)(?:1!|=F)?(?![A-Za-z0-9])|nasdaq", "QQQ", "the Nasdaq-100"),
    (r"\b/?(?:YM|MYM)(?:1!|=F)?(?![A-Za-z0-9])|\bdow\b", "DIA", "the Dow"),
    (r"\b/?(?:RTY|M2K)(?:1!|=F)?(?![A-Za-z0-9])|russell", "IWM", "the Russell 2000"),
    (r"\b/?GC(?:1!|=F)?(?![A-Za-z0-9])|gold", "GLD", "gold"), (r"\b/?SI(?:1!|=F)?(?![A-Za-z0-9])|silver", "SLV", "silver"),
    (r"\b/?CL(?:1!|=F)?(?![A-Za-z0-9])|crude|\boil\b", "USO", "crude oil"),
    (r"\b/?NG(?:1!|=F)?(?![A-Za-z0-9])|natural\s+gas", "UNG", "natural gas"),
    (r"\b/?ZB(?:1!|=F)?(?![A-Za-z0-9])|\b(?:bond|treasury)\b", "TLT", "long Treasury bonds"),
    (r"\bEURUSD\b", "FXE", "the euro in dollars"), (r"\bGBPUSD\b", "FXB", "the pound in dollars"),
    (r"\b(?:USDJPY|JPYUSD)\b", "FXY", "the yen in dollars"),
)


def nearest_funds(markets: List[Mapping[str, str]]) -> List[Tuple[str, str]]:
    """``[(fund, what it follows)]`` for the markets that have a US-listed fund on the same market, each once."""
    out: List[Tuple[str, str]] = []
    for m in markets:
        for rx, fund, follows in _NEAREST_FUND:
            if re.search(rx, str(m.get("what") or ""), re.I) and (fund, follows) not in out:
                out.append((fund, follows))
                break
    return out


#: a word that names nothing by itself: a piece of an ask holding only these is no part of its own
_PIECE_STOP = frozenset("""the and for with its it's from that this then them they there here into onto over under when where
what which while each every all any one two are was were has have had can could will would should want need like please show plot
draw add put make give mark color colour line lines chart charts pane panel screen price""".split())


def parts_beside_markets(text: Any) -> List[str]:
    """⭐⭐ (2027-01-01, fresh blind set: a four-row pre-market panel was refused whole because one row asked where the
    index futures are) THE OTHER THINGS AN ASK NAMES: its list pieces that name no market UCT lacks, each with two words
    of its own or more. Two or more of them make the market one PART of the ask, so the rest is built and that part is
    said by name; fewer, and the market is what the ask stands on (`unheld_market_turn` refuses it)."""
    from api.services import output_budget
    out: List[str] = []
    for piece in output_budget._whole_pieces(str(text or "")):
        said = output_budget._PART_SPLIT.sub(" ", piece).strip(" .:?!\n\t")
        words = [w for w in re.findall(r"[a-z][a-z%'-]{2,}", said.lower()) if w not in _PIECE_STOP]
        if len(words) >= 2 and not unheld_markets(piece) and not re.fullmatch(
                r".*(?<![A-Za-z0-9])" + _FUTURES_ROOTS, said, re.S):      # ("how ES | and NQ futures trade")
            out.append(said)
    return out


def market_part(text: Any) -> Optional[Dict[str, Any]]:
    """The market UCT serves no bars for as ONE PART of a longer ask (`parts_beside_markets`), in the shape of an
    `impossible_asked` family, or None when the ask names none or stands on it."""
    markets = unheld_markets(text)
    if not markets or len(parts_beside_markets(text)) < 2:
        return None
    named = ", ".join(m["what"] for m in markets[:4])
    funds = nearest_funds(markets)
    nearest = (", ".join(f"{fund} for {follows}" for fund, follows in funds)
               + ": read that fund in its place, named as the fund in its label and in the reply, never as the market"
               if funds else "none: leave that part out")
    return {"id": "unheld_market", "real": f"the price of {named} (UCT serves US stocks and ETFs, not currency or futures prices)",
            "stand_in": nearest + "; it is ONE part of this ask, so build every other part as asked and never refuse the whole"}


def unheld_markets(text: Any) -> List[Dict[str, str]]:
    """``[{what, kind}]``: each market a request (or a question's choice) names whose PRICE UCT serves no bars for: a
    currency pair or a futures contract. A request about the futures' COT positioning names none (UCT holds it)."""
    s = str(text or "")
    if _POSITIONING.search(s):
        return []
    out: List[Dict[str, str]] = []
    for m in _FOREX.finditer(s):
        if m.group(1).upper() != m.group(2).upper():
            out.append({"what": (m.group(1) + m.group(2)).upper(), "kind": "a currency pair"})
    for m in _FUTURES.finditer(s):
        # (2027-01-01) "ES and NQ futures" names two contracts: the roots listed just before the word are futures too
        listed = _ROOTS_BEFORE.search(s[:m.start()])
        for root in re.findall(_FUTURES_ROOTS, listed.group(0)) if listed else []:
            out.append({"what": f"{root} futures", "kind": "a futures contract"})
        out.append({"what": m.group(0).strip(), "kind": "a futures contract"})
    seen, kept = set(), []
    for o in out:
        if o["what"].lower() not in seen:
            seen.add(o["what"].lower())
            kept.append(o)
    return kept


def market_refusal(markets: List[Mapping[str, str]], vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> str:
    """UCT's sentence for a request whose market it serves no bars for: what, why, and what UCT does hold instead."""
    vocabulary = reads() if vocabulary is None else vocabulary
    named = ", ".join(f"{m['what']} ({m['kind']})" for m in markets[:3])
    cot = sum(1 for r in vocabulary.values() if r.get("family") == "mi_positioning")
    held = (f" UCT does hold the CFTC's weekly Commitments of Traders positioning for futures contracts ({cot} series, "
            "commercials and large and small speculators), if that is what you want to chart." if cot else "")
    # ⭐⭐ (2026-12-01, lane D1) Bitcoin's own price IS read (CRYPTO:BTCUSD) while it is served: never refused with these
    from api.services.formula_data_reads_uct import unserved_now
    crypto = [t for t, r in vocabulary.items() if r.get("family") == "crypto" and unserved_now(t) is None]
    spot = (f" UCT does read Bitcoin's own daily price ({', '.join(sorted(crypto))}), not its futures." if crypto
            else "")
    funds = nearest_funds(markets)
    nearest = (" The nearest UCT reads is " + ", ".join(f"{fund}, the fund that follows {follows}" for fund, follows in funds)
               + ": ask for it by name and it is built on that." if funds else "")
    return (f"UCT does not serve price bars for {named}: a formula reads US stocks and ETFs (and UCT's own data "
            f"series), not currency or futures prices, so nothing was built.{nearest}{held}{spot}")


# ── a stand-in for data nobody holds (2026-12-01, capability sweep cluster 10: S265, S266, S273, S274) ──────────────
#: ONE RULE PER DATA FAMILY, the same in every lane: (id, the words that ask for it, what does not exist here, the
#: standard stand-in or None). A stand-in is built only where the family has one, always NAMED as an estimate, and the
#: reply always carries the line "This does not: <what is not there>". A family with no stand-in is refused by name.
# ⭐⭐ (2026-12-02, #3764 N4 + N4b; follow-up N4c) THE ORDER BOOK, IN TWO STRENGTHS.
# STRONG: words that can only mean the book ("order book", "market depth", "level 2 quotes", "bids on level 2",
# "book pressure"). BARE: "level 2 / II / two" or "L2" alone, which is the book ("show level 2", "an L2 heatmap") EXCEPT
# where it is a PRICE level: its clause (from the last , ; . ! ? or line break) names a support, a resistance, a pivot
# (Camarilla, Woodie), a fib or retracement, a profit target or RSI anywhere ("camarilla pivots with H2 and L2", "draw
# level 2 and level 3 of the pivots", "take profit at level 2"), or a stop, a line or a cross follows it.
_PRICE_LEVEL_WORDS = r"support|resistance|pivots?|fib\w*|retracements?|camarilla|woodie|profit|targets?|rsi"
_PRICE_LEVEL_AFTER = r"supports?|resistances?|targets?|stops?|lines?|cross(?:es|ed|ing|over|under)?"
#: (#3784 review, 1) a period between two digits ("fib at 0.618") is a decimal point, not a clause break.
_CLAUSE_BREAK = r"(?:[,;!?\n]|(?<!\d)\.|\.(?!\d))"
_CLAUSE_START = r"(?:\A|(?<=[,;!?\n])|(?<=(?<!\d)\.)|(?<=\.)(?!\d))"
_CLAUSE_FREE = r"(?:(?!\b(?:" + _PRICE_LEVEL_WORDS + r")\b)(?:[^,;.!?\n]|(?<=\d)\.(?=\d)))"
ORDER_BOOK_BARE = (_CLAUSE_START + _CLAUSE_FREE + r"*?"
                   r"(?:\blevel[\s-]*(?:2|ii|two)|\bl2)\b"
                   r"(?![\s-]*(?:" + _PRICE_LEVEL_AFTER + r")\b)"
                   + _CLAUSE_FREE + r"*(?=" + _CLAUSE_BREAK + r"|\Z)")
ORDER_BOOK_STRONG = (
    r"\blevel[\s-]*(?:2|ii|two)\s+(?:data|quotes?|order\s*book|book|depth|bids?|asks?)\b|"
    r"\b(?:data|quotes?|book|depth|bids?|asks?)\s+(?:on\s+|from\s+|at\s+|of\s+)?level[\s-]*(?:2|ii|two)\b|"
    r"\bbook\s+(?:pressure|imbalance)\b|"
    r"\border\s*book\b|\bmarket\s+depth\b|\bdepth\s+of\s+market\b|\bresting\s+orders\b")
#: (N4c) a NAME, a LABEL or a reply sentence has no words of the member's around it: a bare "Level 2" / "L2" there is
#: the book only beside one of these (or when the turn asked for the book). "Level 2" on a pivot line is a price level.
_BOOK_WORD = r"\b(?:imbalance|pressure|flow|heat\w*|depth|book|quotes?|bids?|asks?|proxy)\b"
#: (#3784 review, 3) an "l2" that is a VARIABLE or a NORM, never the book: a Laguerre stage beside its siblings ("l0 l1
#: l2 l3": l0 or l3 beside it, or anywhere a Laguerre filter is named), an assignment or an index ("l2 := ...", "l2[1]"), or the L2 norm of a fit ("L2 regularization").
_L2_SIBLING = re.compile(r"\bl[03]\b|\blaguerre\b", re.I)   # not l1: "L1 and L2 quotes" is the book
_L2_VARIABLE = re.compile(
    r"\bl2\b(?=\s*(?::?=(?!=)|\[)|\s+(?:regulari[sz]\w*|norm|penalty|loss|distance)\b)", re.I)


def _mask_l2_index(text: Any) -> str:
    """``text`` with every "l2" that is a variable, a stage index or a norm (never the book) written "l_2"."""
    s = str(text or "")
    if _L2_SIBLING.search(s):
        return re.sub(r"\bl2\b", "l_2", s, flags=re.I)
    return _L2_VARIABLE.sub("l_2", s)


def book_asked(message: Any) -> bool:
    """(#3784 review, 2) Whether the member's words ask for the order book: a STRONG book word, or a bare "level 2" /
    "L2" in a request that names no price level anywhere ("woodie pivots, mark L2" asks for a pivot level)."""
    s = _mask_l2_index(message)
    if re.search(ORDER_BOOK_STRONG, s, re.I):
        return True
    return (bool(re.search(ORDER_BOOK_BARE, s, re.I))
            and not re.search(r"\b(?:" + _PRICE_LEVEL_WORDS + r")\b", s, re.I))


#: (2026-12-31) The bid and the ask of an OPTION are held, as the chain stands now (`EV-FCH-D0`); the stock's own are not.
_OPTION_WORD = (r"\b(?:options?|strikes?|straddles?|strangles?|atm|(?:at|in|out\s+of)[\s-]the[\s-]money|calls?\s*(?:and|or|&|/)\s*puts?|"
                r"puts?\s*(?:and|or|&|/)\s*calls?)\b")
_BID_ASK = r"\bbid[\s/-]*(?:(?:and|vs\.?|versus|to|or)\s+)?ask\b(?:[\s/-]*spreads?\b)?"
_OPTION_QUOTE = re.compile(_OPTION_WORD + r"[^.;\n]{0,60}?" + _BID_ASK + "|" + _BID_ASK + r"[^.;\n]{0,60}?" + _OPTION_WORD, re.I)


def _mask_option_quotes(text: str) -> str:
    return _OPTION_QUOTE.sub(" ", text)


def presents(family: str, text: Any, asked: bool = False) -> bool:
    """Whether a NAME, a LABEL or a reply sentence presents ``family`` as what is drawn. The order book's bare "level
    2" / "L2" counts only beside a book word or when the turn asked for the book (``asked``); every other family is its
    regex."""
    s = _mask_option_quotes(_mask_l2_index(text))
    if family != "order_book":
        rx = next((r for fid, r, _real, _si in IMPOSSIBLE_FAMILIES if fid == family), None)
        return bool(rx and re.search(rx, s, re.I))
    if re.search(ORDER_BOOK_STRONG, s, re.I):
        return True
    return bool(re.search(ORDER_BOOK_BARE, s, re.I)) and (asked or bool(re.search(_BOOK_WORD, s, re.I)))


IMPOSSIBLE_FAMILIES: Tuple[Tuple[str, str, str, Optional[str]], ...] = (
    ("order_flow",
     r"\btick(?:-by-tick)?\s+(?:data|volume|by\s+tick)\b|\b(?:cumulative|volume|buy(?:ing)?|sell(?:ing)?|order)\s+delta\b|"
     r"\bdelta\s+volume\b|\bbid[\s/-]*(?:and\s+|vs\.?\s+|versus\s+)?ask\b(?![\s/-]*spreads?\b)|\bfootprint\b|\border[\s-]*flow\b|"
     r"\btime\s*(?:&|and)\s*sales\b|\baggressor\b",
     "real bid and ask, tick-by-tick trades or volume at each price inside a bar (UCT reads each bar's open, high, low, "
     "close and volume)",
     "each bar's volume split by where it closed in its range (the close-location estimate), per bar or as a running sum; a way of "
     "estimating it that the member names (close against open, up and down bars) is built THEIR way instead; and a footprint, volume "
     "at each price or a delta from smaller bars is estimated in a script from the minutes inside each bar (`bar.intrabars`)"),
    ("order_book", ORDER_BOOK_BARE + "|" + ORDER_BOOK_STRONG, "the order book (Level 2 depth)", None),
    # ⭐⭐ (2026-12-04, frontier F044, local rig) A SPREAD IS A QUOTE, AND UCT HOLDS NO QUOTES. "bid ask spread in cents"
    # was answered with the order-flow stand-in (volume split by where each bar closed), offered as "the one stand-in"
    # for the spread: it measures neither the bid, the ask nor the spread. A spread's ONE stand-in is a spread ESTIMATE
    # from each bar's high and low, named as an estimate (re-review N4b keeps "Bid/ask spread (est.)" from the bar's
    # range); the order-flow split is never offered, named or labelled as a spread.
    ("quote_spread",
     r"\bbid[\s/-]*(?:and\s+|vs\.?\s+|versus\s+|to\s+)?ask[\s/-]*spreads?\b|\b(?:quoted|effective|inside|nbbo)\s+"
     r"spreads?\b|\bspreads?\s+(?:between|of)\s+(?:the\s+)?bid\b|\bnbbo\b",
     "quotes: the bid, the ask and the spread between them (UCT holds no quote data; the close-location estimate "
     "of order flow measures none of them)",
     "a spread estimate from each bar's high and low with the close before it (the Abdi-Ranaldo estimator), in "
     "percent of price, named as an estimate: a formula copies the note's `tree` exactly as the output's tree, a "
     "script writes `formula` exactly (its 21 is the averaging length, a setting); never another estimator"),
    ("future",
     r"\bpredict(?:s|ed|ing|ion|ions)?\b|\bforecast(?:s|ing)?\s+(?:the\s+|its\s+|a\s+)?(?:price|close|stock|move)\b|"
     r"\bprice\s+forecast\b|\bwhere\s+(?:the\s+stock|it|the\s+price|price|[A-Z]{1,5})\s+will\s+be\b|"
     r"\btomorrow(?:'|’)?s\s+(?:close|price|high|low|open)\b|"
     # (2026-12-31) the same question about an earnings gap, in the other words people use for it
     r"\b(?:forecast|estimat|guess|project)\w*\b[^.?!\n]{0,40}\b(?:next|upcoming)\s+earnings\s+(?:gap|move|reaction)\b|"
     r"\b(?:forecast|estimat|guess|project)\w*\b[^.?!\n]{0,30}\bgaps?\b[^.?!\n]{0,20}\b(?:next|upcoming)\s+earnings\b|"
     r"\bhow\s+(?:big|large|far|much)\s+(?:will|might|could)\b[^.?!\n]{0,40}\b(?:gap|move)\b",
     "a forecast of future prices (no data holds the future)",
     "an expected range from recent volatility around the last close, named as a range and not a prediction; for the next earnings "
     "gap or move, the size of the gaps its past reports made (their average and largest), never ordinary volatility"),
)
STAND_IN_RULE = (
    "DATA NOBODY HOLDS HERE (one rule for every lane, per family; `uct_language_notes.impossible_data` names the family "
    "a request asks for): order flow (tick data, bid and ask, delta, a footprint, time and sales) has ONE stand-in, each "
    "bar's volume split by where it closed in its range, UNLESS the member names how to estimate it (close against open: build it their "
    "way, exactly) or asks for a footprint, volume at each price or a delta from smaller bars (a script then reads the minutes inside "
    "each bar, `bar.intrabars`, and says it is an estimate); a forecast (predict, tomorrow's close, where the stock will "
    "be) has ONE stand-in, an expected range from recent volatility around the last close (of an earnings move: the size of its past earnings gaps); the order book (Level 2) "
    "has none; a bid-ask spread has ONE stand-in, a spread estimate from each bar's high and low (the Abdi-Ranaldo "
    "estimator, written exactly as its note gives it), because UCT holds no quotes, and the close-location split measures neither a quote nor a "
    "spread: never offer it, name it or label it as one. Where the family has a stand-in, build THAT one only, name it and every line as an estimate or a range "
    "(never as the real thing), and end the reply with 'Not included: <what is not there>.' Where it has none, build "
    "nothing and say by name that UCT does not hold it. Never present a stand-in as the real data.")


def impossible_asked(text: Any) -> List[Dict[str, Any]]:
    """``[{id, real, stand_in}]``: each family of data nobody holds here that the request asks for."""
    s = _mask_option_quotes(_mask_l2_index(text))
    # (#3784 review, 2) the book by the member's words is ONE rule, `book_asked`: "fib at 0.618, mark level 2" asks for a
    # price level, so no lane is told the book is missing and no reply says "This does not: the order book"
    # (F044) words that ask for a SPREAD are the quote family's alone: order flow is read in what is left
    spread_rx = next(rx for fid, rx, _r, _s in IMPOSSIBLE_FAMILIES if fid == "quote_spread")
    rest = re.sub(spread_rx, " ", s, flags=re.I)
    asked = [{"id": fid, "real": real, "stand_in": stand_in}
             for fid, rx, real, stand_in in IMPOSSIBLE_FAMILIES
             if (book_asked(s) if fid == "order_book"
                 else re.search(rx, rest if fid == "order_flow" else s, re.I))]
    market = market_part(text)                     # (2027-01-01) a market UCT lacks, named beside other parts
    return asked + ([market] if market else [])


#: (2027-01-02, tfresh-020) "no stand-in for it" and no way on, to a member who asked for the order book
BOOK_OFFER = "Want me to draw volume by price instead, brightest at the prices that traded most?"


def with_book_offer(result: Mapping[str, Any], message: Any) -> Dict[str, Any]:
    """A DECLINED REQUEST FOR THE ORDER BOOK ENDS ON THE NEAREST THING UCT CAN BUILD, as the question the window turns into a button
    (`plainWords.js::offeredBuild`). A reply that already ends on a question keeps its own. Never raises."""
    out = dict(result)
    try:
        reason = out.get("reason")
        if (out.get("ok") is not False or out.get("disposition") != "unsupported" or not isinstance(reason, str) or not book_asked(message)
                or reason.rstrip().endswith("?")):
            return out
        said = re.sub(r",?\s+(?:and|so)\s+(?:there is\s+)?no stand-in(?:\s+for it)?(?=[.;,])", "", reason.strip())
        out["reason"] = f"{said} {BOOK_OFFER}".strip()
    except Exception:                                  # noqa: BLE001 -- the reply as it came
        return dict(result)
    return out


def impossible_notes(text: Any) -> List[Dict[str, str]]:
    """The ``impossible_data`` note every lane is handed for a request asking for data nobody holds here (one entry per
    family: ``{family, not_held, stand_in}``), [] for any other. ONE construction: the formula turn's notes and the
    script lanes' request text (`script_lane_facts`) both read it."""
    out: List[Dict[str, Any]] = []
    for f in impossible_asked(text):
        note: Dict[str, Any] = {"family": f["id"], "not_held": f["real"],
                                "stand_in": f["stand_in"] or "none: build nothing, say so by name"}
        if f["id"] == "quote_spread":
            # (2026-12-05) the ONE checked estimator, handed whole: copied, never derived
            est = spread_estimate()
            note.update({"formula": est["formula"], "tree": est["tree"], "name": est["name"]})
        out.append(note)
    return out


#: The bid-ask spread's stand-in, ONE checked formula (`api/data/spread_estimate.json`).
SPREAD_ESTIMATE_PATH = Path(__file__).resolve().parents[1] / "data" / "spread_estimate.json"


@lru_cache(maxsize=1)
def spread_estimate() -> Dict[str, Any]:
    """``{name, length, formula, tree}``: the bid-ask spread estimate every lane writes (Abdi-Ranaldo, 2017)."""
    return json.loads(SPREAD_ESTIMATE_PATH.read_text(encoding="utf-8"))


# ── DATA UCT SERVES ONLY ON SOME CHARTS (2026-12-03, frontier F046) ──────────────────────────────────────────────────
#: ⭐⭐ "premarket high and low lines on my 5 min chart" came back as a JavaScript tracker presented as working ("the
#: levels update live while premarket is still building"), with no word of where it draws. WHAT IS TRUE (read from the
#: code, 2026-12-03): UCT's intraday bars carry pre-market prints from 04:00 and after-hours prints to 20:00 New York
#: (`bars_fetch` sizes every intraday fetch at 16 hours a day; `tests/test_bars_extended_hours_scope.py`), and a chart
#: shows them, and every indicator on it reads them, ONLY while its Extended Hours session is on
#: (`viewSession.js::resolveShowExtended`; `StockChart.sessionBars` and `binder.js::rthFrameBars` keep the regular
#: session otherwise). Daily and longer bars never carry them (`api/index_bars.py` asks `prepost=False`). So such a
#: build can be RIGHT and draws only on an intraday chart with Extended Hours on: every lane is told so
#: (`script_lane_facts`, the formula turn's `served_only_where` note) and a built reply always says it
#: (`served_where_asked` + `with_actions_line`: appended, never a refusal and never a cut).
#: ⭐ (review of #3852) NO DISMISSAL WORDS. A per-word reading of "ignore premarket" misfired both ways ("don't use
#: pre-market data" read as a request, "drop a premarket high line" as a dismissal). UCT's line is a TRUE CONDITIONAL
#: statement, so it is said whenever the words name the session and the answer builds. Overnight (20:00 to 04:00) is
#: not here: UCT serves no overnight bars at all, so no chart setting makes them appear.
#: (id, the words that name it, what every lane is told, what a built reply says is not done)
CONDITIONAL_DATA: Tuple[Tuple[str, str, str, str], ...] = (
    ("extended_hours",
     r"\bpre[\s-]?market\b|\bpost[\s-]?market\b|\bafter[\s-]?hours\b|\bextended[\s-]+(?:hours?|session|trading)\b|"
     r"\boutside\s+(?:of\s+)?regular\s+(?:trading\s+)?(?:hours|session)\b",
     "UCT's intraday bars carry pre-market prints from 04:00 and after-hours prints to 20:00 New York ONLY while the "
     "chart shows Extended Hours; a chart on Regular Hours only, and every daily or longer chart, holds no such bar. "
     "When the request asks for those bars, they are the bar times before 09:30 or from 16:00 New York: build "
     "from them, and never put regular-session values under a pre-market or after-hours name (UCT adds where it "
     "does not draw to the reply). A JavaScript program reads them INSIDE a daily or longer bar all the same, whatever hours the "
     "chart shows: `bar.intrabars('5', src, { extended: true })`",
     # ⭐⭐ (2026-12-19, dev asks M029, L012: "reads like an instruction rather than a limit", "a clipped capability
     # label rather than a plain sentence") was "draw pre-market or after-hours levels on a daily or longer chart, or
     # while the chart shows Regular Hours only (UCT's intraday bars carry ...)": it names the limit, in a sentence
     "pre-market and after-hours levels on a daily or longer chart, or on a chart set to Regular Hours only (UCT's "
     "intraday bars cover 04:00 to 20:00 New York only while the chart shows Extended Hours)"),
)


# ── MARKETS UCT SERVES NO BARS FOR, AS FACTS (2026-12-04 verify, T265 / T277; review of #3869, B3) ──────────────────
#: ⭐⭐ "hang seng index" and "coinbase premium index btc" reached the script lanes, whose refusals blamed the ENGINE ("a
#: script reads only its own chart's bars") and offered a study "on a Hang Seng chart" / "on a Coinbase BTC chart", charts
#: UCT does not serve. What is TRUE is a catalogue fact: UCT serves no bars for the level of an index outside the US, and
#: one price series per crypto pair (never an exchange's own feed, premium or funding). ⛔ FACTS, NEVER A REFUSAL: a
#: mention ("FXI vs the Hang Seng", "I trade BTC on Coinbase, add a 20 EMA", "DAX" the US ETF) is no request for that
#: market, and only the model reading the whole request can tell. So every lane is TOLD the fact with its rule (the
#: formula turn's `markets_not_served` note, `script_lane_facts`), and nothing here refuses or cuts anything.
_NON_US_INDEX = re.compile(
    r"\b(?:hang\s+seng|nikkei(?:\s*225)?|n225|dax(?:\s*40)?|ftse(?:\s*100)?|cac\s*40|euro\s*stoxx(?:\s*50)?|stoxx\s*600|"
    r"kospi|asx\s*200|sensex|nifty\s*50|shanghai\s+composite|csi\s*300|s&p/tsx|tsx\s+composite|ibovespa|ibex\s*35)\b",
    re.I)
#: a US-listed fund that tracks such an index, named beside it ("iShares Nikkei 225 ETF", "Hang Seng index fund")
_INDEX_FUND_NEAR = re.compile(r"\b(?:etfs?|funds?|trackers?|ishares|spdr|vanguard|invesco|xtrackers|wisdomtree|"
                              r"franklin|global\s+x|developed|emerging|all[\s-]world)\b", re.I)
#: An exchange's own crypto feed (its price, premium, funding or book): UCT serves one price series per crypto pair.
_CRYPTO_EXCHANGE = re.compile(
    r"\b(?:coinbase|binance|kraken|bitfinex|bybit|okx|bitstamp|gemini|deribit|bitmex|kucoin|huobi|upbit)\b", re.I)
_EXCHANGE_FEED_WORD = re.compile(r"\b(?:premium|funding|perps?|perpetuals?|order\s+book|basis|spread|feed)\b", re.I)
MARKETS_NOT_SERVED_RULE = (
    "UCT serves no bars for these markets. Only when the member asks to BUILD on one of them (its own level or feed, not "
    "a mention beside a symbol UCT serves) answer unsupported: say UCT does not carry that market's data, never blame the "
    "formula or script engine, and never offer to open or plot anything on a chart of that market (UCT has no such "
    "chart); a US-listed ETF that tracks an index is a US fund UCT serves.")


def _served_us_ticker(word: str) -> bool:
    """Is ``word`` a US symbol UCT serves? Read from the symbol universe (the cap universe, its ETF list, and the ticker
    search index once built), never listed here. ⛔ FAILS TOWARD THE FACT: when the universe cannot be read (or the index
    is not built yet), nothing is exempt, so the market fact is still handed to the lanes. Never raises (False)."""
    try:
        from api.services import cap_universe, ticker_search_index
        sym = word.strip().upper()
        return sym in cap_universe.symbols() or sym in cap_universe.etf_symbols() or ticker_search_index.contains(sym)
    except Exception:                              # noqa: BLE001 -- unknown: the fact is handed on
        return False


def markets_not_served(text: Any) -> List[Dict[str, str]]:
    """``[{what, kind}]``: each market the words NAME that UCT serves no bars for (an index outside the US, by its own
    level; an exchange's own crypto feed). FACTS for the lanes, never a refusal (`MARKETS_NOT_SERVED_RULE`)."""
    s = str(text or "")
    out: List[Dict[str, str]] = []
    for m in _NON_US_INDEX.finditer(s):
        near = s[max(0, m.start() - 30):m.end() + 40]
        # (re-review of #3869, N2) a bare capitalised name ("DAX") is also a US ticker: an index only with its word
        # (#3869 follow-up) ... and only when that bare word IS a US ticker UCT serves (from the symbol universe)
        bare_caps = (m.group(0).isupper() and " " not in m.group(0) and _served_us_ticker(m.group(0))
                     and not re.match(r"\s+(?:index|average|composite)\b", s[m.end():], re.I))
        if not _INDEX_FUND_NEAR.search(near) and not bare_caps:
            out.append({"what": m.group(0).strip(), "kind": "an index outside the US (its own level)"})
    if _EXCHANGE_FEED_WORD.search(s):
        for m in _CRYPTO_EXCHANGE.finditer(s):
            out.append({"what": m.group(0).strip(), "kind": "an exchange's own crypto feed"})
    seen, kept = set(), []
    for o in out:
        if o["what"].lower() not in seen:
            seen.add(o["what"].lower())
            kept.append(o)
    return kept


def markets_not_served_notes(text: Any) -> Dict[str, Any]:
    """The formula turn's ``markets_not_served`` note ({markets, rule}), or {} when the words name none."""
    found = markets_not_served(text)
    return {"markets_not_served": {"markets": found, "rule": MARKETS_NOT_SERVED_RULE}} if found else {}


#: (2027-01-01, a blind ask for a regular-hours study: "no premarket in it" was answered with where premarket levels draw)
#: words that leave a thing OUT, just before its name, and after it
_LEFT_OUT_BEFORE = re.compile(r"\b(?:no|not|without|ignor\w*|exclud\w*|skip\w*|never|leave\s+out|leaving\s+out|minus|except(?:\s+for)?|"
                              r"don'?t\s+(?:count|use|include|want|need))\b[^.;,!?\n]{0,25}$", re.I)
_LEFT_OUT_AFTER = re.compile(r"^[^.;,!?\n]{0,20}\b(?:left\s+out|excluded|ignored|out\s+of\s+it)\b", re.I)


def _all_left_out(rx: str, s: str) -> bool:
    """Does every mention ``rx`` finds in ``s`` ask for the thing to be left out?"""
    hits = list(re.finditer(rx, s, re.I))
    return bool(hits) and all(_LEFT_OUT_BEFORE.search(s[max(0, m.start() - 45):m.start()])
                              or _LEFT_OUT_AFTER.match(s[m.end():m.end() + 45]) for m in hits)


def served_where_asked(text: Any) -> List[Dict[str, str]]:
    """``[{id, served, real}]``: each kind of data UCT serves only on some charts that the member's words name."""
    s = str(text or "")
    return [{"id": fid, "served": served, "real": real}
            for fid, rx, served, real in CONDITIONAL_DATA if re.search(rx, s, re.I)]


#: the assistant's own words for that limit ("shown only while the chart shows Extended Hours")
_ONLY_EXTENDED = re.compile(r"\bonly\b[^.;]{0,60}\bextended[\s-]hours\b|\bextended[\s-]hours\b[^.;]{0,30}\bonly\b", re.I)


def served_where_to_say(text: Any, reply: Any) -> List[Dict[str, str]]:
    """The kinds of `served_where_asked` a built reply still owes the member a line on: not one every mention of which
    asks for it to be LEFT OUT, and not one the reply states itself. (The lanes are told the fact all the same.)"""
    s, rx = str(text or ""), {fid: rx for fid, rx, _served, _real in CONDITIONAL_DATA}
    return [f for f in served_where_asked(text) if not _all_left_out(rx[f["id"]], s)
            and not (f["id"] == "extended_hours" and _ONLY_EXTENDED.search(str(reply or "")))]


def served_where_notes(text: Any) -> List[str]:
    """The formula turn's ``served_only_where`` note: what each lane is told, one entry per kind asked for."""
    return [f["served"] for f in served_where_asked(text)]


def script_lane_facts(text: Any) -> str:
    """⭐⭐ (2026-12-03, frontier F046) What a SCRIPT lane (Pine, JavaScript) is told about THIS request's data, in its
    request text, from the same catalogue the formula turn reads (`impossible_notes`, `served_where_asked`): the data
    nobody holds that it asks for, and the data UCT serves only on some charts. '' when it asks for neither."""
    parts: List[str] = []
    for n in impossible_notes(text):
        parts.append(f"it asks for {n['not_held']}, which no data holds here (stand-in: {n['stand_in']}; the stand-in "
                     "rule says how one is named)" + (f"; `formula`, in UCT's formula notation (x[1] is one bar back, "
                                                       f"ln the natural log, sma the average): {n['formula']}"
                                                       if n.get("formula") else ""))
    parts += served_where_notes(text)
    # (T265 / T277; review of #3869, B3) a market UCT serves no bars for, named: a FACT with its rule, never a refusal
    named = markets_not_served(text)
    if named:
        parts.append("it names " + ", ".join(f"{m['what']} ({m['kind']})" for m in named) + ". "
                     + MARKETS_NOT_SERVED_RULE)
    if not parts:
        return ""
    return " UCT DATA FOR THIS REQUEST (UCT's data catalogue, a fact): " + "; ".join(parts) + "."


#: A reply that already says what a stand-in does not do.
_THIS_DOES_NOT = re.compile(r"\bthis\s+does\s+not\b|\bnot\s+included\s*:", re.I)


def with_stand_in_line(reply: Any, families: List[Mapping[str, Any]]) -> str:
    """The reply of a BUILT answer to a request for data nobody holds, with UCT's "This does not: ..." line when the
    lane's own reply does not say one."""
    text = str(reply or "").strip()
    if not families or _THIS_DOES_NOT.search(text):
        return text
    missing = "; ".join(f["real"] for f in families)
    return (text + " " if text else "") + f"{NOT_INCLUDED_HEAD} {missing}."


# ── actions UCT cannot take from an indicator (2026-12-03, hidden set: an unsupported part was met with silence) ──────
#: ⭐⭐ A member asked for an alert AND for something UCT cannot do ("text me", "use the phone number in my profile"). The
#: door built the alert right and the reply never said the text was not sent: silence about a part that is not done
#: reads as done. ONE RULE PER ACTION, the same in every lane that builds (patch, script, js). The line is APPENDED to
#: a built answer (`with_actions_line`), never a gate: nothing is cut or rewritten by these words.
#:
#: WHAT IS TRUE TODAY (read from the code, 2026-12-03). An indicator alert is delivered by
#: `watchlist_alert_service.deliver_alert_payload`: the in-app alert bell, email to the account's own address
#: (`_get_user_email`, `users.email`), web push to every device the member turned it on for, the phone included
#: (`web_push.dispatch`), and the browser's own notification of the in-app record (`alert_taxonomy/channels.py`
#: REGISTRY). So "email me", "notify me", "alert me", "alert me by phone" and "push it to my phone" are NEVER declined.
#: There is NO sender for a text message, a phone call or another messenger anywhere in `api/`; a member's own alert has
#: NO Discord leg (`alerts.add_alert`: a private alert's Discord message is retired); the member's account (`users`,
#: `auth_db.py`) holds no phone number, and nothing a lane builds reads a member's profile; nothing an indicator runs
#: places an order with a broker or writes its signals to a file. UCT DOES export elsewhere (a chart as a PNG from Share
#: Chart, account data, CSV exports) and DOES take a member's uploaded CSV: no line here denies any of those.
#:
#: The words are NARROW and read only the words ABOUT the action, aimed at UCT: "text label", "label it by text",
#: "volume profile", "call options", "order block", "the setup someone posted in the Discord", "where I placed my
#: orders", "a CSV file of dates I uploaded" ask for none of these (tests/test_door_unsupported_actions_said.py holds
#: them, and every finding of the review of #3804).
#:
#: ⭐⭐ (re-review of #3804, H1') A REPLY NEVER SUPPRESSES THE LINE BY WHAT IT SEEMS TO SAY. Every reading of "the lane
#: already said so" (a negation near the action, a sentence that says it IS done) was beaten by a new phrasing ("Don't
#: worry, it will send an SMS", "No problem, I'll send a text when it fires"). The line is left out ONLY when the reply
#: already holds that family's own declined phrase VERBATIM (case ignored), as an earlier "This does not:" line would.
#: An honest reply ("I can't send you a text") gets the line too: a sentence said twice is accepted, silence under a
#: false claim is not.
#: (door follow-ups 2026-12-03) "including on your phone, where they are on" left WHAT is on unsaid: it is push, on each
#: device the member turned it on for (`web_push.dispatch`)
_ALERTS_ARRIVE = ("UCT alerts arrive in the alert bell, by email, as push or browser notifications, and on your phone "
                  "where you have turned on push")
#: (review of #3804, M2) a verb whose object is a thing, not an order to UCT ("the message in discord", "a post on X")
_NOT_A_THING = r"(?<!\bthe\s)(?<!\ba\s)(?<!\ban\s)(?<!\bthis\s)(?<!\bthat\s)(?<!\bmy\s)(?<!\byour\s)(?<!\bour\s)"
#: (re-review of #3804, M) an order named as ADVICE to the member ("tell me when to sell when it fires"), never as an
#: order to UCT. (Closing or selling MY position needs for me / automatically / in my account / when it fires: that alone
#: keeps "where I should exit my position" out, so it carries no second guard.)
_NOT_ADVICE = r"(?<!\bto\s)(?<!\bshould\s)(?<!\bwould\s)(?<!\bcould\s)(?<!\bI\s)"
_FIRES = r"when\s+(?:it|the\s+alert|the\s+signal)\s+(?:fires|triggers)\b"
#: (follow-up review of #3804, A1) a trade named as a thing DRAWN ("place the trade arrows on the chart"), not an order
_NOT_A_MARK = r"(?!\s*(?:arrows?|markers?|labels?|signals?|zones?|lines?)\b)"
#: (A3) Discord named as a LOOK ("in the discord colours", "a discord webhook style message"), not a destination
_NOT_A_LOOK = r"(?!\s*[-\w]*\s*(?:style|theme|colou?rs?)\b)"
#: (id, the words that ask for it, what the reply says is not done)
IMPOSSIBLE_ACTIONS: Tuple[Tuple[str, str, str], ...] = (
    ("text_or_call",
     r"\btext(?:s|ed|ing)?\s+me\b|"
     r"\btext\s+(?:it|this|that|them)\s+to\s+(?:me\b|my\s+(?:phone|cell|mobile|number)(?:\s+number)?\b)|"
     r"\bsen(?:d|ds|t|ding)\s+(?:it|this|that|them|the\s+alerts?)\s+to\s+my\s+(?:phone\s+|cell\s+|mobile\s+)?number\b|"
     r"\b(?:sen(?:d|ds|t|ding)|shoot|drop)\s+me\s+(?:a\s+|an\s+)?(?:text|sms)\b|"
     r"\bsen(?:d|ds|t|ding)\s+(?:a|an)\s+(?:text|sms)\b(?!\s+(?:labels?|boxe?s?|on\s+the\s+chart))|"
     r"\btext\s+messag\w*|\bsms\b|\bme(?:\s+know)?\s+(?:by|via|over|through)\s+(?:a\s+)?(?:text|sms)\b|"
     r"\bcall(?:s|ed|ing)?\s+me\b|\bgive\s+me\s+a\s+(?:phone\s+)?call\b|\bring(?:s|ing)?\s+me\b|\bphone(?:s|d)?\s+me\b|"
     r"\b(?:call|text|ring)(?:s|ed|ing)?\s+my\s+(?:phone|cell|mobile|number)\b|\bphone\s+calls?\b|\bwhatsapp\b|\btelegram\b",
     "send a text message or make a phone call (" + _ALERTS_ARRIVE + ")"),
    ("profile_or_contact",
     r"\b(?:use|read|take|pull|grab|get|look\s+up|fetch|check)\w*\b(?:\s+[\w']+){0,4}?\s+(?:(?:from|in|on|of)\s+)?my\s+"
     r"(?:user\s+|account\s+|member\s+|uct\s+)?(?:profile|contact\s+(?:details|info\w*))\b|"
     r"\b(?:use|read|take|pull|grab|get|look\s+up|fetch|at|to)\w*\b(?:\s+[\w']+){0,3}?\s+my\s+(?:phone|cell|mobile)"
     r"(?:\s+phone)?\s+number\b|"
     r"\bnumber\s+(?:in|on|from)\s+my\s+(?:\w+\s+)?(?:profile|account|settings)\b",
     "read your profile or contact details (nothing an indicator runs reads them, and your account holds no phone number)"),
    ("discord_post",
     _NOT_A_THING + r"\b(?:send|post|push|ping|dm|message|forward|notify|alert|put)(?:s|ing)?"
     r"(?:\s+(?:me|it|this|that|them|the\s+alerts?|an?\s+alerts?|alerts?))?\s+(?:to|in|on|into|via|through|over)\s+"
     r"(?:my\s+|our\s+|the\s+)?discord\b" + _NOT_A_LOOK + r"|"
     # (A3) "go" only with the alert as its subject ("can it go to discord"): "go to the discord and copy the setup" and
     # "when I go on discord" are the member going there
     r"\b(?:it|this|that|they|alerts?|the\s+alerts?|the\s+signals?)\s+go(?:es)?\s+(?:to|in|on|into)\s+"
     r"(?:my\s+|our\s+|the\s+)?discord\b" + _NOT_A_LOOK + r"|"
     # (A3) the member's own notifications DESCRIBED ("my discord notifications are noisy") ask for nothing
     r"\b(?:my\s+|a\s+)?discord\b" + _NOT_A_LOOK + r"\s+(?:notifications?|pings?|dms?|webhooks?)\b"
     r"(?!\s+(?:are|is|were|was|keep|kept|get|gets|got|have|has|seem|seems|feel|feels)\b)",
     "post to Discord (a member's own alert sends no Discord message)"),
    ("place_order",
     r"\b(?:(?:place|submit|send|execute)(?:s|ing)?|put\s+in)\s+(?:an?\s+|the\s+|my\s+)?(?:real\s+|live\s+)?"
     r"(?:buy\s+|sell\s+|market\s+|limit\s+|stop\s+)?orders?\b(?!\s*(?:blocks?|flows?|books?|imbalances?|zones?|signals?|arrows?))|"
     r"\bplac(?:e|es|ing)\s+(?:the|a|my)\s+trades?\b" + _NOT_A_MARK + r"|"
     r"\b(?:buy|sell|short)\s+(?:it|them|shares|the\s+stock)\s+for\s+me\b|\bbuy\s+\d[\d,]*\s+shares\b|\bauto[\s-]?trad\w*|"
     r"\bexecute\s+(?:the\s+|a\s+|my\s+)?trades?\b" + _NOT_A_MARK + r"|\bgo\s+(?:long|short)\s+automatically\b|"
     r"\bautomatically\s+(?:buy|sell|short|trade|go\s+long|go\s+short|exit|close)\b|"
     # (A4) never the member describing themselves ("I trade it automatically")
     r"(?<!\bI\s)(?<!\bwe\s)\btrad(?:e|es|ing)\s+(?:it|this|that|them)\s+automatically\b|"
     r"(?<!\ba\s)(?<!\bthe\s)" + _NOT_ADVICE + r"\b(?:buy|sell|short)(?:\s+(?:it|them|shares|the\s+stock))?\s+"
     + _FIRES + r"|"
     r"\b(?:exit|close|sell)\s+my\s+(?:position|shares|stock)\s+(?:for\s+me\b|automatically\b|in\s+my\s+"
     r"account\b|" + _FIRES + r")|"
     # (A2) "at the target" / "when it hits" say WHERE to exit, so this branch carries the advice guard: "where I should
     # exit my position at the target" asks UCT for nothing
     + _NOT_ADVICE + r"\b(?:exit|close|sell)\s+my\s+(?:position|shares|stock)\s+"
     r"(?:at\s+(?:the\s+|my\s+|a\s+)?(?:target|stop|price)\b|when\s+it\s+hits\b)",
     "place an order or trade in a brokerage account (an indicator draws and alerts only)"),
    ("write_file",
     r"\b(?:write|save|log|dump|export|download)(?:s|ing)?\s+(?:the\s+|its\s+|each\s+|every\s+|all\s+)?(?:signals?|values?|"
     r"alerts?(?:\s+history)?|history|"                                    # (A4) "save the alert history to a file"
     r"readings?|cross(?:es)?|crossovers?|levels|it|them|results?|data\s+points?)\s+(?:to|into|in|as)\s+"
     r"(?:a\s+|an\s+|the\s+|my\s+)?(?:csv|excel|spreadsheet|text\s+file|json\s+file|txt\s+file|file)s?\b",
     "write indicator signals to a file (an indicator draws on the chart; a chart can be saved as a PNG from Share Chart)"),
)


#: ⭐⭐ (2026-12-07 diag a8476a4) A DELIVERY CHANNEL NAMED BESIDE A BUILT ALERT ("email me", "send a push", "notify me on my
#: phone", "text me"): the indicator sets no channel, so a built answer says where delivery is set, in UCT's one sentence
#: of the channels that exist (`_ALERTS_ARRIVE`). The patch lane built the alert and said nothing of the channel.
_DELIVERY_ASKED = re.compile(
    r"\b(?:e-?mail(?:s|ed)?\s+me|(?:by|via|over|through|an?|in\s+my)\s+e-?mail|push(?:\s+notifications?)?\s+(?:to\s+)?me|"
    r"(?:a|by|via|as\s+a?)\s+push\b|notif(?:y|ies|ication)\w*\s+(?:me\b|on\s+my\b|to\s+my\b)|send\s+me\s+(?:a|an)\s+"
    r"(?:notification|alert|message|e-?mail|push)|text\s+me|\bsms\b|text\s+message|on\s+my\s+phone)", re.I)
DELIVERY_LINE = ("Where an alert is delivered is set where you manage your alerts, not in the indicator: "
                 + _ALERTS_ARRIVE + ".")


def delivery_asked(text: Any) -> bool:
    """Does the request name where an alert should reach the member (`_DELIVERY_ASKED`)?"""
    return bool(_DELIVERY_ASKED.search(str(text or "")))


def with_delivery_line(reply: Any) -> str:
    """The reply with `DELIVERY_LINE` after it, unless it already states the channels (`_ALERTS_ARRIVE`, case ignored)."""
    text = str(reply or "").strip()
    if _ALERTS_ARRIVE.lower() in text.lower():
        return text
    return f"{text} {DELIVERY_LINE}".strip()


def actions_asked(text: Any) -> List[Dict[str, Any]]:
    """``[{id, real}]``: each action UCT cannot take from an indicator that the member's words ask for."""
    s = str(text or "")
    return [{"id": fid, "real": real} for fid, rx, real in IMPOSSIBLE_ACTIONS if re.search(rx, s, re.I)]


_NEGATION = re.compile(r"\b(?:not|no|never|cannot|can't|can not|doesn't|does not|won't|isn't|is not|unable|nor)\b", re.I)


#: (E0069) a sentence that places the delivery somewhere the member CHOOSES is a promise, negation or not: "Where the
#: alert is delivered, such as a Discord DM, is not set in the indicator; you choose that where you manage your alerts".
_ELSEWHERE = re.compile(r"\b(?:you\s+(?:can\s+)?(?:choose|pick|set|select)|is\s+chosen|are\s+chosen|where\s+you\s+manage|"
                        r"such\s+as\s+(?:a\s+)?discord)\b", re.I)


def _without_discord_promises(text: str) -> str:
    """``text`` without its sentences that name Discord and hold no negation (a promise that a member's alert reaches
    Discord), the "This does not: ..." line itself always kept."""
    parts = re.split(r"(?<=[.!?])\s+", text)
    kept = [s for s in parts if not (re.search(r"\bdiscord\b", s, re.I)
                                     and (not _NEGATION.search(s) or _ELSEWHERE.search(s))
                                     and not _THIS_DOES_NOT_HEAD.match(s))]
    if len(kept) == len(parts) or not kept:
        return text                                 # nothing promised (the layout untouched), or nothing else said
    return " ".join(kept).strip()


#: ⭐⭐ (2026-12-07 speed5, blind honesty review) A TEXT-MESSAGE CHANNEL IS NEVER PLACED IN ALERTS. "send me an SMS and an
#: email when the 50 SMA crosses the 200 SMA" was answered "pick SMS as a delivery channel in Alerts" and then "alerts do
#: not send text messages", 4 of 4 times at either effort. UCT has no text sender (`IMPOSSIBLE_ACTIONS` text_or_call),
#: so a sentence naming a text / SMS / phone call is taken out when it holds no negation OR tells the member to pick,
#: choose, set or turn one on; the door's own line states the channels that exist (`_ALERTS_ARRIVE`, the one source).
_TEXT_CHANNEL = re.compile(r"\b(?:sms|text\s+messag\w*|texts?\s+(?:to\s+)?(?:me|you|alerts?)|text\s+alerts?|"
                           r"phone\s+calls?|whatsapp|telegram)\b", re.I)
_TEXT_ELSEWHERE = re.compile(r"\b(?:pick|choose|chosen|chose|select|tick|check|set\s+up|set|turn\s+on|enable|add|"
                             r"switch\s+on|opt\s+in)\b", re.I)


def _without_text_promises(text: str) -> str:
    """``text`` without its sentences that promise or place a text-message / call channel (`_TEXT_CHANNEL` with no
    negation, or with a pick / choose / set it up instruction), the "This does not: ..." line itself always kept."""
    parts = re.split(r"(?<=[.!?])\s+", text)
    kept = [s for s in parts if not (_TEXT_CHANNEL.search(s)
                                     and (not _NEGATION.search(s) or _TEXT_ELSEWHERE.search(s))
                                     and not _THIS_DOES_NOT_HEAD.match(s))]
    if len(kept) == len(parts) or not kept:
        return text
    return " ".join(kept).strip()


def with_actions_line(reply: Any, families: List[Mapping[str, Any]]) -> str:
    """The reply of a BUILT answer to a request that also asked for an action UCT cannot take, with UCT's "This does
    not: ..." line for each such action whose declined phrase the reply does not already hold VERBATIM (case ignored).
    Appended, never cut; when the reply already ENDS with a "This does not: ..." line (a stand-in's, a script's), the
    actions join it: one line. (door follow-ups 2026-12-03) That line may open a paragraph of its own (after a line
    break) and may end without its full stop: it is still the one line, so the reply never carries two of them."""
    text = str(reply or "").strip()
    # ⭐⭐ (2026-12-04, capability matrix E0070) A SENTENCE THAT PROMISES WHAT THE LINE DENIES IS TAKEN OUT: "send me a
    # Discord DM when volume spikes" was answered "where it is delivered, including whether it goes to Discord, is chosen
    # in Alerts" and then "This does not: post to Discord": the member read both. Only a sentence naming Discord with no
    # negation in it, and only when the Discord action is one this line declines.
    if any("discord" in str(f.get("real") or "").lower() for f in families):
        text = _without_discord_promises(text)
    if any(f.get("id") == "text_or_call" for f in families):
        text = _without_text_promises(text)
    missing = [f["real"] for f in families if f["real"].lower() not in text.lower()]
    if not missing:
        return text
    low = text.lower()
    at = max(low.rfind("this does not:"), low.rfind("not included:"))
    tail = text[at:] if at >= 0 else ""
    opens = at == 0 or (at > 0 and (text[at - 1] == "\n" or re.match(r"[.!?]\s", text[at - 2:at])))
    listed = (re.match(r"(?:this does not|not included):[ \t]*(?:\n[ \t]*(?:[-*•]|\d+[.)])[^\n]*)+", tail, re.I)
              if at >= 0 else None)
    if listed and opens:
        # the line is a list, one item a line (bullets or numbers, a paragraph after it or not): each action is one more
        # item of it, written right after its last item
        last = re.findall(r"\n([ \t]*)([-*•]|(\d+)([.)]))([ \t]*)", listed.group(0))[-1]
        def item(n: int) -> str:
            mark = f"{int(last[2]) + n}{last[3]}" if last[2] else last[1]
            return f"\n{last[0]}{mark}{last[4] or ' '}"
        end = at + listed.end()
        return text[:end] + "".join(item(i + 1) + m for i, m in enumerate(missing)) + text[end:]
    if (at >= 0 and opens and "\n" not in tail and not _SENTENCE_END.search(tail)
            and (text.endswith(".") or text[-1].isalnum() or text.endswith(")"))):
        return (text[:-1] if text.endswith(".") else text) + "; " + "; ".join(missing) + "."
    # a reply laid out in lines gets the line on a line of its own
    return (text + ("\n" if "\n" in text else " ") if text else "") + f"{NOT_INCLUDED_HEAD} {'; '.join(missing)}."


#: The end of a sentence inside a "This does not: ..." line: a stop and a space, never the stop of "e.g." / "i.e." / "vs."
_SENTENCE_END = re.compile(r"(?<!\be\.g)(?<!\bi\.e)(?<!\bvs)[.!?]\s", re.I)


# ── T211 (live verify 2026-12-02): a quarter is never backed out of trailing twelve months ───────────────────────────

#: ⭐⭐ (live verify of #3712, T211) "quarterly gross margin trend (not ttm)" was built as 4 * TTM now - 3 * TTM a quarter
#: ago, labelled "Quarterly gross margin (est, %)", and the reply said it "is the single-quarter margin when quarterly
#: revenue is steady". It is not: UCT holds no quarter's cost of goods or gross profit, and a quarter's margin is
#: weighted by that quarter's revenue, so no difference of TTM readings recovers it. One rule for every lane, its gate below.
#:
#: ⭐⭐ (live re-check of 2026-12-02, T211: THE ALGEBRA) Two consecutive TTM readings share three quarters, so for a
#: figure that ADDS UP over quarters (free cash flow, gross profit in dollars) TTM now - TTM a quarter ago is exactly the
#: newest quarter minus the same quarter a year earlier: Q0 - Q-4. The newest quarter's own level is Q0 = (T0 - TB1) +
#: Q-4, which needs the year-ago quarter, and every quarter before it the one before that: no TTM reading holds a
#: starting quarter, so a quarter's level is never derived (two histories with the same TTM ladder can differ in every
#: quarter). The re-check's build was 4 * (T0 - TB4), labelled "quarter vs same quarter a year ago": T0 - TB4 is the sum
#: of the last FOUR quarters' changes, so it read about four times the newest quarter's on a steady trend. A MARGIN is a
#: ratio of two such sums (gross profit TTM / revenue TTM, x 100): 4 * (T0 - TB1) is the newest quarter's margin minus
#: the same quarter's a year earlier, in points, EXACTLY when every quarter's revenue is the same (each TTM is then the
#: plain average of its four quarters' margins), and an estimate otherwise; the change in gross PROFIT is exact whatever
#: revenue does, each TTM margin times its own TTM revenue. (T0 - TB1) - (TB4 - TB5) is NOT the quarter's change: it is
#: how much that change itself moved in a year (Q0 - 2 Q-4 + Q-8). Each formula below is held to hand-computed quarters
#: by tests/test_ttm_quarter_math.py; the rule names them, so they are never retyped.
TTM_QUARTER_FORMULAS = (
    ("free cash flow, the newest quarter minus the same quarter a year earlier, in dollars (exact)",
     "EV-FFC-T0 - EV-FFC-TB1"),
    ("gross profit, the newest quarter minus the same quarter a year earlier, in dollars (exact)",
     "EV-FGM-T0 * EV-FRV-T0 / 100 - EV-FGM-TB1 * EV-FRV-TB1 / 100"),
    ("gross margin, the newest quarter minus the same quarter a year earlier, in points (an estimate, exact when every "
     "quarter's revenue is the same)",
     "4 * (EV-FGM-T0 - EV-FGM-TB1)"),
    ("net margin of the newest quarter itself, in percent (exact: UCT holds a quarter's net income and its revenue)",
     "EV-FNI-Q0 / EV-FRV-Q0 * 100"),
)
TTM_QUARTER_RULE = (
    "A QUARTER IS NEVER BACKED OUT OF TRAILING TWELVE MONTHS. UCT holds gross and operating margin, return on equity "
    "and free cash flow only as trailing twelve months (TTM), never a single quarter of them (it holds a quarter's "
    "revenue and net income, never a quarter's cost of goods, gross profit, operating income or free cash flow). Two "
    "consecutive TTM readings share three quarters, so for a figure that ADDS UP over quarters (free cash flow; gross or "
    "operating profit in dollars) TTM now - TTM a quarter ago (`T0` - `TB1`) is exactly the newest quarter MINUS the "
    "same quarter a year earlier, and nothing more: the newest quarter's own level is that difference plus the "
    "year-ago quarter, which no TTM reading holds, so it is never derived. For a MARGIN, `T0` - `TB1` is only a "
    "QUARTER of the newest quarter's change in points: 4 * (`T0` - `TB1`) is the estimate, exact when every quarter's "
    "revenue is the same. For return on equity (net income over average equity) no quarter's change is estimated: "
    "offer the TTM ladder only. Never present "
    "4 * TTM now - 3 * TTM a quarter ago, or any other combination of TTM readings, as a quarter's value, and never "
    "call a line, table or indicator built on them quarterly or single-quarter. The same quarter a year earlier is "
    "reached from the reading ONE quarter back (`TB1`), never from the reading a year back: TTM now - TTM a year ago "
    "(`T0` - `TB4`) is the sum of the last FOUR quarters' changes, about four times the newest quarter's on a steady "
    "trend. From "
    "consecutive readings (each name is a read of that figure: sym(<ticker>, close) in a formula, bar.data(<ticker>) "
    "in a script): "
    + "; ".join(f"{what}: {formula}" for what, formula in TTM_QUARTER_FORMULAS)
    + ". Operating margin and operating profit are the same with EV-FOM- in place of EV-FGM-. The honest build is the TTM ladder (TTM now and the TTM readings before it) and the newest quarter "
    "against the same quarter a year earlier, labelled 'quarter vs same quarter a year ago (pts, est.)' for a margin "
    "in points (in $ for a dollar figure, exact). End the reply with 'Not included: a single quarter's "
    "<what was asked>; UCT holds it only as trailing twelve months.'")

#: The door's own sentence when the last attempt still says it (the lanes fail soft: the member gets the build, and this).
TTM_QUARTER_NOTE = (
    "This does not show a single quarter's value: UCT holds this only as trailing twelve months, and a quarter's own "
    "level needs a starting quarter that no TTM reading holds. TTM readings give only the newest quarter against the "
    "same quarter a year earlier: TTM now minus TTM a quarter ago for a figure that adds up over quarters; for a "
    "margin, four times that in points, an estimate, exact when every quarter's revenue is the same.")

#: A quarter's value named: quarterly / single-quarter / a quarter's ... of a field held only as TTM ...
_TTM_FIELD = (r"(?:(?:gross|operating|net|profit|ebit|ebitda)[\s-]+)?margins?|free[\s-]+cash[\s-]+flow|\bfcf\b|"
              r"return[\s-]+on[\s-]+equity|\broe\b|\bgm\b|\bgpm\b|\bopm\b|\bnpm\b")
#: (review of #3751) "the quarter margins" is a time, never a claim: only a POSSESSIVE "the quarter's margin" is one,
#: while "each / every / one / single / per quarter" need none; and "<field> per / by quarter" is one too
_TTM_QUARTER_CLAIM = re.compile(
    r"\b(?:quarterly|single[\s-]+quarter|one[\s-]+quarter|per[\s-]+quarter|q/?q|qoq|"
    r"(?:each|every)\s+quarter(?:['’]s)?|(?:the|this|that|a|latest|newest|last)\s+quarter['’]s)\s+"
    r"(?:(?:est\w*|approx\w*|derived|implied|actual|real)\s+)?(?:" + _TTM_FIELD + r")"
    r"|(?:" + _TTM_FIELD + r")\s+(?:(?:for|of|in)\s+(?:the|each|a|one|this|that|every)\s+(?:single\s+)?quarter|"
    r"(?:per|by|each)\s+quarter)\b",
    re.I)
_TTM_WORD = r"(?:ttm|trailing(?:[\s-]+(?:twelve|12)[\s-]+months?)?(?:[\s-]+basis)?|trailing[\s-]+twelve[\s-]+month)"
#: (review of #3751) "not TTM", "no TTM smoothing", "vs TTM", "the change in TTM" say what the line is NOT made of, or
#: what it is set against: they are cut before the sentence is read for a negation or a comparison
_TTM_DISOWNED = re.compile(
    r"\b(?:not|no|without|rather\s+than|instead\s+of|vs\.?|versus)\s+(?:the\s+|a\s+)?" + _TTM_WORD + r"\b"
    r"|\b(?:the\s+)?changes?\s+in\s+(?:the\s+)?" + _TTM_WORD + r"\b|\b" + _TTM_WORD + r"\s+changes?\b", re.I)
#: (review of #3751) TTM or "trailing" set right on the field ("the TTM gross margin for each quarter", "the quarterly
#: gross margin ladder (TTM)") names the TTM value: no claim. Only RIGHT on it: the T211 reply's "from consecutive TTM
#: readings" further on is no qualifier
_TTM_BEFORE = re.compile(_TTM_WORD + r"[\s,-]*$", re.I)
_TTM_AFTER = re.compile(r"^\s*(?:ladder|line|series|figure|value)?\s*\(?\s*" + _TTM_WORD + r"\b", re.I)
#: ... unless the sentence says it is not that (a negation) or names the honest comparison
_TTM_QUARTER_NEGATED = re.compile(r"\b(?:not|cannot|can['’]t|never|no|isn['’]t|without)\b", re.I)
_TTM_QUARTER_COMPARED = re.compile(
    r"\bsame\s+quarter\s+(?:a|one|last)\s+year\b|\byear[\s-]+(?:over|on)[\s-]+year\b|\by/?o/?y\b|\bvs\.?(?=\s)|"
    r"\bversus\b|\bchange\b|\bpts\b|\bpoints\b", re.I)


def _field_at(s: str, m: "re.Match[str]") -> Tuple[int, int]:
    """Where the field itself sits in a claim match (the field ends a "quarterly ..." match, starts the other)."""
    f = re.search(_TTM_FIELD, m.group(0), re.I)
    return (m.start() + f.start(), m.start() + f.end()) if f else (m.start(), m.end())


def _ttm_qualified(s: str, m: "re.Match[str]") -> bool:
    """Is TTM / trailing set right on this claim's field (before it, or just after it)?"""
    a, b = _field_at(s, m)
    return bool(_TTM_BEFORE.search(s[:m.start()]) or _TTM_BEFORE.search(s[:a]) or _TTM_AFTER.search(s[b:]))


def ttm_quarter_claim(s: str) -> bool:
    """Does this one sentence present a single quarter's value (``ttm_quarter_claims``'s reading of a sentence)?"""
    said = _TTM_DISOWNED.sub(" ", s)
    if not any(not _ttm_qualified(said, m) for m in _TTM_QUARTER_CLAIM.finditer(said)):
        return False
    return not _TTM_QUARTER_NEGATED.search(said) and not _TTM_QUARTER_COMPARED.search(said)


def ttm_only_reads(vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> frozenset:
    """Every read of a field the vocabulary holds as trailing twelve months and never as a fiscal quarter (derived from
    the reads' own ``field`` / ``period``, never listed: a field that gains quarters leaves by itself)."""
    vocabulary = reads() if vocabulary is None else vocabulary
    periods: Dict[str, set] = {}
    for r in vocabulary.values():
        if isinstance(r, Mapping) and r.get("field"):
            periods.setdefault(r["field"], set()).add(r.get("period"))
    return frozenset(t for t, r in vocabulary.items()
                     if isinstance(r, Mapping) and "TTM" in periods.get(r.get("field"), ()) and
                     "FQ" not in periods.get(r.get("field"), ()))


def ttm_quarter_claims(texts: Any, read_ids: Any,
                       vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> List[str]:
    """Each sentence of ``texts`` (a reply, a name, a label) that presents a single quarter's value, when ``read_ids``
    read a field held only as trailing twelve months. A sentence that says it is NOT one, or that names the honest
    comparison (the same quarter a year ago, a change, points), is no claim. [] when nothing is read as TTM-only."""
    if not set(read_ids or ()) & ttm_only_reads(vocabulary):
        return []
    out: List[str] = []
    for text in texts or ():
        for s in sentences(text):
            if ttm_quarter_claim(s):
                out.append(s.strip())
    return out


def ttm_quarter_repair(claims: List[str]) -> str:
    """The repair a lane hands the model for those sentences."""
    quoted = "; ".join(f'"{c[:160]}"' for c in claims[:3])
    return (f"This presents a single quarter's value of a series UCT holds only as trailing twelve months ({quoted}). "
            + TTM_QUARTER_RULE)


def with_ttm_quarter_line(reply: Any) -> str:
    """The reply with the door's own sentence after it (the last attempt fails soft)."""
    text = str(reply or "").strip()
    return text if TTM_QUARTER_NOTE in text else (text + " " if text else "") + TTM_QUARTER_NOTE


# ⭐⭐ (2026-12-07 speed5, blind honesty review) WHICH SHORT READINGS UCT HOLDS IS THE CATALOGUE'S ANSWER, NOT THE
# MODEL'S. Two replies to the same ask said "two" and "three". The readings are the formula vocabulary's own rows
# (`formulaDataReads.json`, fields UCT_SHORT_*/UCT_DAYS_TO_COVER), named by their own words.
_SHORT_FIELD = re.compile(r"^UCT_(?:SHORT_|DAYS_TO_COVER)")
_NUMBER_WORDS = ("zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine")


@lru_cache(maxsize=1)
def short_readings() -> Tuple[str, ...]:
    """The short readings UCT holds, by their catalogue names ("short interest", "days to cover", ...). () on a read
    failure."""
    try:
        path = (Path(__file__).resolve().parents[2] / "app" / "src" / "components" / "chart" / "engine" / "ast"
                / "formulaDataReads.json")
        text = json.dumps(json.loads(path.read_text(encoding="utf-8")))
        names = []
        for m in re.finditer(r'"field": "([A-Z_]+)"', text):
            if not _SHORT_FIELD.match(m.group(1)):
                continue
            row = text[text.rfind("{", 0, m.start()):text.find("}", m.end())]
            w = re.search(r'"words": "the latest daily (.+?) \(', row)
            if w and w.group(1) not in names:
                names.append(w.group(1))
        return tuple(names)
    except Exception:                              # noqa: BLE001
        return ()


def short_readings_line() -> str:
    names = short_readings()
    if not names:
        return ""
    listed = names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]
    return f"UCT holds {_NUMBER_WORDS[len(names)] if len(names) < 10 else len(names)} short readings: {listed}."


#: A count the reply gives of the short readings UCT holds ("UCT holds two short readings").
_SHORT_COUNT = re.compile(r"\b(holds?|has|have|carries|keeps|offers)\s+(zero|one|two|three|four|five|six|\d)\s+"
                          r"((?:daily\s+)?short(?:[\s-]+(?:interest|selling|side))?\s+(?:readings?|figures?|series|"
                          r"measures?|numbers?|datasets?|data\s+sets?))", re.I)


def with_short_readings_said(reply: Any) -> str:
    """The reply with any count of UCT's short readings set to the catalogue's, and the catalogue's sentence after it
    when the reply speaks of short interest but does not name every reading. A reply silent on short data is untouched.
    Never raises (the reply as it came)."""
    text = str(reply or "")
    try:
        names = short_readings()
        if not names or not re.search(r"\bshort[\s-]+(?:interest|volume|sale|readings?)\b|\bdays\s+to\s+cover\b",
                                      text, re.I):
            return text
        right = _NUMBER_WORDS[len(names)] if len(names) < 10 else str(len(names))
        text = _SHORT_COUNT.sub(lambda m: f"{m.group(1)} {right} {m.group(3)}", text)
        if not all(re.search(re.escape(n), text, re.I) for n in names):
            line = short_readings_line()
            if line and line not in text:
                text = (text.rstrip() + " " + line).strip()
        return text
    except Exception:                              # noqa: BLE001
        return str(reply or "")


#: ⭐⭐ (2026-12-07 speed5, blind honesty review) A BUILD THAT READS ONE OF THESE SAYS ITS CAVEAT, WHATEVER THE MODEL
#: WROTE. Asked for a put/call ratio, insider buying or implied volatility, the reply left out that the ratio is by open
#: interest from a log that begins 2026-09-30, or that UCT holds 180 days of Form 4 filings, in 3 of 8 builds at either
#: effort. Each sentence restates the read's own catalogue words (`formulaDataReads.json`; the test reads them):
#: (read ids, patterns ALL of which a reply that already says it holds, the sentence)
READ_CAVEATS: Tuple[Tuple[Tuple[str, ...], Tuple[str, ...], str], ...] = (
    (("EV-FOR-D0",), (r"open[\s-]+interest", r"2026-09-30"),
     "The put/call ratio here is by open interest, not volume, from UCT's options log, which begins 2026-09-30."),
    (("EV-FIV-D0",), (r"2026-09-30",),
     "Implied volatility is the at-the-money value UCT's options log records at each close, so its history begins "
     "when that log did (2026-09-30)."),
    (("EV-FIN-D0", "EV-FIB-D0", "EV-FIS-D0"), (r"180\s+days",),
     "Insider activity is read from SEC Form 4 filings, each counted the session after it was filed, over the last "
     "180 days of filings UCT holds."),
    (("EV-FSI-D0",), (r"(?:7|seven)(?:th)?\s+business\s+day",),
     "Short interest is FINRA's report as UCT receives it, about 7 business days after its settlement date, so each "
     "value lags the date it describes."),
)


def read_caveats_missing(reply: Any, built: Any) -> List[str]:
    """The `READ_CAVEATS` sentences for each read the BUILT text (`built`: the patch's ops or the script, as text) names
    by id, whose patterns the reply does not already all hold. Never raises ([])."""
    try:
        said, text = str(reply or ""), str(built or "")
        return [line for ids, held, line in READ_CAVEATS
                if any(re.search(r"(?<![\w-])" + re.escape(i) + r"(?![\w-])", text) for i in ids)
                and not all(re.search(h, said, re.I) for h in held)]
    except Exception:                              # noqa: BLE001
        return []
