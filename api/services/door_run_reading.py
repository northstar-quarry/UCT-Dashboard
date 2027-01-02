"""THE MEMBER'S QUESTION IS ANSWERED WITH THE NUMBERS OF THE RUN.

(2027-01-01, a third blind set of forty requests: 7 of its 17 misses) A question about what the chart shows (how much of the
year a state held, which row is the worst, how many cases ended higher, which run was the longest) was answered with the rule,
with where to look, with an offer to count it, or with arithmetic done by hand that the member's own table contradicted. The
build is RUN on the member's bars before it ships, but the step that writes its last words never saw what the run said.

  * `said_of` / `text`: what a finished run SAYS, beside the facts a run already had (the newest values, the signals): every
    table as rows, the newest labels with their dates, how long each named state held, where each line starts, its extremes.
  * `notes`: that, handed to the reply check (`script_reply.checked_reply`) when the member asked for a figure (`asks`).
  * `withheld` / `REPAIR`: an answer that says the figure is not counted, or offers to add it, is sent back once to add it.

Nothing here changes a build. Kill switch: DOOR_ANSWER_FIGURES=off."""
from __future__ import annotations

import math
import os
import re
from typing import Any, Dict, List, Mapping, Optional, Sequence

ENV = "DOOR_ANSWER_FIGURES"
TRACE = "answer_figures"
TABLES, ROWS, COLS, CELL_CHARS = 2, 14, 7, 40
MARKS = 12
STATES = 8
LINES = 6
#: a year of daily bars, the span a member means by "the last year"
YEAR = 252


def on() -> bool:
    return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


# -- what the run says --------------------------------------------------------------------------------------------------
def said_of(drawings: Any) -> Dict[str, Any]:
    """The texts a run leaves on the chart (the raw drawings of `script_server_lane.run`): ``{"tables": [rows of cells],
    "marks": [{"x", "text"}] the newest `MARKS` by bar, "marks_total"}``. Never raises."""
    out: Dict[str, Any] = {"tables": [], "marks": [], "marks_total": 0}
    try:
        marks: List[Dict[str, Any]] = []
        for d in drawings if isinstance(drawings, list) else []:
            p = d.get("props") if isinstance(d, Mapping) and isinstance(d.get("props"), Mapping) else {}
            if d.get("kind") == "table" and len(out["tables"]) < TABLES:
                grid: Dict[int, Dict[int, str]] = {}
                for c in d.get("cells") or []:
                    q = c.get("props") if isinstance(c, Mapping) and isinstance(c.get("props"), Mapping) else {}
                    if isinstance(c.get("row"), int) and isinstance(c.get("col"), int) and c["col"] < COLS:
                        grid.setdefault(c["row"], {})[c["col"]] = _one(q.get("text"))
                rows = [[cells.get(i, "") for i in range(max(cells) + 1)] for _, cells in sorted(grid.items())]
                rows = [r for r in rows if any(r)][:ROWS]
                if rows:
                    out["tables"].append(rows)
            elif d.get("kind") == "label":
                words = " ".join(dict.fromkeys(w for w in (_one(p.get("text")), _one(p.get("tooltip"))) if w))
                if words and isinstance(p.get("x"), (int, float)) and not isinstance(p.get("x"), bool):
                    marks.append({"x": int(p["x"]), "text": words})
        marks.sort(key=lambda m: m["x"])
        out["marks"], out["marks_total"] = marks[-MARKS:], len(marks)
    except Exception:                                  # noqa: BLE001 -- nothing is read
        return {"tables": [], "marks": [], "marks_total": 0}
    return out


def _one(text: Any) -> str:
    return re.sub(r"[\s<>]+", " ", text).strip()[:CELL_CHARS] if isinstance(text, str) else ""


def _number(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _states(spec: Mapping[str, Any], col: Sequence[Any], year: bool) -> Optional[str]:
    """How many bars each NAMED value of an output held, over the newest year of a daily chart and over every bar."""
    names = spec.get("names")
    if not isinstance(names, Mapping) or len(names) < 2:
        return None
    word = {}
    for k, v in names.items():
        try:
            word[float(k)] = _one(str(v))
        except (TypeError, ValueError):
            continue

    def shares(part: Sequence[Any]) -> str:
        held = [float(v) for v in part if _number(v) and float(v) in word]
        if not held:
            return ""
        return ", ".join(f"{word[k]} {held.count(k):,} ({held.count(k) / len(held) * 100:.1f}%)" for k in list(word)[:STATES])
    full, newest = shares(col), shares(col[-YEAR:]) if year and len(col) > YEAR else ""
    if not full:
        return None
    return (f"over the newest {YEAR} bars: {newest}; " if newest else "") + f"over all bars: {full}"


def newest_line(bars: Sequence[Mapping[str, Any]]) -> str:
    """The chart's own newest close and the one before it, as one sentence; "" where it cannot be read. Never raises."""
    try:
        from api.services import door_self_verify as dsv
        close, was = bars[-1].get("c"), bars[-2].get("c") if len(bars) > 1 else None
        if not _number(close):
            return ""
        before = (f"; the bar before closed at {dsv._fact_number(float(was))} (a change of {(close / was - 1) * 100:+.2f}%)"
                  if _number(was) and was > 0 else "")
        return f"The chart itself: close {dsv._fact_number(float(close))} on {dsv._fact_day(dsv.session_date(bars))}, its newest bar{before}."
    except Exception:                                  # noqa: BLE001
        return ""


def text(meta: Any, columns: Any, bars: Sequence[Mapping[str, Any]], said: Any, tf: Any) -> str:
    """What the run says beside its facts, as plain lines; "" for nothing. Never raises."""
    try:
        from api.services import door_self_verify as dsv
        n, lines = len(bars), []
        if not n:
            return ""

        def day(i: int) -> str:
            on_ = dsv.session_date(bars, i) if 0 <= i < n else None
            return dsv._fact_day(on_) if on_ else "ahead of the newest bar"
        # ⭐⭐ (2027-01-02, two blind questions: "are we above it?", "is it rising?") the newest close, and each line the bar before
        lines += [x for x in (newest_line(bars),) if x]
        said = said if isinstance(said, Mapping) else {}
        for rows in said.get("tables") or []:
            lines.append("A table on the chart, row by row: " + " // ".join(" | ".join(r) for r in rows) + ".")
        marks = said.get("marks") or []
        if marks:
            total = int(said.get("marks_total") or len(marks))
            lines.append(f"Labels on the chart ({total:,} in all, the newest {len(marks)}): "
                         + "; ".join(f"\"{m['text']}\" on {day(m['x'])}" for m in marks) + ".")
        drawn = 0
        for key, spec in dsv._outputs(meta if isinstance(meta, Mapping) else {}).items():
            col = list((columns or {}).get(key) or [])[:n]
            held = _states(spec, col, str(tf).upper() == "D")
            if held:
                lines.append(f"{dsv._label(key, spec)}, bars in each state, {held}.")
                continue
            if spec.get("type", "line") not in dsv.LINE_TYPES + ("step",) or spec.get("hidden") or drawn >= LINES:
                continue
            at = [i for i, v in enumerate(col) if _number(v)]
            if len(at) < 2:
                continue
            drawn += 1
            low, high = min(at, key=lambda i: col[i]), max(at, key=lambda i: col[i])
            lines.append(f"{dsv._label(key, spec)}: first value on bar {at[0] + 1:,} of {n:,}, {len(at):,} bars with a value; "
                         f"lowest {dsv._fact_number(float(col[low]))} on {day(low)}, "
                         f"highest {dsv._fact_number(float(col[high]))} on {day(high)}"
                         + (f"; newest {dsv._fact_number(float(col[-1]))}, the bar before {dsv._fact_number(float(col[-2]))}"
                            if at[-2:] == [n - 2, n - 1] else "") + ".")
        return "\n".join(lines)
    except Exception:                                  # noqa: BLE001 -- nothing is said
        return ""


def keep(verdict: Any, tf: Any, facts: Mapping[str, Any], meta: Any, columns: Any, bars: Any, drawings: Any) -> None:
    """Keep what one run says on ``verdict``, with that run's own ``facts`` ({}: the verdict's). The run at the chart's depth
    comes first (`door_chart_depth.at_depth`): a total read off one year stood beside the member's own table of fifty."""
    verdict.reading = text(meta, columns, bars, (drawings or {}).get("said") if isinstance(drawings, Mapping) else None, tf)
    verdict.reading_facts = dict(facts or {})


def of(verdict: Any) -> str:
    """Everything a finished run can say: its facts (`door_self_verify.run_facts_text`), then `text`. "" when it did not
    run, or ran without a series the program reads (its numbers are then not the member's)."""
    try:
        from api.services import door_self_verify as dsv
        facts = getattr(verdict, "facts", None) or {}
        if not getattr(verdict, "ran", False) or facts.get("unread") or facts.get("made_up"):
            return ""
        facts = getattr(verdict, "reading_facts", None) or facts
        first = dsv.run_facts_text({k: v for k, v in facts.items() if k not in ("table_rows", "results")})
        more = str(getattr(verdict, "reading", "") or "")
        return "\n".join(x for x in (first, more) if x) if first else ""
    except Exception:                                  # noqa: BLE001
        return ""


# -- when it is said ---------------------------------------------------------------------------------------------------
#: a result is asked for though nothing ends in a question mark: a test and its totals
_RESULT = re.compile(r"\bback.?test|\btest (?:this|the|my|an?|it)\b|\b(?:total|win.?rate|expectancy|hit.?rate|how (?:many|much|often|far|long))\b",
                     re.I)
_ASKS = re.compile(r"\?|^\s*(?:what|whats|why|when|where|how|hows|which|who|is|are|does|do|did|has|have|was|were)\b"
                   r"|(?:[.!;,]\s+|\band\s+|\balso\s+)(?:what|whats|how\s+(?:many|much|often|far|long|high|low)|did|does|was|were)\b"
                   r"|\b(?:tell|give)\s+me\s+(?:the|both|how|what|its|todays?)\b|\b(?:tell|show)\s+me\s+(?:if|whether|when|which|where|why)\b"
                   # (2027-01-02, sfresh-040) a saying to be settled: "prove him wrong or right", "show what the next day did"
                   r"|\bprove\b|\b(?:right\s+or\s+wrong|wrong\s+or\s+right|true\s+or\s+(?:not|false)|settle\s+(?:it|this|a\s+bet))\b"
                   r"|\bshow\s+(?:me\s+)?what\b[^.?!]{0,60}\b(?:did|does|do|happen(?:s|ed)?)\b", re.I)
#: "can you make it red?" asks for a change and for no figure
_COURTESY = re.compile(r"\b(?:can|could|would|will)\s+(?:you|u|we|i)\b[^?.!]*\?", re.I)


def asks(message: Any) -> bool:
    """Does the member ask something a run's numbers may answer? Never raises."""
    words = message if isinstance(message, str) else ""
    left = _COURTESY.sub(" ", words)
    return bool(words.strip()) and bool(_ASKS.search(left) or _RESULT.search(words))


def wants(message: Any) -> bool:
    """Are this message's figures going to be read off the run (`notes`)? Then the run is made on the longer history. Never raises."""
    return on() and asks(message)


#: (2027-01-02, tfresh-024) "the high came in the first hour on 1 of 2 days" over the member's own table of five days
INTRADAY_NOTE = ("\nThis is a minute chart. Its table counts the sessions loaded on the member's own chart, which can be fewer or more than "
                 "this run's: give the figure with its dates, and say in one short sentence that the table counts the sessions on their chart.")

NOTE = ("The member asked for a result, and UCT RAN the code now on the chart on the member's own bars. What that run showed:\n"
        "<run>\n{said}\n</run>\n"
        "ANSWER THE QUESTION IN THE FIRST SENTENCE, with the figure, the name or the date from these lines, and say the span "
        "it covers in a few words. A table on the chart counts every bar the chart has loaded, which can be many more: a total from "
        "these lines is always said with its dates, never as the table's own. Name things as the "
        "member does: a line labelled by its setting (\"Ticker 1\") is called by that setting's default value. Draw the "
        "conclusion the numbers settle (yes or no, which one, how many), and when they rest on very few cases say how few. "
        "Use only figures written here or plainly added up from them, and take out of the draft every figure, estimate or "
        "\"look at the table\" these lines answer or contradict. When these lines do not hold the answer, say nothing about "
        "them and keep the draft's own answer. The rest of the reply stays short.")


def notes(message: Any, verdict: Any) -> str:
    """The block for the reply check when the member asked for a figure and the run holds some; else "". Never raises."""
    try:
        if not on() or not asks(message):
            return ""
        said = of(verdict)
        tf = str((getattr(verdict, "facts", None) or {}).get("tf") or "")
        minutes = tf.isdigit() and "A table on the chart" in said
        return NOTE.format(said=said[:6000]) + (INTRADAY_NOTE if minutes else "") if said else ""
    except Exception:                                  # noqa: BLE001
        return ""


# -- a figure that was only offered ------------------------------------------------------------------------------------
_NOT_COUNTED = re.compile(
    r"\b(?:haven't|have not|hasn't|has not|didn't|did not|doesn't|does not|don't|do not|can't|cannot|isn't|is not|aren't|not)\b"
    r"[^.?!]{0,40}\b(?:count(?:ed|s)?|measur\w+|track(?:ed|s)?|calculat\w+|work(?:ed)? out|tall(?:y|ied)|tell you|give you|"
    r"say how (?:many|much)|know how (?:many|much))\b", re.I)
_OFFERS = re.compile(r"\b(?:i can|i could|want me to|would you like|if you(?:'d| would)? (?:like|want))\b[^.?!]{0,80}\b(?:count|reading|row|"
                     r"percent(?:age)?|total|tally|number|average|table|column)\b", re.I)
REPAIR = ("[js:answer-figure] The member asked for a figure that the program can work out from the bars it reads. Never tell a "
          "member it was not counted, and never offer to add it: return disposition script with the WHOLE working program and "
          "that one reading added (a `value` output with `legend: true`, or a small table), everything else exactly as it is, "
          "and name the new reading in `reply`. UCT runs it and the figure goes into your reply. Only when UCT holds no data "
          "for it, return the same answer again.")


def withheld(message: Any, reply: Any) -> bool:
    """A question answered with "I haven't counted that" or an offer to count it. Never raises."""
    words = reply if isinstance(reply, str) else ""
    return on() and asks(message) and bool(_NOT_COUNTED.search(words) and _OFFERS.search(words))
