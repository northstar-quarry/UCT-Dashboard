"""⭐⭐ (2026-12-12, plan-beat-deepvue C + J3 / J5) A JAVASCRIPT PROGRAM'S OWN DECLARATION, TYPED, AND WHAT THE DOOR SAYS
FROM IT.

The JavaScript lane's door used to REFUSE a finished program its checks found a build mistake in (a throw, no output, a
setting read that was never declared), telling the member "it did not pass my checks". The plan's change C is to REPAIR
instead: the exact finding goes back to the writer ONCE, a mechanical fix is made where one is certain, and a refusal
that remains says precisely why. This module holds the pieces that need the program's own declaration:

* `Declaration`: the `indicator({...})` the program registers, read from the sandbox's own run (``meta``), typed
  (`Input`, `Output`). The run is the authority; the source text is read only where the sandbox cannot run here.
* `problems` (J3): build mistakes the declaration shows and the sandbox does not refuse: no output at all (the chart
  adds none), and a ``bar.input.<key>`` read of a setting the program never declares (undefined on every bar, silently).
* `mechanical_fix`: the no-output mistake fixed without a model call (a ``value`` output declared).
* `refusal_reason` (J5): the member's sentence for a program that is still refused after its one repair.
* `settings_claims` / `with_true_settings`: a reply sentence that says a number or a name is a setting when the
  declaration has no such setting is cut, and the door's own line, written from the declaration, says what is.

⛔ Repair is for BUILD mistakes. A program that reads ahead, reads data UCT does not serve as written, or reads a value
it cannot prove keeps its refusal (`SAFETY_CODES`): the repair is tried once, and a program still doing it is refused.
NEVER raises out of a public function.
"""
from __future__ import annotations

import logging
import math
import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Input:
    key: str
    type: str
    label: str
    default: Any = None
    options: Tuple[Any, ...] = ()


@dataclass(frozen=True)
class Output:
    key: str
    type: str
    label: str
    pane: Optional[str] = None


@dataclass(frozen=True)
class Declaration:
    name: str
    pane: str
    inputs: Tuple[Input, ...] = ()
    outputs: Tuple[Output, ...] = ()
    data: Tuple[str, ...] = ()
    symbols: Tuple[str, ...] = ()
    timeframes: Tuple[str, ...] = ()
    #: True when this was read off the sandbox's run, False when only the text could be read
    ran: bool = False

    def input_keys(self) -> List[str]:
        return [i.key for i in self.inputs]

    def numeric_defaults(self) -> List[float]:
        out: List[float] = []
        for i in self.inputs:
            for v in (i.default,) + tuple(i.options):
                if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v):
                    out.append(float(v))
                elif isinstance(v, str) and re.fullmatch(r"-?\d+(?:\.\d+)?", v.strip()):
                    out.append(float(v))
        return out


_NUMERIC_TYPES = ("int", "float", "number")


def _aliases() -> Dict[str, str]:
    try:
        from api.services import script_server_lane as ssl
        return dict(ssl.input_schema_doc().get("aliases") or {})
    except Exception:                                  # noqa: BLE001
        return {}


def from_meta(meta: Any) -> Optional[Declaration]:
    """The typed declaration of a sandbox run's ``meta`` (`prelude.js`: ``{name, pane, outputs, inputs, data, symbols,
    timeframes}``), or None for anything that is not one."""
    if not isinstance(meta, Mapping):
        return None
    aliases = _aliases()
    inputs = []
    for key, spec in (meta.get("inputs") or {}).items():
        if not isinstance(spec, Mapping):
            continue
        t = str(spec.get("type") or "")
        opts = spec.get("options") if isinstance(spec.get("options"), list) else []
        inputs.append(Input(str(key), aliases.get(t, t), str(spec.get("label") or key), spec.get("default"), tuple(opts)))
    outputs = [Output(str(k), str(v.get("type") or "line"), str(v.get("label") or k),
                      str(v["pane"]) if isinstance(v.get("pane"), str) else None)
               for k, v in (meta.get("outputs") or {}).items() if isinstance(v, Mapping)]
    return Declaration(name=str(meta.get("name") or "Indicator"), pane="price" if meta.get("pane") == "price" else "own",
                       inputs=tuple(inputs), outputs=tuple(outputs),
                       data=tuple(str(x) for x in meta.get("data") or ()),
                       symbols=tuple(str(x) for x in meta.get("symbols") or ()),
                       timeframes=tuple(str(x) for x in meta.get("timeframes") or ()), ran=True)


def from_text(source: Any) -> Optional[Declaration]:
    """The declaration read off the source text (the sandbox's run is preferred: `of_source`)."""
    if not isinstance(source, str) or not source.strip():
        return None
    try:
        from api.services import script_js_conversation as sjs
        from api.services import script_settings_pass as sp
        prog = sp.Program(source)
        ins = sp._declared_inputs(prog) if prog.obj else {}
        inputs = []
        for key, spec in ins.items():
            d = spec.get("default")
            try:
                d = float(d) if isinstance(d, str) and re.fullmatch(r"-?\d+(?:\.\d+)?", d.strip()) else d
            except ValueError:
                pass
            inputs.append(Input(key, str(spec.get("type") or ""), str(spec.get("label") or key), d))
        outputs = [Output(o["key"], o["type"], o["label"] or o["key"]) for o in sjs.declared_outputs(source)]
        return Declaration(name=sjs._program_name(source) or "Indicator", pane=sjs.declared_pane(source) or "own",
                           inputs=tuple(inputs), outputs=tuple(outputs), data=tuple(sjs.declared_data(source)),
                           symbols=tuple(sjs.declared_symbols(source)), timeframes=tuple(sjs.declared_timeframes(source)))
    except Exception:                                  # noqa: BLE001
        return None


_RUN_CACHE: Dict[str, Optional[Declaration]] = {}
_RUN_CACHE_MAX = 64


def of_source(source: Any) -> Optional[Declaration]:
    """The program's declaration: from its run on UCT's probe bars where the sandbox runs here, else from its text.
    Cached per source (the run is a few milliseconds; a turn asks several times)."""
    if not isinstance(source, str) or not source.strip():
        return None
    if source in _RUN_CACHE:
        return _RUN_CACHE[source]
    decl = None
    try:
        from api.services import script_js_conversation as sjs
        from api.services import script_server_lane as ssl
        if ssl.available() and not (sjs.declared_symbols(source) or sjs.declared_timeframes(source)):
            bars = sjs._probe_bars(60)
            cols = sjs._probe_data_columns(sjs.declared_data(source), len(bars))
            run = ssl.run(source, bars, data_columns=cols) if cols else ssl.run(source, bars)
            decl = from_meta(run.get("meta"))
    except Exception:                                  # noqa: BLE001 -- a refused run: the text speaks
        decl = None
    decl = decl or from_text(source)
    if len(_RUN_CACHE) >= _RUN_CACHE_MAX:
        _RUN_CACHE.clear()
    _RUN_CACHE[source] = decl
    return decl


# ── J3: build mistakes the declaration shows ────────────────────────────────────────────────────────────────────────

def _code(source: str) -> str:
    """The source with comments blanked (string contents kept: a key in a string is still a key)."""
    out = re.sub(r"/\*.*?\*/", lambda m: " " * len(m.group(0)), source, flags=re.S)
    return "\n".join(_line_code(line) for line in out.split("\n"))


def _line_code(line: str) -> str:
    quote, i = None, 0
    while i < len(line):
        ch = line[i]
        if quote:
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in "'\"`":
            quote = ch
        elif ch == "/" and line[i:i + 2] == "//":
            return line[:i]
        i += 1
    return line


def input_reads(source: Any, param: Optional[str] = None) -> List[str]:
    """The setting keys the program reads as ``<bar>.input.<key>`` or ``<bar>.input['<key>']``, in first-use order."""
    if not isinstance(source, str):
        return []
    names = [n for n in {param or "bar", "bar"} if n]
    alt = "|".join(re.escape(n) for n in names)
    rx = re.compile(r"\b(?:" + alt + r")\s*\.\s*input\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*(['\"])([A-Za-z_$][\w$]*)\2\s*\])")
    seen: List[str] = []
    for m in rx.finditer(_code(source)):
        key = m.group(1) or m.group(3)
        if key and key not in seen:
            seen.append(key)
    return seen


def undeclared_input_problem(source: Any, decl: Optional[Declaration]) -> Optional[str]:
    """A setting the program READS and never declares: undefined on every bar, so whatever it feeds is NaN or false.
    The problem in plain words for its one repair, or None."""
    if not isinstance(source, str) or decl is None:
        return None
    try:
        from api.services import script_settings_pass as sp
        param = sp.Program(source).param
    except Exception:                                  # noqa: BLE001
        param = None
    declared = set(decl.input_keys())
    missing = [k for k in input_reads(source, param) if k not in declared]
    if not missing:
        return None
    named = ", ".join(f"`input.{k}`" for k in missing[:4])
    have = ", ".join(sorted(declared)[:8]) or "none"
    return (f"the program reads the setting{'s' if len(missing) > 1 else ''} {named}, which `inputs` does not declare, so "
            f"{'they are' if len(missing) > 1 else 'it is'} undefined on every bar (declared settings: {have}): declare "
            f"each in inputs with its type, default and label, or read a declared one")


def problems(source: Any) -> List[str]:
    """(J3) The build mistakes this program's typed declaration shows that the sandbox does not refuse itself."""
    decl = of_source(source)
    if decl is None:
        return []
    out = []
    missing = undeclared_input_problem(source, decl)
    if missing:
        out.append(missing)
    return out


# ── a mechanical fix: no output declared ────────────────────────────────────────────────────────────────────────────

VALUE_OUTPUT = "outputs: { value: { type: 'value', label: 'Value' } }"
#: the sandbox's own words for a program that declares no output (`prelude.js` indicator())
NEEDS_OUTPUTS = "indicator() needs outputs"


def mechanical_fix(source: Any, problem: Any) -> Optional[str]:
    """The program with ONE certain build mistake fixed without a model call, or None. Today: a program that declares no
    output (its drawings, a table or labels, are its whole answer) gets a ``value`` output, which the chart carries and
    never draws (`script_js_conversation.NO_OUTPUT_PROBLEM`). The caller proves the fixed program with the same check."""
    try:
        from api.services import script_js_conversation as sjs
        from api.services import script_settings_pass as sp
        said = str(problem or "")
        if not isinstance(source, str) or not (said.startswith(sjs.NO_OUTPUT_PROBLEM[:60]) or NEEDS_OUTPUTS in said):
            return None
        prog = sp.Program(source)
        if not prog.obj:
            return None
        t = prog.toks
        if "outputs" in prog.props:
            _, vs, ve = prog.props["outputs"]
            if not (_is_punct(t[vs], "{") and ve == vs + 2 and _is_punct(t[vs + 1], "}")):
                return None                            # outputs written in a form this fix does not read
            key_tok = t[prog.props["outputs"][0]]
            return source[:key_tok.start] + VALUE_OUTPUT + source[t[vs + 1].end:]
        brace = t[prog.obj[0]]
        return source[:brace.end] + " " + VALUE_OUTPUT + "," + source[brace.end:]
    except Exception:                                  # noqa: BLE001
        return None


def _is_punct(tok: Any, text: str) -> bool:
    return getattr(tok, "text", None) == text


# ── J5: a refusal that says precisely why ───────────────────────────────────────────────────────────────────────────

#: the problem codes (`door_repair_log.problem_code`) that are SAFETY refusals, never build mistakes: the program would
#: serve values it cannot know (look-ahead), or data UCT does not serve as written. Repaired once; refused if still so.
SAFETY_CODES = frozenset({"reads-ahead", "past-of-this-bar", "break-includes-this-bar", "unknown-data",
                          "undeclared-data", "symbols", "undeclared-symbol", "timeframes", "undeclared-timeframe",
                          "timeframe-too-low", "fund-financials"})

_WHY = {
    "throws": "it stops with an error when it runs",
    "does-not-compile": "it has a syntax error, so it never runs",
    "output-breaks": "one of its outputs returns a value the chart cannot draw",
    "draws-nothing": "it draws nothing: its outputs have no value on any bar",
    "cut-off": "the program was cut off before its end (too long for one answer)",
    "no-indicator-call": "it never declares the indicator (indicator({...}))",
    "forbidden-call": "it calls something the chart's sandbox does not have",
    "too-long": "it is longer than the longest program the chart runs",
    "empty": "no program came back",
    "no-tool-call": "no program came back",
    "reads-ahead": ("it reads a later bar's value (look-ahead), so its past signals would show what could not be known "
                    "at the time"),
    "past-of-this-bar": "it reads a value worked out on the current bar as if it were already known before it",
    "break-includes-this-bar": "its breakout compares the bar with a window that includes that same bar, so it can never fire",
    "unknown-data": "it reads a data series UCT does not serve under that name",
    "undeclared-data": "it reads a data series it does not declare, which UCT will not supply",
    "symbols": "it reads other symbols in a way UCT cannot supply",
    "undeclared-symbol": "it reads another symbol it does not declare, which UCT will not supply",
    "timeframes": "it reads timeframes UCT cannot supply here",
    "undeclared-timeframe": "it reads a timeframe it does not declare, which UCT will not supply",
    "timeframe-too-low": "it reads a timeframe that is not above this chart's",
    "fund-financials": "it reads company filings UCT does not hold for this kind of symbol",
    "settings-table": "it declares a setting in a form the settings panel cannot show",
    "undeclared-setting": "it reads a setting it never declares, so whatever that setting feeds would be blank",
}
_DETAIL_CODES = ("throws", "does-not-compile", "output-breaks", "settings-table")


#: the safety codes whose problem names the reads at fault: the refusal names them, so the limit is said, never "nothing"
_READ_CODES = ("unknown-data", "undeclared-data", "symbols", "undeclared-symbol", "timeframes", "undeclared-timeframe")
_READS_NAMED = re.compile(r"\b(?:data lists|bar\.data reads|bar\.symbol reads|symbols lists|timeframes lists|"
                          r"reads the timeframe)\s+(.+?)(?:,\s*which|\s+without|:|;|$)")


def _named_reads(problem: str) -> str:
    m = _READS_NAMED.search(problem)
    return m.group(1).strip().replace("`", "'")[:120] if m else ""


def _detail(problem: str) -> str:
    """The sandbox's own words after the door's lead-in (first line, at most 140 characters, no backticks)."""
    tail = problem.split(": ", 1)[1] if ": " in problem else ""
    tail = tail.splitlines()[0].strip().replace("`", "'") if tail else ""
    return (tail[:137] + "...") if len(tail) > 140 else tail


def refusal_reason(problem: Any, repaired: bool, out_of_time: bool = False) -> str:
    """The member's sentence for a program still refused: what is wrong with it, in plain words (with the sandbox's own
    error where it has one), and that the one repair was tried or why it was not. Always starts with "I " (the door keeps
    a lane's first-person reason: `definition_conversation.script_refused`)."""
    from api.services import door_repair_log
    text = str(problem or "")
    code = door_repair_log.problem_code(text)
    why = _WHY.get(code) or "it failed my check of the program"
    detail = _detail(text) if code in _DETAIL_CODES else _named_reads(text) if code in _READ_CODES else ""
    if detail:
        why = f"{why} ({detail})"
    if out_of_time:
        tried = "my repair of it ran out of time"
    elif repaired:
        tried = "my one repair did not fix it"
    else:
        tried = "there was no time left in this turn to repair it"
    safety = code in SAFETY_CODES
    end = ("Nothing on the chart changed; I don't show numbers I can't stand behind." if safety
           else "Nothing on the chart changed. Ask again, or ask for a simpler first version.")
    return f"I wrote a script for this, but {why}, and {tried}. {end}"


# ── the reply's settings, from the declaration ──────────────────────────────────────────────────────────────────────

#: a sentence that says something is a SETTING the member can change
_SETTING_WORDS = re.compile(r"\b(?:settings?|adjustable|changeable|editable|configurable|tunable|inputs?)\b", re.I)
#: ... and not one that says something is NOT ("fixed in the code", "not a setting", "isn't adjustable")
_NOT_A_SETTING = re.compile(r"\b(?:not|never|no|isn'?t|aren'?t|fixed|hard-?coded|cannot|can'?t)\b", re.I)
_NUMBER = re.compile(r"(?<![\w.#$])(\d+(?:\.\d+)?)(?![\w.])")
#: a number that COUNTS settings ("3 settings", "two inputs") or is a time of day / a date: not a setting's value
_COUNTED = re.compile(r"^\s*(?:settings?|inputs?|options?|values?|of\s+them|numbers?)\b", re.I)
#: a number that is a timeframe, a percent or a clock time ("1-hour swings", "20%", "9:30") ...
_NOT_A_VALUE_AFTER = re.compile(r"\s*(?:%|am\b|pm\b|ET\b|:|-?\s*(?:hours?|hr|h|minutes?|mins?|m)\b)", re.I)
#: ... or a value the member is told to SET, or one it was before ("set it to 3", "up from 50")
_NOT_A_VALUE_BEFORE = re.compile(r"\b(?:to|from|than)\s+$", re.I)
_QUOTED = re.compile(r"(?:(?<=[\s(])'([A-Za-z][^'\n]{0,40}?)'|[\"“`]([A-Za-z][^\"”`\n]{0,40}?)[\"”`])")
#: where a clause ends inside a sentence: only the clause that names the settings is read for its numbers
_CLAUSE_END = re.compile(r"[;:()]|\s[-–—]\s|,\s+(?:and|but|while|so|with|which)\b|\.\s")
_ALL = re.compile(r"\b(?:all|every|each|everything|any)\b[^.]{0,40}\b(?:settings?|adjustable|changeable|editable|"
                  r"configurable|lengths?|numbers?|periods?|levels?|inputs?|parameters?)\b", re.I)


def _sentences(text: str) -> List[str]:
    from api.services import script_js_conversation as sjs
    return [s for _, _, s in sjs.sentences_of(text)]


def settings_claims(reply: Any, decl: Optional[Declaration]) -> List[Tuple[str, str]]:
    """``[(sentence, why)]``: each reply sentence that says a setting exists which the declaration does not have: a number
    said to be changeable that is no setting's default or option, a quoted name no setting carries, or any setting
    claimed by a program that declares none."""
    if not isinstance(reply, str) or not reply.strip() or decl is None:
        return []
    out: List[Tuple[str, str]] = []
    values = decl.numeric_defaults()
    names = {x.lower() for i in decl.inputs for x in (i.key, i.label)}
    for s in _sentences(reply):
        if not _SETTING_WORDS.search(s) or _NOT_A_SETTING.search(s):
            continue
        if not decl.inputs:
            out.append((s, "the program declares no settings"))
            continue
        bad = []
        for clause in _CLAUSE_END.split(s):
            if not clause or not _SETTING_WORDS.search(clause):
                continue
            for m in _NUMBER.finditer(clause):
                if (_COUNTED.match(clause[m.end():]) or _NOT_A_VALUE_AFTER.match(clause[m.end():])
                        or _NOT_A_VALUE_BEFORE.search(clause[:m.start()])):
                    continue
                v = float(m.group(1))
                if not any(abs(v - d) < 1e-9 for d in values):
                    bad.append(m.group(1))
            for m in _QUOTED.finditer(clause):
                said = (m.group(1) or m.group(2) or "").strip().lower()
                if said and not any(said in n for n in names):
                    bad.append(repr(said))
        if bad:
            out.append((s, "no setting holds " + ", ".join(bad[:4])))
    return out


def settings_line(decl: Optional[Declaration], limit: int = 8) -> str:
    """The door's own sentence about the settings, from the declaration: "In the settings: Length 14, Overbought 70."."""
    if decl is None:
        return ""
    if not decl.inputs:
        return "This version has no settings to change."
    shown, colours = [], 0
    for i in decl.inputs:
        if i.type == "color":
            colours += 1
            continue
        d = i.default
        if isinstance(d, bool):
            val = "on" if d else "off"
        elif isinstance(d, float) and d.is_integer():
            val = str(int(d))
        else:
            val = str(d) if d is not None else ""
        shown.append(f"{i.label} {val}".strip())
    more = len(shown) - limit
    items = shown[:limit] + ([f"{more} more"] if more > 0 else []) + (
        [f"{colours} colour{'s' if colours > 1 else ''}"] if colours else [])
    return "In the settings: " + ", ".join(items) + "."


def with_true_settings(reply: Any, source: Any) -> Tuple[str, List[str]]:
    """``(reply, cut)``: the reply with every false settings sentence (`settings_claims`) taken out and, when one was, the
    door's own settings line (`settings_line`) after it. The reply as it was when nothing is false."""
    text = str(reply or "")
    decl = of_source(source)
    false = settings_claims(text, decl)
    if not false:
        return text, []
    for sentence, _ in false:
        text = text.replace(sentence, " ")
    text = re.sub(r"\s{2,}", " ", text).strip()
    line = settings_line(decl)
    if line and line not in text:
        text = f"{text} {line}".strip()
    return text, [w for _, w in false]
