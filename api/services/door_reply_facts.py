"""(2026-12-22, a full measurement of the Create an Indicator tab) THE BUILD WAS RIGHT AND THE REPLY SAID SOMETHING FALSE.

Four graded replies whose build was right or nearly right, each with a sentence that was false or was the door's own
machine text. Every one traced to a line the door writes or a check the door runs, so each is settled here, from what the
door already knows, with no call to a model and nothing changed in what a model reads:

1. `boundaries_with_settings` (`DOOR_CLAIM_SETTING_BOUNDARY`). The reply said a gap counts when it is "at least 1%". The
   program tests `>= <the gap setting>`, whose default is 1, and somewhere else tests another quantity with `> 1`. The
   boundary check (`reply_claims._boundary_whys`) reads comparisons against WRITTEN numbers only, so it saw `> 1`, called
   the sentence false and the door cut it: the one sentence that described every row of the table. A comparison against
   a setting whose default is that number is a comparison at that number.
2. `drawing_words` (`DOOR_PLAIN_DRAWN_LINE`). With that sentence gone the door wrote its own: "What it draws over the
   candles: drawn a table." The list's items are things ("a table"), never a participle.
3. `said_of_parts` (`DOOR_UNBUILT_READS_WRITER`). And then "Not added yet:" with a part the cut sentence had
   described. What the writer said of the build, cut or not, is read before a part is called missing: unsure is silent.
   `named_parts_only` (`DOOR_UNBUILT_NAMED_ONLY`; `DOOR_UNBUILT_BY_NAME=off` silences the list by name altogether): the
   same line over three studies pasted from other platforms listed their variables and `If` lines as parts left out,
   and one bare word of a pair. An ask that holds code has no parts to cut at its semicolons.
4. `daily_notes_true` (`DOOR_DAILY_NOTE_TRUE`). "calendar days since the report, for the latest earnings report exists
   only as a daily value ..." under a build that declared that read and never read it. A read the program never reads is
   not spoken of, and one it does read is named as a sentence begins.
5. A fund has no earnings reports, and "the data it reads was not ready for the test" under a build made of them says
   they are on their way. Two places, by what the door knows:
   * `fund_refusal` (`DOOR_FUND_REFUSAL_PLAIN`). Where the symbol index types the chart's symbol a fund, the lane already
     sends such a build back (`script_js_conversation.fund_financial_problem`), and a writer that cannot build it
     another way left the member "the assistant did not return a program the sandbox can run". Said plainly now: it
     is a fund, a fund has none, open a company's stock.
   * `symbol_none_line` (`DOOR_SYMBOL_HAS_NONE`). Where that gate did not fire (an index, or a symbol the index does
     not type) and the build shipped untested, the "not ready" line is replaced only when the door knows the symbol has
     none: it is an index, or the figures in hand for it say so (`door_chart_reads.HeldNone`).
6. `with_closed_day_truth` (`DOOR_CLOSED_DAY_TRUTH`). A reply that counts today's session among the days listed, over
   a build whose every daily value is `bar.tf('D', ...)`, which answers with the last FINISHED day on every bar (`api/data/script_lane_contract.md`).
7. `reason_true` (`DOOR_CHOICE_REASON_TRUE`). A "Not included:" item for a rule left out by choice, ending in a reason
   that its rating "is not available on this chart", two sentences before the door's own "UCT holds the latest daily UCT
   RS Rating, so that part can be added". The reason is the false half; the item stays without it.

Each is a narrowing: a sentence is taken out, or a line reworded, only where the door holds the fact. Each has its own
switch (`<NAME>=off` gives the reply as it was) and none ever raises.
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence

BOUNDARY_ENV = "DOOR_CLAIM_SETTING_BOUNDARY"
DRAWN_ENV = "DOOR_PLAIN_DRAWN_LINE"
PARTS_ENV = "DOOR_UNBUILT_READS_WRITER"
PROVABLE_ENV = "DOOR_UNBUILT_NAMED_ONLY"
BY_NAME_ENV = "DOOR_UNBUILT_BY_NAME"
DAILY_ENV = "DOOR_DAILY_NOTE_TRUE"
NONE_ENV = "DOOR_SYMBOL_HAS_NONE"
FUND_ENV = "DOOR_FUND_REFUSAL_PLAIN"
CLOSED_ENV = "DOOR_CLOSED_DAY_TRUTH"
REASON_ENV = "DOOR_CHOICE_REASON_TRUE"


def on(env: str) -> bool:
    try:
        return (os.environ.get(env) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


# ── 1. a comparison against a setting is a comparison at its default ──────────────────────────────────────────────
_NUM = r"-?\d+(?:\.\d+)?"
#: a JavaScript setting with a number for its default: `gap: {type: 'float', default: 1, ...}`
_JS_SETTING = re.compile(r"([A-Za-z_$][\w$]*)\s*:\s*\{([^{}]*)\}")
_JS_DEFAULT = re.compile(r"\bdefault\s*:\s*(" + _NUM + r")\s*(?:[,}]|$)")
_JS_NUMBER_TYPE = re.compile(r"\btype\s*:\s*['\"](?:int|float|number)['\"]")
#: a Pine setting: `gap = input.float(1.0, ...)`, `len = input(14)`, `x = input.int(defval = 5, ...)`
_PINE_SETTING = re.compile(r"(?m)^\s*(?:var\s+)?(?:(?:int|float)\s+)?([A-Za-z_]\w*)\s*=\s*input(?:\.(?:int|float))?\s*\(\s*"
                           r"(?:defval\s*=\s*)?(" + _NUM + r")\s*[,)]")
_CLASS = {">=": "GE", ">": "GT", "<=": "LE", "<": "LT"}
_FLIP = {">=": "<=", "<=": ">=", ">": "<", "<": ">"}
_SIDE = {"GE": "up", "GT": "up", "LE": "down", "LT": "down"}


def setting_defaults(code: Any) -> Dict[str, float]:
    """``{setting name: its default}`` for every setting of a program whose default is a written number. Never raises."""
    out: Dict[str, float] = {}
    try:
        text = code if isinstance(code, str) else ""
        for m in _JS_SETTING.finditer(text):
            default = _JS_DEFAULT.search(m.group(2))
            if default and _JS_NUMBER_TYPE.search(m.group(2)):
                out.setdefault(m.group(1), float(default.group(1)))
        for m in _PINE_SETTING.finditer(text):
            out.setdefault(m.group(1), float(m.group(2)))
    except Exception:                                  # noqa: BLE001
        return {}
    return out


def setting_boundaries(code: Any) -> Dict[float, set]:
    """``{number: {GE/GT/LE/LT}}``: every comparison of something against a SETTING alone (`x >= I.gap`, `gap <= x`,
    never `x >= I.gap * atr`), at the setting's default. Never raises ({})."""
    out: Dict[float, set] = {}
    try:
        text = code if isinstance(code, str) else ""
        for name, default in setting_defaults(text).items():
            ref = r"(?:[A-Za-z_$][\w$]*\s*\.\s*)*" + re.escape(name) + r"(?![\w$(\[.])"
            for m in re.finditer(r"(?<![<>=!])(>=|<=|>|<)(?!=)\s*" + ref + r"(?!\s*[*/+\-%^])", text):
                out.setdefault(default, set()).add(_CLASS[m.group(1)])
            for m in re.finditer(r"(?<![\w$.])" + ref + r"\s*(>=|<=|>|<)(?![=<>])", text):
                before = text[:m.start()].rstrip()[-1:]
                if before and before in "*/+-%^":       # an operand of a sum or a product, not the compared setting
                    continue
                out.setdefault(default, set()).add(_CLASS[_FLIP[m.group(1)]])
    except Exception:                                  # noqa: BLE001
        return {}
    return out


def boundaries_with_settings(built: Mapping[float, set], code: Any) -> Dict[float, set]:
    """``built`` (`reply_claims._code_boundaries`: the comparisons against written numbers) with the comparisons against
    settings added, ONLY at a number and on a side ``built`` already tests: the check judged a sentence there before and
    now sees every test at that number. A number or a side it never judged is left unjudged, so this can only spare a
    sentence, never find a new one false. Never raises (``built``)."""
    try:
        if not on(BOUNDARY_ENV):
            return dict(built)
        out = {n: set(c) for n, c in built.items()}
        for n, classes in setting_boundaries(code).items():
            held = out.get(n)
            if held:
                held |= {c for c in classes if any(_SIDE[c] == _SIDE[h] for h in built[n])}
        return out
    except Exception:                                  # noqa: BLE001
        return dict(built)


# ── 2. what a program draws, as things ─────────────────────────────────────────────────────────────────────────────
def drawing_words(calls: Sequence[str], after_outputs: bool) -> str:
    """The drawing calls of a program (``lines``, ``labels``, ``boxes``, ``a table``) as one item of the door's "What it
    draws" list. Lines made by a drawing call are "drawn lines" only beside plotted outputs, where a bare "lines" would
    read as those."""
    joined = lambda xs: ", ".join(xs[:-1]) + " and " + xs[-1] if len(xs) > 1 else xs[0]   # noqa: E731
    if not on(DRAWN_ENV):
        return "drawn " + joined(list(calls))
    return joined(["drawn lines" if c == "lines" and after_outputs else c for c in calls])


# ── 3. a part the writer described is not called missing ───────────────────────────────────────────────────────────
def said_of_parts(reply: Any, answer: Any) -> Any:
    """What `output_budget.unbuilt_parts` reads as said of the build: the reply as it ships and the writer's own reply
    (``answer['reply']``), which may hold a sentence the door cut for another reason. Never raises (``reply``)."""
    try:
        own = answer.get("reply") if isinstance(answer, Mapping) else None
        if not on(PARTS_ENV) or not isinstance(own, str) or not own.strip():
            return reply
        return f"{reply} {own}" if isinstance(reply, str) and reply.strip() else own
    except Exception:                                  # noqa: BLE001
        return reply


#: a line of code in any language a member pastes (a study, a system, an exploration): a declaration, an assignment,
#: a statement that ends in `;`, a call that opens the line
_CODE_LINE = re.compile(r"(?m)^[ \t]*(?:(?:input|inputs|def|var|vars|plot|study|strategy|indicator)\b[ \t:]|"
                        r"[A-Za-z_][\w.]*[ \t]*(?::=|=(?!=))|[A-Za-z_][\w.]*[ \t]*\([^\n]*\)[ \t]*;?[ \t]*$|[^\n]*;[ \t]*$)")
CODE_LINES = 3
#: a piece that is program text, whatever the rest of the ask is: an index, a call, a comparison, an assignment
_CODE_PIECE = re.compile(r"[\[\]{}()=<>]|\b\w+\.\w+\(")


def holds_code(message: Any) -> bool:
    """Does the ask hold pasted program text in ANY language (`CODE_LINES` lines that read as code)? Its commas,
    semicolons and `and`s are syntax: no piece cut at them is a part the member named. Never raises (False)."""
    try:
        return len(_CODE_LINE.findall(str(message or ""))) >= CODE_LINES
    except Exception:                                  # noqa: BLE001
        return False


def named_parts_only(parts: Any, asked: Any) -> List[str]:
    """``parts`` (`output_budget.unbuilt_parts`: pieces of the ask whose words the program names nowhere) without the
    ones a missing NAME does not show to be missing. That list is a match of words, and it was wrong every time it
    spoke in a full measurement (four replies, each over a build that had the part): a study pasted from another
    platform was cut at its semicolons into "parts" (its variables, its `If` lines), and one bare word of a pair
    ("<a> and <b> of the averages") was listed though the pair was one row. So: nothing for an ask that holds code
    (`holds_code`), never a piece that is program text, never a single word joined by "and" to the piece after it.
    `DOOR_UNBUILT_BY_NAME=off` says nothing by name at all (the writer's own `later` list is not this function's).
    Never raises ([]: unsure is silent)."""
    try:
        listed = [p for p in parts if isinstance(p, str) and p.strip()] if isinstance(parts, list) else []
        if not on(PROVABLE_ENV):
            return listed
        if not listed or not on(BY_NAME_ENV) or holds_code(asked):
            return []
        text = re.sub(r"\s+", " ", str(asked or ""))
        out = []
        for p in listed:
            if _CODE_PIECE.search(p):
                continue
            if " " not in p.strip() and re.search(r"(?<![\w-])" + re.escape(p.strip()) + r"\s+(?:and|plus|or|&)\s", text, re.I):
                continue
            out.append(p)
        return out
    except Exception:                                  # noqa: BLE001
        return []


# ── 4. the once-a-day sentence: only for a read the program reads, named as a sentence begins ──────────────────────
def read_in_code(source: Any, data_id: str) -> Optional[bool]:
    """Does the program read ``data_id`` anywhere but its `data: [...]` declaration? None when that cannot be told off
    the text (an id built in code, a read list that is a name: `bar.data(ids[k])`)."""
    try:
        text = re.sub(r"//[^\n]*|/\*.*?\*/", " ", source, flags=re.S) if isinstance(source, str) else ""
        quoted = re.compile(r"(['\"`])" + re.escape(data_id) + r"\1")
        if len(quoted.findall(text)) > 1:
            return True
        # a read by anything but a written id: `bar.data(id)`, `bar.data(IDS[i])`, a template string
        if re.search(r"\.\s*data\s*\(\s*(?!['\"])", text):
            return None
        return False
    except Exception:                                  # noqa: BLE001
        return None


def plain_read_name(name: Any) -> str:
    """A catalogue read's name as the start of a sentence: "calendar days since the report, for the latest earnings
    report" is "Calendar days since the report for the latest earnings report"."""
    text = re.sub(r",\s+as UCT knew it on each bar$", "", str(name or "").strip())
    text = re.sub(r",\s+(for|of|in|on)\s+", r" \1 ", text)
    return text[:1].upper() + text[1:] if text[:1].islower() else text


def daily_notes_true(said: Any, source: Any, chart: Any) -> str:
    """``said`` after `definition_conversation.with_daily_only_note`: the note of a declared read the program never
    reads is taken out, and each note that stays names its read plainly (`plain_read_name`). Never raises."""
    text = str(said or "")
    try:
        if not on(DAILY_ENV) or " exists only as a daily value" not in text:
            return text
        from api.services import definition_conversation as dconv
        from api.services import script_js_conversation as sjs
        for data_id in sjs.declared_data(source):
            for name in dconv.daily_only_names([data_id], chart):
                line = dconv.DAILY_ONLY_READ_NOTE.format(name=name)
                if line not in text:
                    continue
                if read_in_code(source, data_id) is False:
                    text = re.sub(r"\s{2,}", " ", text.replace(line, " ")).strip()
                else:
                    text = text.replace(line, dconv.DAILY_ONLY_READ_NOTE.format(name=plain_read_name(name)))
        return text
    except Exception:                                  # noqa: BLE001
        return str(said or "")


# ── 5. a symbol that has none of what the build reads ──────────────────────────────────────────────────────────────
#: said in place of `door_selfcheck_data.UNCHECKED_LINE`; opens as it does, so `reply_claims.DOOR_LINE` knows it
NONE_LINE = ("I couldn't test this one on your chart's bars. {why}, so what this builds from them stays empty on this "
             "chart: open it on a company's stock to see it draw.")
KIND_WHY = "{sym} is {kind}, and {kind} has no {what}"
HELD_WHY = "UCT holds no {what} for {sym} (a fund or an index has none)"
EARNINGS = "earnings reports"
FILINGS = "figures from company filings"
_EARNINGS_CALL = re.compile(r"\.\s*earnings\s*\(")


def none_kind(data_id: Any) -> Optional[str]:
    """`EARNINGS` / `FILINGS` for a data read only a company has (its earnings reports, a figure from its filings), else
    None. Never raises."""
    try:
        from api.services import ast_data_supply as ads
        r = ads.read_of(str(data_id or "").strip().upper())
        if not isinstance(r, Mapping) or r.get("family") != "financial":
            return None
        fin = ads.financial_read_of(str(data_id).strip().upper())
        if isinstance(fin, Mapping) and fin.get("store") == ads.FILINGS_STORE:
            return FILINGS
        return EARNINGS if "EARNINGS" in str(r.get("field") or "") else None
    except Exception:                                  # noqa: BLE001
        return None


#: the lane's reason when its last answer on a fund's chart was sent back for reading a company figure
FUND_REFUSAL = ("{sym} is a fund, and UCT holds no company figures (earnings reports, filings) for a fund, so this would "
                "draw nothing on {sym}. Open a company's stock and ask again.")


def fund_refusal(problem: Any, chart: Any) -> Optional[str]:
    """`FUND_REFUSAL` when ``problem`` (the last shape problem of a JavaScript turn that built nothing) is the lane's
    own "<SYM> is a fund: ..." (`script_js_conversation.FUND_FINANCIAL_WHY`), else None. Never raises."""
    try:
        from api.services import script_js_conversation as sjs
        sym = str(chart.get("sym") or chart.get("symbol") or "").strip().upper() if isinstance(chart, Mapping) else ""
        lead = sjs.FUND_FINANCIAL_WHY.split(":")[0].format(sym=sym)
        if not on(FUND_ENV) or not sym or not isinstance(problem, str) or not problem.startswith(lead + ":"):
            return None
        return FUND_REFUSAL.format(sym=sym)
    except Exception:                                  # noqa: BLE001
        return None


def symbol_kind(sym: Any) -> Optional[str]:
    """"an index" when ``sym`` is one of UCT's index symbols, else None: unknown is never a kind. (A symbol the index
    types a fund never reaches a shipped reply with such a read: `fund_refusal`.)"""
    try:
        from api import index_bars
        if index_bars.is_index(str(sym)):
            return "an index"
    except Exception:                                  # noqa: BLE001
        pass
    return None


def held_none(data_ids: Iterable[str], sym: str) -> bool:
    """Do the figures THIS PROCESS HOLDS for ``sym`` (no read, nothing queued) answer every one of ``data_ids`` with
    "this symbol has none" (`door_chart_reads.column` -> `HeldNone`: the document is ready, it holds no company, and
    the server is seen to hold the figure for another symbol)? Never raises (False)."""
    try:
        from api.services import door_chart_reads as der
        from api.services import pine_financial
        own = str(sym).strip().upper()
        doc = next((d for d in pine_financial.held_in_process()
                    if isinstance(d, Mapping) and str(d.get("symbol") or "").strip().upper() == own), None)
        ids = list(data_ids)
        if doc is None or doc.get("familyState") != "none" or not ids:
            return False
        for data_id in ids:
            read = der.read_of(data_id)
            if read is None or not isinstance(der.column(read, [], doc, own), der.HeldNone):
                return False
        return True
    except Exception:                                  # noqa: BLE001 -- not in hand, or not this symbol's: not known
        return False


def symbol_none_line(checked: Any, source: Any, chart: Any) -> Any:
    """``checked`` (the line the self-check leaves under a reply), with `door_selfcheck_data.UNCHECKED_LINE` ("the data it
    reads was not ready for the test") replaced by `NONE_LINE` when EVERY data read of the program is one only a company
    has and the door knows this symbol has none. Any other line, a program that also reads something else, or a symbol
    the door cannot place: ``checked`` as it was. Never raises."""
    try:
        from api.services import door_selfcheck_data
        from api.services import door_self_verify as dsv
        from api.services import script_js_conversation as sjs
        if not on(NONE_ENV) or checked != door_selfcheck_data.UNCHECKED_LINE or not isinstance(source, str):
            return checked
        where = dsv.chart_of(chart)
        if where is None or dsv.BUILT_READ_LIST.search(source):
            return checked
        sym = str(where[0]).strip().upper()
        ids = sjs.declared_data(source)
        kinds = [none_kind(d) for d in ids]
        if not ids or any(k is None for k in kinds):
            return checked
        read = set(kinds) | ({EARNINGS} if _EARNINGS_CALL.search(source) else set())
        what = f"{EARNINGS} or {FILINGS}" if len(read) > 1 else next(iter(read))
        kind = symbol_kind(sym)
        if kind:
            return NONE_LINE.format(why=KIND_WHY.format(sym=sym, kind=kind, what=what))
        if set(kinds) == {EARNINGS} and held_none(ids, sym):
            return NONE_LINE.format(why=HELD_WHY.format(sym=sym, what=what))
        return checked
    except Exception:                                  # noqa: BLE001
        return checked


# ── 6. a daily read on a chart below a day is the last FINISHED day ────────────────────────────────────────────────
CLOSED_DAY_NOTE = ("UCT's check: the daily values are read from the last finished session, so today's session is not "
                   "counted until it closes.")
#: the reply says today's session is among the daily values
_TODAY_IN = re.compile(
    r"\btoday(?:['’]s)?(?:\s+(?:session|bar|day))?\s+(?:is|are)\s+(?:also\s+)?(?:included|counted|listed)\b|"
    r"\b(?:the\s+)?current\s+(?:session|day)\s+(?:is\s+)?(?:also\s+)?(?:included|counted|counts)\b|"
    r"\b(?:includ(?:es|ing)|counts|counting)\s+today\b|"
    r"\b(?:0|1|zero|one)\s+(?:is|means|being)\s+today\b", re.I)
#: "today is included once it closes" says what the note says: never read as the claim
_ONCE_CLOSED = re.compile(r"\b(?:once|after|only\s+when|as\s+soon\s+as)\b[^.;]*\bclos", re.I)
#: anything of the chart's own bar or clock a compute may read (a quoted 'close' is an argument, never this)
_OWN_BAR_READ = re.compile(r"\.\s*(?:open|high|low|close|volume|hl2|hlc3|ohlc4|time|session|state|set|past|ta|symbol|"
                           r"data|earnings|intrabars)\b")
#: a returned output that is the bar's own price and nothing else (`return { v: bar.close }`): it lists no day
_PLAIN_RETURN = re.compile(r"\breturn\s*\{\s*[A-Za-z_$][\w$]*\s*:\s*[A-Za-z_$][\w$]*\s*\.\s*(?:open|high|low|close)\s*,?\s*\}")


def reads_finished_days_only(source: Any) -> bool:
    """Is every value this JavaScript program works with a `bar.tf('D', ...)` / `bar.tfTa('D', ...)` read (the last
    finished day, on every bar), with nothing of the chart's own bar, clock or state beside it? Never raises (False)."""
    try:
        from api.services import closed_bar_note
        if not isinstance(source, str) or closed_bar_note.js_timeframes(source) != ["daily"]:
            return False
        code = re.sub(r"//[^\n]*|/\*.*?\*/", " ", source, flags=re.S)
        body = code[code.index("compute"):] if "compute" in code else code
        return not _OWN_BAR_READ.search(_PLAIN_RETURN.sub(" ", body))
    except Exception:                                  # noqa: BLE001
        return False


def with_closed_day_truth(said: Any, source: Any, chart: Any) -> str:
    """``said`` without the claim that today's session is among the daily values, and with `CLOSED_DAY_NOTE`, on a chart
    below a day whose build reads finished days only (`reads_finished_days_only`). A sentence that opens with the claim
    goes whole; a bracket that holds it goes with its brackets; the claim anywhere else stays as written beside the
    note. A question is never read. Never raises."""
    text = str(said or "")
    try:
        from api.services import ast_interpret
        if (not on(CLOSED_ENV) or not isinstance(chart, Mapping) or not ast_interpret.is_below_a_day(chart.get("tf"))
                or CLOSED_DAY_NOTE in text or not reads_finished_days_only(source)):
            return text
        pieces = re.split(r"((?<=[.?!])\s+)", text)
        found, out = False, []
        for i in range(0, len(pieces), 2):
            s, sep = pieces[i], (pieces[i + 1] if i + 1 < len(pieces) else "")
            m = None if s.rstrip().endswith("?") or _ONCE_CLOSED.search(s) else _TODAY_IN.search(s)
            if m is None:
                out.extend([s, sep])
                continue
            found = True
            if m.start() <= len(s) - len(s.lstrip()) + 4:        # the sentence opens with it ("Today's ...", "The current ...")
                continue
            kept = re.sub(r"\s*\(([^()]*)\)", lambda b: "" if _TODAY_IN.search(b.group(1)) else b.group(0), s)
            out.extend([kept, sep])
        if not found:
            return text
        return f"{''.join(out).strip()} {CLOSED_DAY_NOTE}".strip()
    except Exception:                                  # noqa: BLE001
        return str(said or "")


# ── 7. a part left out by choice is not left out for want of data UCT holds ────────────────────────────────────────
#: "..., since that rating is not available on this chart": a reason clause that ends an item and denies the data
_DENIED_REASON = re.compile(
    r",?\s+(?:since|because|as|given\s+that)\s+(?P<subject>[^;.,]*?)\s*\b(?:(?:is|are)\s+not\s+(?:available|offered|held|"
    r"served|provided|supported)|(?:isn|aren)['’]t\s+(?:available|offered|held|served|provided|supported)|"
    r"(?:is|are)\s+unavailable)\b(?P<where>[^;.,]*)$", re.I)
#: the reason speaks of the item's own series: by a pointing word, or by nothing but "it"
_POINTS_BACK = re.compile(r"^(?:that|this|the|its|their|those|these|it|they)\b", re.I)
#: a reason about a timeframe may be true of a held series ("not available on intraday charts"): never touched
_ABOUT_A_TIMEFRAME = re.compile(r"\b(?:intraday|minutes?|hour(?:ly|s)?|weekly|monthly|timeframes?|below\s+a\s+day|"
                                r"history|before|yet|years?)\b", re.I)
_NOT_INCLUDED = re.compile(r"(?<![\w])Not included:\s*([^.!?]*)([.!?])")


def reason_true(reply: Any, chart: Any = None) -> str:
    """``reply`` with a false reason taken off an item of the door's "Not included:" line: the item names a series,
    its reason says the series is not available, and the door's own line in this same reply says UCT holds that series
    and the part can be added (`data_catalogue.CHOICE_LINE`). The item stays, without the reason. Left as written when
    the chart is one the series is not served on, when the reason speaks of a timeframe, or when it is about anything
    but the item's own series. Never raises."""
    text = str(reply or "")
    try:
        if not on(REASON_ENV) or "Not included:" not in text or " can be added: ask for it." not in text:
            return text
        from api.services import data_catalogue as dc
        vocabulary = dc.reads()
        tf = str(chart.get("tf") or "").strip() if isinstance(chart, Mapping) else ""
        if not tf:
            return text                                # the chart is not known: "on this chart" cannot be judged

        def held_and_offered(item: str) -> bool:
            for _what, rx, ticker in dc.claim_reads(vocabulary):
                entry = vocabulary.get(ticker) if ticker else None
                if entry is None or not rx.search(item):
                    continue
                offered = (r"\bUCT holds [^.]*?" + re.escape(str(dc.short_words(entry.get("words"))))
                           + r"[^.]*?, so (?:that|those) \w+ can be added: ask for it\.")
                if tf in (entry.get("charts") or ()) and re.search(offered, text):
                    return True
            return False

        def fixed(m: "re.Match[str]") -> str:
            items = []
            for item in m.group(1).split(";"):
                why = _DENIED_REASON.search(item)
                if (why and _POINTS_BACK.match(why.group("subject").strip())
                        and not _ABOUT_A_TIMEFRAME.search(why.group(0)) and held_and_offered(item[:why.start()])):
                    item = item[:why.start()]
                items.append(item.strip())
            return "Not included: " + "; ".join(i for i in items if i) + m.group(2)
        return _NOT_INCLUDED.sub(fixed, text)
    except Exception:                                  # noqa: BLE001
        return str(reply or "")


def with_reason_true(result: Any, chart: Any = None) -> Any:
    """`reason_true` over an answer's reply and its envelope's. Never raises (``result``)."""
    try:
        if not isinstance(result, Mapping) or result.get("ok") is not True or not isinstance(result.get("reply"), str):
            return result
        said = reason_true(result["reply"], chart)
        if said == result["reply"]:
            return result
        out: Dict[str, Any] = {**result, "reply": said}
        if isinstance(out.get("envelope"), Mapping) and "reply" in out["envelope"]:
            out["envelope"] = {**out["envelope"], "reply": said}
        return out
    except Exception:                                  # noqa: BLE001
        return result


__all__: List[str] = [
    "boundaries_with_settings", "drawing_words", "said_of_parts", "daily_notes_true", "symbol_none_line", "fund_refusal",
    "with_closed_day_truth", "with_reason_true"]
