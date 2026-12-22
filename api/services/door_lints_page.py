"""(2026-12-21, shortfall triage next tier: 160 rows in 42 ideas, "collides with page built-ins") AN AVERAGE THE PAGE
ALREADY DRAWS, DRAWN AGAIN.

Every UCT chart draws four averages of its own: EMA 9, EMA 20, SMA 50 and SMA 200. Set m M032 ("buy signal when the MACD
crosses up while price is above the 200-day average") drew a second 200-day line exactly on top of the page's in most
runs, though the member named that average only as a condition of the signal. The finding is narrow on purpose:

  * JavaScript lane, a NEW build (no earlier turn: a line the member has been looking at is never taken away), no
    picture (its lines are the picture's) and no pasted code (a pasted script runs as written);
  * the build draws, on the price pane, a visible line that IS one of the page's four (the same kind, the close, the
    same length, as a number or a setting's default);
  * the member's words name that average, and every time only as something price is compared with ("above the 200-day
    average", "crosses the 50 SMA"), never as a thing to draw, and never as the subject of the ask ("a 50-day average
    with alerts", "three averages: 10, 21 and 50").

Anything else says nothing: an average the member did not name at all may be the picture's, the template's or the
build's own part, and this cannot tell. Pure text reads; never raises.
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

#: the averages the page draws on every chart: (helper, length) -> the page's own name for the line
PAGE_AVERAGES: Dict[Tuple[str, int], str] = {("ema", 9): "EMA 9", ("ema", 20): "EMA 20", ("sma", 50): "SMA 50",
                                             ("sma", 200): "SMA 200"}

PAGE_AVERAGE_REPAIR = (
    "THE PAGE ALREADY DRAWS EMA 9, EMA 20, SMA 50 AND SMA 200 on every chart. The member named this average only as a "
    "condition, so compute it for the rule and do not draw it again: remove its output (and a colour setting only it "
    "used), keep its length setting, and say in `reply` that the chart's own line shows it. Change nothing else.")

_IDENT = r"[A-Za-z_$][\w$]*"
_AVG_WORD = r"(?:simple\s+|exponential\s+)?(?:moving\s+averages?|averages?|[se]?mas?|dma|avg)"
#: a word before the average that makes it something price is compared with
_COMPARED = re.compile(r"\b(?:above|below|over|under|beneath|cross\w*|reclaim\w*|than|touch\w*|bounc\w*|back\s+to|near|"
                       r"from|off|versus|vs|against|relative\s+to|through|los(?:e|es|ing)|break\w*|hold\w*|respect\w*|"
                       r"clear\w*|beyond|past|at)\b", re.I)
#: a word before the average that asks for it on the chart, or lists it beside other things asked for
_ASKED = re.compile(r"\b(?:plot\w*|draw\w*|show\w*|display\w*|overlay\w*|add\w*|includ\w*|put|chart\w*|graph\w*|see|"
                    r"visible|with|and|plus|also|lines?|ribbon|colou?r\w*|paint\w*)\b", re.I)


def _no_comments(source: str) -> str:
    return re.sub(r"//[^\n]*|/\*.*?\*/", " ", source, flags=re.S)


def _block(source: str, name: str) -> str:
    m = re.search(r"\b" + name + r"\s*:\s*\{", source)
    if not m:
        return ""
    depth, i = 1, m.end()
    while i < len(source) and depth:
        depth += {"{": 1, "}": -1}.get(source[i], 0)
        i += 1
    return source[m.end():i - 1]


def _entries(block: str) -> Dict[str, str]:
    """``{key: body}`` of a declaration block's one-level entries (`key: { ... }`)."""
    return {m.group(1): m.group(2) for m in re.finditer(r"['\"]?(" + _IDENT + r")['\"]?\s*:\s*\{([^{}]*)\}", block)}


def drawn_page_averages(source: Any) -> List[Dict[str, Any]]:
    """The page's own averages a JavaScript program draws as a visible line on the price pane:
    ``[{"kind", "length", "page", "output", "label"}]``. [] when none, or when the program cannot be read plainly."""
    try:
        if not isinstance(source, str):
            return []
        code = _no_comments(source)
        inputs, outputs = _entries(_block(code, "inputs")), _entries(_block(code, "outputs"))
        head = code.replace(_block(code, "inputs"), "").replace(_block(code, "outputs"), "")
        home = re.search(r"\bpane\s*:\s*['\"](\w+)['\"]", head)
        on_price = bool(home) and home.group(1) == "price"
        out: List[Dict[str, Any]] = []
        call = re.compile(r"\b" + _IDENT + r"\s*\.\s*ta\s*\.\s*(sma|ema)\(\s*(?:['\"]close['\"]|" + _IDENT
                          + r"\s*\.\s*close)\s*,\s*([^(),]+?)\s*\)")
        for m in call.finditer(code):
            said = m.group(2).strip()
            length: Optional[int] = None
            if re.fullmatch(r"\d+", said):
                length = int(said)
            else:
                read = re.fullmatch(r"(?:" + _IDENT + r"\s*\.\s*)*(" + _IDENT + r")", said)
                default = re.search(r"\bdefault\s*:\s*(\d+)\s*[,}]?", inputs.get(read.group(1), "") + "}") if read else None
                if default and re.search(r"\btype\s*:\s*['\"]int['\"]", inputs.get(read.group(1), "")):
                    length = int(default.group(1))
            page = PAGE_AVERAGES.get((m.group(1), length)) if length is not None else None
            if not page:
                continue
            bound = re.search(r"\b(?:const|let|var)\s+(" + _IDENT + r")\s*=\s*$", code[:m.start()])
            names = [re.escape(m.group(0))] + ([r"\b" + re.escape(bound.group(1)) + r"\b"] if bound else [])
            for key, body in outputs.items():
                kind = re.search(r"\btype\s*:\s*['\"](\w+)['\"]", body)
                pane = re.search(r"\bpane\s*:\s*['\"](\w+)['\"]", body)
                if (not kind or kind.group(1) != "line" or re.search(r"\bhidden\s*:\s*true\b", body)
                        or not (pane.group(1) == "price" if pane else on_price)):
                    continue
                for name in names:
                    plain = (r"\b" + re.escape(key) + r"\s*:\s*(?:" + name + r"\s*[!=]==?\s*null\s*\?\s*null\s*:\s*)?"
                             r"(?:\{\s*value\s*:\s*)?" + name + r"\s*(?=[,}\n])")
                    short = (r"return\s*\{[^{}]*(?<![:\w.$])" + name + r"\s*(?=[,}])"
                             if bound and bound.group(1) == key else None)
                    if re.search(plain, code) or (short and re.search(short, code)):
                        label = re.search(r"\blabel\s*:\s*(['\"`])((?:(?!\1).){1,60})\1", body)
                        row = {"kind": m.group(1), "length": length, "page": page, "output": key,
                               "label": label.group(2) if label else key}
                        if row not in out:
                            out.append(row)
                        break
        return out
    except Exception:                                  # noqa: BLE001 -- a lint never breaks a turn
        return []


def _mentions(words: str, length: int) -> List[re.Match]:
    n = str(length)
    return list(re.finditer(
        r"(?<![\w.$])" + n + r"(?![\w.%])[\s-]*(?:(?:day|d|bar|period|session)s?\b[\s-]*)?" + r"(?:" + _AVG_WORD + r"\b)?"
        r"|\b" + _AVG_WORD + r"\s*\(?\s*" + n + r"(?![\w.%])", words, re.I))


def named_only_as_condition(words: Any, kind: str, length: int) -> bool:
    """Do the member's words name this average (its length beside an average word, or "the 200-day"), and every time
    only as something compared with? False when it is never named, or named once as a thing to draw or as the ask's
    own subject."""
    said = words if isinstance(words, str) else ""
    found = False
    for m in _mentions(said, length):
        text = m.group(0)
        if not re.search(_AVG_WORD + r"|day|dma", text, re.I):
            continue                                   # a bare number: not this average
        start = max(said.rfind(".", 0, m.start()), said.rfind("\n", 0, m.start()), said.rfind(";", 0, m.start())) + 1
        before = said[start:m.start()]
        marks = [(x.end(), "c") for x in _COMPARED.finditer(before)] + [(x.end(), "a") for x in _ASKED.finditer(before)]
        if not marks or max(marks)[1] != "c":
            return False                               # asked for, or the subject of the sentence
        found = True
    return found


def findings(source: Any, message: Any, earlier: Any = (), prior: Any = None, picture: Any = None) -> List[Any]:
    """`door_self_verify.Finding`s (code ``page-average-drawn``, at most one) for the JavaScript lane's one repair
    round (`script_js_conversation.js_turn`): a NEW build (no working program, no earlier words of the member, no
    picture, no pasted code) that draws one of the page's own averages the member named only as a condition. The
    repair alone is told: nothing of it is said to the member. Never raises."""
    try:
        if prior or picture or list(earlier or ()) or not isinstance(source, str) or not isinstance(message, str):
            return []
        from api.services import output_budget
        from api.services.door_self_verify import Finding
        if output_budget.pasted_code(message):
            return []
        for row in drawn_page_averages(source):
            if named_only_as_condition(message, row["kind"], row["length"]):
                kind = "simple" if row["kind"] == "sma" else "exponential"
                said = (f"it draws its own {row['length']}-bar {kind} average (`{row['label']}`) on the price chart, where "
                        f"the page already shows that line as {row['page']}, and the ask named it only as a condition")
                return [Finding("page-average-drawn", row["output"], said, detail=PAGE_AVERAGE_REPAIR)]
        return []
    except Exception:                                  # noqa: BLE001 -- a lint never breaks a turn
        return []
