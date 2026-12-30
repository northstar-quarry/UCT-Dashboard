"""(2026-12-21, shortfall triage theme 4) WHAT THE RUN KNOWS AND THE REPLY NEVER SAID: A SECOND, INSTRUMENTED RUN.

Two facts a member needs and the self-check's one run could not give (`door_self_verify._verify_js`):

* AN ALERT ON A CROSS WHOSE VALUE IS ALREADY PAST ITS TRIGGER (set N N118, 20 grade notes: "alert me when the count
  reaches 5" was built as a cross up through 5 while the count stood at 11, and no reply said the alert stays silent
  until the count drops back and climbs again). `alert_met`: the newest reading of the cross's own two sides.
* WHY IT DID NOT FIRE (set m M032, 30 grade notes: "why did it not fire in the last month?" was answered "most likely
  ... or ..." beside a run that could have settled it). `conditions`: for each named yes/no condition of the script, on
  how many of the bars since the newest signal it was true, and when it was last true.

The same program is run once more with read-only recorders added (a line before the cross, a line after a named
condition, and a wrapper round `bar.ta.crossover` / `crossunder`); what they saw leaves the sandbox on the last bar as
marked `bar.alert` messages, which this module takes back out. The recorders change no value the program computes. A
program the recorders do not fit (or that no longer runs with them) is not probed, and nothing is said.

JavaScript lane only. Only for a turn that names an alert or asks why something did not happen, so a build that needs
neither pays for no second run. `DOOR_RUN_PROBE=off` turns it off. Never raises.

(2026-12-21, later, rig drive P5751: the sentence reached 1 of 3 members.) THE ALERT'S RECORDER RIDES THE CHECK'S OWN
RUN. All three drives wrote a cross this module reads, and the recorder saw 11 against 5 in each; what stopped two of
them was the clock: the check's run on the chart's longer history had already used its `PROBE_MAX_SPENT_S`, so the
second run was never made. A turn that names an alert (and does not ask why) now has its check runs made WITH the
cross recorder (`run_carrying`), the recorder's messages taken back out of the run's alerts, and no second run at all.
Only a cross whose two sides are plain reads (no call) rides this way: the recorder reads them once more on the bar,
and a call there could move the program's own state. Any other cross keeps the separate run, under the clock.
"""
from __future__ import annotations

import json
import logging
import os
import re
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

logger = logging.getLogger(__name__)

PROBE_ENV = "DOOR_RUN_PROBE"
#: what marks a recorder's message among the script's own alerts (a control character no member text starts with)
MARK = "\x01uct:"
#: at most this many named conditions are recorded, and said
CONDITIONS_MAX = 10
#: no second run once the check has already spent this long (`door_self_verify.CHECK_CEILING_S` is the whole allowance)
PROBE_MAX_SPENT_S = 6.0

#: the turn names an alert
ALERT_ASK = re.compile(r"\balert(?:s|ed|ing)?\b|\bnotif(?:y|ies|ied|ications?)\b|\b(?:ping|text|email|message)\s+me\b|"
                       r"\blet\s+me\s+know\b", re.I)
#: the turn asks why something did not happen ("why did it not fire", "why no signal", "how come nothing shows")
WHY_NOT = re.compile(r"\bwhy\b[^.?!\n]{0,80}?(?:\b(?:no|not|never|nothing|none|stopped|silent|quiet|missing|few|fewer)\b|"
                     r"n['\u2019]t\b)|\bhow\s+come\b", re.I)

_IDENT = r"[A-Za-z_$][\w$]*"
#: one side of a hand-written cross: `<value> <op> <level>`, nothing else in it
_CMP = re.compile(r"^(?P<a>[^<>=!&|?]+?)\s*(?P<op><=|>=|<|>)\s*(?P<b>[^<>=!&|?]+)$")
#: the side that reads the bar BEFORE (`prev < level`): a name a writer gives the earlier value, or a read of it
_EARLIER = re.compile(r"prev|last|prior|before|old|was|past|state|yest", re.I)
_HELPER_CALL = re.compile(r"\.\s*ta\s*\.\s*cross(over|under)\s*\(")
_ALERT_CALL = re.compile(r"\b" + _IDENT + r"\s*\.\s*alert\s*\(")
#: a right-hand side that sets a flag back, never the condition itself
_RESET = re.compile(r"^(?:false|true|null|undefined|0|1)$")
#: a line that cannot be the end of a statement, and a line that carries the one before it on
_OPEN_END = re.compile(r"(?:[-+*/%&|^=<>!?:,({\[.]|=>|\belse|\breturn)\s*$")
_CARRIES_ON = re.compile(r"^\s*(?:[-+*/%&|^=<>?:,.)\]]|\binstanceof\b|\bin\b)")
#: a named condition: a yes/no test by the look of it (what it holds on a bar is checked where it runs)
_YES_NO = re.compile(r"[<>]|[!=]==?|&&|\|\||^\s*!|\.\s*cross(?:over|under)?\s*\(|\b(?:true|false)\b")

#: the recorders. `__i`, `__ta`, `__at` and `indicator` are the sandbox's own (`jsLane/prelude.js`).
_PROLOGUE = r"""
var __uctP = { s: %(since)d, c: {}, x: null, h: null };
function __uctN(v) { return typeof v === "number" && isFinite(v) ? v : null; }
function __uctC(n, v) {
  var r = __uctP.c[n] || (__uctP.c[n] = { t: 0, f: 0, lt: -1, lf: -1, li: -1, bad: 0 });
  if (r.li === __i) { r.bad = 1; return; }
  r.li = __i;
  if (v === true) { r.lt = __i; if (__i > __uctP.s) r.t++; }
  else if (v === false) { r.lf = __i; if (__i > __uctP.s) r.f++; }
  else if (v !== null && v !== undefined) r.bad = 1;
}
function __uctX(now, a, b) {
  var was = __uctP.x;
  __uctP.x = { i: __i, now: now === true, a: __uctN(a), b: __uctN(b), n: was && was.i === __i ? was.n + 1 : 1 };
}
(function () {
  function wrap(name, up) {
    var orig = __ta[name];
    if (typeof orig !== "function") return;
    __ta[name] = function (a, b) {
      var r = orig.apply(this, arguments), x = null, y = null;
      try { x = __at(a, __i); y = __at(b, __i); } catch (e) { x = null; y = null; }
      var was = __uctP.h;
      __uctP.h = { i: __i, up: up, a: __uctN(x), b: __uctN(y), hit: r === true, n: was && was.i === __i ? was.n + 1 : 1 };
      return r;
    };
  }
  wrap("crossover", true); wrap("crossunder", false);
  var ind = indicator;
  indicator = function (def) {
    var c = def && def.compute;
    if (typeof c === "function") def.compute = function (bar) {
      var out = c.apply(this, arguments);
      // (2026-12-29) the recorder's own read of the last bar is not the program's: the run's mark ('meta.live') is left as it was
      var read = __liveRead, last = bar && bar.isLast;
      __liveRead = read;
      if (last) {
        var s = JSON.stringify(__uctP);
        for (var k = 0; k < s.length; k += 400) bar.alert("\u0001uct:" + s.slice(k, k + 400));
      }
      return out;
    };
    return ind(def);
  };
})();
"""


def on() -> bool:
    try:
        return (os.environ.get(PROBE_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def _code(source: str) -> str:
    """The source with its comments blanked, every line kept in its place."""
    return re.sub(r"//[^\n]*|/\*.*?\*/", lambda m: re.sub(r"[^\n]", " ", m.group(0)), source, flags=re.S)


def _balanced(text: str) -> bool:
    """Do the brackets of ``text`` close (quotes read past)? An expression cut mid-way is never probed."""
    depth, quote, i = [], "", 0
    pairs = {")": "(", "]": "[", "}": "{"}
    while i < len(text):
        ch = text[i]
        if quote:
            if ch == "\\":
                i += 1
            elif ch == quote:
                quote = ""
        elif ch in "'\"`":
            quote = ch
        elif ch in "([{":
            depth.append(ch)
        elif ch in pairs:
            if not depth or depth.pop() != pairs[ch]:
                return False
        i += 1
    return not depth and not quote


def _unwrap(expr: str) -> str:
    expr = expr.strip()
    while expr.startswith("(") and expr.endswith(")") and _balanced(expr[1:-1]):
        expr = expr[1:-1].strip()
    return expr


def _conjuncts(expr: str) -> List[str]:
    """``expr`` split on its top-level ``&&``."""
    out, depth, start, i, quote = [], 0, 0, 0, ""
    while i < len(expr):
        ch = expr[i]
        if quote:
            if ch == "\\":
                i += 1
            elif ch == quote:
                quote = ""
        elif ch in "'\"`":
            quote = ch
        elif ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
        elif depth == 0 and expr.startswith("&&", i):
            out.append(expr[start:i])
            start = i + 2
            i += 1
        i += 1
    out.append(expr[start:])
    return [_unwrap(c) for c in out]


def _assignments(code: str, name: str) -> List[Tuple[int, str]]:
    """``(line number, right-hand side)`` of each one-line assignment to ``name`` that is not a reset."""
    rx = re.compile(r"^[ \t]*(?:(?:const|let|var)[ \t]+)?" + re.escape(name) + r"[ \t]*=(?!=)[ \t]*(.+?);?[ \t]*$")
    out = []
    for n, line in enumerate(code.split("\n")):
        m = rx.match(line)
        if m and not _RESET.match(m.group(1).strip()):
            out.append((n, m.group(1).strip()))
    return out


def _whole_statement(lines: Sequence[str], n: int, declared: bool, opens: bool = False) -> bool:
    """Is line ``n`` one whole statement, so a line may be put before or after it? A plain assignment (``declared``
    False) must not be the body of an `if (...)` with no braces. ``opens``: the line is an `if (...)` that opens its
    own statement, and only a line BEFORE it is wanted."""
    line = lines[n]
    after = next((x for x in lines[n + 1:] if x.strip()), "")
    if not opens and (_OPEN_END.search(line.rstrip().rstrip(";")) or _CARRIES_ON.match(after)):
        return False
    if declared:
        return True
    before = next((x for x in reversed(lines[:n]) if x.strip()), "").rstrip()
    return not re.search(r"(?:\)|\belse|=>|[-+*/%&|^=<>!?:,(\[])$", before)


def _guard(code: str) -> Optional[Tuple[str, int]]:
    """``(condition, line number)`` of the `if` that governs the script's ONE alert call; None for none, for more than
    one alert, or for an alert that is not plainly under one `if`."""
    calls = list(_ALERT_CALL.finditer(code))
    if len(calls) != 1:
        return None
    at = calls[0].start()
    short = re.search(r"(" + _IDENT + r")\s*&&\s*$", code[:at])
    if short:
        return short.group(1), code.count("\n", 0, at)
    for m in reversed(list(re.finditer(r"\bif\s*\(", code[:at]))):
        depth, i = 1, m.end()
        while i < at and depth:
            depth += {"(": 1, ")": -1}.get(code[i], 0)
            i += 1
        if depth:
            continue                                   # this `if` is still open at the alert: not its guard
        between = code[i:at]
        # the alert is this `if`'s own statement, or inside its braces with no block closed or opened before it
        if not re.fullmatch(r"\s*(?:\{[^{}]*)?", between) or re.search(r"\belse\b|\b(?:if|for|while)\s*\(", between):
            return None
        return code[m.end():i - 1], code.count("\n", 0, m.start())
    return None


def alert_cross(source: str) -> Optional[Dict[str, Any]]:
    """The cross the script's one alert waits for: ``{"kind": "hand", "line", "now", "a", "b", "up"}`` for a cross
    written out (`prev < level && value >= level`), ``{"kind": "helper"}`` for the script's one `bar.ta.crossover` /
    `crossunder`. None unless the alert's condition is an AND of terms holding exactly one cross: an alert that can
    also fire another way (`||`, `?:`) is not said to be waiting on this one."""
    code = _code(source)
    lines = code.split("\n")
    guard = _guard(code)
    if guard is None:
        return None
    expr, line = _unwrap(guard[0]), guard[1]
    declared = opens = False
    if re.fullmatch(_IDENT, expr):
        found = _assignments(code, expr)
        if len(found) != 1:
            return None
        line, expr = found[0]
        declared = bool(re.match(r"\s*(?:const|let)\b", lines[line]))
    elif not re.match(r"\s*if\s*\(", lines[line]) or "\n" in expr:
        return None
    else:
        opens = True                                   # an `if (...)` that opens its line: the recorder goes before it
    if "||" in expr or "?" in expr or "=>" in expr or not _balanced(expr):
        return None
    terms = _conjuncts(expr)
    helpers = 0
    for t in terms:
        if _HELPER_CALL.search(t):
            helpers += 1
        elif re.fullmatch(_IDENT, t):
            made = _assignments(code, t)
            if len(made) == 1 and _HELPER_CALL.search(made[0][1]) and "||" not in made[0][1] and "?" not in made[0][1]:
                helpers += 1
    sides = [m for m in (_CMP.match(t) for t in terms) if m]
    kept = set(re.findall(r"\b(" + _IDENT + r")\s*=\s*" + _IDENT + r"\s*\.\s*state\b", code))   # `const s = bar.state`

    def earlier(side: str) -> bool:                    # what the bar before left behind: `prev`, `s.count`
        return bool(_EARLIER.search(side)) or side.split(".")[0].strip() in kept
    pairs = []
    for p in sides:
        for q in sides:
            if (p is not q and re.sub(r"\s+", "", p.group("b")) == re.sub(r"\s+", "", q.group("b"))
                    and p.group("op")[0] != q.group("op")[0] and p.group("a").strip() != q.group("a").strip()
                    and earlier(p.group("a")) and not earlier(q.group("a"))):
                pairs.append(q)
    if len(pairs) == 1 and not helpers:
        q = pairs[0]
        if not _whole_statement(lines, line, declared, opens):
            return None
        return {"kind": "hand", "line": line, "now": q.group(0).strip(), "a": q.group("a").strip(),
                "b": q.group("b").strip(), "up": q.group("op")[0] == ">"}
    if helpers == 1 and not pairs and len(_HELPER_CALL.findall(code)) == 1:
        return {"kind": "helper"}
    return None


def named_conditions(source: str) -> List[Tuple[int, str]]:
    """``(line number, name)`` of each yes/no condition `compute` names on a line of its own (`const up = a > b`), at
    most `CONDITIONS_MAX`, in the order written."""
    code = _code(source)
    start = re.search(r"\bcompute\s*(?::\s*(?:function\s*)?)?\(", code)
    if not start:
        return []
    first = code.count("\n", 0, start.start())
    lines = code.split("\n")
    rx = re.compile(r"^[ \t]*(?:const|let)[ \t]+(" + _IDENT + r")[ \t]*=(?!=)[ \t]*(.+?);?[ \t]*$")
    out: List[Tuple[int, str]] = []
    for n in range(first + 1, len(lines)):
        m = rx.match(lines[n])
        if not m or m.group(1) in [x for _, x in out]:
            continue
        rhs = m.group(2)
        if (not _YES_NO.search(rhs) or "=>" in rhs or re.search(r"\bfunction\b", rhs) or not _balanced(rhs)
                or not _whole_statement(lines, n, True)):
            continue
        out.append((n, m.group(1)))
        if len(out) >= CONDITIONS_MAX:
            break
    return out


def probe_source(source: Any, since: int = -1, alert: bool = True, conditions: bool = True) -> Optional[Dict[str, Any]]:
    """``{"source", "cross", "names"}``: the program with its recorders, or None when there is nothing in it to
    record. ``since``: the bar index the condition counts start after."""
    try:
        if not isinstance(source, str) or not re.search(r"\bindicator\s*\(\s*\{", source) or "__uct" in source:
            return None
        cross = alert_cross(source) if alert else None
        names = named_conditions(source) if conditions else []
        if cross is None and not names:
            return None
        lines = source.split("\n")
        adds: List[Tuple[int, int, str]] = []          # (line, 0 before | 1 after, text)
        for n, name in names:
            adds.append((n, 1, f"__uctC({json.dumps(name)}, {name});"))
        if cross and cross["kind"] == "hand":
            # in a `try`: `r && r.n >= lvl` guards a read the recorder makes unguarded, and a recorder never stops a run
            adds.append((cross["line"], 0, f"try {{ __uctX(({cross['now']}), ({cross['a']}), ({cross['b']})); }} "
                                           f"catch (__uctE) {{}}"))
        for n, where, text in sorted(adds, key=lambda a: (a[0], a[1]), reverse=True):
            pad = re.match(r"[ \t]*", lines[n]).group(0)
            lines.insert(n + where, pad + text)
        return {"source": _PROLOGUE % {"since": int(since)} + "\n".join(lines), "cross": cross,
                "names": [name for _, name in names]}
    except Exception:                                  # noqa: BLE001 -- a program that cannot be read is not probed
        return None


def rides(cross: Any) -> bool:
    """May this cross's recorder ride the check's own run? The helper's wrapper only reads; a hand-written cross is
    read once more on its bar, so its sides must be plain reads: no call that could move the program's state."""
    if not isinstance(cross, Mapping):
        return False
    if cross.get("kind") == "helper":
        return True
    return cross.get("kind") == "hand" and not any("(" in str(cross.get(k) or "(") for k in ("now", "a", "b"))


def carried_plan(source: Any, message: Any) -> Optional[Dict[str, Any]]:
    """The program with its cross recorder, for a turn that names an alert and does not ask why (a why-question's
    counts start after the newest signal, which only a finished run knows); None for any other turn or program."""
    try:
        said = message if isinstance(message, str) else ""
        if (not on() or not isinstance(source, str) or WHY_NOT.search(said) or not ALERT_ASK.search(said)
                or not _ALERT_CALL.search(source)):
            return None
        plan = probe_source(source, -1, alert=True, conditions=False)
        return plan if plan is not None and rides(plan["cross"]) else None
    except Exception:                                  # noqa: BLE001
        return None


def without_marks(alerts: Any) -> Dict[Any, List[Any]]:
    """A run's alerts with the recorders' own messages taken out: what the program itself said, bar by bar."""
    out: Dict[Any, List[Any]] = {}
    for i, msgs in (alerts or {}).items():
        own = [m for m in msgs or [] if not (isinstance(m, str) and m.startswith(MARK))]
        if own:
            out[i] = own
    return out


def run_carrying(source: Any, message: Any, run: Callable[[str], Any]) -> Tuple[Any, Optional[Dict[str, Any]]]:
    """``(the run's result, what its cross recorder saw)``: ``run(source)`` made once, with the recorder riding where
    `carried_plan` allows, so an alert turn pays for no second run. The result is the program's own (the recorder's
    messages are taken out of its alerts). A run the recorder does not survive is made again plain; whatever the plain
    run raises is raised, as if this were ``run(source)``."""
    plan = carried_plan(source, message)
    if plan is not None:
        try:
            got = run(plan["source"])
            if isinstance(got, dict):
                seen = read_back(got.get("alerts"))
                clean = {**got, "alerts": without_marks(got.get("alerts"))}
                return clean, {"cross": plan["cross"], "seen": seen, "alerts": clean["alerts"]}
        except Exception:                              # noqa: BLE001 -- the plain run below answers for the program
            pass
    return run(source), None


def read_back(alerts: Any) -> Optional[Dict[str, Any]]:
    """What the recorders saw, out of a probe run's alerts (``{bar: [messages]}``); None when they left nothing."""
    try:
        said = "".join(m[len(MARK):] for _, msgs in sorted((alerts or {}).items()) for m in msgs
                       if isinstance(m, str) and m.startswith(MARK))
        got = json.loads(said) if said else None
        return got if isinstance(got, dict) else None
    except Exception:                                  # noqa: BLE001
        return None


def _own_alert(alerts: Any, i: int) -> bool:
    return any(isinstance(m, str) and not m.startswith(MARK) for m in (alerts or {}).get(i) or [])


def alert_met(cross: Any, seen: Mapping[str, Any], alerts: Any, bars: Sequence[Mapping[str, Any]]) -> Optional[Dict[str, Any]]:
    """``{"up", "value", "level"}`` when the alert's cross is already past its trigger at its newest reading and did not
    fire there: read once on that bar, on the newest bar (or, for a cross read once a session, in the newest
    session), both sides numbers."""
    from api.services import door_self_verify as dsv
    if not isinstance(cross, Mapping) or not bars:
        return None
    rec = seen.get("x") if cross.get("kind") == "hand" else seen.get("h")
    if not isinstance(rec, Mapping) or rec.get("n") != 1 or not isinstance(rec.get("i"), int):
        return None
    i, last = rec["i"], len(bars) - 1
    a, b = rec.get("a"), rec.get("b")
    if not (0 <= i <= last) or not all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in (a, b)):
        return None
    if i != last and dsv.bar_date(bars[i].get("t")) != dsv.bar_date(bars[last].get("t")):
        return None                                    # an old reading says nothing of where it stands now
    if cross.get("kind") == "hand":
        up, now = bool(cross.get("up")), rec.get("now") is True
    else:
        up = bool(rec.get("up"))
        now = (a > b) if up else (a < b)
        if rec.get("hit"):
            return None
    if not now or _own_alert(alerts, i):
        return None
    return {"up": up, "value": float(f"{float(a):.6g}"), "level": float(f"{float(b):.6g}")}


def alert_met_said(met: Any) -> Optional[str]:
    """The member's sentence for `alert_met` (its lead is one `reply_claims.DOOR_LINE` knows as UCT's own)."""
    try:
        from api.services import door_self_verify as dsv
        value, level = (f"{int(x):,}" if float(x).is_integer() and abs(x) < 1e15 else dsv._fact_number(float(x))
                        for x in (met["value"], met["level"]))      # a count is said as a count: 11, never 11.00
        # (2026-12-21, later; the one drive that said it was graded "repeats self-check jargon") plain words: it will
        # not fire yet, where the watched number stands, and what has to happen first
        if met.get("up"):
            return (f"UCT's check: this alert will not fire yet, because the number it watches is already at {value}, "
                    f"above its level of {level}; it fires only after that number drops below {level} and climbs "
                    f"back to it.")
        return (f"UCT's check: this alert will not fire yet, because the number it watches is already at {value}, "
                f"below its level of {level}; it fires only after that number rises above {level} and falls "
                f"back to it.")
    except Exception:                                  # noqa: BLE001 -- nothing is said
        return None


def conditions_fact(names: Sequence[str], seen: Mapping[str, Any], since: int,
                    bars: Sequence[Mapping[str, Any]]) -> Optional[Dict[str, Any]]:
    """``{"bars", "since", "rows": [{"name", "true", "of", "last"}]}``: each named condition that held a plain yes or no
    once a bar, counted on the bars after ``since`` (all of them for -1)."""
    from api.services import door_self_verify as dsv
    counts = seen.get("c") if isinstance(seen.get("c"), Mapping) else {}
    n = len(bars) - 1 - since
    if n <= 0:
        return None
    rows = []
    for name in names:
        r = counts.get(name)
        if not isinstance(r, Mapping) or r.get("bad") or not (int(r.get("t") or 0) + int(r.get("f") or 0)):
            continue
        lt = r.get("lt")
        on = dsv.bar_date(bars[lt].get("t")) if isinstance(lt, int) and 0 <= lt < len(bars) else None
        rows.append({"name": name, "true": int(r.get("t") or 0), "of": int(r.get("t") or 0) + int(r.get("f") or 0),
                     "last": str(on) if on else ""})
    if not rows:
        return None
    start = dsv.bar_date(bars[since].get("t")) if 0 <= since < len(bars) else None
    return {"bars": n, "since": str(start) if start else "", "rows": rows}


def conditions_text(fact: Any) -> str:
    """`conditions_fact` as one line of a question's run facts (`door_self_verify.run_facts_text`); "" for none."""
    try:
        from api.services import door_self_verify as dsv
        if not isinstance(fact, Mapping) or not fact.get("rows"):
            return ""
        said = []
        for r in fact["rows"][:CONDITIONS_MAX]:
            t, of, last = int(r["true"]), int(r["of"]), dsv._fact_day(r.get("last"))
            if t == of:
                said.append(f"`{r['name']}` true on all {of:,}")
            elif t == 0:
                said.append(f"`{r['name']}` true on none of {of:,}" + (f" (last true {last})" if last else " (never true)"))
            else:
                said.append(f"`{r['name']}` true on {t:,} of {of:,}" + (f" (last {last})" if last else ""))
        since = dsv._fact_day(fact.get("since"))
        head = (f"on the {int(fact['bars']):,} bars after the newest signal ({since})" if since
                else f"on all {int(fact['bars']):,} bars")
        return f"The script's own conditions (its code names), {head}: " + "; ".join(said) + "."
    except Exception:                                  # noqa: BLE001
        return ""


def _newest_fire(facts: Mapping[str, Any], bars: Sequence[Any]) -> int:
    backs = [e["back"] for e in facts.get("events") or [] if isinstance(e, Mapping) and isinstance(e.get("back"), int)
             and e.get("count")]
    return len(bars) - 1 - min(backs) if backs else -1


def facts(source: Any, message: Any, known: Mapping[str, Any], bars: Sequence[Mapping[str, Any]],
          run: Callable[[str], Any], spent: float = 0.0, carried: Optional[Mapping[str, Any]] = None) -> Dict[str, Any]:
    """The probe's facts for one checked build, to lay over the run's own: ``alert_met`` and / or ``conditions``. {}
    when the turn asks for neither, the program does not fit the recorders, or the probe run did not finish. ``run``
    runs a source on the bars (and reads) the facts are of. ``carried``: what `run_carrying` brought back from the run
    the facts are of; with it the alert's answer costs no run and is never dropped for the clock. Never raises."""
    try:
        said = message if isinstance(message, str) else ""
        why = bool(WHY_NOT.search(said))
        if isinstance(carried, Mapping) and not why:
            if not on() or not bars or not isinstance(carried.get("seen"), Mapping):
                return {}
            met = alert_met(carried.get("cross"), carried["seen"], carried.get("alerts"), bars)
            return {"alert_met": met} if met else {}
        wants_alert = (why or bool(ALERT_ASK.search(said))) and isinstance(source, str) and bool(_ALERT_CALL.search(source))
        if not on() or not (why or wants_alert) or spent > PROBE_MAX_SPENT_S or not bars:
            return {}
        since = _newest_fire(known, bars)
        plan = probe_source(source, since, alert=wants_alert, conditions=why)
        if plan is None:
            return {}
        try:
            got = run(plan["source"]) or {}
        except Exception:                              # noqa: BLE001 -- the recorders did not fit: nothing is said
            return {}
        seen = read_back(got.get("alerts"))
        if seen is None:
            return {}
        out: Dict[str, Any] = {}
        met = alert_met(plan["cross"], seen, got.get("alerts"), bars)
        if met:
            out["alert_met"] = met
        held = conditions_fact(plan["names"], seen, since, bars) if why else None
        if held:
            out["conditions"] = held
        return out
    except Exception:                                  # noqa: BLE001 -- a probe never breaks a check
        logger.exception("[run-probe] failed")
        return {}
