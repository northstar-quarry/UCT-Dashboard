"""(2026-12-25, rig set x: X079 x3 and X036 x1 failed, the passing builds of both lost points for it) A BACKTEST WHOSE
RESULTS LEAVE OUT THE SHARE SIZE IT WORKS OUT.

A member asks for a strategy sized by risk (shares from an account, a risk percent and the stop) and for its results.
Every stored build of those asks worked out the share count (`bar.size`, or by hand) and entered every trade with
`bar.trade.enter(side, { stop })`: a full position. The trade book then compounds each trade at the whole account, so
the total return and the drawdown are not the member's sized system, and the reply did not say so.

The engine can carry the size honestly today: `enter`'s ``size`` is a percent of a full position (100 when not given),
a full position is the whole equity at that trade (`close` compounds ``eq *= 1 + pct / 100``, ``pct`` scaled by the
size), so ``size = 100 * shares * fill / (account * bar.trade.equity / 100)`` makes each trade's dollar result
``shares * (exit - fill)`` and every number of ``stats()`` the sized account's (measured: a 0.5% risk run's total
return equals its share-sized dollar result to the cent). It is held to `SIZE_MAX` (100, what the account buys): above
it a plain ``bar.trade.exit()`` closes one full position only and leaves the rest open. This module, read off the
program's text alone (no model call):

* `contract_lines`: one line beside the trade tools for a conversation that names risk sizing and a backtest;
* `findings`: a `door_self_verify.Finding` for the lane's one self-check repair round when the program works out a
  risk-based share count, enters with no size, and reads results the size changes (total return, drawdown, average
  trade, profit factor, the equity curve). Win rate and trade counts alone do not depend on the size: no finding;
* `said_line` / `with_said`: the plain sentence for a build that still ships that way, unless the reply says it.

Anything it cannot read plainly says nothing: an entry whose options are a variable, a size given as a number other
than 100, no results read. ``DOOR_SIZING_NOT_APPLIED_SAID=off``: no line, no finding, no sentence. Never raises."""
from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Optional

ENV = "DOOR_SIZING_NOT_APPLIED_SAID"
CODE = "trade-size-unused"

#: the most a sized trade is told to take: the whole account (the engine allows more, but its plain exit() then closes
#: one full position only)
SIZE_MAX = 100

SAID_LEAD = "Not included in the results:"
#: what the results it names are, in member words, by the stats key the program reads (in this order)
_RESULT_WORDS = (("totalPct", "the total return"), ("maxDrawdownPct", "the drawdown"), ("avgPct", "the average trade"),
                 ("profitFactor", "the profit factor"), ("equity", "the equity curve"))

CONTRACT_LINE = (
    "A size worked out from risk (shares from an account, a risk percent and the stop) reaches the results only as "
    "the trade's size, a percent of the account at that trade: bar.trade.enter(side, { stop, size: Math.min("
    f"{SIZE_MAX}, 100 * shares * fill / (account * bar.trade.equity / 100)) }}), fill the entry's price, entering only "
    "when shares > 0; above 100 the account cannot buy the shares, and the reply says when that holds a trade back. A "
    "share count that is only shown leaves every result at the whole account in each trade.")

REPAIR = (
    "THE RESULTS LEAVE OUT THE SHARE SIZE. The build works out a share count from the risk but enters every trade with "
    "no size, so the trade book puts the whole account into each trade and its total return and drawdown are not the "
    "member's sized results. Pass the size to the entry as a percent of the account at that trade: "
    f"bar.trade.enter(side, {{ ...its options, size: Math.min({SIZE_MAX}, 100 * shares * fill / (account * "
    "bar.trade.equity / 100)) }), where shares is the count it shows for this entry, fill the entry's price (bar.close, "
    "or the price it names) and account the account setting; enter only when shares > 0. Say in `reply` that the "
    "results follow that size, and that a trade the account cannot buy in full takes what it can. Change nothing else.")


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


# ------------------------------------------------------------------------------------------------------ the reads
def _plain(source: str) -> str:
    """The program with its comments taken out and every string literal emptied (a label is never code)."""
    code = re.sub(r"//[^\n]*|/\*.*?\*/", " ", source, flags=re.S)
    return re.sub(r"'(?:\\.|[^'\\\n])*'|\"(?:\\.|[^\"\\\n])*\"|`(?:\\.|[^`\\])*`", "''", code)


def _compute(code: str) -> str:
    m = re.search(r"\bcompute\s*(?:\(|:)", code)
    return code[m.start():] if m else ""


def _args(code: str, start: int) -> Optional[str]:
    """The text inside the call's parentheses, from the one at ``start``; None when unbalanced."""
    depth, i = 0, start
    while i < len(code):
        ch = code[i]
        depth += {"(": 1, "[": 1, "{": 1, ")": -1, "]": -1, "}": -1}.get(ch, 0)
        if depth == 0:
            return code[start + 1:i]
        i += 1
    return None


def _top_split(text: str) -> List[str]:
    out, depth, cur = [], 0, ""
    for ch in text:
        depth += {"(": 1, "[": 1, "{": 1, ")": -1, "]": -1, "}": -1}.get(ch, 0)
        if ch == "," and depth == 0:
            out.append(cur)
            cur = ""
        else:
            cur += ch
    out.append(cur)
    return [p.strip() for p in out]


_HELPER = re.compile(r"\bbar\s*\.\s*size\s*\(")
_RISK = re.compile(r"[\w$]*risk[\w$]*", re.I)
_ACCOUNT = re.compile(r"[\w$]*(?:acct|account|capital|balance|equity)[\w$]*", re.I)


def risk_sized(compute: str) -> bool:
    """Does the program work out a share count from risk: `bar.size(...)`, or one statement that divides a risk amount
    by something with an account in it (``Math.floor(i.risk / 100 * i.acct / dist)``)? The trade book's own equity is
    never the account here."""
    if _HELPER.search(compute):
        return True
    text = re.sub(r"\bbar\s*\.\s*trade\s*\.\s*equity\b|\.\s*stats\s*\(\s*\)\s*\.\s*equity\b", " ", compute)
    for stmt in re.split(r"[;\n]", text):
        if "=" in stmt and "/" in stmt and _RISK.search(stmt) and _ACCOUNT.search(stmt):
            return True
    return False


def entries_unsized(compute: str) -> Optional[bool]:
    """True when every `.enter(` takes a full position (no size, or size 100); False when one passes a size; None when
    there is no entry or one cannot be read plainly (its options are a variable, a size given as another number)."""
    calls = list(re.finditer(r"\.\s*enter\s*(\()", compute))
    if not calls:
        return None
    for m in calls:
        args = _args(compute, m.start(1))
        if args is None:
            return None
        parts = _top_split(args)
        if len(parts) < 2 or not parts[1]:
            continue                                   # no options: a full position
        opts = parts[1]
        if not opts.startswith("{"):
            return None                                # options kept in a variable: cannot tell
        if re.search(r"\.\.\.", opts):
            return None
        size = re.search(r"(?:^|[{,])\s*size\s*(?::\s*([^,}]+))?\s*(?=[,}])", opts)
        if not size:
            continue
        value = (size.group(1) or "").strip()
        if re.fullmatch(r"100(?:\.0*)?", value):
            continue
        if re.fullmatch(r"\d+(?:\.\d*)?", value):
            return None                                # a fixed share of a full position: not "the whole account"
        return False                                   # a size it works out: passed to the trade
    return True


def results_read(compute: str) -> List[str]:
    """The member words of the results the size changes that the program reads off the trade book, in order."""
    stats = r"[\w$.]*\.\s*stats\s*\(\s*\)"
    held = set(re.findall(r"\b([A-Za-z_$][\w$]*)\s*=\s*" + stats, compute))       # const s = bar.trade.stats()
    named = {k.strip().split(":")[0].strip()                                        # const { totalPct } = ...stats()
             for body in re.findall(r"\{([^{}]*)\}\s*=\s*" + stats, compute) for k in body.split(",")}
    out = []
    for key, words in _RESULT_WORDS:
        reads = [stats + r"\s*\." + key + r"\b"] + [r"\b" + re.escape(v) + r"\s*\.\s*" + key + r"\b" for v in held]
        if key == "equity":
            reads.append(r"\bbar\s*\.\s*trade\s*\.\s*equity\b")
        if key in named or any(re.search(rx, compute) for rx in reads):
            out.append(words)
    return out


def unapplied(source: Any) -> List[str]:
    """The results (member words) a program shows that leave out the risk-based share size it works out; [] when it
    is off, the program sizes nothing, passes the size, reads none of those results, or cannot be read plainly."""
    try:
        if not on() or not isinstance(source, str) or "enter" not in source:
            return []
        compute = _compute(_plain(source))
        if not compute or not re.search(r"\bbar\s*\.\s*trade\b|\.\s*enter\s*\(", compute):
            return []
        if not risk_sized(compute) or entries_unsized(compute) is not True:
            return []
        return results_read(compute)
    except Exception:                                  # noqa: BLE001 -- a lint never breaks a turn
        return []


# -------------------------------------------------------------------------------------------------- the writer
_ASK_BACKTEST = re.compile(r"backtest|strateg|\btrades?\b|win.?rate|drawdown|total return|profit factor|equity curve")
_ASK_RISK = re.compile(r"\brisk")
_ASK_SIZE = re.compile(r"\bshares?\b|position.?siz|\bqty\b|quantity|\bsiz(?:e|ed|ing)\b")


def contract_lines(keys: Any, named: Any) -> List[str]:
    """``["- <line>"]`` for the trade tools' block when the conversation names a backtest sized by risk; else []."""
    try:
        if not on() or "trade.enter" not in (keys or ()) or not isinstance(named, str):
            return []
        low = named.lower()
        if _ASK_BACKTEST.search(low) and _ASK_RISK.search(low) and _ASK_SIZE.search(low):
            return [f"- {CONTRACT_LINE}"]
        return []
    except Exception:                                  # noqa: BLE001
        return []


def findings(source: Any) -> List[Any]:
    """At most one `door_self_verify.Finding` (code `CODE`) for the JavaScript lane's one self-check repair round; the
    repair alone is told. Never raises."""
    try:
        words = unapplied(source)
        if not words:
            return []
        from api.services.door_self_verify import Finding
        said = ("it works out a share size from the risk but enters every trade with no size, so "
                + _joined(words) + " put the whole account into each trade")
        return [Finding(CODE, "size", said, detail=REPAIR)]
    except Exception:                                  # noqa: BLE001
        return []


# -------------------------------------------------------------------------------------------------- the member
def _joined(words: List[str]) -> str:
    words = words[:3]
    return words[0] if len(words) == 1 else ", ".join(words[:-1]) + " and " + words[-1]


#: a reply that already says the results leave the size out (or are for the whole account): said once, by the writer
#: (one sentence: a decimal point is no sentence end)
_IN_SENTENCE = r"(?:[^.!?]|(?<=\d)\.(?=\d)){0,120}"
_REPLY_SAYS = re.compile(
    r"(?is)\b(?:shares?|share (?:size|count)|position siz\w*|siz(?:e|ing))\b" + _IN_SENTENCE + r"\b(?:not (?:used|"
    r"applied|included|in the results)|only (?:shown|displayed)|ignor\w*|left out|leaves? out|unsized)\b"
    r"|\b(?:results?|return|drawdown|stats)\b" + _IN_SENTENCE + r"\b(?:full position|whole account|fully invested|"
    r"all of the account|unsized|ignor\w* (?:the )?(?:share|position|siz))")


def reply_says(reply: Any) -> bool:
    return isinstance(reply, str) and bool(_REPLY_SAYS.search(reply))


def said_line(source: Any) -> Optional[str]:
    words = unapplied(source)
    if not words:
        return None
    return (f"{SAID_LEAD} the share size worked out from the risk per trade, so {_joined(words)} "
            f"{'is' if len(words) == 1 else 'are'} figured as if the whole account went into every trade.")


def with_said(said: Any, source: Any, trace: Any = None) -> Any:
    """``said`` with `said_line` after it, unless it already says so. ``sizing_said`` in the trace. Never raises."""
    try:
        line = said_line(source)
        if not line or not isinstance(said, str) or line in said or reply_says(said):
            return said
        if isinstance(trace, dict):
            trace["sizing_said"] = True
        return f"{said} {line}".strip()
    except Exception:                                  # noqa: BLE001
        return said
