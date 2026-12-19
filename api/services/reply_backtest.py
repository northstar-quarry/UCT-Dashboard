"""⭐⭐ (2026-12-19, dev asks K002, K003, K005, K007, K031, J012) A BACKTEST'S REPLY SAYS HOW IT FILLS AND WHAT ITS NUMBERS COUNT.

Six graded backtests were marked down for the same gap: the reply described the rule and left out the facts that decide
how its results are read. "The reply does not say at what price the exit fills (the signal bar's close or the next
open)" (K002, K005); "the equity value includes the open trade while total return counts only closed trades, so the two
figures look inconsistent" (K003, K005, K007); "signals firing while a trade is already open are marked but not traded,
so markers outnumber trades (546 vs 262)" (K031); "does not say what the 5% trailing stop trails (highest high or
highest close)" (J012).

None of these is the model's to remember: each is a fact of the engine's trade simulation (`jsLane/prelude.js`,
`__trades`), and which of them holds for ONE script is read off that script's own calls. So UCT says them, once, after
the model's words, and only the ones the reply has not said already:

  * an entry / an exit made by the script fills at that bar's CLOSE, or at the bar's OPEN when the call names
    ``price: bar.open`` (`enter`, `exit`). Any other price, or options not written as a literal, is not read: that
    fact is left out.
  * a trailing stop given to the engine (``trail`` / ``trailPct`` on `enter`) follows the highest HIGH of the bars
    after the entry bar (the lowest LOW for a short), never a close (`step`, `trailTo`). A stop the script trails by
    hand is the script's own and nothing is said of it.
  * `equity` is every closed trade compounded with the open one marked at this bar's close, while every number of
    `stats()` is counted over closed trades only.
  * one trade is open at a time: `enter` while one is open is not taken (and not counted as skipped). A script that
    scales in with `add` is not told this.

⛔ Only what the engine does, read from the calls the source makes. A fact that cannot be read is left out, never
guessed. Never raises."""
from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Optional, Tuple

#: the lead of each of UCT's two sentences (`reply_claims.DOOR_LINE` knows them by these words)
FILLS_LEAD = "How it fills:"
COUNTS_LEAD = "How it counts:"

_ALIAS = re.compile(r"\b([A-Za-z_$][\w$]*)\s*=\s*bar\.trade\b(?!\s*\.)")
_UNPACKED = re.compile(r"\{[^{}]*\btrade\b(?:\s*:\s*([A-Za-z_$][\w$]*))?[^{}]*\}\s*=\s*bar\b")
_SIDE = re.compile(r"""^\s*(['"])(long|short)\1\s*(?:,|$)""")
_OPEN_PRICE = re.compile(r"\bprice\s*:\s*bar\.open\s*(?=[,}])")
_ANY_PRICE = re.compile(r"\bprice\b")
_TRAIL_KEY = re.compile(r"(?:^|[{,])\s*trail(?:Pct)?\s*[:,}]")

#: a price a fill is said to be made at: "at the next bar's open", "buys the next day's open", "at the close of the bar"
_FILL_AT = re.compile(
    r"\b(?:at|on|buys?|sells?|covers?)\s+(?:the\s+|its\s+|that\s+|this\s+)?"
    r"(?:(?:very\s+)?(?:next|same|signal|following|entry|exit)\s+)?"
    r"(?:(?:bar|day|candle|session|week)(?:'s|s')?\s+)?(open|close)\b"
    r"(?!\s+(?:above|below|under|over|back|trade|position|short|long))", re.I)
_TRAIL_SAID = re.compile(r"\b(?:highest|lowest)\s+(?:high|low|close|price)\b|\bhigh(?:est)?\s+since\b|\blow(?:est)?\s+since\b", re.I)
#: (K031's reply spoke of "a still-open bullish fair value gap": still open is said of a TRADE, or it is not this fact)
_EQUITY_SAID = re.compile(r"\b(?:still[\s-])?open\s+(?:trade|position|short|long)\b|"
                          r"\b(?:trade|position|short|long)\s+(?:that\s+is\s+)?still\s+open\b|\bclosed\s+trades\b|"
                          r"\bunreali[sz]ed\b|\bmark(?:ed|s)?[\s-]to[\s-]market\b", re.I)
_ONE_SAID = re.compile(r"\bone\s+(?:\w+\s+){0,3}at\s+a\s+time\b|\bwhile\s+(?:a|one|another)\s+(?:trade|position)\s+is\s+"
                       r"(?:already\s+|still\s+)?open\b|\balready\s+in\s+a\s+(?:trade|position)\b|\boutside\s+a\s+trade\b|"
                       r"\b(?:not|never)\s+traded\b|\bone\s+(?:trade|position)\s+is\s+open\b", re.I)


def enabled() -> bool:
    """`DOOR_BACKTEST_LINE`: on unless 0 / false / off / no."""
    return os.environ.get("DOOR_BACKTEST_LINE", "1").strip().lower() not in ("0", "false", "off", "no")


def _args(source: str, at: int) -> Optional[str]:
    """The text between the bracket at ``at`` and its close (strings skipped), or None when it never closes."""
    depth, i, n, quote = 0, at, len(source), ""
    while i < n:
        ch = source[i]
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
            if depth == 0:
                return source[at + 1:i]
        i += 1
    return None


def _split_first(args: str) -> Tuple[str, str]:
    """A call's first argument and the rest, split at the first comma outside brackets and strings."""
    depth, quote = 0, ""
    for i, ch in enumerate(args):
        if quote:
            if ch == quote and args[i - 1:i] != "\\":
                quote = ""
        elif ch in "'\"`":
            quote = ch
        elif ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
        elif ch == "," and depth == 0:
            return args[:i], args[i + 1:]
    return args, ""


def _price(opts: str) -> Optional[str]:
    """Where a call with these options fills: "close", "open", or None when it cannot be read."""
    o = opts.strip()
    if not o:
        return "close"
    if not (o.startswith("{") and o.endswith("}")):
        return None                                     # options held in a name: not read
    if not _ANY_PRICE.search(o):
        return "close"
    return "open" if _OPEN_PRICE.search(o) and len(_ANY_PRICE.findall(o)) == 1 else None


def _one(values: List[Optional[str]]) -> Optional[str]:
    """The one value every call agrees on, or None (no call, a call that cannot be read, or two answers)."""
    seen = set(values)
    return values[0] if values and len(seen) == 1 and None not in seen else None


def read(source: Any) -> Optional[Dict[str, Any]]:
    """What a JavaScript script's own calls say of its trade simulation, or None when it makes no entry with it:
    ``entry`` / ``exit`` ("close", "open", or None when not readable or not made), ``trail`` (the sides of an engine
    trailing stop: "long", "short", "both", or None), ``equity`` (it reads the equity beside the trade stats),
    ``total`` (it reads the total return), ``one`` (one trade at a time: it never adds to a trade). Never raises."""
    try:
        if not isinstance(source, str) or "bar.trade" not in source and not _UNPACKED.search(source):
            return None
        names = ["bar\\.trade"] + [re.escape(m.group(1)) for m in _ALIAS.finditer(source)]
        names += [re.escape(m.group(1) or "trade") for m in _UNPACKED.finditer(source)]
        call = re.compile(r"(?<![\w$.])(?:" + "|".join(dict.fromkeys(names)) + r")\s*\.\s*(enter|exit|add|stats)\s*\(")
        entries: List[Optional[str]] = []
        exits: List[Optional[str]] = []
        sides: List[Optional[str]] = []
        trails: List[Optional[str]] = []
        adds = stats = False
        for m in call.finditer(source):
            args = _args(source, m.end() - 1)
            kind = m.group(1)
            if kind == "add":
                adds = True
            elif kind == "stats":
                stats = True
            elif kind == "exit":
                exits.append(None if args is None else _price(args))
            else:
                first, rest = _split_first(args or "")
                side = _SIDE.match(first)
                sides.append(side.group(2) if side else None)
                entries.append(None if args is None else _price(rest))
                if _TRAIL_KEY.search(rest.strip()):
                    trails.append(side.group(2) if side else None)
                elif re.search(r"\btrail", rest):
                    trails.append(None)
        if not entries:
            return None
        trail = None
        if trails and None not in trails:
            trail = trails[0] if len(set(trails)) == 1 else "both"
        return {"entry": _one(entries), "exit": _one(exits), "trail": trail,
                "equity": bool(stats and re.search(r"\.\s*equity\b", source)),
                "total": bool(re.search(r"\.\s*totalPct\b", source)), "one": not adds,
                "short_only": bool(sides) and set(sides) == {"short"}}
    except Exception:                                   # noqa: BLE001
        return None


_TRAILS = {"long": "the trailing stop follows the highest high of the bars after entry",
           "short": "the trailing stop follows the lowest low of the bars after entry",
           "both": "the trailing stop follows the highest high of the bars after entry for a long, the lowest low for a short"}


def _facts(source: Any) -> List[Tuple[str, str]]:
    """``(kind, clause)`` for each fact read off the script: kind is entry, exit, trail, equity or one."""
    got = read(source)
    if not got:
        return []
    out: List[Tuple[str, str]] = []
    if got["entry"]:
        out.append(("entry", f"an entry fills at the {got['entry']} of the bar it is made on"))
    if got["exit"]:
        out.append(("exit", f"an exit by its rule fills at the {got['exit']} of the bar it is made on"
                    + (", not the next bar's open" if got["exit"] == "close" else "")))
    if got["trail"]:
        out.append(("trail", _TRAILS[got["trail"]]))
    if got["equity"]:
        stats = "the trade stats, total return included, count" if got["total"] else "the trade stats count"
        out.append(("equity", f"the equity includes a trade still open, while {stats} closed trades only"))
    if got["one"]:
        out.append(("one", "one trade is open at a time, so an entry signal during a trade is not taken"))
    return out


def _sentence(clause: str) -> str:
    return clause[:1].upper() + clause[1:] + "."


def backtest_facts(source: Any) -> List[str]:
    """Plain sentences true of this JavaScript script's trade simulation, read off its own calls (the module says
    which, and from where in the engine). [] for a script that makes no entry with it. Never raises."""
    try:
        return [_sentence(clause) for _, clause in _facts(source)]
    except Exception:                                   # noqa: BLE001
        return []


def _entry_words(short_only: bool) -> "re.Pattern[str]":
    sell = r"|sells?|sold|short(?:s|ed)?" if short_only else r"|buys?|bought|long|short(?:s|ed)?"
    return re.compile(r"\b(?:enter(?:s|ed)?|entry|entries" + sell + r")\b", re.I)


def _exit_words(short_only: bool) -> "re.Pattern[str]":
    sell = r"|buys?\s+back|bought\s+back" if short_only else r"|sells?|sold"
    return re.compile(r"\b(?:exit(?:s|ed)?|cover(?:s|ed)?" + sell + r")\b", re.I)


def said_already(reply: Any, source: Any) -> Dict[str, bool]:
    """Which of the script's facts the reply states already, by kind. A fill price counts for the entry or the exit
    by the nearest such word before it in its sentence (after it when none is before); with neither word it counts for
    whichever of them fills at that price. Only the script's own price counts as said. Never raises ({})."""
    try:
        got = read(source)
        if not got or not isinstance(reply, str):
            return {}
        from api.services import reply_voice              # noqa: PLC0415
        entry_w, exit_w = _entry_words(got["short_only"]), _exit_words(got["short_only"])
        said = {"entry": False, "exit": False, "trail": bool(_TRAIL_SAID.search(reply)),
                "equity": bool(_EQUITY_SAID.search(reply)), "one": bool(_ONE_SAID.search(reply))}
        for sentence in reply_voice.sentences(reply):
            for m in list(_FILL_AT.finditer(sentence)) + list(re.finditer(r"\bat\s+the\s+(open|close)\s+of\b", sentence, re.I)):
                price = m.group(1).lower()
                before, after = sentence[:m.start()], sentence[m.end():]
                marks = [(x.start(), "entry") for x in entry_w.finditer(before)] + [(x.start(), "exit") for x in exit_w.finditer(before)]
                if marks:
                    kinds = {max(marks)[1]}
                    if "entries and exits" in before.lower():
                        kinds = {"entry", "exit"}
                else:
                    later = [(x.start(), "entry") for x in entry_w.finditer(after)] + [(x.start(), "exit") for x in exit_w.finditer(after)]
                    kinds = {min(later)[1]} if later else {"entry", "exit"}
                for kind in kinds:
                    if got[kind] == price:
                        said[kind] = True
        return said
    except Exception:                                   # noqa: BLE001
        return {}


def backtest_line(reply: Any, source: Any) -> str:
    """THE ONE LINE UCT adds to a JavaScript backtest's reply: the facts of `backtest_facts` the reply does not state
    already, as at most two short sentences ("How it fills: ..." then "How it counts: ..."). "" for a script with no
    trade simulation, a reply that says it all, and with `DOOR_BACKTEST_LINE` off. Never raises."""
    try:
        if not enabled() or not isinstance(reply, str) or not reply.strip():
            return ""
        facts = _facts(source)
        if not facts:
            return ""
        said = said_already(reply, source)
        left = {kind: clause for kind, clause in facts if not said.get(kind)}
        got = read(source) or {}
        fills: List[str] = []
        if "entry" in left and "exit" in left and got.get("entry") == got.get("exit"):
            fills.append(f"entries and exits fill at the {got['entry']} of the bar they are made on")
            fills += [left[k] for k in ("trail",) if k in left]
        else:                                           # two at most: what the graders missed first
            fills += [left[k] for k in ("exit", "trail", "entry") if k in left]
        counts = [left[k] for k in ("equity", "one") if k in left]
        parts = []
        if fills:
            parts.append(f"{FILLS_LEAD} " + ", and ".join(fills[:2]) + ".")
        if counts:
            parts.append(f"{COUNTS_LEAD} " + ", and ".join(counts) + ".")
        return " ".join(parts)
    except Exception:                                   # noqa: BLE001
        return ""
